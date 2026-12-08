// 알밤보드 Edge Function care-push: 새 기록 알림 보내기(웹 푸시)
//
// DB 트리거(supabase/024_push.sql 의 care_push_notify)가 기록 id 만 들고 부른다. 로그인 대신 머리말 x-care-secret 로 확인한다.
//   1. secret 확인(care_push_job 의 check) → 바로 202 로 답한다(트리거의 pg_net 은 기다리지 않는다)
//   2. 8초 기다린다: 저장 직후 [취소](6초)한 기록은 안 보내려고. 시험 알림(op=test)은 바로
//   3. care_push_job 으로 문구·받을 구독·서버 열쇠를 받는다. 열쇠가 없으면 여기서 만들어 넣는다(처음 한 번)
//   4. 구독마다 보내고 care_push_done 으로 결과를 남긴다(404·410 구독은 DB 가 지운다)
// 올릴 때 verify_jwt 는 끈다(트리거가 JWT 없이 부른다). 설명은 docs/PUSH.md.

import { generateVapidKeys, sendPush } from './webpush.js';

const WAIT_MS = Number(Deno.env.get('CARE_PUSH_WAIT_MS') ?? 8000);
const REST = `${Deno.env.get('SUPABASE_URL')}/rest/v1/rpc/`;
// 바로 전하게 하고(urgency high), 10분 안에 못 전한 알림은 버린다: 늦게 온 알림은 지금 일처럼 보여 헷갈린다
const SEND = { ttl: 600, urgency: 'high' };

type Job = {
  denied?: boolean; ok?: boolean; skip?: string;
  title?: string; body?: string; tag?: string;
  subs?: { endpoint: string; p256dh: string; auth: string }[];
  vapid?: { publicKey: string; privateJwk: string; subject: string } | null;
};

async function rpc(apikey: string, name: string, args: Record<string, unknown>) {
  const res = await fetch(REST + name, {
    method: 'POST',
    headers: { apikey, Authorization: `Bearer ${apikey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  if (!res.ok) throw new Error(`${name} ${res.status} ${await res.text()}`);
  return await res.json();
}

async function run(secret: string, apikey: string, input: { id: string | null; op: string; skip_session: string | null }) {
  if (input.op !== 'test' && input.op !== 'init') await new Promise((r) => setTimeout(r, WAIT_MS));
  const args = { p_secret: secret, p_id: input.id, p_op: input.op === 'init' ? 'test' : input.op, p_skip_session: input.skip_session };
  let job: Job = await rpc(apikey, 'care_push_job', args);
  if (job.skip || job.denied) return { skip: job.skip ?? 'denied' };
  if (!job.vapid) {
    const keys = await generateVapidKeys();
    await rpc(apikey, 'care_push_set_keys', { p_secret: secret, p_public: keys.publicKey, p_private: keys.privateJwk });
    job = await rpc(apikey, 'care_push_job', args);        // 다른 요청이 먼저 넣었을 수 있어 다시 읽는다
    if (!job.vapid) throw new Error('no vapid keys');
  }
  if (input.op === 'init') return { init: true };           // 열쇠만 만들고 끝
  const payload = { title: job.title, body: job.body, tag: job.tag };
  const results = await Promise.all((job.subs ?? []).map(async (sub) => {
    try {
      return { endpoint: sub.endpoint, status: await sendPush(sub, payload, job.vapid!, SEND) };
    } catch (e) {
      console.error('push failed', new URL(sub.endpoint).host, String(e));
      return { endpoint: sub.endpoint, status: 0 };
    }
  }));
  if (results.length) await rpc(apikey, 'care_push_done', { p_secret: secret, p_results: results });
  const summary = { op: input.op, title: job.title, sent: results.map((r) => r.status) };
  console.log(JSON.stringify(summary));
  return summary;
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('', { status: 405 });
  const secret = req.headers.get('x-care-secret') ?? '';
  let input;
  try { input = await req.json(); } catch { return new Response('bad json', { status: 400 }); }
  const apikey = String(input?.apikey || Deno.env.get('SUPABASE_ANON_KEY') || '');
  const op = String(input?.op ?? '');
  if (!secret || !apikey || !['new', 'wake', 'test', 'init'].includes(op)) return new Response('bad request', { status: 400 });
  try {
    const check: Job = await rpc(apikey, 'care_push_job', { p_secret: secret, p_id: null, p_op: 'check' });
    if (!check.ok) return new Response('denied', { status: 403 });
  } catch (e) {
    console.error('check failed', String(e));
    return new Response('unavailable', { status: 503 });
  }
  const work = run(secret, apikey, { id: input.id ?? null, op, skip_session: input.skip_session ?? null })
    .catch((e) => { console.error('care-push failed', String(e)); return { error: String(e) }; });
  // 답을 먼저 보내고 뒤에서 마저 한다. (시험할 때는 ?wait 로 끝까지 기다린 결과를 받는다)
  if (new URL(req.url).searchParams.has('wait')) return Response.json(await work);
  // deno-lint-ignore no-explicit-any
  (globalThis as any).EdgeRuntime?.waitUntil(work);
  return Response.json({ status: 'accepted' }, { status: 202 });
});

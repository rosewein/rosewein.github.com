// 알밤보드 Edge Function care-calendar: 아이폰 공개 캘린더 주소를 읽어 일정을 옮겨 둔다 (supabase/029, docs/CALENDAR.md)
//
// 폰 화면이 로그인한 가족의 토큰(Authorization: Bearer …)으로 부른다. 본문 {"force": true} 는 [지금 가져오기].
//   1. care_calendar_sources 로 가져올 캘린더(가져온 지 15분이 지난 것, force 면 전부)의 주소를 받는다
//   2. 주소마다 읽어서 오늘부터 180일 치 일정으로 펼치고(ics.js) care_calendar_store 로 넣는다
//      못 읽으면 까닭만 적는다(있던 일정은 그대로)
//   → {"synced": 1, "failed": 0}
// DB 함수는 받은 토큰 그대로 부른다: 가족인지는 DB 가 확인하고, 이 함수는 따로 열쇠를 갖지 않는다.
// 올릴 때 verify_jwt 는 켠 채로 둔다(기본값). 브라우저가 부르므로 CORS 머리말을 붙인다.

import { expandEvents, seoulDay } from './ics.js';

// 화면(config.js)과 같은 공개 키. 프로젝트를 옮기면 CARE_API_KEY 로 바꾼다
const API_KEY = Deno.env.get('CARE_API_KEY') ?? 'sb_publishable_87W4Yg7J_a7vb9XnoSp4OA_OrX5krqY';
const REST = `${Deno.env.get('SUPABASE_URL')}/rest/v1/rpc/`;
const DAYS_AHEAD = 180;
const FETCH_TIMEOUT_MS = 15000;
const MAX_BYTES = 5_000_000;
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { ...CORS, 'Cache-Control': 'no-store' } });

class RpcError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

async function rpc(auth: string, name: string, args: Record<string, unknown>) {
  const res = await fetch(REST + name, {
    method: 'POST',
    headers: { apikey: API_KEY, Authorization: auth, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  if (!res.ok) throw new RpcError(res.status, `${name} ${res.status} ${await res.text()}`);
  return await res.json();
}

/** 주소에서 캘린더 글을 읽는다. 못 읽으면 화면에 보일 까닭을 던진다 */
async function readCalendar(url: string): Promise<string> {
  let res: Response;
  try {
    res = await fetch(url, { headers: { Accept: 'text/calendar, text/plain;q=0.9, */*;q=0.5' }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  } catch {
    throw new Error('캘린더 주소에 닿지 못했어요');
  }
  if (res.status === 404 || res.status === 410) throw new Error('캘린더를 못 찾았어요. 공개 캘린더가 꺼졌거나 주소가 바뀌었어요');
  if (!res.ok) throw new Error(`캘린더 주소가 답하지 않아요(${res.status})`);
  const text = await res.text();
  if (text.length > MAX_BYTES) throw new Error('캘린더가 너무 커요');
  if (!/BEGIN:VCALENDAR/i.test(text)) throw new Error('캘린더 주소가 아니에요. 공개 캘린더의 webcal 주소를 넣어 주세요');
  return text;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return json({ message: 'POST 로 보내 주세요' }, 405);
  const auth = req.headers.get('Authorization') ?? '';
  if (!/^Bearer .+/.test(auth)) return json({ message: 'no session' }, 401);
  let input: { force?: unknown } = {};
  try { input = await req.json(); } catch { /* 본문 없이 불러도 된다 */ }

  try {
    const sources: { id: string; url: string }[] = await rpc(auth, 'care_calendar_sources', { p_force: input?.force === true });
    const from = seoulDay();
    const to = seoulDay(Date.now(), DAYS_AHEAD);
    let synced = 0;
    let failed = 0;
    for (const source of sources) {
      try {
        const events = expandEvents(await readCalendar(source.url), { from, to });
        await rpc(auth, 'care_calendar_store', { p_id: source.id, p_events: events });
        synced += 1;
      } catch (e) {
        if (e instanceof RpcError) throw e;
        failed += 1;
        console.error('care-calendar read failed', source.id, String(e));
        await rpc(auth, 'care_calendar_store', { p_id: source.id, p_events: null, p_error: e instanceof Error ? e.message : '캘린더를 못 읽었어요' });
      }
    }
    return json({ synced, failed });
  } catch (e) {
    console.error('care-calendar failed', String(e));
    // 토큰이 끝났거나 가족이 아니면 그대로 알려서 화면이 다시 로그인하게 한다
    if (e instanceof RpcError && (e.status === 401 || e.status === 403)) return json({ message: 'JWT expired or not_family' }, e.status);
    return json({ message: '서버에 닿지 못했어요' }, 503);
  }
});

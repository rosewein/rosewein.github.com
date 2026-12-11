// 알밤보드 Edge Function care-watch: 워치 단축어 하나로 고르고 넣기 (supabase/025, docs/WATCH.md)
//
// 단축어는 이 주소를 두 번 부른다. 머리말은 필요 없고 본문(JSON)만 보낸다.
//   1. {"k": "<워치 열쇠>"}                → 고를 것 목록 ["잠들었어요", "쉬", "응아", "쉬+응아", "수유 200ml", …]
//   2. {"k": "<워치 열쇠>", "do": "쉬"}    → 넣고 나서 워치에 띄울 말 "기저귀 소변 21:32" (글자 그대로)
// 올릴 때 verify_jwt 는 끈다(워치는 로그인하지 않는다. 열쇠는 DB 의 care_watch_* 함수가 확인한다).

// 화면(config.js)과 같은 공개 키. 프로젝트를 옮기면 CARE_API_KEY 로 바꾼다
const API_KEY = Deno.env.get('CARE_API_KEY') ?? 'sb_publishable_87W4Yg7J_a7vb9XnoSp4OA_OrX5krqY';
const REST = `${Deno.env.get('SUPABASE_URL')}/rest/v1/rpc/`;

async function rpc(name: string, args: Record<string, unknown>) {
  const res = await fetch(REST + name, {
    method: 'POST',
    headers: { apikey: API_KEY, Authorization: `Bearer ${API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  if (!res.ok) throw new Error(`${name} ${res.status} ${await res.text()}`);
  return await res.json();
}

const text = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });

Deno.serve(async (req) => {
  if (req.method !== 'POST') return text('POST 로 보내 주세요', 405);
  let input: { k?: unknown; do?: unknown };
  try { input = await req.json(); } catch { return text('본문(JSON)을 읽지 못했어요', 400); }
  const key = String(input?.k ?? '');
  const choice = String(input?.do ?? '').trim();
  try {
    if (!choice) {
      const menu = await rpc('care_watch_menu', { p_key: key });
      if (menu.denied) return text(menu.message ?? '열쇠가 맞지 않아요', 403);
      return Response.json((menu.items ?? []).map((i: { label: string }) => i.label), { headers: { 'Cache-Control': 'no-store' } });
    }
    const done = await rpc('care_watch_do', { p_key: key, p_do: choice });
    return text(done.message ?? '넣었어요', done.status === 'denied' ? 403 : 200);
  } catch (e) {
    console.error('care-watch failed', String(e));
    return text('서버에 닿지 못했어요. 잠시 뒤에 다시 눌러 주세요', 503);
  }
});

// 알밤보드 Edge Function albam-shop: 버드 같은 AI 브라우저용 '재고·살 것' 보기와 입고 대기함 (supabase/045·046)
//
//   GET  .../functions/v1/albam-shop?k=<열쇠>          → 재고·살 것·대기함을 글자(text/plain)로
//   GET  .../functions/v1/albam-shop?k=<열쇠>&f=json   → 같은 내용의 JSON
//   POST .../functions/v1/albam-shop                  → 입고 대기함에 한 건 넣기(폼 또는 JSON)
//        칸: k, name(품목명), bought_on(산 날짜 YYYY-MM-DD), qty(수량), unit(단위), price(낸 금액), store(가게), note(메모)
//
// Supabase 기본 주소에서는 GET 의 text/html 응답이 text/plain 으로 바뀌므로(공식 문서 Functions > Routing),
// 보기는 글자로 내고, 입력 폼 HTML 은 보드가 있는 GitHub Pages 에 따로 둔다(FORM_URL).
// 올릴 때 verify_jwt 는 끈다. 열쇠는 DB 함수가 해시로 확인한다. POST 는 대기함에 넣기만 하고 재고는 건드리지 않는다.

import { renderText, type View } from './render.ts';

const API_KEY = Deno.env.get('CARE_API_KEY') ?? 'sb_publishable_87W4Yg7J_a7vb9XnoSp4OA_OrX5krqY';
const REST = `${Deno.env.get('SUPABASE_URL')}/rest/v1/rpc/`;
// 입력 폼 주소(GitHub Pages). 비밀값 SHOP_FORM_URL 로 바꿀 수 있고, 빈 값을 주면 목록에서 폼 줄을 숨긴다
const FORM_URL = Deno.env.get('SHOP_FORM_URL') ?? 'https://rosewein.github.io/albam/bird-inbox.html';
const FIELDS = ['name', 'bought_on', 'qty', 'unit', 'price', 'store', 'note'] as const;

const HEADERS = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer' };
const text = (body: string, status = 200) =>
  new Response(body, { status, headers: { ...HEADERS, 'Content-Type': 'text/plain; charset=utf-8' } });

async function rpc(name: string, args: Record<string, unknown>) {
  const res = await fetch(REST + name, {
    method: 'POST',
    headers: { apikey: API_KEY, Authorization: `Bearer ${API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  if (!res.ok) throw new Error(`${name} ${res.status} ${await res.text()}`);
  return await res.json();
}

async function readPost(req: Request): Promise<Record<string, string>> {
  const type = req.headers.get('content-type') ?? '';
  const out: Record<string, string> = {};
  if (type.includes('application/json')) {
    const j = await req.json();
    for (const [k, v] of Object.entries(j ?? {})) if (v !== null && v !== undefined) out[k] = String(v);
  } else {
    const f = await req.formData();
    for (const [k, v] of f.entries()) if (typeof v === 'string') out[k] = v;
  }
  return out;
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  try {
    if (req.method === 'POST') {
      if (Number(req.headers.get('content-length') ?? 0) > 4000) return text('보낸 내용이 너무 길어요', 413);
      const p = await readPost(req);
      const key = (p.k ?? '').trim();
      if (key.length < 20) return text('열쇠가 맞지 않아요', 403);
      const item: Record<string, string> = {};
      for (const f of FIELDS) if (p[f] !== undefined) item[f] = p[f].slice(0, 200);
      const r = await rpc('care_shop_inbox_add', { p_key: key, p: item });
      const code = r.status === 'saved' ? 200 : r.status === 'denied' ? 403 : r.status === 'duplicate' ? 409 : r.status === 'full' ? 429 : 400;
      const msg = r.status === 'denied' ? '열쇠가 맞지 않아요' : String(r.message ?? r.status);
      return text(`${msg}\n\n품목명: ${item.name ?? ''} · 수량: ${item.qty ?? ''}${item.unit ?? ''} · 산 날짜: ${item.bought_on || '오늘'}\n`, code);
    }
    if (req.method !== 'GET') return text('GET 이나 POST 로 보내 주세요', 405);

    const key = url.searchParams.get('k') ?? '';
    if (key.length < 20) return text('주소가 맞지 않아요', 403);
    const view = await rpc('care_shop_view', { p_key: key });
    if (view?.denied) return text('주소가 맞지 않아요', 403);
    // 폼 주소 끝에 #k=열쇠 를 붙여 열쇠 칸이 미리 채워지게 한다(# 뒤는 GitHub Pages 서버로 가지 않음)
    const formUrl = FORM_URL ? `${FORM_URL}#k=${encodeURIComponent(key)}` : '';
    if (url.searchParams.get('f') === 'json') {
      return new Response(JSON.stringify({ ...view, form_url: formUrl }, null, 1), {
        headers: { ...HEADERS, 'Content-Type': 'application/json; charset=utf-8' },
      });
    }
    return text(renderText(view as View, formUrl));
  } catch (e) {
    console.error('albam-shop failed', String(e));
    return text('지금은 처리하지 못했어요. 잠시 뒤에 다시 해 주세요', 503);
  }
});

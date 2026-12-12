// 재고(기저귀부터, supabase/031): 남은 수와 하루에 쓰는 수로 언제 다 쓰고 언제 주문할지 세는 순수 함수.
// DOM 을 모른다. 폰 화면(m/stock.js)이 쓴다.
//
//   남은 수     서버가 품목마다 준다(마지막으로 센 수 + 들어온 수 − 그 뒤 기저귀 기록 수)
//   며칠분      지금 있는 것 ÷ 하루에 쓰는 수(어제까지 7일 평균)
//   주문할 날   (지금 있는 것 + 오는 중)을 다 쓰는 날 − (배송 며칠 + 여유 며칠)
//
// 날짜는 모두 'YYYY-MM-DD' 글자다(서울). 오늘은 서버가 준 today 를 쓴다.

import { addDays, dateText } from './todos.js';

export const NAME_MAX = 40;
export const SIZE_MAX = 10;
export const QTY_MAX = 5000;
export const MOVES = ['count', 'in', 'order'];
export const UNIT = { diaper: '매' };
export const KIND_LABEL = { diaper: '기저귀' };

/**
 * @typedef {Object} StockItem
 * @property {string} id
 * @property {string} kind            'diaper'
 * @property {string} name            "맥스드라이 밴드"
 * @property {string|null} size       "3단계"
 * @property {'using'|'waiting'} state
 * @property {number} qty             남은 수(쓰는 중인 것은 0 아래로도 나온다)
 * @property {number} coming          주문해서 오는 중인 수
 * @property {number} [counted_qty]   마지막으로 센 수
 * @property {string|null} [counted_at]
 * @property {number} [used]          센 뒤(쓰기 시작한 뒤) 쓴 수
 * @property {{id: string, qty: number, at: string}[]} [orders]
 */

/**
 * @typedef {Object} StockSummary
 * @property {number} total            지금 있는 것(모든 단계). 쓰는 중인 것이 모자라면 그만큼 뺀다
 * @property {number} coming           오는 중
 * @property {number|null} perDay      하루에 쓰는 수(기록이 없으면 null)
 * @property {number|null} daysLeft    지금 있는 것으로 며칠
 * @property {string|null} runOut      다 쓰는 날
 * @property {string|null} orderBy     이날까지 주문
 * @property {number|null} orderLeft   주문할 날까지 남은 날(0 이하면 지금 주문할 때)
 * @property {{size: string, items: StockItem[]}[]} sizes   단계별 묶음
 */

/**
 * 한 종류(기저귀)의 요약(순수 함수)
 * @param {{today: string, lead_days: number, spare_days: number, rates: Record<string, number|null>, items: StockItem[]}} data
 * @param {string} [kind]
 * @returns {StockSummary}
 */
export function summarize(data, kind = 'diaper') {
  const items = (data.items || []).filter((i) => i.kind === kind);
  const total = Math.max(0, items.reduce((n, i) => n + i.qty, 0));
  const coming = items.reduce((n, i) => n + (i.coming || 0), 0);
  const rate = Number(data.rates?.[kind]);
  const perDay = rate > 0 ? rate : null;
  const daysLeft = perDay ? Math.floor(total / perDay) : null;
  const runOut = perDay ? addDays(data.today, daysLeft) : null;
  const orderLeft = perDay ? Math.floor((total + coming) / perDay) - data.lead_days - data.spare_days : null;
  const sizes = [];
  for (const i of items) {
    const size = i.size || '';
    let group = sizes.find((g) => g.size === size);
    if (!group) sizes.push(group = { size, items: [] });
    group.items.push(i);
  }
  for (const g of sizes) g.items.sort((a, b) => (a.state === 'using' ? 0 : 1) - (b.state === 'using' ? 0 : 1));
  return { total, coming, perDay, daysLeft, runOut, orderBy: perDay ? addDays(data.today, orderLeft) : null, orderLeft, sizes };
}

/** 하루에 쓰는 수: 7.9 → "7.9", 8 → "8" */
const rateText = (n) => String(Math.round(n * 10) / 10);

/**
 * 요약 카드의 글(순수 함수)
 * @returns {{head: string, sub: string, order: string, due: boolean}}  due: 지금 주문할 때
 */
export function summaryText(s, kind = 'diaper') {
  const unit = UNIT[kind];
  if (!s.sizes.length) return { head: '', sub: '', order: '', due: false };
  if (!s.perDay) return { head: `${s.total}${unit}`, sub: '쓴 기록이 쌓이면 며칠분인지 알려 드려요', order: s.coming ? `오는 중 ${s.coming}${unit}` : '', due: false };
  const head = `${s.total}${unit} · ${s.daysLeft}일분`;
  const sub = `하루 ${rateText(s.perDay)}${unit}(지난 7일) · ${dateText(s.runOut)}쯤 다 써요`;
  const coming = s.coming ? `오는 중 ${s.coming}${unit} · ` : '';
  const due = s.orderLeft <= 0;
  const order = due ? `${coming}지금 주문할 때예요` : `${coming}주문은 ${dateText(s.orderBy)}까지 (D-${s.orderLeft})`;
  return { head, sub, order, due };
}

/** 품목 한 줄의 작은 글: "쓰는 중" / "오는 중 216매" / "다 쓴 것 같아요 · 다음 것으로 바꿔 주세요"(순수 함수) */
export function itemHint(i) {
  const unit = UNIT[i.kind];
  const parts = [];
  if (i.state === 'using') parts.push(i.qty <= 0 ? '다 쓴 것 같아요 · 다음 것으로 바꿔 주세요' : '쓰는 중');
  if (i.coming) parts.push(`오는 중 ${i.coming}${unit}`);
  return parts.join(' · ');
}

/** 고치기 창 위의 설명: "12월 12일 토에 65매로 셈 · 그 뒤 4매 씀"(순수 함수) */
export function countedText(i, dayOf) {
  const unit = UNIT[i.kind];
  if (!i.counted_at) return i.used ? `쓰기 시작한 뒤 ${i.used}${unit} 씀` : '';
  return `${dateText(dayOf(i.counted_at))}에 ${i.counted_qty}${unit}로 셈${i.used ? ` · 그 뒤 ${i.used}${unit} 씀` : ''}`;
}

/** 수 칸: '' → null, "65" → 65, 그 밖은 NaN */
const toQty = (v) => {
  const s = String(v ?? '').trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isInteger(n) && n >= 0 && n <= QTY_MAX ? n : NaN;
};

/**
 * 품목 칸 → care_set_stock_item 입력(+ 고칠 때의 들고 남), 또는 못 넣는 이유(순수 함수)
 *   새 품목: qty(지금 있는 수)·coming(오는 중) 가운데 하나는 있어야 한다
 *   고치기: move(count 다시 세기 | in 들어옴 | order 주문함)와 qty 는 비워도 된다(이름만 고침)
 * @param {{id?: string|null, kind?: string, name: string, size?: string, qty?: string|number, coming?: string|number, move?: string}} f
 * @returns {{p?: object, move?: {type: string, qty: number}|null, error?: string}}
 */
export function buildStockItem({ id = null, kind = 'diaper', name, size = '', qty = '', coming = '', move = 'count' }) {
  const title = String(name || '').trim();
  const step = String(size || '').trim();
  if (!title) return { error: '이름을 써 주세요' };
  if (title.length > NAME_MAX) return { error: `이름은 ${NAME_MAX}자까지 쓸 수 있어요` };
  if (step.length > SIZE_MAX) return { error: `단계는 ${SIZE_MAX}자까지 쓸 수 있어요` };
  const n = toQty(qty);
  const c = toQty(coming);
  if (Number.isNaN(n) || Number.isNaN(c)) return { error: `수는 0~${QTY_MAX} 사이로 넣어 주세요` };
  const p = { kind, name: title, size: step };
  if (id) {
    if (!MOVES.includes(move)) return { error: '무엇을 넣을지 다시 골라 주세요' };
    if (n === 0 && move !== 'count') return { error: '몇 개인지 넣어 주세요' };
    return { p: { ...p, id }, move: n == null ? null : { type: move, qty: n } };
  }
  if (n == null && !c) return { error: '지금 있는 수나 오는 중인 수를 넣어 주세요' };
  if (n != null) p.qty = n;
  if (c) p.coming = c;
  return { p, move: null };
}

/**
 * 주문 기준 칸 → care_set_stock_days 입력, 또는 못 넣는 이유(순수 함수)
 * @returns {{lead?: number, spare?: number, error?: string}}
 */
export function buildStockDays({ lead, spare }) {
  const a = Number(String(lead).trim() || NaN);
  const b = Number(String(spare).trim() || NaN);
  const ok = (n) => Number.isInteger(n) && n >= 0 && n <= 30;
  if (!ok(a) || !ok(b)) return { error: '0~30 사이의 날 수로 넣어 주세요' };
  return { lead: a, spare: b };
}

/**
 * 받은 재고를 들고 있는 곳. 연결이 안 되면 마지막으로 받은 것을 쓴다.
 * @param {{getStock: () => Promise<object>}} api
 * @param {string} cacheKey
 */
export function createStockStore(api, cacheKey) {
  let data = { today: '', lead_days: 2, spare_days: 3, rates: {}, items: [] };
  let loaded = false;
  try { data = JSON.parse(localStorage.getItem(cacheKey) || 'null') || data; } catch (e) { /* 없어도 됨 */ }

  /** @returns {Promise<boolean>} 서버에서 새로 받았는가 */
  async function load() {
    try {
      const got = await api.getStock();
      if (got && Array.isArray(got.items)) {
        data = got;
        loaded = true;
        try { localStorage.setItem(cacheKey, JSON.stringify(data)); } catch (e) { /* 저장 못 해도 됨 */ }
        return true;
      }
    } catch (e) { /* 연결 안 됨: 지난번 것 */ }
    return false;
  }

  return { load, data: () => data, summary: (kind) => summarize(data, kind), loaded: () => loaded };
}

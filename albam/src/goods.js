// 집안 물건 재고(화장지·세제·쌀, supabase/041): 산 것·쓴 것·센 것을 적어 남은 수와 줄어드는 빠르기를 본다.
// DOM 을 모른다. 폰 화면(m/goods.js)이 쓴다. 남은 수·하루에 쓰는 수는 서버가 센다. 미리 보기(src/api/demo.js)는 walkGoods 로 같은 셈을 한다.
//
//   샀어요(buy)      더하기. 값·산 곳을 같이 적는다("12월 4일 코스트코 고척점 22,490원")
//   썼어요(use)      빼기("하나 뜯었어요", "5kg 다 먹었어요")
//   다시 세기(count)  그날 있는 수. 셈보다 적으면 그만큼 쓴 것
//   하루에 쓰는 수를 적어 둔 물건(use_per_day)은 날마다 그만큼 저절로 줄어든다
//
// 날짜는 모두 'YYYY-MM-DD' 글자다(서울). 오늘은 서버가 준 today 를 쓴다.

import { addDays, daysBetween, dateText } from './todos.js';

export const NAME_MAX = 40;
export const UNIT_MAX = 6;
export const PLACE_MAX = 10;
/** 분류: 자주 쓰는 것(이 순서로 보인다). 다른 말을 직접 써도 된다 */
export const PLACES = ['아기용', '식재료', '생필품', '세탁·청소'];
export const STORE_MAX = 40;
export const NOTE_MAX = 100;
export const URL_MAX = 500;
export const QTY_MAX = 5000;
export const PRICE_MAX = 100000000;
export const DEFAULT_UNIT = '개';
export const DEFAULT_LOW = 1;
export const MOVES = ['buy', 'use', 'count'];
export const MOVE_LABEL = { buy: '샀어요', use: '썼어요', count: '다시 세기' };
const LOG_WORD = { buy: '삼', use: '씀', count: '세어 보니' };
/** 하루에 쓰는 수가 이보다 적으면 "며칠에 하나"로 말한다 */
const SLOW_PER_DAY = 1;

const round2 = (n) => Math.round(n * 100) / 100;
/** 수를 글로: 30 → "30", 2.5 → "2.5", 0.119 → "0.12" */
export const qtyText = (n) => String(round2(Math.max(0, Number(n) || 0)));
/** 값을 글로: 22490 → "22,490원" */
export const wonText = (n) => `${Math.round(n).toLocaleString('ko-KR')}원`;
/** 'YYYY-MM-DD' → "12/4" */
const shortDate = (key) => { const [, m, d] = key.split('-').map(Number); return `${m}/${d}`; };

/**
 * 들고 남을 날짜 순으로 따라간다(순수 함수. supabase/041 의 care_goods_walk 와 같은 셈)
 * @param {{id?: string, type: string, qty: number, on_date: string, at?: string}[]} moves
 * @param {number|null} rate  하루에 쓰는 수를 적어 둔 것(없으면 null)
 * @param {string} today
 * @returns {{qty: number, used: number, first: string|null, seen: string|null, log: object[]}}  log 는 오래된 것부터, 줄마다 left(그 뒤 남은 수)
 */
export function walkGoods(moves, rate, today) {
  const sorted = [...moves].sort((a, b) => a.on_date.localeCompare(b.on_date) || String(a.at || '').localeCompare(String(b.at || '')));
  let qty = 0; let used = 0; let first = null; let seen = null; let prev = null;
  const log = [];
  for (const m of sorted) {
    if (rate && prev) qty = Math.max(qty - rate * daysBetween(prev, m.on_date), 0);
    prev = m.on_date;
    if (m.type === 'buy') qty += m.qty;
    else if (m.type === 'use') { used += Math.min(m.qty, qty); qty = Math.max(qty - m.qty, 0); seen = m.on_date; }
    else {
      if (first && m.qty < qty) { used += qty - m.qty; seen = m.on_date; }
      qty = m.qty;
    }
    first ??= m.on_date;
    log.push({ ...m, left: round2(qty) });
  }
  if (rate && prev && today > prev) qty = Math.max(qty - rate * daysBetween(prev, today), 0);
  return { qty: round2(qty), used, first, seen, log };
}

/**
 * @typedef {Object} Goods
 * @property {string} id
 * @property {string} name
 * @property {string} unit              세는 말("롤")
 * @property {string|null} place        분류("아기용", "식재료", "생필품" …)
 * @property {number} low_at            이만큼 남으면 살 때
 * @property {string|null} url          상품 주소
 * @property {number|null} use_per_day  하루에 쓰는 수를 적어 둔 것
 * @property {number} qty               남은 수
 * @property {boolean} low              살 때인가
 * @property {number|null} per_day      하루에 쓰는 수(적어 둔 것, 없으면 쓴 것에서 셈. 아직 모르면 null)
 * @property {'set'|'seen'|null} rate_from
 * @property {number|null} days_left
 * @property {string|null} run_out      다 쓰는 날
 * @property {{on_date: string, qty: number, price: number|null, store: string|null}|null} last_buy
 */

/** 줄 끝의 남은 수: "30롤", 없으면 "없음" */
export const leftText = (g) => (g.qty > 0 ? `${qtyText(g.qty)}${g.unit}` : '없음');

/** 빠르기 글: 하루 2개 → "하루 2알", 0.05 → "20일에 1롤"(순수 함수) */
export function rateText(perDay, unit) {
  if (!(perDay > 0)) return '';
  return perDay >= SLOW_PER_DAY ? `하루 ${qtyText(perDay)}${unit}` : `${Math.round(1 / perDay)}일에 1${unit}`;
}

/**
 * 물건 한 줄의 작은 글(순수 함수): 언제 떨어질지 / 아직 모르면 마지막으로 산 것
 *   "하루 1장 · 2월 26일 금쯤 떨어져요"   "12/4 코스트코 고척점 22,490원 · 언제 떨어질지는 써 보면 알려 드려요"
 * @param {Goods} g
 * @returns {{text: string, warn: boolean}}  warn: 다 떨어졌거나 살 때
 */
export function goodsHint(g) {
  const buy = g.last_buy ? [shortDate(g.last_buy.on_date), g.last_buy.store, g.last_buy.price != null ? wonText(g.last_buy.price) : ''].filter(Boolean).join(' ') : '';
  if (g.qty <= 0) return { text: ['다 떨어졌어요', buy ? `마지막 ${buy}` : ''].filter(Boolean).join(' · '), warn: true };
  const parts = [];
  if (g.low) parts.push('살 때예요');
  if (g.per_day > 0 && g.run_out) parts.push(rateText(g.per_day, g.unit), `${dateText(g.run_out)}쯤 떨어져요`);
  else parts.push(buy, '언제 떨어질지는 써 보면 알려 드려요');
  return { text: parts.filter(Boolean).join(' · '), warn: !!g.low };
}

/**
 * 내역 한 줄(순수 함수): "12월 4일 금 · 30롤 삼 · 코스트코 고척점 22,490원(롤당 750원)" → 남은 수는 따로
 * @returns {{text: string, left: string}}
 */
export function logLine(m, unit) {
  const q = `${qtyText(m.qty)}${unit}`;
  const what = m.type === 'count' ? `${LOG_WORD.count} ${q}` : `${q} ${LOG_WORD[m.type]}`;
  const each = m.type === 'buy' && m.price != null && m.qty > 0 ? `(${unit}당 ${wonText(m.price / m.qty)})` : '';
  const money = m.type === 'buy' ? [m.store, m.price != null ? `${wonText(m.price)}${each}` : ''].filter(Boolean).join(' ') : '';
  return { text: [dateText(m.on_date), what, money, m.note].filter(Boolean).join(' · '), left: `${qtyText(m.left)}${unit}` };
}

const toNumber = (v) => { const s = String(v ?? '').trim(); return s ? Number(s) : null; };

/**
 * 들고 남 칸 → care_goods_move 입력, 또는 못 넣는 이유(순수 함수)
 * @param {{type: string, qty: string|number, on_date?: string, price?: string|number, store?: string, note?: string, today: string}} f
 * @returns {{p?: object, error?: string}}
 */
export function buildGoodsMove({ type, qty, on_date = '', price = '', store = '', note = '', today }) {
  if (!MOVES.includes(type)) return { error: '무엇을 넣을지 다시 골라 주세요' };
  const n = toNumber(qty);
  if (n == null) return { error: '몇 개인지 넣어 주세요' };
  if (!Number.isFinite(n) || n < 0 || n > QTY_MAX) return { error: `수는 0~${QTY_MAX} 사이로 넣어 주세요` };
  if (n === 0 && type !== 'count') return { error: '몇 개인지 넣어 주세요' };
  const day = on_date || today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return { error: '날짜를 다시 넣어 주세요' };
  if (day > today) return { error: '앞날로는 넣을 수 없어요' };
  const p = { type, qty: round2(n), on_date: day };
  const memo = String(note || '').trim();
  if (memo.length > NOTE_MAX) return { error: `메모는 ${NOTE_MAX}자까지 쓸 수 있어요` };
  if (memo) p.note = memo;
  if (type === 'buy') {
    const won = toNumber(price);
    if (won != null && !(Number.isInteger(won) && won >= 0 && won <= PRICE_MAX)) return { error: '값은 원 단위 숫자로 넣어 주세요' };
    const shop = String(store || '').trim();
    if (shop.length > STORE_MAX) return { error: `산 곳은 ${STORE_MAX}자까지 쓸 수 있어요` };
    if (won != null) p.price = won;
    if (shop) p.store = shop;
  }
  return { p };
}

/**
 * 물건 칸 → care_set_goods 입력, 또는 못 넣는 이유(순수 함수). 새 물건은 first(처음 넣는 들고 남)가 있어야 한다
 * @param {{id?: string|null, name: string, unit?: string, place?: string, low_at?: string|number, url?: string, use_per_day?: string|number, first?: object|null}} f
 * @returns {{p?: object, error?: string}}
 */
export function buildGoods({ id = null, name, unit = '', place = '', low_at = '', url = '', use_per_day = '', first = null }) {
  const title = String(name || '').trim();
  if (!title) return { error: '이름을 써 주세요' };
  if (title.length > NAME_MAX) return { error: `이름은 ${NAME_MAX}자까지 쓸 수 있어요` };
  const word = String(unit || '').trim() || DEFAULT_UNIT;
  if (word.length > UNIT_MAX) return { error: `세는 말은 ${UNIT_MAX}자까지 쓸 수 있어요` };
  const group = String(place || '').trim();
  if (group.length > PLACE_MAX) return { error: `분류는 ${PLACE_MAX}자까지 쓸 수 있어요` };
  const low = toNumber(low_at) ?? DEFAULT_LOW;
  if (!Number.isFinite(low) || low < 0 || low > QTY_MAX) return { error: '살 때는 0 이상의 수로 넣어 주세요' };
  const link = String(url || '').trim();
  if (link && (!/^https?:\/\//.test(link) || link.length > URL_MAX)) return { error: '상품 주소는 http 로 시작하는 주소를 넣어 주세요' };
  const rate = toNumber(use_per_day);
  if (rate != null && !(rate > 0 && rate <= QTY_MAX)) return { error: '하루에 쓰는 수는 0보다 큰 수로 넣어 주세요(모르면 비워 두세요)' };
  const p = { name: title, unit: word, place: group, low_at: round2(low), url: link, use_per_day: rate == null ? '' : Math.round(rate * 1000) / 1000 };
  if (id) return { p: { ...p, id } };
  if (!first) return { error: '몇 개 샀는지(있는지) 넣어 주세요' };
  return { p: { ...p, first } };
}

/** 살 것 목록(순수 함수): 다 떨어진 것 먼저, 그다음 살 때인 것 */
export const toBuy = (items) => items.filter((g) => g.low).sort((a, b) => (a.qty > 0 ? 1 : 0) - (b.qty > 0 ? 1 : 0));

/** 분류별로 묶는다(순수 함수). 자주 쓰는 분류(PLACES) 순서 먼저, 직접 쓴 분류, 분류가 없는 것은 맨 뒤 */
export function byPlace(items) {
  const groups = [];
  for (const g of items) {
    const place = g.place || '';
    let group = groups.find((x) => x.place === place);
    if (!group) groups.push(group = { place, items: [] });
    group.items.push(g);
  }
  const rank = (place) => (!place ? PLACES.length + 1 : PLACES.includes(place) ? PLACES.indexOf(place) : PLACES.length);
  return groups.sort((a, b) => rank(a.place) - rank(b.place));
}

/** 미리 보기·시험용: 서버(care_goods)가 주는 한 줄을 들고 남에서 만든다(순수 함수) */
export function goodsRow(g, today) {
  const w = walkGoods(g.moves, g.use_per_day ?? null, today);
  const span = w.first && w.seen ? daysBetween(w.first, w.seen) : 0;
  const perDay = g.use_per_day ?? (w.used > 0 && span > 0 ? Math.round((w.used / span) * 10000) / 10000 : null);
  const days = perDay > 0 ? Math.floor(w.qty / perDay) : null;
  const buy = [...w.log].reverse().find((m) => m.type === 'buy');
  return {
    id: g.id, name: g.name, unit: g.unit, place: g.place ?? null, low_at: g.low_at, url: g.url ?? null, use_per_day: g.use_per_day ?? null,
    qty: w.qty, low: w.qty <= g.low_at, per_day: perDay, rate_from: g.use_per_day != null ? 'set' : perDay != null ? 'seen' : null,
    days_left: days, run_out: days == null ? null : addDays(today, days),
    last_buy: buy ? { on_date: buy.on_date, qty: buy.qty, price: buy.price ?? null, store: buy.store ?? null } : null,
  };
}

/**
 * 받은 집안 물건을 들고 있는 곳. 연결이 안 되면 마지막으로 받은 것을 쓴다.
 * @param {{getGoods: () => Promise<object>}} api
 * @param {string} cacheKey
 */
export function createGoodsStore(api, cacheKey) {
  let data = { today: '', items: [] };
  let loaded = false;
  try { data = JSON.parse(localStorage.getItem(cacheKey) || 'null') || data; } catch (e) { /* 없어도 됨 */ }

  /** @returns {Promise<boolean>} 서버에서 새로 받았는가 */
  async function load() {
    try {
      const got = await api.getGoods();
      if (got && Array.isArray(got.items)) {
        data = got;
        loaded = true;
        try { localStorage.setItem(cacheKey, JSON.stringify(data)); } catch (e) { /* 저장 못 해도 됨 */ }
        return true;
      }
    } catch (e) { /* 연결 안 됨: 지난번 것 */ }
    return false;
  }

  return { load, data: () => data, items: () => data.items, today: () => data.today, loaded: () => loaded };
}

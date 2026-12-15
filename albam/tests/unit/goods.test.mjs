// 집안 물건 재고(src/goods.js): 들고 남 따라가기, 칸 검사, 화면 글
import test from 'node:test';
import assert from 'node:assert/strict';
import { walkGoods, goodsRow, goodsHint, logLine, rateText, buildGoodsMove, buildGoods, toBuy, byPlace, wonText, leftText } from '../../src/goods.js';

const today = '2026-12-15';
const mv = (type, qty, on_date, more = {}) => ({ id: `${type}-${on_date}`, type, qty, on_date, at: on_date, ...more });

test('화장지: 사기만 했으면 언제 떨어질지 모른다. 세어 보니 줄었으면 그만큼 쓴 것', () => {
  const g = { id: 'a', name: '화장지', unit: '롤', low_at: 6, moves: [mv('buy', 30, '2026-12-04', { price: 22490, store: '코스트코 고척점' })] };
  let r = goodsRow(g, today);
  assert.deepEqual([r.qty, r.per_day, r.run_out, r.low], [30, null, null, false]);
  assert.deepEqual(goodsHint(r), { text: '12/4 코스트코 고척점 22,490원 · 언제 떨어질지는 써 보면 알려 드려요', warn: false });
  g.moves.push(mv('count', 24, '2026-12-10'));
  r = goodsRow(g, today);
  assert.deepEqual([r.qty, r.per_day, r.rate_from, r.days_left, r.run_out], [24, 1, 'seen', 24, '2027-01-08']);
  assert.equal(goodsHint(r).text, '하루 1롤 · 1월 8일 금쯤 떨어져요');
});

test('드라이 시트: 하루에 쓰는 수를 적어 두면 날마다 저절로 줄어든다', () => {
  const r = goodsRow({ id: 'b', name: '드라이 시트', unit: '장', low_at: 20, use_per_day: 1, moves: [mv('buy', 200, '2026-08-10')] }, today);
  assert.deepEqual([r.qty, r.per_day, r.rate_from, r.run_out], [73, 1, 'set', '2027-02-26']);
});

test('쌀: 한 봉지를 다 먹은 날을 적으면 빠르기를 안다. 새로 산 것으로 며칠분', () => {
  const r = goodsRow({ id: 'c', name: '쌀', unit: 'kg', low_at: 1, moves: [mv('buy', 5, '2026-11-02'), mv('use', 5, '2026-12-14'), mv('buy', 4, '2026-12-15')] }, today);
  assert.deepEqual([r.qty, r.per_day, r.days_left], [4, 0.119, 33]);
  assert.equal(rateText(r.per_day, 'kg'), '8일에 1kg');
});

test('달걀: 30구를 사고 나흘 뒤 8알을 먹었다고 적으면 하루 2알', () => {
  const r = goodsRow({ id: 'd', name: '달걀', unit: '알', low_at: 6, moves: [mv('buy', 30, '2026-12-11'), mv('use', 8, '2026-12-15')] }, today);
  assert.deepEqual([r.qty, r.per_day, r.days_left, r.run_out], [22, 2, 11, '2026-12-26']);
});

test('들고 남: 남은 것보다 많이 써도 0 아래로 안 내려간다. 내역의 줄마다 그 뒤 남은 수', () => {
  const w = walkGoods([mv('buy', 2, '2026-12-01'), mv('use', 5, '2026-12-03'), mv('buy', 3, '2026-12-05')], null, today);
  assert.deepEqual([w.qty, w.used], [3, 2]);
  assert.deepEqual(w.log.map((m) => m.left), [2, 0, 3]);
  // 처음 적은 것이 '세기'면 견줄 것이 없어 쓴 것으로 치지 않는다
  assert.deepEqual(walkGoods([mv('count', 4, '2026-12-01')], null, today).used, 0);
});

test('화면 글: 다 떨어진 것, 살 때인 것, 내역 한 줄, 값', () => {
  assert.deepEqual(goodsHint({ qty: 0, low: true, unit: '롤', last_buy: { on_date: '2026-12-04', store: null, price: null } }), { text: '다 떨어졌어요 · 마지막 12/4', warn: true });
  assert.deepEqual(goodsHint({ qty: 4, low: true, unit: '롤', per_day: 1, run_out: '2026-12-19', last_buy: null }), { text: '살 때예요 · 하루 1롤 · 12월 19일 토쯤 떨어져요', warn: true });
  assert.deepEqual(logLine({ type: 'buy', qty: 30, on_date: '2026-12-04', price: 22490, store: '코스트코 고척점', left: 30 }, '롤'),
    { text: '12월 4일 금 · 30롤 삼 · 코스트코 고척점 22,490원(롤당 750원)', left: '30롤' });
  assert.equal(logLine({ type: 'count', qty: 24, on_date: '2026-12-10', left: 24 }, '롤').text, '12월 10일 목 · 세어 보니 24롤');
  assert.equal(logLine({ type: 'use', qty: 5, on_date: '2026-12-14', note: '고시히카리', left: 0 }, 'kg').text, '12월 14일 월 · 5kg 씀 · 고시히카리');
  assert.equal(wonText(22490), '22,490원');
  assert.equal(leftText({ qty: 0, unit: '롤' }), '없음');
});

test('들고 남 칸: 수·날짜·값을 검사하고, 값과 산 곳은 산 것에만', () => {
  assert.deepEqual(buildGoodsMove({ type: 'buy', qty: '30', on_date: '2026-12-04', price: '22490', store: ' 코스트코 고척점 ', today }).p,
    { type: 'buy', qty: 30, on_date: '2026-12-04', price: 22490, store: '코스트코 고척점' });
  assert.deepEqual(buildGoodsMove({ type: 'use', qty: '1', price: '100', store: '가게', today }).p, { type: 'use', qty: 1, on_date: today });
  assert.deepEqual(buildGoodsMove({ type: 'count', qty: '0', today }).p, { type: 'count', qty: 0, on_date: today });
  assert.equal(buildGoodsMove({ type: 'buy', qty: '', today }).error, '몇 개인지 넣어 주세요');
  assert.equal(buildGoodsMove({ type: 'use', qty: '0', today }).error, '몇 개인지 넣어 주세요');
  assert.equal(buildGoodsMove({ type: 'buy', qty: '1', on_date: '2026-12-16', today }).error, '앞날로는 넣을 수 없어요');
  assert.equal(buildGoodsMove({ type: 'buy', qty: '1', price: '12.5', today }).error, '값은 원 단위 숫자로 넣어 주세요');
});

test('물건 칸: 세는 말이 없으면 개, 살 때가 없으면 1, 주소는 http 로 시작하는 것만', () => {
  const first = { type: 'buy', qty: 30, on_date: today };
  assert.deepEqual(buildGoods({ name: ' 화장지 ', first }).p, { name: '화장지', unit: '개', place: '', low_at: 1, url: '', use_per_day: '', first });
  assert.deepEqual(buildGoods({ id: 'x', name: '드라이 시트', unit: '장', low_at: '20', use_per_day: '1', url: 'https://example.com/a' }).p,
    { id: 'x', name: '드라이 시트', unit: '장', place: '', low_at: 20, url: 'https://example.com/a', use_per_day: 1 });
  assert.equal(buildGoods({ name: '', first }).error, '이름을 써 주세요');
  assert.equal(buildGoods({ name: '화장지' }).error, '몇 개 샀는지(있는지) 넣어 주세요');
  assert.match(buildGoods({ name: '화장지', url: 'javascript:alert(1)', first }).error, /상품 주소/);
  assert.match(buildGoods({ name: '화장지', use_per_day: '0', first }).error, /하루에 쓰는 수/);
});

test('살 것: 다 떨어진 것 먼저. 분류는 정한 순서, 직접 쓴 것, 없는 것 순', () => {
  const items = [{ name: '세제', qty: 1, low: true, place: '세탁' }, { name: '쌀', qty: 4, low: false, place: null }, { name: '화장지', qty: 0, low: true, place: '욕실' }];
  assert.deepEqual(toBuy(items).map((g) => g.name), ['화장지', '세제']);
  assert.deepEqual(byPlace(items).map((g) => g.place), ['세탁', '욕실', '']);
  const mixed = [{ name: 'a', place: null }, { name: 'b', place: '주방' }, { name: 'c', place: '생필품' }, { name: 'd', place: '아기용' }, { name: 'e', place: '식재료' }];
  assert.deepEqual(byPlace(mixed).map((g) => g.place), ['아기용', '식재료', '생필품', '주방', '']);
});

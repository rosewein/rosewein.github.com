// 재고(src/stock.js): 합계·며칠분·주문할 날, 글, 칸 → 저장 내용
import test from 'node:test';
import assert from 'node:assert/strict';
import { summarize, summaryText, itemHint, countedText, buildStockItem, buildStockDays } from '../../src/stock.js';

const item = (o) => ({ kind: 'diaper', state: 'waiting', coming: 0, orders: [], ...o });
const DATA = {
  today: '2026-12-12', lead_days: 2, spare_days: 3, rates: { diaper: 8 },
  items: [
    item({ id: 'a', name: '맥스드라이 밴드', size: '3단계', state: 'using', qty: 65 }),
    item({ id: 'b', name: '맥스드라이 팬티', size: '4단계', qty: 104 }),
    item({ id: 'c', name: '네이처메이드 밤부 팬티', size: '4단계', qty: 0, coming: 216 }),
  ],
};

test('합계·며칠분·주문할 날', () => {
  const s = summarize(DATA);
  assert.equal(s.total, 169);
  assert.equal(s.coming, 216);
  assert.equal(s.daysLeft, 21);                 // 169 ÷ 8
  assert.equal(s.runOut, '2027-01-02');
  assert.equal(s.orderLeft, 43);                // (169 + 216) ÷ 8 = 48, 배송 2 + 여유 3 을 뺀다
  assert.equal(s.orderBy, '2027-01-24');
  assert.deepEqual(s.sizes.map((g) => [g.size, g.items.map((i) => i.id)]), [['3단계', ['a']], ['4단계', ['b', 'c']]]);
  assert.deepEqual(summaryText(s), { head: '169매 · 21일분', sub: '하루 8매(지난 7일) · 1월 2일 토쯤 다 써요', order: '오는 중 216매 · 주문은 1월 24일 일까지 (D-43)', due: false });
});

test('쓰는 중인 것이 모자라면 합계에서 뺀다, 같은 단계에서는 쓰는 중인 것이 먼저', () => {
  const s = summarize({ ...DATA, items: [item({ id: 'b', size: '4단계', qty: 104 }), item({ id: 'a', size: '4단계', state: 'using', qty: -4 })] });
  assert.equal(s.total, 100);
  assert.deepEqual(s.sizes[0].items.map((i) => i.id), ['a', 'b']);
  assert.equal(itemHint(s.sizes[0].items[0]), '다 쓴 것 같아요 · 다음 것으로 바꿔 주세요');
});

test('주문할 때가 됐거나, 쓴 기록이 없거나, 품목이 없을 때', () => {
  const low = summarize({ ...DATA, rates: { diaper: 7.9 }, items: [item({ id: 'a', state: 'using', size: '4단계', qty: 39 })] });
  assert.equal(low.daysLeft, 4);
  assert.equal(low.orderLeft, -1);
  assert.deepEqual(summaryText(low), { head: '39매 · 4일분', sub: '하루 7.9매(지난 7일) · 12월 16일 수쯤 다 써요', order: '지금 주문할 때예요', due: true });
  const none = summarize({ ...DATA, rates: { diaper: 0 } });
  assert.equal(none.daysLeft, null);
  assert.equal(summaryText(none).head, '169매');
  assert.equal(summaryText(none).order, '오는 중 216매');
  assert.equal(summaryText(summarize({ ...DATA, items: [] })).head, '');
});

test('품목 한 줄·고치기 창의 글', () => {
  assert.equal(itemHint(DATA.items[0]), '쓰는 중');
  assert.equal(itemHint(DATA.items[1]), '');
  assert.equal(itemHint(DATA.items[2]), '오는 중 216매');
  const day = () => '2026-12-12';
  assert.equal(countedText({ kind: 'diaper', counted_at: 'x', counted_qty: 65, used: 4 }, day), '12월 12일 토에 65매로 셈 · 그 뒤 4매 씀');
  assert.equal(countedText({ kind: 'diaper', counted_at: 'x', counted_qty: 65, used: 0 }, day), '12월 12일 토에 65매로 셈');
  assert.equal(countedText({ kind: 'diaper', counted_at: null, used: 0 }, day), '');
});

test('칸 → 저장 내용', () => {
  assert.deepEqual(buildStockItem({ name: ' 맥스드라이 밴드 ', size: ' 3단계 ', qty: '65' }), { p: { kind: 'diaper', name: '맥스드라이 밴드', size: '3단계', qty: 65 }, move: null });
  assert.deepEqual(buildStockItem({ name: '밤부 팬티', size: '4단계', coming: '216' }).p, { kind: 'diaper', name: '밤부 팬티', size: '4단계', coming: 216 });
  assert.equal(buildStockItem({ name: '', qty: '1' }).error, '이름을 써 주세요');
  assert.equal(buildStockItem({ name: '팬티' }).error, '지금 있는 수나 오는 중인 수를 넣어 주세요');
  assert.equal(buildStockItem({ name: '팬티', qty: '1.5' }).error, '수는 0~5000 사이로 넣어 주세요');
  assert.equal(buildStockItem({ name: '팬티', qty: '-1' }).error, '수는 0~5000 사이로 넣어 주세요');
  // 고치기: 수를 비우면 이름·단계만, 넣으면 고른 것으로
  assert.deepEqual(buildStockItem({ id: 'a', name: '팬티', size: '4단계', qty: '' }), { p: { kind: 'diaper', name: '팬티', size: '4단계', id: 'a' }, move: null });
  assert.deepEqual(buildStockItem({ id: 'a', name: '팬티', qty: '30', move: 'in' }).move, { type: 'in', qty: 30 });
  assert.deepEqual(buildStockItem({ id: 'a', name: '팬티', qty: '0', move: 'count' }).move, { type: 'count', qty: 0 });
  assert.equal(buildStockItem({ id: 'a', name: '팬티', qty: '0', move: 'order' }).error, '몇 개인지 넣어 주세요');
});

test('주문 기준', () => {
  assert.deepEqual(buildStockDays({ lead: '2', spare: '0' }), { lead: 2, spare: 0 });
  assert.equal(buildStockDays({ lead: '', spare: '3' }).error, '0~30 사이의 날 수로 넣어 주세요');
  assert.equal(buildStockDays({ lead: '31', spare: '3' }).error, '0~30 사이의 날 수로 넣어 주세요');
});

test('분유: 통을 완성량으로 바꿔 하루 수유량으로 나눈다', () => {
  const data = { today: '2026-12-12', lead_days: 2, spare_days: 3, rates: { diaper: 8, formula: 900 },
    items: [...DATA.items, item({ id: 'f', kind: 'formula', name: '압타밀', size: '2단계', state: 'using', qty: 1.94, coming: 1, per: 5926 })] };
  const s = summarize(data, 'formula');
  assert.equal(s.total, 1.94);
  assert.equal(s.daysLeft, 12);                 // 1.94통 × 5926ml ÷ 900ml
  assert.equal(s.orderLeft, 14);                // 2.94통 → 19일, 배송 2 + 여유 3 을 뺀다
  assert.deepEqual(summaryText(s, 'formula'), { head: '1.9통 · 12일분', sub: '하루 900ml(지난 7일) · 12월 24일 목쯤 다 써요', order: '오는 중 1통 · 주문은 12월 26일 토까지 (D-14)', due: false });
  assert.equal(summarize(data).total, 169);     // 기저귀는 그대로
  assert.equal(countedText({ kind: 'formula', counted_at: 'x', counted_qty: 2, used: 0.06 }, () => '2026-12-12'), '12월 12일 토에 2통으로 셈 · 그 뒤 0.1통 씀');
});

test('분유 칸 → 저장 내용', () => {
  const f = { kind: 'formula', name: '압타밀', size: '2단계', scoop_ml: 100 / 3 };
  assert.deepEqual(buildStockItem({ ...f, qty: '1.5', pack_g: '800', scoop_g: '4.5' }).p, { kind: 'formula', name: '압타밀', size: '2단계', pack_g: 800, scoop_g: 4.5, scoop_ml: 33.33, qty: 1.5 });
  assert.equal(buildStockItem({ ...f, qty: '2', scoop_g: '4.5' }).error, '한 통이 몇 g인지 넣어 주세요');
  assert.equal(buildStockItem({ ...f, qty: '2', pack_g: '800' }).error, '한 스푼이 몇 g인지 넣어 주세요(통에 적혀 있어요)');
  assert.equal(buildStockItem({ name: '팬티', qty: '1.5' }).error, '수는 0~5000 사이로 넣어 주세요');   // 기저귀는 낱개로만
});

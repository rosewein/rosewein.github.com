// 이유식 식단표(src/solid-plan.js): 식단 문서(12/21~1/19)의 날짜·새 재료와 맞는지 본다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PLAN, COOK, solidPlanFor, solidCookFor, solidMenuText, solidPlanView, solidDayLabel, solidPieces } from '../../src/solid-plan.js';

test('30일: 12/21(월)에 시작해 1/19(화)에 끝나고, 해를 넘겨도 날짜가 이어진다', () => {
  assert.equal(PLAN.length, 30);
  assert.deepEqual([PLAN[0].day, PLAN[11].day, PLAN[29].day], ['2026-12-21', '2027-01-01', '2027-01-19']);
  assert.deepEqual([solidDayLabel(PLAN[0].day), solidDayLabel(PLAN[29].day)], ['12/21(월)', '1/19(화)']);
});

test('새 재료는 문서의 순서대로 홀수 일차에 들어간다', () => {
  const news = PLAN.filter((x) => x.isNew).map((x) => `${x.n} ${x.isNew}`);
  assert.deepEqual(news, ['1 쌀', '3 소고기', '5 애호박', '7 청경채', '9 오트밀', '11 노른자', '13 감자·단호박', '15 밀가루',
    '17 브로콜리·양배추', '19 흰자', '21 당근', '23 땅콩', '25 닭고기', '27 시금치', '29 흰살생선']);
});

test('알레르기 식품을 처음 넣는 날은 모두 평일', () => {
  for (const name of ['노른자', '밀가루', '흰자', '땅콩', '흰살생선']) {
    const [y, m, d] = PLAN.find((x) => x.isNew === name).day.split('-').map(Number);
    assert.ok(![0, 6].includes(new Date(y, m - 1, d).getDay()), name);
  }
});

test('그날 메뉴 글', () => {
  assert.equal(solidMenuText(solidPlanFor('2026-12-21')), '쌀죽 5~10');
  assert.equal(solidMenuText(solidPlanFor('2026-12-25')), '쌀죽 15 + 소고기 10, 애호박 5');
  assert.equal(solidMenuText(solidPlanFor('2027-01-12')), '쌀오트밀(1:1) 30 + 땅콩버터 1~2g + 소고기 15, 애호박 15');
  assert.equal(solidPlanFor('2026-12-20'), null);
  assert.equal(solidPlanFor('2027-01-20'), null);
});

test('오트밀은 9일차부터, 3:1 → 15일차 2:1 → 22일차 1:1', () => {
  assert.ok(PLAN.slice(0, 8).every((x) => x.base.startsWith('쌀죽')));
  assert.ok(PLAN.slice(8, 14).every((x) => x.base.includes('(3:1)')));
  assert.ok(PLAN.slice(14, 21).every((x) => x.base.includes('(2:1)')));
  assert.ok(PLAN.slice(21).every((x) => x.base.includes('(1:1)')));
});

test('큐브 만드는 날은 토요일 다섯 번', () => {
  assert.deepEqual(COOK.map((c) => c.day), ['2026-12-19', '2026-12-26', '2027-01-02', '2027-01-09', '2027-01-16']);
  assert.deepEqual(solidCookFor('2026-12-26').cubes, ['쌀죽 7일분', '소고기 8', '애호박 5', '청경채 5']);
  assert.equal(solidCookFor('2026-12-27'), null);
});

test('이유식 탭에 띄울 것: 시작 전, 하는 중, 끝난 뒤', () => {
  const before = solidPlanView('2026-12-15');
  assert.deepEqual([before.today, before.startsIn, before.next[0].day, before.nextCook.day], [null, 6, '2026-12-21', '2026-12-19']);
  const cookDay = solidPlanView('2026-12-26');
  assert.deepEqual([cookDay.today.n, cookDay.cook.uses, cookDay.next.map((x) => x.n), cookDay.startsIn], [6, '12/26~1/1', [7, 8, 9], null]);
  assert.deepEqual(solidPlanView('2027-01-19').next, []);
  assert.equal(solidPlanView('2027-01-20'), null);
});

test('한 줄 조각: 새 재료가 든 칸만 주황(acc)', () => {
  const acc = (day) => solidPieces(solidPlanFor(day)).filter(([, c]) => c === 'acc').map(([t]) => t);
  assert.deepEqual(solidPieces(solidPlanFor('2026-12-25')), [['쌀죽 15', ''], [' + ', ''], ['소고기 10', ''], [', ', ''], ['애호박 5', 'acc']]);
  assert.equal(solidPieces(solidPlanFor('2027-01-13')).map(([t]) => t).join(''), solidMenuText(solidPlanFor('2027-01-13')));
  assert.deepEqual(acc('2026-12-21'), ['쌀죽 5~10']);
  assert.deepEqual(acc('2026-12-26'), []);
  assert.deepEqual(acc('2026-12-29'), ['쌀오트밀(3:1) 30']);
  assert.deepEqual(acc('2027-01-02'), ['감자 5', '단호박 5']);
  assert.deepEqual(acc('2027-01-04'), ['밀가루 1~2g']);
  assert.deepEqual(acc('2027-01-12'), ['땅콩버터 1~2g']);
});

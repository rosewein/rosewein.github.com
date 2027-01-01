// 이유식 식단표(src/solid-plan.js): 날짜·새 재료·합계가 맞는지, 펌웨어 식단표와 같은지 본다.
import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { PLAN, COOK, solidPlanFor, solidCookFor, solidMenuText, solidPlanView, solidDayLabel, solidPieces } from '../../src/solid-plan.js';

test('30일: 12/21(월)에 시작해 1/19(화)에 끝나고, 해를 넘겨도 날짜가 이어진다', () => {
  assert.equal(PLAN.length, 30);
  assert.deepEqual([PLAN[0].day, PLAN[11].day, PLAN[29].day], ['2026-12-21', '2027-01-01', '2027-01-19']);
  assert.deepEqual([solidDayLabel(PLAN[0].day), solidDayLabel(PLAN[29].day)], ['12/21(월)', '1/19(화)']);
});

test('새 재료는 하루 하나, 정한 순서대로', () => {
  const news = PLAN.filter((x) => x.isNew).map((x) => `${x.n} ${x.isNew}`);
  assert.deepEqual(news, ['1 쌀', '3 소고기', '5 애호박', '7 청경채', '9 오트밀', '10 브로콜리', '11 감자', '14 단호박', '15 노른자', '17 밀가루',
    '19 흰자', '21 당근', '23 땅콩', '25 닭고기', '27 시금치', '28 양배추', '29 흰살생선']);
});

test('새 재료 표시는 처음 먹는 날에만: 그 전에 나온 적이 없고, 처음 나오는 재료는 빠짐없이 표시된다', () => {
  // '쌀죽 30' → 쌀 / '땅콩버터 1~2g' → 땅콩. 계란은 노른자·흰자를 따로 먹어 본 뒤라 새 재료가 아니다
  const foods = (x) => [...x.base.split(' + '), ...x.toppings].map((t) => t.split(/[ (]/)[0])
    .flatMap((t) => ({ 쌀죽: ['쌀'], 애호박죽: ['쌀', '애호박'], 땅콩버터: ['땅콩'], 계란: ['노른자', '흰자'] })[t] ?? [t]);
  const seen = new Set();
  for (const x of PLAN) {
    assert.deepEqual(foods(x).filter((f) => !seen.has(f)), x.isNew ? [x.isNew] : [], x.day);
    foods(x).forEach((f) => seen.add(f));
  }
});

test('1/2부터 합계는 칸의 양을 더한 것(몇 g 안 되는 가루·노른자·흰자는 어림)', () => {
  for (const x of PLAN.slice(12)) {
    const sum = [x.base.split(' + ')[0], ...x.toppings].reduce((n, t) => n + Number(/ (\d+)$/.exec(t)?.[1] ?? 0), 0);
    assert.ok(Math.abs(Number(x.total.replace('약 ', '')) - sum) <= 5, `${x.day} ${x.total} / ${sum}`);
    assert.ok(sum >= 85, x.day);
  }
});

test('펌웨어 식단표(care_text.c 의 SOLID_MENU)가 PLAN 과 같다', () => {
  const c = readFileSync(new URL('../../firmware/main/care_text.c', import.meta.url), 'utf8');
  const menu = [...c.split('SOLID_MENU[] = {')[1].split('\n};')[0].matchAll(/"(.*)"/g)].map((m) => m[1]);
  assert.deepEqual(menu, PLAN.map((x) => solidPieces(x).map(([t, cls]) => (cls ? `{${t}}` : t)).join('')));
});

test('알레르기 식품을 처음 넣는 날은 모두 평일', () => {
  for (const name of ['노른자', '밀가루', '흰자', '땅콩', '흰살생선']) {
    const [y, m, d] = PLAN.find((x) => x.isNew === name).day.split('-').map(Number);
    assert.ok(![0, 6].includes(new Date(y, m - 1, d).getDay()), name);
  }
});

test('그날 메뉴 글', () => {
  assert.equal(solidMenuText(solidPlanFor('2026-12-21')), '쌀죽');
  assert.equal(solidMenuText(solidPlanFor('2026-12-25')), '쌀죽 + 소고기, 애호박');
  assert.equal(solidMenuText(solidPlanFor('2027-01-12')), '애호박죽 50 + 오트밀 반티스푼 + 땅콩버터 1~2g + 소고기 10, 브로콜리 15, 청경채 15');
  assert.equal(solidPlanFor('2026-12-20'), null);
  assert.equal(solidPlanFor('2027-01-20'), null);
});

test('오트밀은 9일차부터 매일', () => {
  assert.ok(PLAN.every((x) => x.base.includes('오트밀') === x.n >= 9));
});

test('실제 큐브 칸에 맞는다: 1/2는 쌀죽 30, 1/3부터 애호박죽 50. 만들 큐브 수는 식단에서 센 것과 같다', () => {
  const count = {};
  assert.match(PLAN[12].base, /^쌀죽 30 \+ /);
  for (const x of PLAN.slice(13)) {
    assert.match(x.base, /^애호박죽 50 \+ /);
    assert.equal(x.toppings.filter((t) => / 15$/.test(t)).length, 2, x.day);
    const week = COOK.findLast((c) => c.day <= x.day);
    const cubes = ['애호박죽 50', ...x.toppings].map((t) => t.split(' ')[0]).filter((t) => !['노른자', '흰자', '계란'].includes(t));
    for (const c of cubes) { count[week.day] ??= {}; count[week.day][c] = (count[week.day][c] ?? 0) + 1; }
  }
  for (const c of COOK.slice(2)) assert.deepEqual(Object.fromEntries(c.cubes.map((t) => [t.split(' ')[0], Number(t.split(' ')[1])])), count[c.day], c.day);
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
  assert.deepEqual(solidPieces(solidPlanFor('2026-12-25')), [['쌀죽', ''], [' + ', ''], ['소고기', ''], [', ', ''], ['애호박', 'acc']]);
  const text = (x) => solidPieces(x).map(([t]) => t).join('');
  assert.equal(text(solidPlanFor('2027-01-02')), '쌀죽 30 + 오트밀 + 소고기 10, 청경채·브로콜리·감자 15');
  assert.equal(text(solidPlanFor('2027-01-04')), '애호박죽 50 + 오트밀 + 소고기 10, 브로콜리·감자 15, 노른자');
  // 거실 화면 칸에 들어가는 길이(한글 2, 그 밖 1). 더 길면 알밤 그림과 겹치고 보드에서는 잘린다
  for (const x of PLAN) assert.ok([...text(x)].reduce((n, ch) => n + (ch > '\u1100' ? 2 : 1), 0) <= 68, x.day);
  assert.deepEqual(acc('2026-12-21'), ['쌀죽']);
  assert.deepEqual(acc('2026-12-26'), []);
  assert.deepEqual(acc('2026-12-29'), ['오트밀']);
  assert.deepEqual(acc('2027-01-02'), []);
  assert.deepEqual(acc('2027-01-03'), ['단호박']);
  assert.deepEqual(acc('2027-01-04'), ['노른자']);
  assert.deepEqual(acc('2027-01-06'), ['밀가루']);
  assert.deepEqual(acc('2027-01-12'), ['땅콩버터']);
});

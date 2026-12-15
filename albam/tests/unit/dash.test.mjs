// PC 대시보드(m/dash.js): 하루 띠의 네 줄, 오늘 합계, 어제와 견준 한 줄
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLanes, dayStats, diffText } from '../../m/dash.js';

const from = new Date(2026, 11, 12, 0, 0);
const to = new Date(2026, 11, 13, 0, 0);
const now = new Date(2026, 11, 12, 20, 0);
const at = (h, m = 0) => new Date(2026, 11, 12, h, m).toISOString();
const events = [
  { kind: 'sleep', at: new Date(2026, 11, 11, 22, 0).toISOString(), ended_at: at(6, 30) },
  { kind: 'feed', at: at(7), ended_at: at(7, 15), ml: 180 },
  { kind: 'diaper', at: at(7, 30), type: 'pee' },
  { kind: 'temperature', at: at(8), value: 37.1 },
  { kind: 'diaper', at: at(9), type: 'both' },
  { kind: 'sleep', at: at(13), ended_at: at(14) },
  { kind: 'feed', at: at(15), ml: 200 },
  { kind: 'bath', at: at(16), ended_at: at(16, 20) },
  { kind: 'spitup', at: at(16, 30) },
  { kind: 'sleep', at: at(19), ended_at: null },
];

test('하루 띠: 잠·수유·기저귀·한 일 네 줄. 밤잠도 잠 줄에, 체온은 빼고, 끝낸 할 일은 한 일 줄에 분류 색으로', () => {
  const lanes = buildLanes({ from, to, now, events, done: [
    { at: at(10), title: '빨래', category: 'house' },
    { at: at(11), title: '분유 주문', category: null },
    { at: new Date(2026, 11, 11, 23, 0).toISOString(), title: '어제 일', category: 'house' },
  ] });
  assert.deepEqual(lanes.map((l) => [l.key, l.items.length]), [['sleep', 3], ['feed', 2], ['diaper', 2], ['did', 4]]);
  const sleep = lanes[0].items;
  assert.equal(sleep[0].start.getTime(), from.getTime());          // 전날 밤부터 이어진 잠은 그날 시작부터
  assert.equal(sleep[2].end.getTime(), now.getTime());             // 자는 중이면 지금까지
  assert.equal(lanes[1].items[1].end, null);                       // 끝이 없는 수유는 가는 줄
  assert.deepEqual(lanes[2].items.map((i) => i.tone), [undefined, 'poo']);
  assert.deepEqual(lanes[3].items.map((i) => i.tone), ['house', 'etc', 'baby', 'baby']);
  assert.match(lanes[3].items[0].text, /^10:00 빨래$/);
});

test('하루 띠: 기록이 없어도 줄은 넷', () => {
  assert.deepEqual(buildLanes({ from, to, now }).map((l) => l.items.length), [0, 0, 0, 0]);
});

test('오늘 합계: 수유·기저귀(대변)·낮잠·밤잠·게움. 잠은 그날 몫만, 자는 중이면 지금까지', () => {
  const s = dayStats(events, from, now);
  assert.deepEqual([s.feeds, s.ml, s.diapers, s.poo, s.naps, s.spits], [2, 380, 2, 1, 1, 1]);
  assert.equal(s.napMs, 60 * 60000);
  assert.equal(s.nightMs, (6.5 + 1) * 60 * 60000);                 // 0시~6시 반 + 19시~20시
});

test('오늘 합계: until 뒤의 기록은 세지 않는다(어제 이 시각까지와 견줄 때)', () => {
  const s = dayStats(events, from, new Date(2026, 11, 12, 13, 30));
  assert.deepEqual([s.feeds, s.ml, s.diapers, s.naps, s.napMs], [1, 180, 2, 1, 30 * 60000]);
});

test('어제와 견준 한 줄', () => {
  const t = { ml: 570, napMs: 100 * 60000, spits: 0 };
  assert.equal(diffText(t, { ml: 400, napMs: 125 * 60000 }), '수유 어제보다 +170ml · 낮잠 −25분 · 게움 없음');
  assert.equal(diffText({ ...t, spits: 2 }, { ml: 600, napMs: 100 * 60000 }), '수유 어제보다 −30ml · 게움 2번');
  assert.equal(diffText(t, { ml: 570, napMs: 10 * 60000 }), '수유 어제와 같음 · 낮잠 +1시간 30분 · 게움 없음');
  assert.equal(diffText(t, null), '게움 없음');
});

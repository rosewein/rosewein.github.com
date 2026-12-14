// 오늘 한눈에(m/glance.js): 세훈이 기록과 끝낸 할 일 → 분류별 줄
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGlance } from '../../m/glance.js';

const from = new Date(2026, 11, 12, 0, 0);
const to = new Date(2026, 11, 13, 0, 0);
const now = new Date(2026, 11, 12, 20, 0);
const at = (h, m = 0) => new Date(2026, 11, 12, h, m).toISOString();

test('육아 줄은 세훈이 기록, 할 일은 분류 줄(없으면 기타), 체온과 밤잠은 뺀다', () => {
  const g = buildGlance({
    from, to, now,
    events: [
      { kind: 'sleep', at: new Date(2026, 11, 11, 22, 0).toISOString(), ended_at: at(6, 30) },
      { kind: 'feed', at: at(7), ended_at: at(7, 15), ml: 180 },
      { kind: 'temperature', at: at(8), value: 37.1 },
      { kind: 'sleep', at: at(13), ended_at: at(14) },
      { kind: 'sleep', at: at(17), ended_at: null },
    ],
    done: [
      { at: at(9), title: '젖병 세척', category: 'baby' },
      { at: at(10), title: '빨래', category: 'house' },
      { at: at(11), title: '분유 주문', category: null },
      { at: new Date(2026, 11, 11, 23, 0).toISOString(), title: '어제 일', category: 'house' },
    ],
  });
  assert.deepEqual(g.rows.map((r) => [r.key, r.items.length]), [['baby', 4], ['house', 1], ['etc', 1]]);
  assert.equal(g.count, 6);
  // 전날 밤부터 이어진 밤잠은 한 일이 아니다: 첫 기록은 7시 수유
  assert.equal(g.rows[0].items[0].start.getTime(), new Date(at(7)).getTime());
  // 자는 중인 잠은 지금까지
  assert.equal(g.rows[0].items.at(-1).end.getTime(), now.getTime());
  assert.equal(g.first.getTime(), new Date(at(7)).getTime());
  assert.equal(g.last.getTime(), now.getTime());
  assert.match(g.rows[1].items[0].text, /빨래$/);
});

test('아무것도 없으면 0', () => {
  const g = buildGlance({ from, to, now });
  assert.equal(g.count, 0);
  assert.equal(g.first, null);
  assert.deepEqual(g.rows, []);
});

test('밤잠 가르기: 표시가 있으면 그대로, 없으면 18시~6시에 시작한 잠', async () => {
  const { isNightSleep } = await import('../../m/glance.js');
  assert.equal(isNightSleep({ kind: 'sleep', at: at(21) }), true);
  assert.equal(isNightSleep({ kind: 'sleep', at: at(3) }), true);
  assert.equal(isNightSleep({ kind: 'sleep', at: at(13) }), false);
  assert.equal(isNightSleep({ kind: 'sleep', at: at(19), detail: { when: 'day' } }), false);
  assert.equal(isNightSleep({ kind: 'sleep', at: at(13), detail: { when: 'night' } }), true);
  assert.equal(isNightSleep({ kind: 'feed', at: at(3) }), false);
});

// 할 일(src/todos.js): 다음 날짜, 글, 묶기, 칸 → 저장 내용. 다음 날짜 규칙은 supabase/028 의 care_todo_next 와 같아야 한다
// (같은 사례가 tests/sql/schema_test.sql 에 있다).
import test from 'node:test';
import assert from 'node:assert/strict';
import { nextDue, firstDue, dueAfterDone, repeatText, dueText, dateText, doneText, todayCountText, isDone, doneDay, groupTodos, buildTodo, splitNote, addDays, daysBetween, isStep, stepText, nextTitles, wouldLoop } from '../../src/todos.js';

test('날짜 더하기·빼기', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2027-03-01', -1), '2027-02-28');
  assert.equal(daysBetween('2026-12-12', '2026-12-15'), 3);
  assert.equal(dateText('2026-12-25'), '12월 25일 금');
});

test('되풀이: 다음에 돌아오는 날', () => {
  assert.equal(nextDue({ repeat: 'daily' }, '2026-12-12'), '2026-12-13');
  assert.equal(nextDue({ repeat: 'every', repeat_every: 3 }, '2026-12-12'), '2026-12-15');
  // 2026-12-12 는 토요일
  assert.equal(nextDue({ repeat: 'weekly', repeat_days: [2, 5] }, '2026-12-12'), '2026-12-15');
  assert.equal(nextDue({ repeat: 'weekly', repeat_days: [2, 5] }, '2026-12-15'), '2026-12-18');
  assert.equal(nextDue({ repeat: 'weekly', repeat_days: [6] }, '2026-12-12'), '2026-12-19');
  assert.equal(nextDue({ repeat: 'monthly', repeat_days: [25] }, '2026-12-12'), '2026-12-25');
  assert.equal(nextDue({ repeat: 'monthly', repeat_days: [25] }, '2026-12-25'), '2027-01-25');
  assert.equal(nextDue({ repeat: 'monthly', repeat_days: [31] }, '2027-01-31'), '2027-02-28');
  assert.equal(nextDue({ repeat: null }, '2026-12-12'), null);
});

test('되풀이: 처음 날짜와 끝낸 뒤 날짜', () => {
  assert.equal(firstDue({ repeat: 'daily' }, '2026-12-12'), '2026-12-12');
  assert.equal(firstDue({ repeat: 'weekly', repeat_days: [6] }, '2026-12-12'), '2026-12-12');   // 오늘이 그 요일이면 오늘
  assert.equal(firstDue({ repeat: 'weekly', repeat_days: [1] }, '2026-12-12'), '2026-12-14');
  assert.equal(firstDue({ repeat: 'monthly', repeat_days: [12] }, '2026-12-12'), '2026-12-12');
  // 밀린 매일은 밀린 만큼이 아니라 내일로, 며칠마다는 끝낸 날부터
  assert.equal(dueAfterDone({ repeat: 'daily', due_date: '2026-12-09' }, '2026-12-12'), '2026-12-13');
  assert.equal(dueAfterDone({ repeat: 'every', repeat_every: 3, due_date: '2026-12-07' }, '2026-12-12'), '2026-12-15');
  // 미리 끝낸 요일 일은 그 차례를 끝낸 것: 다음 차례로
  assert.equal(dueAfterDone({ repeat: 'weekly', repeat_days: [2, 5], due_date: '2026-12-15' }, '2026-12-12'), '2026-12-18');
});

test('글: 되풀이와 남은 날', () => {
  assert.equal(repeatText({ repeat: 'daily' }), '매일');
  assert.equal(repeatText({ repeat: 'weekly', repeat_days: [0, 5, 2] }), '매주 화·금·일');
  assert.equal(repeatText({ repeat: 'weekly', repeat_days: [0, 1, 2, 3, 4, 5, 6] }), '매일');
  assert.equal(repeatText({ repeat: 'every', repeat_every: 3 }), '3일마다');
  assert.equal(repeatText({ repeat: 'monthly', repeat_days: [25] }), '매달 25일');
  assert.equal(repeatText({ repeat: null }), '');
  assert.equal(dueText({ due_date: '2026-12-09' }, '2026-12-12'), '3일 지남');
  assert.equal(dueText({ due_date: '2026-12-12' }, '2026-12-12'), '오늘');
  assert.equal(dueText({ due_date: '2026-12-13' }, '2026-12-12'), '내일');
  assert.equal(dueText({ due_date: '2026-12-17' }, '2026-12-12'), 'D-5');
  assert.equal(dueText({ due_date: null }, '2026-12-12'), '');
});

test('묶기: 오늘·밀린 것 / 언제든 / 앞으로 / 끝낸 것', () => {
  const today = '2026-12-12';
  const list = [
    { id: 'a', title: '젖병 소독', repeat: 'daily', due_date: today },
    { id: 'b', title: '분유 주문', repeat: null, due_date: '2026-12-11' },
    { id: 'c', title: '카시트 알아보기', repeat: null, due_date: null },
    { id: 'd', title: '분리수거', repeat: 'weekly', repeat_days: [2, 5], due_date: '2026-12-15' },
    { id: 'e', title: '기저귀 사기', repeat: null, due_date: null, done_at: '2026-12-10T03:00:00Z' },
    { id: 'f', title: '가습기 청소', repeat: 'every', repeat_every: 3, due_date: '2026-12-15', done_at: '2026-12-12T01:00:00Z', done_today: true },
    { id: 'g', title: '관리비', repeat: 'monthly', repeat_days: [25], due_date: '2026-12-25', done_at: '2026-11-25T01:00:00Z', done_today: false },
  ];
  const g = groupTodos(list, today);
  assert.deepEqual(g.now.map((t) => t.id), ['b', 'a']);       // 많이 밀린 것이 위
  assert.deepEqual(g.anytime.map((t) => t.id), ['c']);
  assert.deepEqual(g.later.map((t) => t.id), ['d', 'g']);     // 지난달에 끝낸 되풀이는 끝낸 것이 아니라 앞으로
  assert.deepEqual(g.done.map((t) => t.id), ['f']);           // 오늘 끝낸 것만. 12/10에 끝낸 e는 빠짐
  const g2 = groupTodos([...list, { id: 'h', title: '택배 보내기', repeat: null, done_at: '2026-12-12T00:30:00Z' }, { id: 'i', title: '어제 늦게', repeat: null, done_at: '2026-12-11T14:59:00Z' }], today);
  assert.deepEqual(g2.done.map((t) => t.id), ['f', 'h']);     // 한국 시간 자정 기준(12/11 23:59 KST는 어제), 방금 끝낸 것이 위
  assert.equal(doneDay('2026-12-11T15:00:00Z'), '2026-12-12');
  assert.equal(doneDay(null), '');
  assert.equal(isDone(list[5], today), true);
  // 오늘 끝냈다가 날짜를 오늘로 당겨 놓으면 다시 할 일
  assert.equal(isDone({ ...list[5], due_date: today }, today), false);
  assert.deepEqual(groupTodos(null, today), { now: [], anytime: [], later: [], waiting: [], done: [] });
});

test('이어지는 할 일(043): 차례가 온 다음 단계는 오늘 맨 위, 기다리는 것은 따로, 오늘 끝낸 것은 끝낸 것', () => {
  const today = '2026-12-15';
  const wash = { id: 'w', title: '아기 빨래', repeat: 'daily', due_date: '2026-12-16', done_at: '2026-12-15T00:00:00Z', done_today: true };
  const dry = { id: 'd', title: '건조기/널기', after_id: 'w', after_title: '아기 빨래', ready_at: '2026-12-15T00:00:00Z' };
  const fold = { id: 'f', title: '개기', after_id: 'd', after_title: '건조기/널기', ready_at: null };
  const old = { id: 'o', title: '밀린 일', repeat: null, due_date: '2026-12-10' };
  const g = groupTodos([wash, dry, fold, old], today);
  assert.deepEqual(g.now.map((t) => t.id), ['d', 'o']);
  assert.deepEqual(g.waiting.map((t) => t.id), ['f']);
  assert.deepEqual(g.done.map((t) => t.id), ['w']);
  // 다음 단계를 오늘 끝내면 끝낸 것, 그 뒤로 새 차례가 오면 다시 오늘 할 일
  const doneDry = { ...dry, ready_at: null, done_at: '2026-12-15T01:00:00Z', done_today: true, today_count: 2 };
  assert.equal(isDone(doneDry, today), true);
  assert.equal(isDone({ ...doneDry, ready_at: '2026-12-15T02:00:00Z' }, today), false);
  // 어제 끝낸 다음 단계는 다시 기다리는 것
  assert.deepEqual(groupTodos([{ ...doneDry, done_today: false, done_at: '2026-12-14T01:00:00Z' }], today).waiting.map((t) => t.id), ['d']);
  assert.equal(isStep(dry), true);
  assert.equal(isStep(wash), false);
  assert.equal(stepText(dry), '아기 빨래 다음 차례');
  assert.equal(stepText(fold), '건조기/널기 끝나면');
  assert.equal(stepText(wash), '');
  assert.equal(todayCountText(doneDry, new Date('2026-12-15T01:30:00Z')), '오늘 2회 · 30분 전');
  assert.deepEqual(nextTitles([wash, dry, fold]).get('w'), ['건조기/널기']);
  assert.equal(nextTitles([wash]).get('w'), undefined);
  // 개기의 앞을 아기 빨래로 두는 건 괜찮고, 아기 빨래의 앞을 개기로 두면 고리
  assert.equal(wouldLoop([wash, dry, fold], 'f', 'w'), false);
  assert.equal(wouldLoop([wash, dry, fold], 'w', 'f'), true);
  assert.equal(wouldLoop([wash, dry, fold], null, 'f'), false);
  // 저장: 앞 할 일이 있으면 날짜·되풀이는 버린다. 빈 값은 '빼기', 안 보내면 그대로(키 없음)
  assert.deepEqual(buildTodo({ title: '개기', repeat: 'daily', due_date: today, after_id: 'd' }).p, { title: '개기', note: '', due_date: '', category: '', after_id: 'd' });
  assert.equal(buildTodo({ title: '개기', after_id: '' }).p.after_id, '');
  assert.equal('after_id' in buildTodo({ title: '개기' }).p, false);
  assert.equal(buildTodo({ id: 'f', title: '개기', after_id: 'f' }).error, '자기 자신을 앞 할 일로 둘 수 없어요');
});

test('할 일 칸 → 저장 내용', () => {
  assert.equal(buildTodo({ title: '  ' }).error, '무슨 일인지 써 주세요');
  assert.equal(buildTodo({ title: 'x'.repeat(61) }).error, '60자까지 쓸 수 있어요');
  assert.deepEqual(buildTodo({ title: ' 분유 주문 ', note: ' 압타밀 ', due_date: '' }).p, { title: '분유 주문', note: '압타밀', due_date: '', category: '' });
  assert.equal(buildTodo({ title: '분리수거', repeat: 'weekly', repeat_days: [] }).error, '요일을 골라 주세요');
  assert.deepEqual(buildTodo({ id: 'x', title: '분리수거', repeat: 'weekly', repeat_days: [5, 2], repeat_every: 3 }).p,
    { id: 'x', title: '분리수거', note: '', due_date: '', category: '', repeat: 'weekly', repeat_days: [2, 5] });
  assert.match(buildTodo({ title: '청소', repeat: 'every', repeat_every: '1' }).error, /2~365/);
  assert.match(buildTodo({ title: '청소', repeat: 'every', repeat_every: '2.5' }).error, /2~365/);
  assert.equal(buildTodo({ title: '청소', repeat: 'every', repeat_every: '3' }).p.repeat_every, 3);
  // 매달은 넣은 날짜의 일을 따른다. 날짜를 비우면 서버가 오늘의 일로
  assert.deepEqual(buildTodo({ title: '관리비', repeat: 'monthly', due_date: '2026-12-25' }).p.repeat_days, [25]);
  assert.equal('repeat_days' in buildTodo({ title: '관리비', repeat: 'monthly' }).p, false);
  // 한 번짜리로 바꾸면 되풀이 값은 보내지 않는다
  assert.equal('repeat' in buildTodo({ title: '청소', repeat: '', repeat_days: [1], repeat_every: 3 }).p, false);
});

test('끝낸 때 글(한국 시간)', () => {
  assert.equal(doneText('2026-12-12T10:02:00Z', '2026-12-12'), '오후 7:02 완료');
  assert.equal(doneText('2026-12-12T15:05:00Z', '2026-12-13'), '오전 12:05 완료');
  assert.equal(doneText('2026-12-12T03:30:00+09:00', '2026-12-12'), '오전 3:30 완료');
  assert.equal(doneText('2026-12-11T03:00:00Z', '2026-12-12'), '어제 오후 12:00 완료');
  assert.equal(doneText('2026-12-09T23:10:00Z', '2026-12-12'), '12/10 오전 8:10 완료');
  assert.equal(doneText(null, '2026-12-12'), '');
  assert.equal(doneText('nope', '2026-12-12'), '');
});

test('되풀이 할 일의 오늘 횟수·지난 시간', () => {
  const now = new Date('2026-12-12T11:00:00Z');
  assert.equal(todayCountText({ repeat: 'daily', today_count: 2, done_at: '2026-12-12T08:18:00Z' }, now), '오늘 2회 · 2시간 42분 전');
  assert.equal(todayCountText({ repeat: 'daily', today_count: 1, done_at: '2026-12-12T09:00:00Z' }, now), '오늘 1회 · 2시간 전');
  assert.equal(todayCountText({ repeat: 'daily', today_count: 1, done_at: '2026-12-12T10:59:40Z' }, now), '오늘 1회 · 방금');
  assert.equal(todayCountText({ repeat: 'daily', today_count: 0, done_at: '2026-12-11T09:00:00Z' }, now), '');
  assert.equal(todayCountText({ repeat: null, today_count: 1, done_at: '2026-12-12T09:00:00Z' }, now), '');
});

test('할 일 칸 → 분류', () => {
  assert.equal(buildTodo({ title: '젖병 세척', category: 'baby' }).p.category, 'baby');
  assert.equal(buildTodo({ title: '젖병 세척' }).p.category, '');
  assert.ok(buildTodo({ title: '젖병 세척', category: 'zzz' }).error);
});

test('메모 속 주소는 떼어 내 버튼으로', () => {
  assert.deepEqual(splitNote('압타밀 2통'), { text: '압타밀 2통', links: [] });
  assert.deepEqual(splitNote(null), { text: '', links: [] });
  assert.deepEqual(splitNote('플레인20+레몬20(40병) https://smartstore.naver.com/main/products/11792941961 / 평소 17,010원'),
    { text: '플레인20+레몬20(40병) / 평소 17,010원', links: [{ url: 'https://smartstore.naver.com/main/products/11792941961', label: '네이버' }] });
  assert.deepEqual(splitNote('https://www.coupang.com/np/search?q=a').links, [{ url: 'https://www.coupang.com/np/search?q=a', label: '쿠팡' }]);
  assert.equal(splitNote('https://www.coupang.com/np/search?q=a').text, '');
  assert.equal(splitNote('48캔 https://example.org/x').links[0].label, 'example.org');
  assert.equal(splitNote('https://notnaver.com/x').links[0].label, 'notnaver.com');
});

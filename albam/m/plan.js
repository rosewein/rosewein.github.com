// 할 일·일정 쪽: 할 일(한 번짜리 + 되풀이)과 가족 일정을 넣고, 고치고, 끝낸다.
//
//   할 일                                            [+ 할 일 넣기]
//     오늘 · 밀린 것    ○ 분유 주문 · 압타밀 2통            1일 지남
//                       ○ 젖병 소독 · 매일                  오늘
//     언제든            ○ 카시트 알아보기
//     앞으로            ○ 분리수거 · 매주 화·금             D-3
//     끝낸 것           ✓ 젖병 소독 · 육아 · 매일 · 오늘 2회 · 3시간 전   오후 7:02 완료  ← 끝낸 때(한국 시간). ✓ 를 누르면 되돌린다
//   맨 위 구분 버튼 [전체][할 일][일정][이유식][재고]: 고른 묶음만 보인다(기기에 기억). 넓은 창 대시보드에서는 다 보인다
//   이유식 칸: 식단표(src/solid-plan.js)의 오늘 메뉴·새 재료·큐브 만드는 날·다음 사흘. 식단표가 끝나면 칸도 버튼도 숨는다
//   맨 위 '오늘 한눈에'는 m/glance.js. 할 일 창의 분류(육아·집안일·업무·개인·식사)는 다시 누르면 빠진다
//   일정                                             [+ 일정 넣기]
//     12월 22일 화 예방접종 · 헥사심 3차 …   D-38 ›
//     지난 2주 안의 일정도 남아 있다("3일 지남"): 접종한 날 [맞았어요]를 잊어도 나중에 옮길 수 있게
//     12월 31일 목~1월 2일 토 할머니 댁      D-19     ← 아이폰 캘린더에서 가져온 일정. 아래에 캘린더 이름, 여기서는 못 고친다
//     1월 20일 수 10:00 독감 2차 접종        D-39 ›   ← 캘린더의 접종 일정은 누르면 맞을 백신을 넣는 창(날짜·시간·"독감 2차"가 채워져 있다)
//     알밤보드 일정과 캘린더 일정이 같은 날 같은 일(접종끼리·검진끼리)이면 서버가 한 줄로 합쳐 준다(supabase/030)
//   아이폰 캘린더                                    [+ 캘린더 연결]
//     가족 · 일정 12개 · 10분 전에 가져옴  ›          ← 공개 캘린더 주소를 넣어 두면 서버가 읽어 온다(supabase/029, docs/CALENDAR.md)
//
// ○ 를 누르면 끝냄(되풀이는 다음 날짜로 넘어감), 글을 누르면 고치기 창.
// 여기서 바꾼 것은 Supabase 에 들어가서 다른 폰에도 같이 보인다. 연결돼 있을 때만 된다(쌓아 두지 않는다).

import { SOURCE } from '../src/domain.js';
import { describeAppointment } from '../src/ui/upcoming.js';
import { buildTodo, repeatText, dueText, dateText, doneText, isDone, todayCountText, categoryLabel, splitNote, isStep, stepText, nextTitles, wouldLoop } from '../src/todos.js';
import { setupGlance } from './glance.js';
import { dayKey } from './records.js';
import { solidPlanView, solidMenuText, solidDayLabel } from '../src/solid-plan.js';
import { toLocalInput } from './entry.js';

const $ = (s) => document.querySelector(s);
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };

/**
 * 일정 줄의 윗줄: 날짜·요일 바로 뒤에 남은 날(D-9·내일·오늘·3일 지남), 그 뒤에 시간. 여러 날 일정은 기간 뒤에 남은 날
 * @param {string} date  describeAppointment 의 date("12월 21일 월 10:30", "12월 31일 목~1월 2일 토")
 * @param {string} left  describeAppointment 의 left
 */
export function whenLine(date, left) {
  const m = date.includes('~') ? null : /^(\d+월 \d+일 \S+)(.*)$/.exec(date);
  const n = el('span', 'when');
  n.append(`${m ? m[1] : date} `, el('span', 'dday', left), m ? m[2] : '');
  return n;
}
const DELETE_CONFIRM_MS = 3000;
const DEFAULT_EVERY = 3;
const SYNC_EVERY_MS = 600000;
const GROUPS = [['now', '오늘 · 밀린 것'], ['anytime', '언제든'], ['later', '앞으로'], ['waiting', '앞 할 일을 기다리는 것'], ['done', '끝낸 것']];
/** 날짜 칸의 이름: 한 번짜리는 기한, 되풀이는 다음에 할 날 */
/** 끝낸 때를 못 바꾼 까닭(supabase/039 care_set_todo_done_at 의 상태) */
const DONE_AT_ERROR = { future_time: '끝낸 때는 지금보다 뒤일 수 없어요', too_old: '30일보다 옛날로는 못 바꿔요', other_day: '되풀이 할 일은 같은 날 안에서만 바꿀 수 있어요',
  not_done: '끝낸 기록이 없어요', not_found: '그 할 일을 못 찾았어요' };
const DATE_LABEL = { '': '기한(없어도 됨)', daily: '시작하는 날(비우면 오늘)', weekly: '시작하는 날(비우면 처음 오는 요일)', every: '다음에 할 날(비우면 오늘)', monthly: '다음에 할 날(이 날짜로 매달)' };

/** "헥사심 3차, 독감 1차" → ['헥사심 3차', '독감 1차'](쉼표나 줄바꿈으로 나눔, 순수 함수) */
export const parseItems = (text) => String(text || '').split(/[,\n]/).map((s) => s.trim()).filter(Boolean);

/**
 * 일정 칸 → care_set_appointment 입력, 또는 못 넣는 이유(순수 함수)
 * @returns {{p?: object, error?: string}}
 */
export function buildAppointment({ id = null, on_date, at_time, title, place, items, note }) {
  if (!on_date) return { error: '날짜를 넣어 주세요' };
  if (!String(title || '').trim()) return { error: '무슨 일정인지 써 주세요' };
  const p = { on_date, at_time: at_time || '', title: title.trim(), place: (place || '').trim(), items: parseItems(items), note: (note || '').trim(),
    kind: /접종/.test(title) ? 'vaccine' : 'appointment' };
  if (id) p.id = id;
  return { p };
}

/**
 * 끝낸 때 칸(날짜 + 시각) 읽기(순수 함수). 새 할 일은 둘 다 비우면 안 끝낸 일, 시각만 넣으면 오늘.
 * 고칠 때는 그대로면 null(안 바꿈). 치다 만 칸(bad)은 빈 것으로 넘기지 않고 알린다
 * @param {{date: string, time: string, bad?: boolean, today: string, was?: string}} a  was: 고치기 전 값 'YYYY-MM-DDTHH:MM'(새 할 일이면 '')
 * @returns {{at: Date|null, error?: string}}
 */
export function readDoneAt({ date, time, bad = false, today, was = '' }) {
  if (bad) return { at: null, error: '끝낸 때를 끝까지 넣어 주세요(오전/오후·시·분)' };
  if (!was && !date && !time) return { at: null };
  if (!time) return { at: null, error: '끝낸 시각도 넣어 주세요' };
  const value = `${date || today}T${time}`;
  if (was && value === was) return { at: null };
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? { at: null, error: '끝낸 때를 다시 넣어 주세요' } : { at };
}

/** 캘린더 일정 제목에서 맞을 백신을: "독감 2차 접종" → ['독감 2차'], "세훈이 6개월 접종" → [](순수 함수) */
export const itemsFromTitle = (title) => [...String(title || '').matchAll(/([가-힣A-Za-z][가-힣A-Za-z0-9]*)\s*(\d+)\s*차/g)].map((m) => `${m[1]} ${m[2]}차`);

/**
 * 캘린더의 접종 일정 → 일정 넣기 창에 채울 값(순수 함수). 저장하면 알밤보드 일정이 되고 캘린더 일정과 한 줄로 합쳐진다
 * @param {{on_date: string, at_time?: string|null, title: string, place?: string|null}} a
 */
export const draftFromCalendar = (a) => ({ on_date: a.on_date, at_time: a.at_time || '', title: '예방접종', place: a.place || '', items: itemsFromTitle(a.title), note: '' });

/**
 * 맞은 접종을 기록으로(순수 함수): 항목 하나에 예방접종 기록 한 줄. 항목이 없으면 일정 이름으로 한 줄.
 * 시각은 일정의 시각, 없으면 오늘이면 지금·지난 날이면 오전 9시.
 * @param {{on_date: string, at_time?: string|null, title: string, place?: string|null, items?: string[]}} a
 * @param {Date} now
 */
export function vaccineEvents(a, now) {
  const [y, m, d] = a.on_date.split('-').map(Number);
  const [hh, mm] = a.at_time ? a.at_time.split(':').map(Number) : (a.on_date === dayKey(now) ? [now.getHours(), now.getMinutes()] : [9, 0]);
  const at = new Date(y, m - 1, d, hh, mm);
  const when = at > now ? now : at;
  const items = a.items?.length ? a.items : [a.title];
  return items.map((text) => {
    const dose = /(\d+)\s*차/.exec(text);
    const detail = { vaccine: text.replace(/\s*\d+\s*차\s*$/, ''), memo: text };
    if (dose) detail.dose = Number(dose[1]);
    if (a.place) detail.hospital = a.place;
    return { kind: 'vaccine', occurred_at: when, detail, source: SOURCE.PHONE };
  });
}

/**
 * 캘린더 칸 → care_set_calendar 입력, 또는 못 넣는 이유(순수 함수). 고칠 때는 주소를 비우면 그대로 둔다
 * @returns {{p?: object, error?: string}}
 */
export function buildCalendar({ id = null, name, url }) {
  const title = String(name || '').trim();
  const address = String(url || '').trim();
  if (!title) return { error: '캘린더 이름을 써 주세요' };
  if (title.length > 30) return { error: '이름은 30자까지 쓸 수 있어요' };
  if (!address && !id) return { error: '공개 캘린더 주소를 붙여 넣어 주세요' };
  if (address && !/^(webcal|https):\/\/\S+$/i.test(address)) return { error: 'webcal:// 이나 https:// 로 시작하는 주소여야 해요' };
  const p = { name: title };
  if (address) p.url = address;
  if (id) p.id = id;
  return { p };
}

/** 가져온 때: "방금 가져옴" / "10분 전에 가져옴" / "3시간 전에 가져옴" / "2일 전에 가져옴"(순수 함수) */
export function syncedText(at, now) {
  if (!at) return '아직 안 가져옴';
  const min = Math.max(0, Math.round((now - new Date(at)) / 60000));
  return min < 1 ? '방금 가져옴' : min < 60 ? `${min}분 전에 가져옴` : min < 1440 ? `${Math.floor(min / 60)}시간 전에 가져옴` : `${Math.floor(min / 1440)}일 전에 가져옴`;
}

/** 할 일 한 줄의 작은 글: "집안일 · 매주 화·금 · 오늘 1회 · 2시간 전 · 압타밀 2통"(now 가 있으면 오늘 횟수도, 순수 함수). 메모 속 주소는 빼고 버튼으로 보인다(splitNote) */
export const todoSub = (t, now, next = []) => [categoryLabel(t.category), repeatText(t), stepText(t), now ? todayCountText(t, now) : '',
  next.length ? `끝내면 → ${next.join(', ')}` : '', splitNote(t.note).text].filter(Boolean).join(' · ');

/** 끝냈을 때 알림에 붙는 다음 차례: " · 다음 차례: 건조기/널기"(순수 함수) */
export const nextNotice = (r) => (r?.next?.length ? ` · 다음 차례: ${r.next.join(', ')}` : '');

/**
 * 할 일 한 줄(입력 쪽의 '오늘 할 일'도 같은 줄을 쓴다)
 * @param {import('../src/todos.js').Todo} t
 * @param {string} today
 * @param {{onCheck: (t: object) => void, onOpen?: (t: object) => void, onAgain?: (t: object) => void}} on
 *   onAgain 이 있으면 오늘 끝낸 되풀이 할 일·다음 단계에 '한 번 더' 버튼(젖병 소독처럼 하루 여러 번 하는 일, supabase/037·043)
 *   next 는 이 할 일을 끝내면 차례가 오는 다음 단계들의 제목(supabase/043)
 */
export function todoRow(t, today, { onCheck, onOpen, onAgain, now, next = [] }) {
  const done = isDone(t, today);
  const left = done ? doneText(t.done_at, today) : dueText(t, today);
  const row = el('div', `todo${done ? ' done' : ''}${!done && t.due_date && t.due_date < today ? ' over' : ''}`);
  const check = el('button', 'check', done ? '✓' : '');
  check.setAttribute('aria-label', `${t.title} ${done ? '되돌리기' : '끝냄'}`);
  check.setAttribute('aria-pressed', String(done));
  check.addEventListener('click', () => onCheck(t));
  const body = el(onOpen ? 'button' : 'div', 'body');
  body.append(el('span', 'name', t.title));
  const sub = todoSub(t, now, next);
  if (sub) body.append(el('span', 'hint', sub));
  if (onOpen) { body.setAttribute('aria-label', `${t.title} 고치기`); body.addEventListener('click', () => onOpen(t)); }
  row.append(check, body);
  // 메모에 넣은 주소는 버튼으로: [네이버](새 창). 줄(.body)이 버튼이라 그 안이 아니라 옆에 둔다
  for (const { url, label } of splitNote(t.note).links) {
    const link = el('a', 'link', label);
    link.href = url; link.target = '_blank'; link.rel = 'noopener noreferrer';
    link.setAttribute('aria-label', `${t.title} ${label}에서 보기`);
    row.append(link);
  }
  if (done && (t.repeat || isStep(t)) && onAgain) {
    const again = el('button', 'again', '+1');
    again.setAttribute('aria-label', `${t.title} 한 번 더`);
    again.title = '한 번 더';
    again.addEventListener('click', () => onAgain(t));
    row.append(again);
  }
  // 차례가 온 다음 단계는 '차례'
  if (!done && isStep(t) && t.ready_at) row.append(el('span', 'left', '차례'));
  // 앞으로 올 것은 남은 날과 날짜를 같이: "D-3 · 12월 15일 화"
  if (left) row.append(el('span', 'left', t.due_date > today && onOpen ? `${left} · ${dateText(t.due_date)}` : left));
  return row;
}

/**
 * @param {{api: object, now: () => Date, refresh: () => Promise<void>, notify: (text: string, tone?: string) => void,
 *          notifyUndo: (text: string, revert: () => Promise<any>) => void, todos: ReturnType<import('../src/todos.js').createTodoStore>,
 *          upcoming: {load: Function}, onChange: () => void}} ctx
 */
export function setupPlan(ctx) {
  const fail = (what) => ctx.notify(`${what} 못 했어요. 연결을 확인해 주세요`, 'warn');

  // ── 할 일 ──
  const todoDialog = $('#todo');
  let editingTodo = null;
  let todoDeleteUntil = 0;
  let repeat = '';
  let days = [];
  let category = '';
  let afterId = '';
  let doneAtWas = '';
  const glance = setupGlance(ctx);

  function renderTodos() {
    const today = ctx.todos.today();
    const groups = ctx.todos.groups();
    const next = nextTitles(ctx.todos.list());
    const nodes = [];
    for (const [key, label] of GROUPS) {
      if (!groups[key].length) continue;
      nodes.push(el('div', 'todoGroup', key === 'now' || key === 'done' ? `${label} ${groups[key].length}` : label));
      nodes.push(...groups[key].map((t) => todoRow(t, today, { onCheck: toggleTodo, onOpen: openTodo, onAgain: againTodo, now: ctx.now(), next: next.get(t.id) })));
    }
    $('#todoList').replaceChildren(...nodes);
    $('#todoEmpty').hidden = nodes.length > 0;
    $('#todoEmpty').textContent = ctx.todos.loaded() || nodes.length ? '넣어 둔 할 일이 없어요' : '할 일을 받는 중이에요';
  }
  async function loadTodos() {
    const ok = await ctx.todos.load();
    renderTodos();
    glance.load();
    if (!ok && !ctx.todos.list().length) $('#todoEmpty').textContent = '할 일을 못 받았어요. 연결을 확인해 주세요';
    ctx.onChange();
  }

  /** ○ → 끝냄(바로 [취소]를 띄운다), ✓ → 되돌리기 */
  async function toggleTodo(t) {
    const done = isDone(t, ctx.todos.today());
    let r;
    try { r = await ctx.api.doneTodo(t.id, !done); } catch (e) { fail(done ? '되돌리지' : '끝냄 표시를'); return; }
    await loadTodos();
    if (done) { ctx.notify(r.status === 'undone' ? `되돌렸어요 · ${t.title}` : '되돌릴 것이 없어요', r.status === 'undone' ? '' : 'warn'); return; }
    if (r.status === 'not_found') { ctx.notify('그 할 일을 못 찾았어요', 'warn'); return; }
    if (r.status === 'already') { ctx.notify(`이미 끝냈어요 · ${t.title}`); return; }
    const next = t.repeat && r.due_date ? ` · 다음 ${dateText(r.due_date)}` : '';
    ctx.notifyUndo(`끝냈어요 · ${t.title}${next}${nextNotice(r)}`, async () => { await ctx.api.doneTodo(t.id, false); await loadTodos(); });
  }

  /** 오늘 이미 끝낸 되풀이 할 일을 한 번 더(횟수만 올라가고 다음 날짜는 그대로). [취소]는 마지막 한 번을 되돌린다 */
  async function againTodo(t) {
    let r;
    try { r = await ctx.api.againTodo(t.id); } catch (e) { fail('한 번 더 끝냄 표시를'); return; }
    await loadTodos();
    if (r.status !== 'done') { ctx.notify(r.status === 'not_found' ? '그 할 일을 못 찾았어요' : '오늘 끝낸 되풀이 할 일만 한 번 더 할 수 있어요', 'warn'); return; }
    ctx.notifyUndo(`한 번 더 끝냈어요 · ${t.title} · 오늘 ${r.count}회${nextNotice(r)}`, async () => { await ctx.api.doneTodo(t.id, false); await loadTodos(); });
  }

  function renderTodoForm() {
    for (const b of document.querySelectorAll('#todoRepeat [data-repeat]')) b.classList.toggle('on', b.dataset.repeat === repeat);
    for (const b of document.querySelectorAll('#todoCategory [data-category]')) {
      b.classList.toggle('on', b.dataset.category === category);
      b.setAttribute('aria-pressed', String(b.dataset.category === category));
    }
    $('#todoDays').hidden = repeat !== 'weekly';
    for (const b of document.querySelectorAll('#todoDays [data-day]')) {
      const on = days.includes(Number(b.dataset.day));
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    }
    // 앞 할 일을 고르면 날짜·되풀이 없이 그 일을 따른다(supabase/043)
    afterId = $('#todoAfter').value;
    $('#todoRepeatField').hidden = !!afterId;
    $('#todoDateField').hidden = !!afterId;
    $('#todoDays').hidden = repeat !== 'weekly' || !!afterId;
    $('#todoEveryField').hidden = repeat !== 'every' || !!afterId;
    $('#todoDateLabel').textContent = DATE_LABEL[repeat];
    const armed = Date.now() < todoDeleteUntil;
    $('#todoDelete').hidden = !editingTodo;
    $('#todoDelete').textContent = armed ? '한 번 더 누르면 지워요' : '지우기';
    $('#todoDelete').classList.toggle('warnBtn', armed);
  }
  function openTodo(t) {
    editingTodo = t;
    todoDeleteUntil = 0;
    repeat = t?.repeat ?? '';
    days = t?.repeat === 'weekly' ? [...(t.repeat_days || [])] : [];
    category = t?.category ?? '';
    $('#todoTitle').textContent = t ? '할 일 고치기' : '할 일 넣기';
    $('#todoName').value = t?.title ?? '';
    $('#todoDate').value = t?.due_date ?? '';
    $('#todoEvery').value = t?.repeat_every ?? DEFAULT_EVERY;
    $('#todoNote').value = t?.note ?? '';
    // 앞 할 일 후보: 지금 있는 할 일 가운데 자기 자신과 고리가 되는 것을 뺀 것
    const options = ctx.todos.list().filter((x) => x.id !== t?.id && !wouldLoop(ctx.todos.list(), t?.id, x.id))
      .sort((a, b) => a.title.localeCompare(b.title, 'ko'));
    const none = el('option', '', '없음(따로 하는 일)');
    none.value = '';
    $('#todoAfter').replaceChildren(none, ...options.map((x) => { const o = el('option', '', x.title); o.value = x.id; return o; }));
    $('#todoAfter').value = t?.after_id && options.some((x) => x.id === t.after_id) ? t.after_id : '';
    $('#todoMsg').textContent = '';
    // 끝낸 할 일이면 끝낸 때도 고칠 수 있다(되풀이는 같은 날 안에서)
    const done = !!t && isDone(t, ctx.todos.today()) && !!t.done_at;
    doneAtWas = done ? toLocalInput(new Date(t.done_at)) : '';
    // 새로 넣을 때도 칸이 있다: 이미 한 일을 적어 두는 것이면 끝낸 때를 넣는다(비우면 할 일로 남는다)
    $('#todoDoneField').hidden = !done && !!t;
    $('#todoDoneLabel').textContent = !t ? '이미 끝냈으면 끝낸 때(비우면 할 일로 남아요)' : t.repeat ? '끝낸 때(같은 날 안에서)' : '끝낸 때';
    $('#todoDoneDate').value = doneAtWas.slice(0, 10);
    $('#todoDoneTime').value = doneAtWas.slice(11);
    $('#todoDoneDate').max = dayKey(ctx.now());
    renderTodoForm();
    todoDialog.showModal();
  }

  $('#todoAdd').addEventListener('click', () => openTodo(null));
  $('#todoAfter').addEventListener('change', () => { $('#todoMsg').textContent = ''; renderTodoForm(); });
  $('#todoClose').addEventListener('click', () => todoDialog.close());
  for (const b of document.querySelectorAll('#todoRepeat [data-repeat]')) {
    b.addEventListener('click', () => { repeat = b.dataset.repeat; $('#todoMsg').textContent = ''; renderTodoForm(); });
  }
  for (const b of document.querySelectorAll('#todoCategory [data-category]')) {
    b.addEventListener('click', () => { category = category === b.dataset.category ? '' : b.dataset.category; renderTodoForm(); });
  }
  for (const b of document.querySelectorAll('#todoDays [data-day]')) {
    b.addEventListener('click', () => {
      const d = Number(b.dataset.day);
      days = days.includes(d) ? days.filter((x) => x !== d) : [...days, d];
      renderTodoForm();
    });
  }
  $('#todoForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const { p, error } = buildTodo({ id: editingTodo?.id, title: $('#todoName').value, note: $('#todoNote').value, repeat,
      due_date: $('#todoDate').value, repeat_days: days, repeat_every: $('#todoEvery').value, category, after_id: afterId });
    if (error) { $('#todoMsg').textContent = error; return; }
    // 끝낸 때를 바꿨으면 그것도. 못 읽는 값이면 저장 전에 알린다
    if (!afterId && $('#todoDate').validity.badInput) { $('#todoMsg').textContent = '날짜를 끝까지 넣어 주세요(연·월·일). 없으면 비워 두세요'; return; }
    const read = $('#todoDoneField').hidden ? { at: null } : readDoneAt({ date: $('#todoDoneDate').value, time: $('#todoDoneTime').value,
      bad: $('#todoDoneDate').validity.badInput || $('#todoDoneTime').validity.badInput, today: dayKey(ctx.now()), was: editingTodo ? doneAtWas : '' });
    if (read.error) { $('#todoMsg').textContent = read.error; return; }
    const doneAt = read.at;
    if (doneAt && doneAt > ctx.now()) { $('#todoMsg').textContent = DONE_AT_ERROR.future_time; return; }
    // 새 되풀이 할 일을 끝낸 것으로 넣을 때는 오늘 끝낸 것만(지난날이면 다음 할 날짜가 어긋난다)
    if (doneAt && !editingTodo && p.repeat && dayKey(doneAt) !== dayKey(ctx.now())) { $('#todoMsg').textContent = '되풀이 할 일은 오늘 끝낸 것만 넣을 수 있어요'; return; }
    let saved;
    try { saved = await ctx.api.setTodo(p); } catch (err) { $('#todoMsg').textContent = '저장 못 했어요. 연결을 확인해 주세요'; return; }
    if (doneAt && !editingTodo) {
      // 넣자마자 끝냄으로, 끝낸 때는 넣은 시각으로. 여기서 막히면 할 일은 이미 들어갔으니 창을 닫고 알린다(다시 저장하면 두 번 들어간다)
      let r = null;
      try { await ctx.api.doneTodo(saved.id, true); r = await ctx.api.setTodoDoneAt(saved.id, doneAt.toISOString()); } catch (err) { /* 아래에서 알린다 */ }
      todoDialog.close();
      if (r?.status === 'saved') ctx.notify('끝낸 일로 넣었어요');
      else ctx.notify(`할 일은 넣었는데 끝낸 때를 못 넣었어요${r ? ` · ${DONE_AT_ERROR[r.status] || ''}` : ''}`, 'warn');
      await loadTodos();
      return;
    }
    if (doneAt) {
      let r;
      try { r = await ctx.api.setTodoDoneAt(editingTodo.id, doneAt.toISOString()); } catch (err) { $('#todoMsg').textContent = '끝낸 때를 못 바꿨어요. 연결을 확인해 주세요'; return; }
      if (r.status !== 'saved') { $('#todoMsg').textContent = DONE_AT_ERROR[r.status] || '끝낸 때를 못 바꿨어요'; await loadTodos(); return; }
    }
    todoDialog.close();
    ctx.notify(editingTodo ? '할 일을 고쳤어요' : '할 일을 넣었어요');
    await loadTodos();
  });
  $('#todoDelete').addEventListener('click', async () => {
    if (!editingTodo) return;
    if (Date.now() >= todoDeleteUntil) {
      todoDeleteUntil = Date.now() + DELETE_CONFIRM_MS;
      renderTodoForm();
      setTimeout(renderTodoForm, DELETE_CONFIRM_MS + 50);
      return;
    }
    try { await ctx.api.cancelTodo(editingTodo.id); } catch (err) { $('#todoMsg').textContent = '지우지 못했어요. 연결을 확인해 주세요'; return; }
    todoDialog.close();
    ctx.notify('할 일을 지웠어요');
    await loadTodos();
  });

  // ── 일정 ──
  const dialog = $('#appt');
  let list = [];
  let editing = null;
  let deleteArmedUntil = 0;

  function renderAppointments() {
    const now = ctx.now();
    $('#apptList').replaceChildren(...list.map((a) => {
      const d = describeAppointment(a, now, { past: true });
      const text = `${a.title}${a.items?.length ? ` · ${a.items.join(', ')}` : ''}${a.place ? ` · ${a.place}` : ''}`;
      // 윗줄에 날짜·남은 날·시간, 아랫줄에 일정 이름
      const bodyOf = () => { const s = el('span', 'body'); s.append(whenLine(d.date, d.left), ' ', text); return s; };
      if (a.source === 'calendar') {
        // 아이폰 캘린더에서 온 일정: 보기만 한다. 접종 일정만 눌러서 맞을 백신을 넣을 수 있다
        const vaccine = a.kind === 'vaccine' && !a.end_date;
        const row = el(vaccine ? 'button' : 'div', 'rec cal');
        const body = bodyOf();
        body.append(el('span', 'hint', `${a.calendar || '아이폰'} 캘린더${vaccine ? ' · 누르면 맞을 백신을 넣어요' : ''}`));
        row.append(body, el('span', 'go', vaccine ? '›' : ''));
        if (vaccine) row.addEventListener('click', () => openAppointment(null, draftFromCalendar(a)));
        return row;
      }
      const b = el('button', 'rec');
      b.append(bodyOf(), el('span', 'go', '›'));
      b.addEventListener('click', () => openAppointment(a));
      return b;
    }));
    $('#apptEmpty').hidden = list.length > 0;
  }
  async function loadAppointments() {
    try { list = await ctx.api.getAppointments(); $('#apptEmpty').textContent = '넣어 둔 일정이 없어요'; renderAppointments(); } catch (e) {
      $('#apptEmpty').hidden = list.length > 0;
      if (!list.length) $('#apptEmpty').textContent = '일정을 못 받았어요. 연결을 확인해 주세요';
    }
  }
  function renderApptButtons() {
    const armed = Date.now() < deleteArmedUntil;
    $('#apptDelete').hidden = !editing;
    $('#apptDelete').textContent = armed ? '한 번 더 누르면 지워요' : '지우기';
    $('#apptDelete').classList.toggle('warnBtn', armed);
    // 오늘이거나 지난 접종 일정: 맞은 것을 기록으로 옮길 수 있다
    $('#apptDone').hidden = !(editing && editing.kind === 'vaccine' && editing.on_date <= dayKey(ctx.now()));
  }
  /** @param {object|null} a  고칠 일정(없으면 새로)  @param {object} [draft]  새 일정에 미리 채울 값(캘린더의 접종 일정) */
  function openAppointment(a, draft = null) {
    editing = a;
    deleteArmedUntil = 0;
    const v = a ?? draft;
    $('#apptTitle').textContent = a ? '일정 고치기' : draft ? '맞을 백신 넣기' : '일정 넣기';
    $('#apptDate').value = v?.on_date ?? '';
    $('#apptDate').min = a ? '' : dayKey(ctx.now());   // 새 일정은 오늘부터
    $('#apptTime').value = v?.at_time ?? '';
    $('#apptName').value = v?.title ?? '';
    $('#apptPlace').value = v?.place ?? '';
    $('#apptItems').value = (v?.items ?? []).join(', ');
    $('#apptNote').value = v?.note ?? '';
    $('#apptMsg').textContent = draft && !draft.items.length ? '맞을 백신을 써 주세요(예: 독감 2차)' : '';
    renderApptButtons();
    dialog.showModal();
  }
  const afterChange = async () => { await loadAppointments(); ctx.upcoming.load().then(() => ctx.refresh()); };

  $('#apptAdd').addEventListener('click', () => openAppointment(null));
  $('#apptClose').addEventListener('click', () => dialog.close());
  $('#apptForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    // 치다 만 시각은 빈 것으로 저장하지 않는다(PC 에서 자판으로 넣을 때)
    if ($('#apptTime').validity.badInput) { $('#apptMsg').textContent = '시각을 끝까지 넣어 주세요(오전/오후·시·분). 모르면 비워 두세요'; return; }
    const { p, error } = buildAppointment({ id: editing?.id, on_date: $('#apptDate').value, at_time: $('#apptTime').value, title: $('#apptName').value,
      place: $('#apptPlace').value, items: $('#apptItems').value, note: $('#apptNote').value });
    if (error) { $('#apptMsg').textContent = error; return; }
    try { await ctx.api.setAppointment(p); } catch (err) { $('#apptMsg').textContent = '저장 못 했어요. 연결을 확인해 주세요'; return; }
    dialog.close();
    ctx.notify(editing ? '일정을 고쳤어요' : '일정을 넣었어요');
    await afterChange();
  });
  $('#apptDelete').addEventListener('click', async () => {
    if (!editing) return;
    if (Date.now() >= deleteArmedUntil) {
      deleteArmedUntil = Date.now() + DELETE_CONFIRM_MS;
      renderApptButtons();
      setTimeout(renderApptButtons, DELETE_CONFIRM_MS + 50);
      return;
    }
    try { await ctx.api.cancelAppointment(editing.id); } catch (err) { $('#apptMsg').textContent = '지우지 못했어요. 연결을 확인해 주세요'; return; }
    dialog.close();
    ctx.notify('일정을 지웠어요');
    await afterChange();
  });
  // 맞았어요: 항목마다 예방접종 기록을 넣고 일정을 닫는다
  $('#apptDone').addEventListener('click', async () => {
    if (!editing) return;
    const events = vaccineEvents({ ...editing, place: $('#apptPlace').value.trim() || editing.place, items: parseItems($('#apptItems').value) }, ctx.now());
    try {
      for (const ev of events) await ctx.api.addEvent(ev, { force: true });
      await ctx.api.cancelAppointment(editing.id);
    } catch (err) { $('#apptMsg').textContent = '기록으로 옮기지 못했어요. 연결을 확인해 주세요'; return; }
    dialog.close();
    ctx.notify(`예방접종 ${events.length}건을 기록에 넣었어요`);
    await afterChange();
  });

  // ── 아이폰 캘린더: 공개 캘린더 주소를 넣어 두면 서버가 읽어 온다 ──
  const calDialog = $('#cal');
  let calendars = [];
  let editingCal = null;
  let calDeleteUntil = 0;
  let lastSync = 0;
  let syncing = false;

  function renderCalendars() {
    const now = ctx.now();
    $('#calList').replaceChildren(...calendars.map((c) => {
      const b = el('button', 'rec two');
      const body = el('span', 'body');
      body.append(el('span', 'val', c.name), ` 일정 ${c.count ?? 0}개 · ${syncedText(c.synced_at, now)}`);
      if (c.error) body.append(el('span', 'hint warn', c.error));
      b.append(body, el('span', 'go', '›'));
      b.addEventListener('click', () => openCalendar(c));
      return b;
    }));
    $('#calEmpty').hidden = calendars.length > 0;
    $('#calSync').hidden = !calendars.length;
    $('#calSync').disabled = syncing;
    $('#calSync').textContent = syncing ? '가져오는 중…' : '지금 가져오기';
  }
  async function loadCalendars() {
    try { calendars = await ctx.api.getCalendars(); } catch (e) { /* 지난번 것 */ }
    renderCalendars();
  }
  /**
   * 서버에 가져오라고 시킨다. 서버는 가져온 지 15분이 안 된 캘린더는 건너뛴다(force 면 전부).
   * 화면에서도 10분에 한 번만 시킨다. 연결한 캘린더가 없으면 아무것도 안 한다.
   */
  async function syncCalendars(force = false) {
    if (syncing || !calendars.length) return;
    if (!force && Date.now() - lastSync < SYNC_EVERY_MS && calendars.every((c) => c.synced_at)) return;
    syncing = true;
    renderCalendars();
    let r = null;
    try { r = await ctx.api.syncCalendars(force); lastSync = Date.now(); } catch (e) { if (force) fail('캘린더를 가져오지'); }
    syncing = false;
    await loadCalendars();
    if (r && (r.synced || r.failed)) await afterChange();
    if (force && r) ctx.notify(r.failed ? '못 읽은 캘린더가 있어요' : '캘린더를 가져왔어요', r.failed ? 'warn' : '');
  }
  function renderCalButtons() {
    const armed = Date.now() < calDeleteUntil;
    $('#calDelete').hidden = !editingCal;
    $('#calDelete').textContent = armed ? '한 번 더 누르면 끊어요' : '연결 끊기';
    $('#calDelete').classList.toggle('warnBtn', armed);
  }
  function openCalendar(c) {
    editingCal = c;
    calDeleteUntil = 0;
    $('#calTitle').textContent = c ? '캘린더 고치기' : '캘린더 연결';
    $('#calName').value = c?.name ?? '';
    $('#calUrl').value = '';
    $('#calUrl').placeholder = c ? `바꾸지 않으려면 비워 두세요(지금: ${c.host || '넣어 둔 주소'})` : 'webcal://p00-caldav.icloud.com/published/…';
    $('#calMsg').textContent = '';
    renderCalButtons();
    calDialog.showModal();
  }
  $('#calAdd').addEventListener('click', () => openCalendar(null));
  $('#calClose').addEventListener('click', () => calDialog.close());
  $('#calSync').addEventListener('click', () => syncCalendars(true));
  $('#calForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const { p, error } = buildCalendar({ id: editingCal?.id, name: $('#calName').value, url: $('#calUrl').value });
    if (error) { $('#calMsg').textContent = error; return; }
    try { await ctx.api.setCalendar(p); } catch (err) { $('#calMsg').textContent = /bad_calendar/.test(err.message) ? '주소를 다시 확인해 주세요' : '저장 못 했어요. 연결을 확인해 주세요'; return; }
    calDialog.close();
    await loadCalendars();
    // 새로 넣었거나 주소를 바꿨으면 바로 가져온다
    if (p.url) await syncCalendars(true); else ctx.notify('캘린더를 고쳤어요');
  });
  $('#calDelete').addEventListener('click', async () => {
    if (!editingCal) return;
    if (Date.now() >= calDeleteUntil) {
      calDeleteUntil = Date.now() + DELETE_CONFIRM_MS;
      renderCalButtons();
      setTimeout(renderCalButtons, DELETE_CONFIRM_MS + 50);
      return;
    }
    try { await ctx.api.removeCalendar(editingCal.id); } catch (err) { $('#calMsg').textContent = '끊지 못했어요. 연결을 확인해 주세요'; return; }
    calDialog.close();
    ctx.notify('캘린더 연결을 끊었어요');
    await loadCalendars();
    await afterChange();
  });

  // ── 구분 버튼과 이유식 칸 ──
  const SHOW_KEY = 'albam.m.planShow';
  let show = 'all';
  try { show = localStorage.getItem(SHOW_KEY) || 'all'; } catch (e) { /* 없어도 됨 */ }

  /** 이유식 칸: 오늘 먹일 메뉴와 다음 며칠. 식단표가 끝났으면 칸과 버튼을 숨긴다 */
  function renderSolid() {
    const v = solidPlanView(dayKey(ctx.now()));
    $('#solidSec').hidden = !v;
    $('#planSeg [data-show="solid"]').hidden = !v;
    $('#planSeg').classList.toggle('four', !v);
    $('#planSeg').classList.toggle('five', !!v);
    if (!v) { if (show === 'solid') show = 'all'; return; }
    const line = (cls, text) => el('div', cls, text);
    const rows = [];
    if (v.today) {
      const t = v.today;
      $('#solidHead').textContent = t.pm ? `${t.n}일차 · 11시 ${t.total} · 15시 ${t.pm.total}ml` : `${t.n}일차 · 합계 ${t.total}ml`;
      rows.push(line('hint', t.pm ? '오늘 11시' : '오늘 메뉴'), line('val menu', solidMenuText(t)));
      if (t.isNew) rows.push(line('new', `새 재료 ${t.isNew}`));
      if (t.note) rows.push(line('hint', t.note));
      if (t.pm) rows.push(line('hint pm', '오늘 15시'), line('val menu', solidMenuText(t.pm)));
    } else if (v.startsIn != null && v.next[0]) {
      $('#solidHead').textContent = '';
      rows.push(line('hint', '이유식 식단'), line('val menu', `${solidDayLabel(v.next[0].day)} 시작 · ${v.startsIn}일 남음`));
    }
    const cook = v.cook ?? (v.startsIn != null ? v.nextCook : null);
    if (cook) {
      rows.push(line('hint cook', `${v.cook ? '오늘 큐브 만드는 날' : `큐브 만드는 날 ${solidDayLabel(cook.day)}`} · ${cook.uses}분`), line('', cook.cubes.join(', ')));
      if (cook.onDay) rows.push(line('hint', `먹는 날 준비: ${cook.onDay}`));
    }
    if (v.next.length) {
      const list = el('div', 'next');
      for (const x of v.next) {
        const r = el('div', 'nrow');
        const menu = el('span', '', solidMenuText(x));
        if (x.pm) menu.append(el('div', 'hint', `15시 ${solidMenuText(x.pm)}`));
        r.append(el('span', 'hint', solidDayLabel(x.day)), menu);
        if (x.isNew) r.append(el('span', 'new', `새 ${x.isNew}`));
        list.append(r);
      }
      rows.push(list);
    }
    $('#solidPlan').replaceChildren(...rows);
  }

  function renderShow() {
    $('#viewPlan').dataset.show = show;
    for (const b of document.querySelectorAll('#planSeg [data-show]')) b.classList.toggle('on', b.dataset.show === show);
  }
  for (const b of document.querySelectorAll('#planSeg [data-show]')) {
    b.addEventListener('click', () => {
      show = b.dataset.show;
      try { localStorage.setItem(SHOW_KEY, show); } catch (e) { /* 다음에 다시 고르면 됨 */ }
      renderShow();
    });
  }

  return {
    show() { renderSolid(); renderShow(); renderTodos(); renderAppointments(); renderCalendars(); loadTodos(); loadAppointments(); loadCalendars().then(() => syncCalendars()); },
    /** 앱을 열 때·돌아올 때: 연결한 캘린더가 있으면 새 일정을 가져오게 한다 */
    async syncCalendars() { if (!calendars.length) await loadCalendars(); await syncCalendars(); },
    /** 입력 쪽의 '오늘 할 일'에서도 같은 끝냄·되돌리기를 쓴다 */
    toggleTodo,
    loadTodos,
  };
}

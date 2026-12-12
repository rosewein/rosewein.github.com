// 할 일·일정 쪽: 할 일(한 번짜리 + 되풀이)과 가족 일정을 넣고, 고치고, 끝낸다.
//
//   할 일                                            [+ 할 일 넣기]
//     오늘 · 밀린 것    ○ 분유 주문 · 압타밀 2통            1일 지남
//                       ○ 젖병 소독 · 매일                  오늘
//     언제든            ○ 카시트 알아보기
//     앞으로            ○ 분리수거 · 매주 화·금             D-3
//     끝낸 것           ✓ 젖병 소독 · 매일                  ← ✓ 를 누르면 되돌린다
//   일정                                             [+ 일정 넣기]
//     12월 22일 화 예방접종 · 헥사심 3차 …   D-38 ›
//     지난 2주 안의 일정도 남아 있다("3일 지남"): 접종한 날 [맞았어요]를 잊어도 나중에 옮길 수 있게
//
// ○ 를 누르면 끝냄(되풀이는 다음 날짜로 넘어감), 글을 누르면 고치기 창.
// 여기서 바꾼 것은 Supabase 에 들어가서 다른 폰에도 같이 보인다. 연결돼 있을 때만 된다(쌓아 두지 않는다).

import { SOURCE } from '../src/domain.js';
import { describeAppointment } from '../src/ui/upcoming.js';
import { buildTodo, repeatText, dueText, dateText, isDone } from '../src/todos.js';
import { dayKey } from './records.js';

const $ = (s) => document.querySelector(s);
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const DELETE_CONFIRM_MS = 3000;
const DEFAULT_EVERY = 3;
const GROUPS = [['now', '오늘 · 밀린 것'], ['anytime', '언제든'], ['later', '앞으로'], ['done', '끝낸 것']];
/** 날짜 칸의 이름: 한 번짜리는 기한, 되풀이는 다음에 할 날 */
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

/** 할 일 한 줄의 작은 글: "매주 화·금 · 압타밀 2통"(순수 함수) */
export const todoSub = (t) => [repeatText(t), t.note].filter(Boolean).join(' · ');

/**
 * 할 일 한 줄(입력 쪽의 '오늘 할 일'도 같은 줄을 쓴다)
 * @param {import('../src/todos.js').Todo} t
 * @param {string} today
 * @param {{onCheck: (t: object) => void, onOpen?: (t: object) => void}} on
 */
export function todoRow(t, today, { onCheck, onOpen }) {
  const done = isDone(t, today);
  const left = done ? '' : dueText(t, today);
  const row = el('div', `todo${done ? ' done' : ''}${!done && t.due_date && t.due_date < today ? ' over' : ''}`);
  const check = el('button', 'check', done ? '✓' : '');
  check.setAttribute('aria-label', `${t.title} ${done ? '되돌리기' : '끝냄'}`);
  check.setAttribute('aria-pressed', String(done));
  check.addEventListener('click', () => onCheck(t));
  const body = el(onOpen ? 'button' : 'div', 'body');
  body.append(el('span', 'name', t.title));
  const sub = todoSub(t);
  if (sub) body.append(el('span', 'hint', sub));
  if (onOpen) { body.setAttribute('aria-label', `${t.title} 고치기`); body.addEventListener('click', () => onOpen(t)); }
  row.append(check, body);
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

  function renderTodos() {
    const today = ctx.todos.today();
    const groups = ctx.todos.groups();
    const nodes = [];
    for (const [key, label] of GROUPS) {
      if (!groups[key].length) continue;
      nodes.push(el('div', 'todoGroup', key === 'now' || key === 'done' ? `${label} ${groups[key].length}` : label));
      nodes.push(...groups[key].map((t) => todoRow(t, today, { onCheck: toggleTodo, onOpen: openTodo })));
    }
    $('#todoList').replaceChildren(...nodes);
    $('#todoEmpty').hidden = nodes.length > 0;
    $('#todoEmpty').textContent = ctx.todos.loaded() || nodes.length ? '넣어 둔 할 일이 없어요' : '할 일을 받는 중이에요';
  }
  async function loadTodos() {
    const ok = await ctx.todos.load();
    renderTodos();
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
    ctx.notifyUndo(`끝냈어요 · ${t.title}${next}`, async () => { await ctx.api.doneTodo(t.id, false); await loadTodos(); });
  }

  function renderTodoForm() {
    for (const b of document.querySelectorAll('#todoRepeat [data-repeat]')) b.classList.toggle('on', b.dataset.repeat === repeat);
    $('#todoDays').hidden = repeat !== 'weekly';
    for (const b of document.querySelectorAll('#todoDays [data-day]')) {
      const on = days.includes(Number(b.dataset.day));
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    }
    $('#todoEveryField').hidden = repeat !== 'every';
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
    $('#todoTitle').textContent = t ? '할 일 고치기' : '할 일 넣기';
    $('#todoName').value = t?.title ?? '';
    $('#todoDate').value = t?.due_date ?? '';
    $('#todoEvery').value = t?.repeat_every ?? DEFAULT_EVERY;
    $('#todoNote').value = t?.note ?? '';
    $('#todoMsg').textContent = '';
    renderTodoForm();
    todoDialog.showModal();
  }

  $('#todoAdd').addEventListener('click', () => openTodo(null));
  $('#todoClose').addEventListener('click', () => todoDialog.close());
  for (const b of document.querySelectorAll('#todoRepeat [data-repeat]')) {
    b.addEventListener('click', () => { repeat = b.dataset.repeat; $('#todoMsg').textContent = ''; renderTodoForm(); });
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
      due_date: $('#todoDate').value, repeat_days: days, repeat_every: $('#todoEvery').value });
    if (error) { $('#todoMsg').textContent = error; return; }
    try { await ctx.api.setTodo(p); } catch (err) { $('#todoMsg').textContent = '저장 못 했어요. 연결을 확인해 주세요'; return; }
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
      const b = el('button', 'rec');
      b.append(el('span', 'body', `${d.date} ${a.title}${a.items?.length ? ` · ${a.items.join(', ')}` : ''}${a.place ? ` · ${a.place}` : ''}`), el('span', 'left', d.left), el('span', 'go', '›'));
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
  function openAppointment(a) {
    editing = a;
    deleteArmedUntil = 0;
    $('#apptTitle').textContent = a ? '일정 고치기' : '일정 넣기';
    $('#apptDate').value = a?.on_date ?? '';
    $('#apptDate').min = a ? '' : dayKey(ctx.now());   // 새 일정은 오늘부터
    $('#apptTime').value = a?.at_time ?? '';
    $('#apptName').value = a?.title ?? '';
    $('#apptPlace').value = a?.place ?? '';
    $('#apptItems').value = (a?.items ?? []).join(', ');
    $('#apptNote').value = a?.note ?? '';
    $('#apptMsg').textContent = '';
    renderApptButtons();
    dialog.showModal();
  }
  const afterChange = async () => { await loadAppointments(); ctx.upcoming.load().then(() => ctx.refresh()); };

  $('#apptAdd').addEventListener('click', () => openAppointment(null));
  $('#apptClose').addEventListener('click', () => dialog.close());
  $('#apptForm').addEventListener('submit', async (e) => {
    e.preventDefault();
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

  return {
    show() { renderTodos(); renderAppointments(); loadTodos(); loadAppointments(); },
    /** 입력 쪽의 '오늘 할 일'에서도 같은 끝냄·되돌리기를 쓴다 */
    toggleTodo,
    loadTodos,
  };
}

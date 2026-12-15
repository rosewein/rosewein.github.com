// 오늘 한눈에(할 일·일정 쪽 맨 위): 오늘 한 일을 분류별 줄에 막대로 찍는다.
//
//   오늘 한눈에
//   [ 23 한 일 ] [ 06:30 첫 기록 ] [ 20:40 마지막 ]
//   육아 17 · 집안일 5 · 식사 1 · 막대를 누르면 내용이 보여요
//   육아    │ ▌  ▌▌ ███   ▌ ██  ▌ ┊       │   ← 세훈이 기록(수유·잠·산책 …) + 분류가 육아인 할 일
//   집안일  │      ▌ ▌      ▌    ┊       │   ← 끝낸 할 일은 끝낸 때에 가는 줄
//   식사    │         ▌          ┊       │
//           0시    6시    12시    18시   24시   ┊ = 지금
//
// 할 일은 care_todo_day(supabase/036, 되돌린 것 빼고), 세훈이 기록은 care_day(017)로 받는다.
// 분류가 없는 할 일은 맨 아래 '기타' 줄. 체온·체중·키·메모처럼 시각이 중요하지 않은 기록은 뺀다.
// 밤잠도 뺀다: 한 일이 아니다(낮잠은 재운 일이라 남긴다). 밤잠·낮잠은 통계(supabase/003)와 같은 규칙으로 가른다.

import { CATEGORIES, splitNote } from '../src/todos.js';
/** 끝낸 일의 메모(주소는 뺀다): ' · 3통' */
const noteText = (note) => { const text = splitNote(note).text; return text ? ` · ${text}` : ''; };

import { formatClock } from '../src/time.js';
import { describeRow } from './records.js';

const $ = (s) => document.querySelector(s);
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const SKIP = new Set(['temperature', 'weight', 'height', 'memo']);
const ROWS = [...CATEGORIES, ['etc', '기타']];
const ONGOING = (e) => !e.ended_at && (e.kind === 'sleep' || e.feeding);
const NIGHT_FROM_HOUR = 18;
const NIGHT_UNTIL_HOUR = 6;
const HOURS_A_DAY = 24;

/** 밤잠인가(순수 함수): detail.when 이 'night', 없으면 시작이 18시~6시 사이(supabase/003 과 같은 규칙) */
export function isNightSleep(e) {
  if (e.kind !== 'sleep') return false;
  if (e.detail?.when) return e.detail.when === 'night';
  const h = new Date(e.at).getHours();
  return h >= NIGHT_FROM_HOUR || h < NIGHT_UNTIL_HOUR;
}

/**
 * 막대로 그릴 것을 분류별 줄로 묶는다(순수 함수)
 * @param {{events?: object[], done?: object[], from: Date, to: Date, now: Date}} a
 * @returns {{count: number, first: Date|null, last: Date|null, rows: {key: string, label: string, items: {start: Date, end: Date|null, text: string}[]}[]}}
 */
export function buildGlance({ events = [], done = [], from, to, now }) {
  const by = Object.fromEntries(ROWS.map(([k]) => [k, []]));
  const until = new Date(Math.min(to.getTime(), now.getTime()));
  for (const e of events) {
    if (SKIP.has(e.kind) || isNightSleep(e)) continue;
    const start = new Date(Math.max(new Date(e.at).getTime(), from.getTime()));
    const endAt = e.ended_at ? new Date(e.ended_at) : ONGOING(e) ? until : null;
    const end = endAt ? new Date(Math.min(endAt.getTime(), to.getTime())) : null;
    const r = describeRow(e, from);
    by.baby.push({ start, end, text: [r.time, r.kind, r.text].filter(Boolean).join(' ') });
  }
  for (const d of done) {
    const at = new Date(d.at);
    if (at < from || at >= to) continue;
    const key = by[d.category] ? d.category : 'etc';
    by[key].push({ start: at, end: null, text: `${formatClock(at)} ${d.title}${noteText(d.note)}` });
  }
  const rows = ROWS.map(([key, label]) => ({ key, label, items: by[key].sort((a, b) => a.start - b.start) })).filter((r) => r.items.length);
  const all = rows.flatMap((r) => r.items);
  const first = all.length ? new Date(Math.min(...all.map((i) => i.start.getTime()))) : null;
  const last = all.length ? new Date(Math.min(Math.max(...all.map((i) => (i.end ?? i.start).getTime())), until.getTime())) : null;
  return { count: all.length, first, last, rows };
}

/**
 * 줄마다 하루 띠를 그린다(오늘 한눈에와 PC 대시보드(m/dash.js)가 같이 쓴다). 맨 아래에 시각 눈금.
 * @param {Element} box
 * @param {{key: string, label: string, items: {start: Date, end: Date|null, text: string, tone?: string}[]}[]} rows  줄 색은 .c-<key>, 막대 색을 따로 줄 때는 tone(.t-<tone>)
 * @param {{from: Date, to: Date, now: Date, onPick: (text: string) => void, tickHours?: number}} o  tickHours = 눈금 간격(시간)
 */
export function drawTracks(box, rows, { from, to, now, onPick, tickHours = 6 }) {
  const span = to - from;
  const pct = (d) => `${Math.max(0, Math.min(100, ((d - from) / span) * 100))}%`;
  const nodes = rows.map((r) => {
    const row = el('div', 'glanceRow');
    row.append(el('span', 'glanceLabel', r.label));
    const track = el('div', `glanceTrack c-${r.key}`);
    for (const i of r.items) {
      const bar = el('button', `glanceBar${i.end ? ' range' : ''}${i.tone ? ` t-${i.tone}` : ''}`);
      bar.type = 'button';
      bar.style.left = pct(i.start);
      if (i.end) bar.style.width = `calc(${pct(i.end)} - ${pct(i.start)})`;
      bar.setAttribute('aria-label', i.text);
      bar.title = i.text;   // PC: 올려 두면 내용이 뜬다
      bar.addEventListener('click', () => onPick(i.text));
      track.append(bar);
    }
    if (now > from && now < to) { const line = el('span', 'glanceNow'); line.style.left = pct(now); track.append(line); }
    row.append(track);
    return row;
  });
  // 시각 눈금: 하루 시작 시각(설정, 보통 0시)부터
  const axis = el('div', 'glanceRow glanceAxis');
  axis.append(el('span', 'glanceLabel'));
  const ticks = el('div', 'glanceTicks');
  const n = Math.round(HOURS_A_DAY / tickHours);
  for (let i = 0; i <= n; i++) {
    const t = el('span', null, `${(from.getHours() + i * tickHours) % HOURS_A_DAY || (i === n ? HOURS_A_DAY : 0)}시`);
    t.style.left = `${(i / n) * 100}%`;
    ticks.append(t);
  }
  axis.append(ticks);
  box.replaceChildren(...nodes, ...(nodes.length ? [axis] : []));
}

/**
 * @param {{api: object, now: () => Date, notify: (text: string, tone?: string) => void}} ctx
 */
export function setupGlance(ctx) {
  let busy = false;

  function render(g, from, to, now) {
    $('#glanceCount').textContent = String(g.count);
    $('#glanceFirst').textContent = g.first ? formatClock(g.first) : '–';
    $('#glanceLast').textContent = g.last ? formatClock(g.last) : '–';
    $('#glanceEmpty').hidden = g.count > 0;
    $('#glanceLegend').textContent = g.count ? `${g.rows.map((r) => `${r.label} ${r.items.length}`).join(' · ')} · 막대를 누르면 내용이 보여요` : '';
    drawTracks($('#glanceRows'), g.rows, { from, to, now, onPick: (text) => ctx.notify(text) });
  }

  async function load() {
    if (busy) return;
    busy = true;
    try {
      const [day, todo] = await Promise.all([ctx.api.getDay(null), ctx.api.getTodoDay(null)]);
      const from = new Date(day.from);
      const to = new Date(day.to);
      const now = ctx.now();
      render(buildGlance({ events: day.events || [], done: todo?.done || [], from, to, now }), from, to, now);
    } catch (e) {
      $('#glanceEmpty').hidden = false;
      $('#glanceEmpty').textContent = '오늘 기록을 못 받았어요. 연결을 확인해 주세요';
    } finally {
      busy = false;
    }
  }
  return { load };
}

// PC 대시보드(폭 1100px 이상, m/main.js 가 body.dash 를 붙였을 때만 보인다)에서 새로 그리는 세 가지.
//
//   오늘                         어제 이 시각까지와 견줌      ← 오늘 요약 카드
//   5회          6
//   수유 · 970ml  기저귀 · 대변 1
//   3시간 5분     9시간 40분
//   낮잠 3번      밤잠
//   수유 어제보다 +30ml · 낮잠 −25분 · 게움 없음
//
//   오늘 하루                                   지금 20:25   ← 하루 띠(그리기는 m/glance.js 의 drawTracks)
//   잠     │ ██████     ██    ██    ██      ┊      │
//   수유   │    ▌    ▌     ▌     ▌    ▌     ┊      │
//   기저귀 │        ▌   ▌    ▌    ▌   ▌  ▌  ┊      │   ← 대변은 갈색 굵은 막대
//   한 일  │          ▌  ▌ ▌    ▌    ▌   ▌  ┊      │   ← 끝낸 할 일(분류 색) + 산책·목욕·이유식 같은 그 밖의 기록
//
//   최근 기록                                 전체 보기 ›   ← 오늘 기록을 최근 것부터. 줄을 누르면 고치기
//
// 수유·기저귀·잠 카드, 할 일, 일정, 재고, 더 넣기는 폰 화면의 것을 그대로 쓴다(자리만 m/app.css 가 바꾼다).
// 기록은 care_day(supabase/017), 끝낸 할 일은 care_todo_day(036)로 받는다. 어제 것은 하루에 한 번만 받는다.

import { KIND } from '../src/domain.js';
import { formatClock, formatDuration } from '../src/time.js';
import { drawTracks, isNightSleep } from './glance.js';
import { describeRow, recRow, dayKey, addDays } from './records.js';
import { splitNote } from '../src/todos.js';
/** 끝낸 일의 메모(주소는 뺀다): ' · 3통' */
const noteText = (note) => { const text = splitNote(note).text; return text ? ` · ${text}` : ''; };

const $ = (s) => document.querySelector(s);
const SKIP = new Set(['temperature', 'weight', 'height', 'memo']);
const SPITUP = 'spitup';
const DAY_MS = 86400000;
const MINUTE_MS = 60000;
const TICK_HOURS = 3;
const isPoo = (e) => e.type === 'poo' || e.type === 'both';
const signed = (n, text) => `${n > 0 ? '+' : '−'}${text}`;

/**
 * 하루 띠의 네 줄(순수 함수). 줄은 비어 있어도 늘 넷이다(자리가 흔들리지 않게)
 * @param {{events?: object[], done?: object[], from: Date, to: Date, now: Date}} a
 * @returns {{key: string, label: string, items: {start: Date, end: Date|null, text: string, tone?: string}[]}[]}
 */
export function buildLanes({ events = [], done = [], from, to, now }) {
  const lanes = { sleep: [], feed: [], diaper: [], did: [] };
  const until = new Date(Math.min(to.getTime(), now.getTime()));
  for (const e of events) {
    if (SKIP.has(e.kind)) continue;
    const start = new Date(Math.max(new Date(e.at).getTime(), from.getTime()));
    const ongoing = !e.ended_at && (e.kind === KIND.SLEEP || e.feeding);
    const endAt = e.ended_at ? new Date(e.ended_at) : ongoing ? until : null;
    const end = endAt ? new Date(Math.min(endAt.getTime(), to.getTime())) : null;
    const r = describeRow(e, from);
    const item = { start, end, text: [r.time, r.kind, r.text].filter(Boolean).join(' ') };
    if (e.kind === KIND.SLEEP) lanes.sleep.push(item);
    else if (e.kind === KIND.FEED) lanes.feed.push(item);
    else if (e.kind === KIND.DIAPER) lanes.diaper.push(isPoo(e) ? { ...item, tone: 'poo' } : item);
    else lanes.did.push({ ...item, tone: 'baby' });
  }
  for (const d of done) {
    const at = new Date(d.at);
    if (at < from || at >= to) continue;
    lanes.did.push({ start: at, end: null, text: `${formatClock(at)} ${d.title}${noteText(d.note)}`, tone: d.category || 'etc' });
  }
  return [['sleep', '잠'], ['feed', '수유'], ['diaper', '기저귀'], ['did', '한 일']]
    .map(([key, label]) => ({ key, label, items: lanes[key].sort((a, b) => a.start - b.start) }));
}

/**
 * 그날 until 까지의 합계(순수 함수). 잠은 그날 몫만 센다(전날 밤부터 이어진 잠은 그날 시작부터, 자는 중이면 until 까지)
 * @returns {{feeds: number, ml: number, diapers: number, poo: number, naps: number, napMs: number, nightMs: number, spits: number}}
 */
export function dayStats(events, from, until) {
  const s = { feeds: 0, ml: 0, diapers: 0, poo: 0, naps: 0, napMs: 0, nightMs: 0, spits: 0 };
  for (const e of events) {
    const at = new Date(e.at);
    if (at > until) continue;
    if (e.kind === KIND.FEED) { s.feeds += 1; s.ml += e.ml || 0; }
    else if (e.kind === KIND.DIAPER) { s.diapers += 1; if (isPoo(e)) s.poo += 1; }
    else if (e.kind === SPITUP) s.spits += 1;
    else if (e.kind === KIND.SLEEP) {
      const a = Math.max(at.getTime(), from.getTime());
      const b = Math.min(e.ended_at ? new Date(e.ended_at).getTime() : until.getTime(), until.getTime());
      const ms = Math.max(0, b - a);
      if (isNightSleep(e)) s.nightMs += ms;
      else { s.naps += 1; s.napMs += ms; }
    }
  }
  return s;
}

/** 어제 이 시각까지와 견준 한 줄(순수 함수). 어제 것을 못 받았으면(y 가 null) 게움만 */
export function diffText(t, y) {
  const parts = [];
  if (y) {
    const ml = t.ml - y.ml;
    parts.push(ml ? `수유 어제보다 ${signed(ml, `${Math.abs(ml)}ml`)}` : '수유 어제와 같음');
    const nap = Math.round((t.napMs - y.napMs) / MINUTE_MS);
    if (nap) parts.push(`낮잠 ${signed(nap, formatDuration(Math.abs(nap) * MINUTE_MS))}`);
  }
  parts.push(t.spits ? `게움 ${t.spits}번` : '게움 없음');
  return parts.join(' · ');
}

/**
 * @param {{api: object, now: () => Date, notify: (text: string, tone?: string) => void, openEdit: (e: object) => void}} ctx
 */
export function setupDash(ctx) {
  let busy = false;
  let again = false;
  /** 어제 기록(하루에 한 번만 받는다) */
  let before = { key: '', day: null };

  function render(day, done, now) {
    const from = new Date(day.from);
    const to = new Date(day.to);
    const events = day.events || [];
    const until = new Date(Math.min(to.getTime(), now.getTime()));
    const t = dayStats(events, from, until);
    const y = before.day ? dayStats(before.day.events || [], new Date(before.day.from), new Date(until.getTime() - DAY_MS)) : null;
    $('#sumFeed').textContent = `${t.feeds}회`;
    $('#sumFeedSub').textContent = `수유 · ${t.ml}ml`;
    $('#sumDiaper').textContent = `${t.diapers}회`;
    $('#sumDiaperSub').textContent = `기저귀${t.poo ? ` · 대변 ${t.poo}` : ''}`;
    $('#sumNap').textContent = t.napMs >= MINUTE_MS ? formatDuration(t.napMs) : '–';
    $('#sumNapSub').textContent = `낮잠${t.naps ? ` ${t.naps}번` : ''}`;
    $('#sumNight').textContent = t.nightMs >= MINUTE_MS ? formatDuration(t.nightMs) : '–';
    $('#sumDiff').textContent = diffText(t, y);
    $('#dashNow').textContent = `막대에 올리면 내용이 보여요 · 지금 ${formatClock(now)}`;
    $('#dashMsg').textContent = '';
    drawTracks($('#dashTracks'), buildLanes({ events, done, from, to, now }), { from, to, now, onPick: (text) => ctx.notify(text), tickHours: TICK_HOURS });
    const recent = [...events].reverse();
    $('#dashRecentList').replaceChildren(...recent.map((e) => recRow(e, from, ctx.openEdit)));
    $('#dashRecentMsg').textContent = recent.length ? '' : '오늘은 아직 기록이 없어요';
  }

  async function load() {
    if (busy) { again = true; return; }   // 받는 중에 또 바뀌었으면 끝나고 한 번 더
    busy = true;
    try {
      const [day, todo] = await Promise.all([ctx.api.getDay(null), ctx.api.getTodoDay(null).catch(() => null)]);
      const key = addDays(dayKey(new Date(day.from)), -1);
      if (before.key !== key) {
        try { before = { key, day: await ctx.api.getDay(key) }; } catch (e) { before = { key: '', day: null }; }
      }
      render(day, todo?.done || [], ctx.now());
    } catch (e) {
      $('#dashMsg').textContent = '오늘 기록을 못 받았어요. 연결을 확인해 주세요';
    } finally {
      busy = false;
      if (again) { again = false; load(); }
    }
  }
  return { load };
}

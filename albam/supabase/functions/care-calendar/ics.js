// 캘린더 파일(iCalendar, .ics) 읽기: 아이폰의 공개 캘린더 주소가 주는 글에서 일정을 뽑아, 기간 안의 날짜별 일정으로 펼친다.
// 순수 함수라 Node 로 시험한다(tests/unit/ics.test.mjs). Edge Function care-calendar(index.ts)가 쓴다.
//
//   expandEvents(글, { from: '2026-12-12', to: '2027-06-10' })
//   → [{ uid, on_date: '2026-12-22', end_date: null, at_time: '10:00', title: '예방접종', place: '소아과', note: '' }, …]
//
// 읽는 것: VEVENT 의 SUMMARY·LOCATION·DESCRIPTION·DTSTART·DTEND·DURATION·RRULE·EXDATE·RECURRENCE-ID·STATUS.
//   시각은 모두 서울 시각으로 바꾼다(Z = UTC, TZID = 그 시간대, 아무것도 없으면 서울로 본다). 하루 종일 일정은 날짜만.
//   되풀이(RRULE): FREQ = DAILY·WEEKLY·MONTHLY·YEARLY, INTERVAL, COUNT, UNTIL, BYDAY(2TU·-1FR 포함), BYMONTHDAY, BYMONTH.
//   한 번만 고친 되풀이(RECURRENCE-ID)와 뺀 날(EXDATE)을 따른다.
// 안 읽는 것: BYSETPOS·BYWEEKNO·BYYEARDAY, 음력 일정, RDATE. 그런 규칙은 첫 번째 날만 나온다.
// 되풀이는 서울 시각으로 센다: 다른 시간대에서 만든 되풀이 일정은 서머타임이 바뀔 때 한 시간 어긋날 수 있다.

const DAY_MS = 86400000;
const MIN_MS = 60000;
const SEOUL_OFFSET_MIN = 540;
const WEEKDAY = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
const MAX_STEPS = 5000;
const TITLE_MAX = 120;
const NOTE_MAX = 300;

/** 벽시계 시각을 UTC 인 것처럼 담은 ms → 'YYYY-MM-DD' / 'HH:MM' */
const dateKey = (ms) => new Date(ms).toISOString().slice(0, 10);
const timeKey = (ms) => new Date(ms).toISOString().slice(11, 16);
const keyMs = (key) => Date.UTC(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, Number(key.slice(8, 10)));

/** 접힌 줄을 펴고(다음 줄이 빈칸·탭으로 시작하면 이어진 줄) 줄마다 {name, params, value} 로 */
export function parseLines(text) {
  const lines = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    if (/^[ \t]/.test(raw) && lines.length) lines[lines.length - 1] += raw.slice(1);
    else if (raw) lines.push(raw);
  }
  return lines.map((line) => {
    // 이름;매개=값;매개="따옴표 안의 : 는 값이 아님":값
    let i = 0;
    let quoted = false;
    for (; i < line.length; i += 1) {
      if (line[i] === '"') quoted = !quoted;
      else if (line[i] === ':' && !quoted) break;
    }
    const [name, ...rest] = line.slice(0, i).split(';');
    const params = {};
    for (const p of rest) { const eq = p.indexOf('='); if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, ''); }
    return { name: name.toUpperCase(), params, value: line.slice(i + 1) };
  });
}

/** 글 값의 \n \, \; \\ 풀기 */
const unescapeText = (v) => String(v || '').replace(/\\([nN,;\\])/g, (_, c) => (c === 'n' || c === 'N' ? '\n' : c)).trim();

/** 그 시간대가 그 순간(UTC ms)에 UTC 보다 몇 분 앞서는가. 모르는 시간대면 null */
function zoneOffsetMin(zone, utcMs) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
      .formatToParts(new Date(utcMs));
    const n = (type) => Number(parts.find((p) => p.type === type).value);
    return Math.round((Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second')) - utcMs) / MIN_MS);
  } catch (e) { return null; }
}

/**
 * 날짜·시각 값 → 서울 벽시계 ms(UTC 인 것처럼 담음)
 * @param {string} value  20261222 / 20261222T100000 / 20261222T010000Z
 * @param {{TZID?: string, VALUE?: string}} params
 * @returns {{ms: number, allDay: boolean}|null}
 */
export function toSeoul(value, params = {}) {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(String(value || '').trim());
  if (!m) return null;
  const wall = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] || 0), Number(m[5] || 0));
  if (!m[4]) return { ms: wall, allDay: true };
  if (m[7]) return { ms: wall + SEOUL_OFFSET_MIN * MIN_MS, allDay: false };
  const zone = params.TZID;
  if (!zone || zone === 'Asia/Seoul') return { ms: wall, allDay: false };
  // 그 시간대의 벽시계 → UTC: 어긋난 만큼 한 번 더 맞춘다(서머타임 경계)
  let offset = zoneOffsetMin(zone, wall);
  if (offset == null) return { ms: wall, allDay: false };
  offset = zoneOffsetMin(zone, wall - offset * MIN_MS) ?? offset;
  return { ms: wall - offset * MIN_MS + SEOUL_OFFSET_MIN * MIN_MS, allDay: false };
}

/** "P1D" "PT1H30M" "P1W" → ms */
function durationMs(value) {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(String(value || '').trim());
  if (!m) return 0;
  const ms = Number(m[2] || 0) * 7 * DAY_MS + Number(m[3] || 0) * DAY_MS + Number(m[4] || 0) * 3600000 + Number(m[5] || 0) * MIN_MS + Number(m[6] || 0) * 1000;
  return m[1] === '-' ? 0 : ms;
}

/** "FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,FR" → {freq, interval, count, until, byDay: [{n, day}], byMonthDay, byMonth, plain} */
export function parseRule(value, params = {}) {
  const map = {};
  for (const part of String(value || '').split(';')) { const eq = part.indexOf('='); if (eq > 0) map[part.slice(0, eq).toUpperCase()] = part.slice(eq + 1); }
  const list = (v) => (v ? v.split(',').map((x) => x.trim()).filter(Boolean) : []);
  const until = map.UNTIL ? toSeoul(map.UNTIL, params) : null;
  return {
    freq: map.FREQ || '',
    interval: Math.max(1, Number(map.INTERVAL) || 1),
    count: map.COUNT ? Number(map.COUNT) : null,
    // 날짜만 있는 UNTIL 은 그날 끝까지
    until: until ? (until.allDay ? until.ms + DAY_MS - 1 : until.ms) : null,
    byDay: list(map.BYDAY).map((d) => { const m = /^([+-]?\d+)?(SU|MO|TU|WE|TH|FR|SA)$/.exec(d.toUpperCase()); return m ? { n: Number(m[1] || 0), day: WEEKDAY[m[2]] } : null; }).filter(Boolean),
    byMonthDay: list(map.BYMONTHDAY).map(Number).filter((n) => Number.isInteger(n) && n !== 0),
    byMonth: list(map.BYMONTH).map(Number).filter((n) => n >= 1 && n <= 12),
    // 못 읽는 규칙이 섞여 있으면 펼치지 않는다(틀린 날짜를 보이느니 첫 날만)
    plain: !(map.BYSETPOS || map.BYWEEKNO || map.BYYEARDAY || map.BYHOUR || map.BYMINUTE),
  };
}

/** 글에서 VEVENT 를 뽑는다. VALARM 처럼 안에 든 다른 덩어리의 줄은 읽지 않는다 */
export function parseEvents(text) {
  const events = [];
  const stack = [];
  let ev = null;
  for (const { name, params, value } of parseLines(text)) {
    if (name === 'BEGIN') {
      stack.push(value.toUpperCase());
      if (value.toUpperCase() === 'VEVENT' && stack.length === 2) ev = { exdates: [] };
      continue;
    }
    if (name === 'END') {
      if (value.toUpperCase() === 'VEVENT' && stack.length === 2 && ev) { if (ev.start) events.push(ev); ev = null; }
      stack.pop();
      continue;
    }
    if (!ev || stack.length !== 2) continue;
    if (name === 'UID') ev.uid = value.trim();
    else if (name === 'SUMMARY') ev.title = unescapeText(value);
    else if (name === 'LOCATION') ev.place = unescapeText(value);
    else if (name === 'DESCRIPTION') ev.note = unescapeText(value);
    else if (name === 'STATUS') ev.cancelled = value.trim().toUpperCase() === 'CANCELLED';
    else if (name === 'DTSTART') ev.start = toSeoul(value, params);
    else if (name === 'DTEND') ev.end = toSeoul(value, params);
    else if (name === 'DURATION') ev.duration = durationMs(value);
    else if (name === 'RRULE') ev.rule = parseRule(value, params);
    else if (name === 'RECURRENCE-ID') ev.recurrenceId = toSeoul(value, params);
    else if (name === 'EXDATE') for (const v of value.split(',')) { const d = toSeoul(v, params); if (d) ev.exdates.push(d.ms); }
  }
  return events;
}

const daysInMonth = (y, m) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
/** 그 달의 날짜들: BYMONTHDAY(음수는 끝에서) 또는 BYDAY(2TU = 둘째 화요일, TU = 모든 화요일) */
function monthDays(y, m, rule, startDay) {
  const last = daysInMonth(y, m);
  if (rule.byMonthDay.length) return rule.byMonthDay.map((d) => (d > 0 ? d : last + 1 + d)).filter((d) => d >= 1 && d <= last);
  if (rule.byDay.length) {
    const out = [];
    for (const { n, day } of rule.byDay) {
      const days = [];
      for (let d = 1; d <= last; d += 1) if (new Date(Date.UTC(y, m, d)).getUTCDay() === day) days.push(d);
      if (n > 0) { if (days[n - 1]) out.push(days[n - 1]); } else if (n < 0) { if (days[days.length + n]) out.push(days[days.length + n]); } else out.push(...days);
    }
    return out;
  }
  return startDay <= last ? [startDay] : [];
}

/**
 * 되풀이 일정이 시작하는 때들(서울 벽시계 ms), until 까지
 * @param {number} start
 * @param {ReturnType<typeof parseRule>} rule
 * @param {number} until  이 뒤는 보지 않는다
 * @param {number} [from]  이 앞은 필요 없다: 횟수(COUNT)가 없는 규칙은 여기 가까이로 건너뛴다(오래전에 시작한 매일 일정)
 */
export function occurrences(start, rule, until, from = start) {
  const out = [];
  const s = new Date(start);
  const timeOfDay = start - Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate());
  const stop = Math.min(until, rule.until ?? Infinity);
  const max = rule.count ?? Infinity;
  if (!rule.plain || !['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(rule.freq)) return [start];
  const weekdays = rule.byDay.map((d) => d.day);
  let first = 0;
  if (rule.count == null && from > start) {
    const f = new Date(from);
    const periods = rule.freq === 'DAILY' ? (from - start) / DAY_MS : rule.freq === 'WEEKLY' ? (from - start) / (7 * DAY_MS)
      : rule.freq === 'MONTHLY' ? (f.getUTCFullYear() - s.getUTCFullYear()) * 12 + f.getUTCMonth() - s.getUTCMonth() : f.getUTCFullYear() - s.getUTCFullYear();
    first = Math.max(0, Math.floor(periods / rule.interval) - 1);
  }
  for (let k = first; k < first + MAX_STEPS && out.length < max; k += 1) {
    let batch = [];
    if (rule.freq === 'DAILY') {
      const t = start + k * rule.interval * DAY_MS;
      const d = new Date(t);
      if ((!weekdays.length || weekdays.includes(d.getUTCDay())) && (!rule.byMonth.length || rule.byMonth.includes(d.getUTCMonth() + 1))) batch = [t];
      if (t > stop) break;
    } else if (rule.freq === 'WEEKLY') {
      // 월요일에 시작하는 주
      const monday = start - ((s.getUTCDay() + 6) % 7) * DAY_MS + k * rule.interval * 7 * DAY_MS;
      batch = (weekdays.length ? weekdays : [s.getUTCDay()]).map((day) => monday + ((day + 6) % 7) * DAY_MS);
      if (monday > stop) break;
    } else {
      const months = rule.freq === 'YEARLY' ? (rule.byMonth.length ? rule.byMonth.map((m) => m - 1) : [s.getUTCMonth()]) : [s.getUTCMonth() + k * rule.interval];
      const year = rule.freq === 'YEARLY' ? s.getUTCFullYear() + k * rule.interval : s.getUTCFullYear();
      for (const month of months) {
        const head = new Date(Date.UTC(year, month, 1));
        if (rule.freq === 'MONTHLY' && rule.byMonth.length && !rule.byMonth.includes(head.getUTCMonth() + 1)) continue;
        for (const d of monthDays(head.getUTCFullYear(), head.getUTCMonth(), rule, s.getUTCDate())) batch.push(Date.UTC(head.getUTCFullYear(), head.getUTCMonth(), d) + timeOfDay);
      }
      if (Date.UTC(year, months[0], 1) > stop) break;
    }
    for (const t of [...new Set(batch)].sort((a, b) => a - b)) {
      if (t < start) continue;
      if (t > stop || out.length >= max) return out;
      out.push(t);
    }
  }
  return out;
}

/**
 * 기간 안의 일정을 날짜별로 펼친다. 끝나는 날이 from 이후이고 시작하는 날이 to 이전인 것.
 * @param {string} text  캘린더 파일의 글
 * @param {{from: string, to: string, max?: number}} o  'YYYY-MM-DD'(서울)
 * @returns {{uid: string, on_date: string, end_date: string|null, at_time: string|null, title: string, place: string, note: string}[]}
 */
export function expandEvents(text, { from, to, max = 500 }) {
  const events = parseEvents(text);
  const windowFrom = keyMs(from);
  const windowTo = keyMs(to) + DAY_MS - 1;
  // 한 번만 고친 되풀이: 같은 UID 의 그 차례를 빼고, 고친 것은 한 번짜리로 넣는다
  const overridden = new Map();
  for (const ev of events) {
    if (!ev.recurrenceId) continue;
    if (!overridden.has(ev.uid)) overridden.set(ev.uid, new Set());
    overridden.get(ev.uid).add(ev.recurrenceId.ms);
  }
  const out = [];
  for (const ev of events) {
    if (ev.cancelled) continue;
    const allDay = ev.start.allDay;
    // 길이: 끝이 없으면 하루 종일은 하루, 시각이 있으면 0
    const length = ev.end ? Math.max(0, ev.end.ms - ev.start.ms) : ev.duration ?? (allDay ? DAY_MS : 0);
    const starts = ev.rule && !ev.recurrenceId ? occurrences(ev.start.ms, ev.rule, windowTo, windowFrom - length) : [ev.start.ms];
    const skip = new Set([...(ev.recurrenceId ? [] : overridden.get(ev.uid) ?? []), ...ev.exdates]);
    for (const start of starts) {
      if (skip.has(start)) continue;
      // 마지막으로 걸치는 날: 하루 종일은 끝(다음 날 0시)의 전날, 시각이 있으면 끝나는 순간의 날(자정에 딱 끝나면 전날)
      const lastMs = Math.max(start, start + length - (allDay ? DAY_MS : length > 0 ? MIN_MS : 0));
      if (lastMs < windowFrom || start > windowTo) continue;
      const on = dateKey(start);
      const end = dateKey(lastMs);
      out.push({
        uid: ev.uid || '', on_date: on, end_date: end > on ? end : null, at_time: allDay ? null : timeKey(start),
        title: (ev.title || '(제목 없음)').replace(/\s+/g, ' ').slice(0, TITLE_MAX),
        place: (ev.place || '').replace(/\s+/g, ' ').slice(0, TITLE_MAX),
        note: (ev.note || '').slice(0, NOTE_MAX),
      });
    }
  }
  out.sort((a, b) => a.on_date.localeCompare(b.on_date) || (a.at_time ?? '').localeCompare(b.at_time ?? '') || a.title.localeCompare(b.title));
  return out.slice(0, max);
}

/** 서울의 오늘 'YYYY-MM-DD' 와 n일 뒤 */
export const seoulDay = (now = Date.now(), plus = 0) => dateKey(now + SEOUL_OFFSET_MIN * MIN_MS + plus * DAY_MS);

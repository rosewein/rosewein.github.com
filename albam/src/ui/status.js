// 대시보드: 알밤 + 말풍선(위층), 수유·기저귀·잠 세 칸(아래층), 오른쪽 위 구석(나이·지금).
// render(): 요약이 바뀌었을 때 / tick(): 0.6초마다(시계, 지난 시간, 캐릭터). 글이 그대로면 DOM 을 건드리지 않는다.
//
//   말풍선  배고파요…            ← 상태 문구(가장 급한 항목, chooseFocus)
//           12시간 35분          ← 그 항목의 지난 시간(가장 큰 글씨, 급하면 빨강)
//           마지막 수유 01:25    ← 무엇의 시간인지
//   칸      수유 / 2시간 35분 / 11:25 · 200ml    기저귀 / 1시간 10분 / 12:50 · 소변    잠 · 깬 지 / 3시간 20분 / 09:00~10:40

import { $, el } from './dom.js';
import { feedingNow, setRecordTypes, sleepingNow } from '../domain.js';
import { agoParts, formatClock, formatClockOn, formatToday } from '../time.js';
import { solidPlanFor, solidPieces, solidMealAt } from '../solid-plan.js';

/** 스프라이트 시트(sprites/albam.png)의 줄 순서. sprites.json 과 같다 */
const MOOD_ROW = { normal: 0, hungry: 1, sleep: 2, happy: 3 };
/** 스프라이트 한 칸(32px)을 3배로 그린다 */
const SPRITE_PX = 96;

/**
 * 나이 줄 조각(순수 함수): [[글, 값인가]]. 교정 나이가 없으면(예정일 전) 실제 나이만
 * @param {{day: number, months: number, days: number, corrected_months?: number|null, corrected_days?: number|null}} a
 */
/** 대시보드 나이 줄: 나이(또는 일정)와 오늘 이유식 메뉴를 이만큼씩 번갈아 띄운다 */
const SOLID_TURN_MS = 8000;

export function ageParts(a) {
  const parts = [[`D+${a.day}`, true], [' · ', false], [`${a.months}개월 ${a.days}일`, true]];
  if (a.corrected_months != null) parts.push([' · 교정 ', false], [`${a.corrected_months}개월 ${a.corrected_days}일`, true]);
  return parts;
}

/** 글이 바뀌었을 때만 고친다 */
function setText(node, text) {
  if (node && node.textContent !== text) node.textContent = text;
}

/** 'auto' 인데 수유 간격 기록이 이보다 적으면 180분. 시간대 간격이 PERIOD_MIN 보다 적으면 전체 간격으로 */
const HUNGRY_FALLBACK = 180;
const HUNGRY_MIN_SAMPLES = 10;
const PERIOD_MIN_SAMPLES = 6;
/** 마지막 수유 시각으로 나누는 시간대(config.js feedPeriods 가 없을 때). 저녁 수유 뒤에는 길게 잔다 */
export const DEFAULT_FEED_PERIODS = [{ from: 6, to: 18, label: '낮' }, { from: 18, to: 24, label: '저녁' }, { from: 0, to: 6, label: '새벽' }];

const inPeriod = (h, p) => (p.from <= p.to ? h >= p.from && h < p.to : h >= p.from || h < p.to);
/** 25% 값(Postgres percentile_cont 와 같은 선형 보간) */
function p25(values) {
  const v = [...values].sort((a, b) => a - b);
  const i = (v.length - 1) * 0.25;
  const lo = Math.floor(i);
  return v[lo] + (v[Math.min(lo + 1, v.length - 1)] - v[lo]) * (i - lo);
}

/**
 * "배고파요…" 기준(분, 순수 함수). 숫자면 그대로.
 * 'auto' 면 최근 14일 수유 간격(요약의 feed_gaps, 011) 중 마지막 수유와 같은 시간대(낮·저녁·새벽)에서 시작한 간격의
 * 25% 값(4번 중 3번은 이보다 늦게 먹음)을 10분 단위로. 그 시간대 간격이 적으면 전체 간격, 전체도 적으면 180.
 * @param {number|'auto'} setting  config.js hungryMinutes
 * @param {{feed_gaps?: [number, number][], feed_gap?: {n: number, p25: number|null}} | null | undefined} summary
 * @param {string|Date|null|undefined} lastFeedAt
 * @param {{from: number, to: number}[]} [periods]
 * @returns {{minutes: number, period: string|null}}
 */
export function hungryLimit(setting, summary, lastFeedAt, periods = DEFAULT_FEED_PERIODS) {
  if (typeof setting === 'number') return { minutes: setting, period: null };
  const round10 = (m) => Math.round(m / 10) * 10;
  const gaps = summary?.feed_gaps || [];
  if (gaps.length < HUNGRY_MIN_SAMPLES) {
    const old = summary?.feed_gap;   // 010 만 있는 서버
    return { minutes: old?.p25 && old.n >= HUNGRY_MIN_SAMPLES ? round10(old.p25) : HUNGRY_FALLBACK, period: null };
  }
  const period = lastFeedAt ? periods.find((p) => inPeriod(new Date(lastFeedAt).getHours(), p)) : null;
  const mine = period ? gaps.filter(([h]) => inPeriod(h, period)).map(([, g]) => g) : [];
  if (mine.length >= PERIOD_MIN_SAMPLES) return { minutes: round10(p25(mine)), period: period.label || null };
  return { minutes: round10(p25(gaps.map(([, g]) => g))), period: null };
}

/** 급한 항목의 말풍선 문구 */
export const FOCUS_TEXT = Object.freeze({ feed: '배고파요…', diaper: '기저귀 봐 주세요…', sleep: '졸려요…' });

/**
 * 말풍선과 표정이 따를 항목 고르기(순수 함수).
 * 기쁨(방금 저장) > 먹이는 중 > 자는 중(잠 기록이 열려 있음) > 잠(밤, 화면 꺼진 상태) > 급한 항목 > 밤 > 평온
 * 급한 항목: 지난 시간 ÷ 기준 시간(cfg.hungryMinutes(hungryLimit)·diaperMinutes·awakeMinutes)이 가장 크고 1 이상인 것 하나
 * @param {{happy?: boolean, feeding?: boolean, sleeping?: boolean, night?: boolean, nightAwake?: boolean,
 *          minutes: {feed?: number|null, diaper?: number|null, awake?: number|null},
 *          limits: {feed: number, diaper: number, awake: number}}} p
 * @returns {{mood: 'normal'|'hungry'|'sleep'|'happy', focus: 'feed'|'diaper'|'sleep', urgent: boolean, words: string}}
 */
export function chooseFocus({ happy = false, feeding = false, sleeping = false, night = false, nightAwake = false, minutes, limits }) {
  if (happy) return { mood: 'happy', focus: feeding ? 'feed' : sleeping ? 'sleep' : 'feed', urgent: false, words: '고마워요!' };
  if (feeding) return { mood: 'normal', focus: 'feed', urgent: false, words: '냠냠' };
  if (sleeping) return { mood: 'sleep', focus: 'sleep', urgent: false, words: '쿨쿨' };
  if (night && !nightAwake) return { mood: 'sleep', focus: 'feed', urgent: false, words: '쿨쿨' };
  let worst = null;
  for (const [key, limit] of [['feed', limits.feed], ['diaper', limits.diaper], ['sleep', limits.awake]]) {
    const m = key === 'sleep' ? minutes.awake : minutes[key];
    if (m == null || !limit) continue;
    const ratio = m / limit;
    if (ratio >= 1 && (!worst || ratio > worst.ratio)) worst = { key, ratio };
  }
  if (worst) return { mood: 'hungry', focus: worst.key, urgent: true, words: FOCUS_TEXT[worst.key] };
  if (night) return { mood: 'sleep', focus: 'feed', urgent: false, words: '쉿, 밤이에요' };
  return { mood: 'normal', focus: 'feed', urgent: false, words: '기분 좋아요' };
}

/**
 * 예전 이름(수유만 보던 때). 시험과 다른 곳에서 쓰던 그대로 기분만 돌려준다
 * @param {{happy: boolean, sleeping?: boolean, night: boolean, nightAwake: boolean, minutesSinceFeed: number|null, hungryMinutes: number}} p
 */
export function chooseMood({ happy, sleeping = false, night, nightAwake, minutesSinceFeed, hungryMinutes }) {
  return chooseFocus({ happy, sleeping, night, nightAwake, minutes: { feed: minutesSinceFeed }, limits: { feed: hungryMinutes, diaper: 0, awake: 0 } }).mood;
}

/** 기저귀 종류 짧게(칸이 좁아서) */
const DIAPER_SHORT = { pee: '소변', poo: '대변', both: '소+대' };

/**
 * 기저귀 칸 세부(순수 함수): "12:50 · 소변", 소변 뒤에 대변이 따로 있었으면 "12:50 소변 · 대 09:10".
 * 오늘이 아니면 날을 붙인다: "12:50 · 대 어제 09:10"(자리가 없어 '소변'을 뺀다), "어제 22:10 · 소+대".
 * 좁은 화면(compact, P4)에서는 "12:50 · 대 09:10", 오늘이 아니면 시각 없이 날만 "12:50 · 대 어제"(대 표시가 없는 앞 시각은 소변)
 * @param {{at: string, type: string} | null | undefined} diaper
 * @param {{at: string} | null | undefined} poo  마지막 대변(009)
 * @param {boolean} [compact]
 * @param {Date} [now]
 */
export function diaperDetail(diaper, poo, compact = false, now = new Date()) {
  if (!diaper) return '기록 없음';
  const at = formatClockOn(diaper.at, now, compact);
  if (diaper.type === 'pee' && poo) {
    const pooToday = formatClockOn(poo.at, now) === formatClock(poo.at);
    return `${at}${compact || !pooToday ? ' ·' : ' 소변 ·'} 대 ${formatClockOn(poo.at, now, compact)}`;
  }
  return `${at} · ${DIAPER_SHORT[diaper.type] || ''}`;
}

/** @param {import('../main.js').AppContext} ctx */
export function createStatusView(ctx) {
  const { state, cfg } = ctx;
  let frame = 0;

  function render() {
    const s = state.summary;
    setRecordTypes(s?.record_types);
    // 두 번째 쪽(타임라인) 머리줄: 오늘 합계, 미리 보기
    setText($('#today'), s ? `오늘 ${s.today?.feed_count ?? 0}회 · ${s.today?.feed_ml ?? 0}ml` : '');
    setText($('#demoNote'), ctx.api.demo ? '미리 보기' : '');
    renderAge(s?.age);
    renderConnection();
    tick();
  }

  /** 지난 시간 글 조각: 숫자는 크게, 단위는 작게. "방금", 기록 없으면 "—" */
  function renderAgo(box, from, now, { suffix = '', prefix = '' } = {}) {
    const parts = from ? agoParts(from, now) : [];
    const pre = parts.length ? prefix : '';   // "방금"·기록 없음에는 앞말을 안 붙인다
    const text = `${pre ? `${pre} ` : ''}${!from ? '—' : parts.length ? `${parts.map(([n, u]) => n + u).join(' ')}${suffix}` : '방금'}`;
    if (box.dataset.key === text) return;
    box.dataset.key = text;
    box.setAttribute('aria-label', text);
    if (!from || !parts.length) { box.replaceChildren(el('span', { className: from ? 'num' : 'none' }, text)); return; }
    // 앞말("먹은 지")은 작고 흐리게, "째"는 마지막 단위에 붙인다("20분째")
    box.replaceChildren(...(pre ? [el('span', { className: 'pre' }, pre)] : []),
      ...parts.flatMap(([n, unit], i) => [el('span', { className: 'num' }, n),
        el('span', { className: 'unit' }, i === parts.length - 1 ? unit + suffix : unit)]));
  }

  /** 오른쪽 위 구석 아랫줄: D+142 · 4개월 20일 · 교정 3개월 28일(시계 쪽과 같은 ageParts). 윗줄 지금 시각은 tick */
  function renderAge(age) {
    const box = $('#ageLine');
    const now = ctx.now();
    // 일정이 이틀 안으로 다가오면 나이 대신 그 일정: 예방접종 내일 · 헥사심 3차 외 3
    const appt = ctx.upcoming?.next(now) ?? null;
    // 이유식 식단표(src/solid-plan.js)에 오늘이 있으면 나이(또는 일정)와 번갈아 오늘 메뉴: 이유식 11시 애호박죽 + 오트밀 + 소고기, 단호박, 브로콜리(13시부터 15시 메뉴, 새 재료는 주황)
    const plan = solidPlanFor(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`);
    const menu = !!plan && Math.floor(now.getTime() / SOLID_TURN_MS) % 2 === 1;
    const key = JSON.stringify([age ?? null, appt, menu ? plan.day + solidMealAt(plan, now.getHours()).label : null]);
    if (box.dataset.key === key) return;
    box.dataset.key = key;
    if (menu) {
      const { label, meal } = solidMealAt(plan, now.getHours());
      box.replaceChildren(`${label} `, ...solidPieces(meal).map(([text, cls]) => el('span', { className: cls || 'val' }, text)));
      return;
    }
    if (appt) {
      box.replaceChildren(el('span', { className: 'val' }, `${appt.title} `), el('span', { className: 'acc' }, appt.left), appt.items ? ` · ${appt.items}` : '');
      return;
    }
    box.replaceChildren(...(age ? ageParts(age).map(([text, val]) => el('span', { className: val ? 'val' : '' }, text)) : []));
  }

  /** 구석의 못 보낸 기록 수, 연결 끊김. 문제 없으면 비운다 */
  function renderConnection() {
    const net = $('#net');
    const [text, cls] = state.pending ? [`대기 ${state.pending}건`, 'acc'] : state.stale ? ['연결 안 됨', 'warn'] : ['', ''];
    setText(net, text);
    net.className = `t9 ${cls}`.trim();
  }

  /** 큰 기록 버튼 하나(대시보드): 이름(버튼 글은 따로) + 덧말 / 지난 시간 / 시각·세부 */
  function renderRec(id, { more = '', from, suffix = '', detail, urgent }) {
    const btn = $(id);
    setText(btn.querySelector('.rMore'), more);
    renderAgo(btn.querySelector('.rBig'), from, ctx.now(), { suffix });
    setText(btn.querySelector('.rSub'), detail);
    btn.classList.toggle('urgent', !!urgent);
  }

  function tick() {
    const now = ctx.now();
    const s = state.summary;
    renderAge(s?.age);   // 이유식 메뉴와 번갈아 띄우느라 여기서도 부른다(바뀔 때만 다시 그린다)
    const feed = s?.last_feed;
    const diaper = s?.last_diaper;
    const sleep = s?.last_sleep;
    const sleeping = sleepingNow(s);
    const feeding = feedingNow(s);
    const mins = (at) => (at ? (now - new Date(at)) / 60000 : null);
    const pick = chooseFocus({
      happy: Date.now() < state.happyUntil,
      feeding: !!feeding,
      sleeping: !!sleeping,
      night: ctx.isNightTime(),
      nightAwake: ctx.isNightAwake(),
      minutes: { feed: mins(feed?.at), diaper: mins(diaper?.at), awake: sleep?.ended_at && !sleeping ? mins(sleep.ended_at) : null },
      limits: { feed: hungryLimit(cfg.hungryMinutes, s, feed?.at, cfg.feedPeriods).minutes, diaper: cfg.diaperMinutes, awake: cfg.awakeMinutes },
    });

    setText($('#clock'), formatClock(now));
    setText($('#today2'), formatToday(now, $('#stage').classList.contains('narrow')));
    $('#albam').style.backgroundPosition = `${-frame * SPRITE_PX}px ${-MOOD_ROW[pick.mood] * SPRITE_PX}px`;

    // 아래층 큰 버튼 셋(같은 형식). 버튼 글(수유/다 먹음, 잠/깼어요)은 아래에서 따로 바꾼다
    const urgent = pick.urgent ? pick.focus : null;
    const narrow = $('#stage').classList.contains('narrow');   // 좁은 칸: 오늘이 아닌 시각은 날만("어제")
    renderRec('#feedBtn', feeding
      ? { from: feeding.at, suffix: '째', detail: `${formatClock(feeding.at)}~${feed?.ml != null ? ` · ${feed.ml}ml` : ''}` }
      : { from: feed?.at, detail: feed ? `${formatClockOn(feed.at, now, narrow)}${feed.ml != null ? ` · ${feed.ml}ml` : ''}` : '기록 없음', urgent: urgent === 'feed' });
    renderRec('#diaperBtn', { from: diaper?.at, detail: diaperDetail(diaper, s?.last_poo, narrow, now), urgent: urgent === 'diaper' });
    renderRec('#sleepBtn', sleeping
      ? { from: sleeping.at, suffix: '째', detail: `${formatClock(sleeping.at)}~` }
      : sleep?.ended_at
        ? { more: '· 깬 지', from: sleep.ended_at, detail: `${formatClock(sleep.at)}~${formatClock(sleep.ended_at)}`, urgent: urgent === 'sleep' }
        : { from: null, detail: '기록 없음' });

    // 말풍선: 고른 항목 하나의 문구 / 지난 시간 / 이름표
    // [언제부터, 앞말, 이름표]. 앞말이 있어야 큰 숫자가 무엇의 시간인지 바로 읽힌다
    const bubble = { feed: feeding ? [feeding.at, '먹는 중', `먹이기 시작 ${formatClock(feeding.at)}`] : [feed?.at, '먹은 지', feed ? `마지막 수유 ${formatClockOn(feed.at, now)}` : '수유 기록 없음'],
      diaper: [diaper?.at, '기저귀 간 지', diaper ? `마지막 기저귀 ${formatClockOn(diaper.at, now)}` : '기저귀 기록 없음'],
      sleep: sleeping ? [sleeping.at, '잠든 지', `잠든 시각 ${formatClockOn(sleeping.at, now)}`] : [sleep?.ended_at, '깬 지', sleep?.ended_at ? `깬 시각 ${formatClockOn(sleep.ended_at, now)}` : '잠 기록 없음'] }[pick.focus];
    setText($('#bubbleText'), pick.words);
    renderAgo($('#elapsed'), bubble[0], now, { prefix: bubble[1] });
    setText($('#bubbleLabel'), bubble[2]);
    $('#bubble').classList.toggle('urgent', pick.urgent);
    $('#bubble').dataset.focus = pick.focus;

    // [잠] 버튼: 자는 중이면 "깼어요"
    const sleepBtn = $('#sleepBtn');
    if (sleepBtn.classList.contains('on') !== !!sleeping) {
      sleepBtn.classList.toggle('on', !!sleeping);
      sleepBtn.setAttribute('aria-label', sleeping ? '깼어요' : '잠들었어요');
      $('#sleepBtnText').textContent = sleeping ? '깼어요' : '잠';
    }
    // [수유] 버튼: 먹이는 중이면 "다 먹음"
    const feedBtn = $('#feedBtn');
    if (feedBtn.classList.contains('feeding') !== !!feeding) {
      feedBtn.classList.toggle('feeding', !!feeding);
      $('#feedBtnText').textContent = feeding ? '다 먹음' : '수유';
      feedBtn.setAttribute('aria-label', feeding ? '다 먹음' : '수유');
    }
  }

  /** 캐릭터 두 칸 애니메이션 */
  function nextFrame() { frame ^= 1; tick(); }

  return { render, tick, nextFrame };
}

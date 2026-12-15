// 화면 쪽 통신 창구. 화면은 여기 있는 함수만 부른다.
//   getSummary()  요약 읽기
//   addEvent()    기록 추가
//   cancelEvent() 저장 직후 취소, 기록 지우기(지우지 않고 취소 표시)
//   updateEvent() 기록 고치기(시각·끝·양·기저귀 종류). 이전 값은 서버가 내역에 남긴다
//   updateFeedAmounts() 수유량 빠른 선택 바꾸기
//   endSleep()    자는 중인 잠에 끝 시각 넣기(깼어요), null 이면 되돌리기
//   getStats()    날짜별 통계(통계 화면)
//   getTimeline() 최근 며칠 기록(타임라인 쪽)
//   getMeasures() 측정 기록(체중·키): 지난번 값, 성장 백분위
//   getDay()      하루 기록(개인 폰 화면의 기록 쪽)
//   getUpcoming() 다가오는 일정(예방접종 예약 등)
//   getPhrases() · addPhrase() · removePhrase()  자주 쓰는 문구(기록에 눌러서 붙이는 메모)
//   getTodos() · setTodo() · doneTodo() · againTodo() · cancelTodo()  할 일(한 번짜리 + 되풀이), getTodoDay() 그날 끝낸 할 일
//   getGoods() · getGoodsLog() · setGoods() · goodsMove() · cancelGoodsMove() · cancelGoods()  집안 물건 재고(supabase/041)
//   getStock() · setStockItem() · stockMove() · stockArrive() · useStockItem() · cancelStockItem() · setStockDays()  재고(기저귀: 남은 수, 주문할 날)
//   getCalendars() · setCalendar() · removeCalendar() · syncCalendars()  아이폰 캘린더 일정 가져오기(공개 캘린더 주소)
// 기기를 바꿀 때(개인 폰, ESP32) 다시 짜야 하는 범위를 이 폴더로 줄이려는 것이다.
// 미리 보기(?demo)도 이 함수를 그대로 쓰고, Supabase 대신 demo.js 의 가짜 서버만 끼운다.
// 그래서 미리 보기에서도 오프라인 저장·"대기 n건"·다시 보내기가 실제와 똑같이 동작한다.

import { AuthError, NetworkError } from './errors.js';
import { SupabaseRest } from './supabase-rest.js';
import { createQueue } from './queue.js';
import { applyPending, findLocalDuplicate } from './pending.js';

export { AuthError, NetworkError };

const DEFAULT_DUP_WINDOW_MIN = 10;

/** @typedef {import('../domain.js').CareEvent} CareEvent */
/** @typedef {import('../domain.js').Summary} Summary */

/**
 * care_stats() 의 하루. 베이비타임 과거 기록 + 거실 화면 기록
 * @typedef {Object} DayStat
 * @property {string} day   YYYY-MM-DD(서울)
 * @property {number} feed_count
 * @property {number} feed_ml
 * @property {number} [solid_count]  이유식 횟수(supabase/027 부터)
 * @property {number} [solid_ml]     이유식 양
 * @property {number} diaper_total
 * @property {number} diaper_pee
 * @property {number} diaper_poo
 * @property {number} diaper_both
 * @property {number} nap_min     낮잠(시작한 날)
 * @property {number} night_min   밤잠(깨는 아침의 날)
 * @property {number} sleep_min   낮잠 + 밤잠
 */

/**
 * @typedef {Object} SummaryResult
 * @property {(Summary & {_received_at?: number})|null} summary  못 보낸 기록까지 얹은 요약
 * @property {boolean} stale      서버에서 못 받고 마지막으로 받은 것을 보여 주는 중
 * @property {number} pending     못 보낸 기록 수
 * @property {Error} [error]
 */

/**
 * @typedef {Object} AddResult
 * @property {'saved'|'queued'|'confirm'} status  queued: 기기 안에 쌓아 둠 / confirm: 비슷한 기록이 있어 저장 안 함
 * @property {string} id
 * @property {Object} [existing]   confirm 일 때 이미 있는 기록
 */

/**
 * @typedef {Object} CareApi
 * @property {() => boolean} isConfigured
 * @property {() => boolean} isLoggedIn
 * @property {() => string} email
 * @property {(fn: () => void) => () => void} onChange   못 보낸 기록 수나 로그인 상태가 바뀔 때
 * @property {(email: string, password: string) => Promise<void>} signIn
 * @property {() => void} signOut
 * @property {() => Promise<number>} pendingCount
 * @property {() => Promise<void>} flush                 못 보낸 기록 다시 보내기
 * @property {() => Promise<SummaryResult>} getSummary
 * @property {(ev: CareEvent, opts?: {force?: boolean}) => Promise<AddResult>} addEvent
 * @property {(id: string) => Promise<{status: string}>} cancelEvent
 * @property {(id: string, patch: {occurred_at?: Date, ended_at?: Date|null, amount_ml?: number, detail?: Object}) => Promise<{status: 'saved'|'queued'|'not_found', id: string}>} updateEvent
 * @property {(amounts: number[]) => Promise<{status: 'saved'|'queued', feed_amounts: number[]}>} updateFeedAmounts
 * @property {(days?: number) => Promise<DayStat[]>} getStats   최근 n일 날짜별 통계. 연결이 안 되면 NetworkError
 * @property {(days?: number) => Promise<import('../ui/timeline.js').TimelineEvent[]>} getTimeline  최근 n일 기록(시각 순)
 * @property {(limit?: number) => Promise<{on_date: string, title: string, items: string[], at_time: string|null, days_left: number}[]>} getUpcoming  다가오는 일정, 가까운 순
 * @property {() => Promise<{baby: object|null, measures: {kind: string, at: string, value: number}[]}>} getMeasures  측정 기록(체중·키)과 아기 생일·예정일·성별
 * @property {(id: string, endedAt: Date|null) => Promise<{status: 'saved'|'queued'|'not_found', id: string}>} endSleep
 */

/**
 * 서버 쪽 창구. SupabaseRest 와 demo.js 의 DemoServer 가 이 모양이다.
 * @typedef {Object} Transport
 * @property {boolean} configured
 * @property {boolean} loggedIn
 * @property {{email: string}|null} session
 * @property {() => void} onSessionChange
 * @property {(email: string, password: string) => Promise<void>} signIn
 * @property {() => void} signOut
 * @property {(name: string, args?: Object) => Promise<any>} rpc   연결 문제는 NetworkError, 로그인 문제는 AuthError
 * @property {(name: string, body?: Object) => Promise<any>} fn    Edge Function 부르기
 */

/** 기기 안에 남기는 것들의 이름. 실제와 미리 보기가 섞이지 않게 따로 쓴다 */
export const STORAGE = {
  real: { queueDb: 'albam', summaryKey: 'albam.summary' },
  demo: { queueDb: 'albam-demo', summaryKey: 'albam.demo.summary' },
};

/**
 * @param {{supabaseUrl: string, supabaseAnonKey: string}} cfg
 * @param {{transport?: Transport, storage?: {queueDb: string, summaryKey: string}}} [opts]  미리 보기·시험용
 * @returns {CareApi}
 */
export function createApi(cfg, { transport, storage = STORAGE.real } = {}) {
  const rest = transport ?? new SupabaseRest({ url: cfg.supabaseUrl, anonKey: cfg.supabaseAnonKey });
  const queue = createQueue(storage.queueDb);
  const SUMMARY_CACHE_KEY = storage.summaryKey;
  const listeners = new Set();
  const notify = () => listeners.forEach((fn) => fn());
  rest.onSessionChange = notify;
  let flushing = null;

  // ── 요약 캐시: 연결이 끊겼을 때 마지막으로 받은 요약을 보여 주려고 ──
  const readCache = () => { try { return JSON.parse(localStorage.getItem(SUMMARY_CACHE_KEY) || 'null'); } catch (e) { return null; } };
  const writeCache = (s) => { try { localStorage.setItem(SUMMARY_CACHE_KEY, JSON.stringify(s)); } catch (e) { /* 캐시는 없어도 됨 */ } };

  /** 쌓인 기록을 순서대로 보낸다. 연결이 안 되면 거기서 멈추고 다음에 다시 */
  function flush() {
    flushing ??= (async () => {
      for (const item of await queue.all()) {
        try {
          if (item.op === 'add') {
            // 기기 안에서 이미 확인을 거쳤거나, 확인할 수 없던 기록이므로 force
            await rest.rpc('care_add_event', { p: { ...item.payload, force: true } });
          } else if (item.op === 'cancel') {
            await rest.rpc('care_cancel_event', { p_id: item.id });
          } else if (item.op === 'feed_amounts') {
            await rest.rpc('care_set_feed_amounts', { p_amounts: item.amounts });
          } else if (item.op === 'update') {
            await rest.rpc('care_update_event', { p: { ...item.patch, id: item.id } });
          } else if (item.op === 'sleep_end') {
            await rest.rpc('care_set_sleep_end', { p_id: item.id, p_ended_at: item.ended_at });
          }
          await queue.remove(item.seq);
        } catch (e) {
          if (e instanceof NetworkError || e instanceof AuthError) break;
          // 서버가 받지 않는 기록(형식 오류 등)은 계속 막고 있지 않게 버린다
          console.error('queued item rejected by server, dropped', item, e);
          await queue.remove(item.seq);
        }
      }
      notify();
    })().finally(() => { flushing = null; });
    return flushing;
  }

  /** 쌓인 게 있으면 먼저 보내 보고, 남은 것을 돌려준다 */
  async function flushThenList() {
    const before = await queue.all();
    if (!before.length || !navigator.onLine) return before;
    await flush().catch(() => {});
    return queue.all();
  }

  /** 연결이 안 될 때: 기기 안에서 비슷한 기록을 확인하고 쌓아 둔다 */
  async function enqueueAdd(payload, force) {
    if (!force) {
      const view = applyPending(readCache(), await queue.all());
      const windowMin = view.settings?.dup_window_minutes ?? DEFAULT_DUP_WINDOW_MIN;
      const existing = findLocalDuplicate(view, payload, windowMin);
      if (existing) return { status: 'confirm', id: payload.id, existing, local: true };
    }
    await queue.push({ op: 'add', id: payload.id, payload, created: Date.now() });
    notify();
    return { status: 'queued', id: payload.id };
  }

  return {
    isConfigured: () => rest.configured,
    isLoggedIn: () => rest.loggedIn,
    email: () => rest.session?.email || '',
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    signIn: (email, password) => rest.signIn(email, password),
    signOut: () => rest.signOut(),
    pendingCount: async () => (await queue.all()).length,
    flush,
    /** 호출어 시험 기록(supabase/012). 못 보내면 버린다(기록이 아니라 인식 품질을 보려는 것) */
    logVoice: (p) => (rest.loggedIn ? rest.rpc('care_voice_log', { p }).catch(() => null) : Promise.resolve(null)),

    async getSummary() {
      const pending = await flushThenList();
      try {
        const summary = await rest.rpc('care_summary');
        summary._received_at = Date.now();
        writeCache(summary);
        return { summary: applyPending(summary, pending), stale: false, pending: pending.length };
      } catch (error) {
        if (error instanceof AuthError && !rest.loggedIn) throw error;
        const cached = readCache();
        return { summary: cached && applyPending(cached, pending), stale: true, pending: pending.length, error };
      }
    },

    async addEvent(ev, { force = false } = {}) {
      const payload = toPayload(ev);
      // 앞서 못 보낸 기록이 남아 있으면 순서를 지키려고 이것도 뒤에 쌓는다
      const pending = await flushThenList();
      if (!navigator.onLine || pending.length) return enqueueAdd(payload, force);
      try {
        const result = await rest.rpc('care_add_event', { p: { ...payload, force } });
        return { ...result, id: payload.id };
      } catch (e) {
        if (e instanceof NetworkError) return enqueueAdd(payload, force);
        throw e;
      }
    },

    async cancelEvent(id) {
      // 아직 못 보낸 기록이면 쌓인 곳에서 빼기만 하면 된다
      const unsent = (await queue.all()).find((i) => i.op === 'add' && i.id === id);
      if (unsent) {
        await queue.remove(unsent.seq);
        notify();
        return { status: 'cancelled', id };
      }
      try {
        return await rest.rpc('care_cancel_event', { p_id: id });
      } catch (e) {
        if (!(e instanceof NetworkError)) throw e;
        await queue.push({ op: 'cancel', id, created: Date.now() });
        notify();
        return { status: 'queued', id };
      }
    },

    getStats: (days = 7) => rest.rpc('care_stats', { p_days: days }),
    getTimeline: (days = 3) => rest.rpc('care_timeline', { p_days: days }),
    getMeasures: () => rest.rpc('care_measures', {}),
    getDay: (day) => rest.rpc('care_day', { p_day: day }),
    getUpcoming: (limit = 5) => rest.rpc('care_upcoming', { p_limit: limit }),
    // 자주 쓰는 문구(supabase/016). 더하기·지우기는 연결돼 있을 때만(쌓아 두지 않는다)
    getPhrases: () => rest.rpc('care_phrases', {}),
    addPhrase: (kind, text) => rest.rpc('care_add_phrase', { p_kind: kind, p_text: text }),
    removePhrase: (id) => rest.rpc('care_remove_phrase', { p_id: id }),
    // 설정(개인 폰 화면): 일정 넣기·고치기·지우기(015), 더 넣기 버튼 보임·순서(018). 연결돼 있을 때만
    getVaccines: () => rest.rpc('care_vaccines', {}),
    getAppointments: (pastDays = 14) => rest.rpc('care_appointments', { p_past_days: pastDays }),
    setAppointment: (p) => rest.rpc('care_set_appointment', { p }),
    cancelAppointment: (id) => rest.rpc('care_cancel_appointment', { p_id: id }),
    // 할 일(028): 목록, 넣기·고치기, 끝냄/되돌리기, 지우기. 연결돼 있을 때만(쌓아 두지 않는다)
    getTodos: () => rest.rpc('care_todos', {}),
    // 그날 끝낸 할 일(036): '오늘 한눈에' 막대
    getTodoDay: (day) => rest.rpc('care_todo_day', { p_day: day }),
    setTodo: (p) => rest.rpc('care_set_todo', { p }),
    doneTodo: (id, done = true) => rest.rpc('care_done_todo', { p_id: id, p_done: done }),
    againTodo: (id) => rest.rpc('care_again_todo', { p_id: id }),
    // 끝낸 때 고치기(039): 가장 최근 끝냄 기록의 시각
    setTodoDoneAt: (id, at) => rest.rpc('care_set_todo_done_at', { p_id: id, p_at: at }),
    cancelTodo: (id) => rest.rpc('care_cancel_todo', { p_id: id }),
    // 재고(supabase/031). 할 일처럼 연결돼 있을 때만 바꾼다(쌓아 두지 않는다)
    getStock: () => rest.rpc('care_stock', {}),
    setStockItem: (p) => rest.rpc('care_set_stock_item', { p }),
    stockMove: (p) => rest.rpc('care_stock_move', { p }),
    stockArrive: (id, arrived = true) => rest.rpc('care_stock_arrive', { p_id: id, p_arrived: arrived }),
    useStockItem: (id) => rest.rpc('care_use_stock_item', { p_id: id }),
    cancelStockItem: (id) => rest.rpc('care_cancel_stock_item', { p_id: id }),
    setStockDays: (lead, spare) => rest.rpc('care_set_stock_days', { p_lead: lead, p_spare: spare }),
    getGoods: () => rest.rpc('care_goods', {}),
    getGoodsLog: (id) => rest.rpc('care_goods_log', { p_id: id }),
    setGoods: (p) => rest.rpc('care_set_goods', { p }),
    goodsMove: (p) => rest.rpc('care_goods_move', { p }),
    cancelGoodsMove: (id, cancel = true) => rest.rpc('care_cancel_goods_move', { p_id: id, p_cancel: cancel }),
    cancelGoods: (id) => rest.rpc('care_cancel_goods', { p_id: id }),
    // 아이폰 캘린더(029): 연결한 캘린더, 연결·고치기, 끊기, 지금 가져오기(Edge Function care-calendar). 연결돼 있을 때만
    getCalendars: () => rest.rpc('care_calendars', {}),
    setCalendar: (p) => rest.rpc('care_set_calendar', { p }),
    removeCalendar: (id) => rest.rpc('care_remove_calendar', { p_id: id }),
    syncCalendars: (force = false) => rest.fn('care-calendar', { force }),
    showRecordType: (key, show) => rest.rpc('care_show_record_type', { p_key: key, p_show: show }),
    orderRecordTypes: (keys) => rest.rpc('care_order_record_types', { p_keys: keys }),
    // 새 기록 알림(024): 서버 공개 열쇠, 이 기기의 구독 넣기·빼기, 시험 알림. 연결돼 있을 때만
    pushKey: () => rest.rpc('care_push_public_key', {}),
    pushSubscribe: (row) => rest.rpc('care_push_subscribe', { p: row }),
    pushUnsubscribe: (endpoint) => rest.rpc('care_push_unsubscribe', { p_endpoint: endpoint }),
    pushTest: (endpoint) => rest.rpc('care_push_test', { p_endpoint: endpoint }),

    async updateEvent(id, patch) {
      const iso = (d) => (d instanceof Date ? d.toISOString() : d);
      const p = {};
      if (patch.occurred_at) p.occurred_at = iso(patch.occurred_at);
      if ('ended_at' in patch) p.ended_at = patch.ended_at ? iso(patch.ended_at) : null;
      if (patch.amount_ml != null) p.amount_ml = patch.amount_ml;
      if (patch.value_num != null) p.value_num = patch.value_num;
      if (patch.detail) p.detail = patch.detail;
      const pending = await flushThenList();
      if (navigator.onLine && !pending.length) {
        try {
          return await rest.rpc('care_update_event', { p: { ...p, id } });
        } catch (e) {
          if (!(e instanceof NetworkError)) throw e;
        }
      }
      await queue.push({ op: 'update', id, patch: p, created: Date.now() });
      notify();
      return { status: 'queued', id };
    },

    async endSleep(id, endedAt) {
      const ended_at = endedAt instanceof Date ? endedAt.toISOString() : endedAt;
      // 잠 시작이 아직 안 보내졌거나 앞에 쌓인 게 있으면 순서를 지키려고 뒤에 쌓는다
      const pending = await flushThenList();
      if (navigator.onLine && !pending.length) {
        try {
          return await rest.rpc('care_set_sleep_end', { p_id: id, p_ended_at: ended_at });
        } catch (e) {
          if (!(e instanceof NetworkError)) throw e;
        }
      }
      await queue.push({ op: 'sleep_end', id, ended_at, created: Date.now() });
      notify();
      return { status: 'queued', id };
    },

    async updateFeedAmounts(amounts) {
      const clean = [...new Set(amounts)].sort((a, b) => a - b);
      const pending = await flushThenList();
      if (navigator.onLine && !pending.length) {
        try {
          return await rest.rpc('care_set_feed_amounts', { p_amounts: clean });
        } catch (e) {
          if (!(e instanceof NetworkError)) throw e;
        }
      }
      // 연결이 안 되면 기록처럼 쌓아 두었다가 보낸다. 그동안 화면은 새 양을 쓴다(pending.js)
      await queue.push({ op: 'feed_amounts', id: `feed_amounts:${Date.now()}`, amounts: clean, created: Date.now() });
      notify();
      return { status: 'queued', feed_amounts: clean };
    },
  };
}

/** 화면의 기록 → care_add_event 입력. id 가 없으면 여기서 만든다 */
function toPayload(ev) {
  const iso = (d) => (d instanceof Date ? d.toISOString() : d);
  const p = {
    id: ev.id || crypto.randomUUID(),
    kind: ev.kind,
    occurred_at: iso(ev.occurred_at || new Date()),
    detail: ev.detail || {},
    source: ev.source || 'living_room_touch',
  };
  if (ev.ended_at) p.ended_at = iso(ev.ended_at);
  if (ev.amount_ml != null) p.amount_ml = ev.amount_ml;
  if (ev.value_num != null) p.value_num = ev.value_num;
  if (ev.voice_text) p.voice_text = ev.voice_text;
  return p;
}

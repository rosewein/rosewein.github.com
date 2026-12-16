// 미리 보기(?demo). 진짜 통신 창구(index.js)에 Supabase 대신 이 가짜 서버를 끼운다.
// 그래서 오프라인 저장, "대기 n건", 다시 연결되면 보내기까지 실제와 똑같이 동작한다.
// 가짜 서버의 기록은 이 기기의 localStorage 에만 있고, 기기 안 큐·캐시도 실제와 다른 이름을 쓴다.
// 규칙은 supabase/*.sql 의 함수를 흉내 낸다.

import { createApi, STORAGE } from './index.js';
import { DEFAULT_RECORD_TYPES } from '../domain.js';
import { NetworkError } from './errors.js';
import { addDays, firstDue, dueAfterDone } from '../todos.js';
import { goodsRow, walkGoods } from '../goods.js';

const EVENTS_KEY = 'albam.demo.events';
const AMOUNTS_KEY = 'albam.demo.feedAmounts';
const DEFAULT_FEED_AMOUNTS = [200, 230, 270];
const DUP_WINDOW_MIN = 10;
const RECENT_LIMIT = 8;

/** 미리 보기 아기. 나이 규칙은 supabase/006 의 care_age 와 같다(태어난 날 D+1, 개월 뒤 남은 날 +1) */
const DEMO_BABY = { name: '세훈', nickname: '알밤', birth_date: '2026-06-18', due_date: '2026-07-10' };
function monthsDays(on, from) {
  let m = (on.getFullYear() - from.getFullYear()) * 12 + on.getMonth() - from.getMonth();
  const plus = (n) => { const d = new Date(from); d.setMonth(d.getMonth() + n); if (d.getDate() !== from.getDate()) d.setDate(0); return d; };
  if (plus(m) > on) m -= 1;
  return [m, Math.round((on - plus(m)) / 86400000) + 1];
}
function ageOn(now, baby) {
  const on = new Date(now); on.setHours(0, 0, 0, 0);
  const day = (s) => { const [y, mo, d] = s.split('-').map(Number); return new Date(y, mo - 1, d); };
  const birth = day(baby.birth_date);
  const due = day(baby.due_date);
  const [months, days] = monthsDays(on, birth);
  const [cm, cd] = monthsDays(on, due);
  return { day: Math.round((on - birth) / 86400000) + 1, months, days, corrected_day: Math.round((on - due) / 86400000) + 1, corrected_months: cm, corrected_days: cd };
}

const minutesAgo = (n) => new Date(Date.now() - n * 60000).toISOString();

function sampleEvents() {
  const ev = (kind, min, extra = {}) => ({ id: crypto.randomUUID(), kind, occurred_at: minutesAgo(min), detail: {}, ...extra });
  return [
    ev('feed', 155, { amount_ml: 200 }),
    ev('diaper', 70, { detail: { type: 'pee' } }),
    ev('feed', 330, { amount_ml: 200 }),
    ev('feed', 520, { amount_ml: 170 }),
    ev('sleep', 300, { ended_at: minutesAgo(200) }),
  ];
}

/** 지난날의 예시 하루(통계의 주간 시간표를 미리 볼 때). 기록이 없는 최근 6일에만 쓰고 저장하지 않는다 */
function sampleDay(from) {
  const seed = (from.getDate() * 37) % 7;
  const at = (h, m = 0) => new Date(from.getTime() + (h * 60 + m + seed * 4) * 60000).toISOString();
  const ev = (kind, h, m, extra = {}) => ({ id: `demo-${from.getDate()}-${kind}-${h}`, kind, occurred_at: at(h, m), detail: {}, ...extra });
  return [
    ev('sleep', -3, 30, { ended_at: at(6, 10) }),
    ...[[6, 20], [10, 0], [13, 40], [17, 10], [19, 50]].map(([h, m]) => ev('feed', h, m, { amount_ml: 200, ended_at: at(h, m + 12) })),
    ...[[6, 40, 'pee'], [9, 10, 'poo'], [12, 30, 'pee'], [15, 20, 'pee'], [18, 0, 'both'], [20, 5, 'pee']].map(([h, m, type]) => ev('diaper', h, m, { detail: { type } })),
    ev('sleep', 8, 0, { ended_at: at(9, 0) }), ev('sleep', 11, 30, { ended_at: at(13, 10) }), ev('sleep', 15, 40, { ended_at: at(16, 30) }),
    ev('bath', 19, 20, { ended_at: at(19, 35) }),
    ev('sleep', 20, 30, { ended_at: at(30, 10) }),
  ].sort((a, b) => new Date(a.occurred_at) - new Date(b.occurred_at));
}

/** Supabase 함수 세 개를 흉내 내는 가짜 서버. 기기가 오프라인이면 NetworkError 를 던진다 */
class DemoServer {
  configured = true;
  loggedIn = true;
  session = { email: 'demo' };
  onSessionChange = () => {};
  /** 설정에서 바꾼 일정·기록 종류: 미리 보기라 새로 고치면 처음으로 */
  appointments = null;
  types = DEFAULT_RECORD_TYPES;
  /** 자주 쓰는 문구: 미리 보기라 새로 고치면 처음으로 */
  phrases = [{ id: 'p1', kind: 'feed', text: '유산균' }, { id: 'p2', kind: 'feed', text: '비타민D' }, { id: 'p3', kind: 'bath', text: '보습로션' }];

  /** 할 일: 미리 보기라 새로 고치면 처음으로. 규칙은 supabase/028 을 흉내 낸다 */
  todos = null;
  todoLog = [];
  /** 재고: 미리 보기라 새로 고치면 처음으로. 규칙은 supabase/031 을 흉내 낸다 */
  stock = null;
  stockDays = { lead_days: 2, spare_days: 3 };
  /** 집안 물건: 미리 보기라 새로 고치면 처음으로. 규칙은 supabase/041 을 흉내 낸다 */
  goods = null;
  /** 연결한 캘린더: 미리 보기라 진짜로 읽지는 않고, 연결하면 닷새 뒤 '가족 모임'(이틀 동안) 하나가 생긴다 */
  calendars = [];

  constructor() {
    this.events = this.load() ?? sampleEvents();
    this.save();
  }

  async signIn() {}
  signOut() { this.events = sampleEvents(); this.save(); }

  /** Edge Function 흉내: 캘린더 가져오기는 가져온 때만 찍는다 */
  async fn(name) {
    if (!navigator.onLine) throw new NetworkError('offline (demo)');
    if (name !== 'care-calendar') throw new Error(`unknown function ${name}`);
    const fresh = this.calendars.filter((c) => !c.synced_at);
    this.calendars = this.calendars.map((c) => ({ ...c, synced_at: new Date().toISOString(), count: 2 }));
    return { synced: fresh.length, failed: 0 };
  }

  async rpc(name, args = {}) {
    if (!navigator.onLine) throw new NetworkError('offline (demo)');
    switch (name) {
      case 'care_summary': return this.summary();
      case 'care_add_event': return this.addEvent(args.p);
      case 'care_cancel_event': return this.cancelEvent(args.p_id);
      case 'care_set_feed_amounts': return this.setFeedAmounts(args.p_amounts);
      case 'care_stats': return this.stats(args.p_days);
      case 'care_update_event': return this.updateEvent(args.p);
      case 'care_timeline': return this.timeline(args.p_days);
      case 'care_measures': return this.measures();
      case 'care_day': return this.day(args.p_day);
      case 'care_upcoming': return this.withCalendar(this.upcoming());
      case 'care_appointments': return this.withCalendar(this.upcoming());
      case 'care_vaccines': {
        const ago = (days, text) => ({ id: `v-${days}-${text}`, at: minutesAgo(days * 1440), text, hospital: null });
        const sample = [ago(149, 'B형간염 1차'), ago(130, 'BCG'), ago(88, '헥사심 1차'), ago(88, '폐렴구균 1차'), ago(88, '로타텍 1차'), ago(46, 'RSV 항체 주사'), ago(25, '헥사심 2차'), ago(25, '폐렴구균 2차'), ago(25, '로타텍 2차')];
        const mine = this.live().filter((e) => e.kind === 'vaccine').map((e) => ({ id: e.id, at: e.occurred_at, text: e.detail?.memo || e.detail?.vaccine || '', hospital: e.detail?.hospital ?? null }));
        const checkups = this.live().filter((e) => e.kind === 'checkup').map((e) => ({ id: e.id, at: e.occurred_at, text: e.detail?.memo || '' }));
        return { baby: { birth_date: DEMO_BABY.birth_date, sex: 'boy' }, records: [...sample, ...mine], checkups: [{ id: 'c1', at: minutesAgo(128 * 1440), text: '1차' }, ...checkups] };
      }
      case 'care_set_appointment': {
        const id = args.p.id || crypto.randomUUID();
        this.appointments = [...this.upcoming().filter((a) => a.id !== id), { at_time: null, place: null, note: null, items: [], ...args.p, at_time: args.p.at_time || null, place: args.p.place || null, id }];
        return { status: 'saved', id };
      }
      case 'care_cancel_appointment':
        this.appointments = this.upcoming().filter((a) => a.id !== args.p_id);
        return { status: 'cancelled', id: args.p_id };
      case 'care_show_record_type':
        this.types = this.types.map((t) => (t.key === args.p_key ? { ...t, in_more: args.p_show } : t));
        return { status: 'saved', key: args.p_key };
      case 'care_order_record_types': {
        const order = args.p_keys;
        const rank = (t) => (order.includes(t.key) ? order.indexOf(t.key) + 3 : ['feed', 'diaper', 'sleep'].indexOf(t.key));
        this.types = [...this.types].sort((a, b) => rank(a) - rank(b));
        return { status: 'saved' };
      }
      case 'care_phrases': return this.phrases;
      case 'care_add_phrase': {
        const text = String(args.p_text || '').trim();
        const had = this.phrases.find((p) => p.kind === args.p_kind && p.text === text);
        if (had) return { status: 'exists', id: had.id };
        const id = crypto.randomUUID();
        this.phrases = [...this.phrases, { id, kind: args.p_kind, text }];
        return { status: 'saved', id };
      }
      case 'care_remove_phrase':
        this.phrases = this.phrases.filter((p) => p.id !== args.p_id);
        return { status: 'removed', id: args.p_id };
      case 'care_calendars': return this.calendars.map(({ url, ...c }) => ({ ...c, host: url.replace(/^https:\/\/([^/:]+).*$/, '$1') }));
      case 'care_set_calendar': {
        const url = String(args.p.url || '').trim().replace(/^webcal:\/\//i, 'https://');
        const old = this.calendars.find((c) => c.id === args.p.id);
        if (!String(args.p.name || '').trim() || (url ? !/^https:\/\/\S+$/.test(url) : !old)) throw new Error('bad_calendar');
        const id = old?.id || crypto.randomUUID();
        const next = { id, name: args.p.name.trim(), url: url || old.url, synced_at: url && url !== old?.url ? null : old?.synced_at ?? null, error: null, count: url && url !== old?.url ? 0 : old?.count ?? 0 };
        this.calendars = [...this.calendars.filter((c) => c.id !== id), next];
        return { status: 'saved', id };
      }
      case 'care_remove_calendar':
        this.calendars = this.calendars.filter((c) => c.id !== args.p_id);
        return { status: 'removed', id: args.p_id };
      case 'care_todos': return this.todoList();
      case 'care_todo_day': return this.todoDay();
      case 'care_set_todo': return this.setTodo(args.p);
      case 'care_done_todo': return this.doneTodo(args.p_id, args.p_done ?? true);
      case 'care_again_todo': return this.againTodo(args.p_id);
      case 'care_set_todo_done_at': return this.setTodoDoneAt(args.p_id, args.p_at);
      case 'care_cancel_todo':
        this.todoList();
        this.todos = this.todos.filter((t) => t.id !== args.p_id);
        return { status: 'cancelled', id: args.p_id };
      case 'care_stock': return this.stockList();
      case 'care_set_stock_item': return this.setStockItem(args.p);
      case 'care_stock_move': {
        const item = this.stockItems().find((i) => i.id === args.p.item_id);
        if (!item) return { status: 'not_found', id: args.p.item_id };
        const id = crypto.randomUUID();
        item.moves.push({ id, type: args.p.type, qty: args.p.qty, at: new Date().toISOString() });
        return { status: 'saved', id };
      }
      case 'care_stock_arrive': {
        const move = this.stockItems().flatMap((i) => i.moves).find((m) => m.id === args.p_id && m.type === (args.p_arrived === false ? 'in' : 'order'));
        if (!move) return { status: 'not_found', id: args.p_id };
        Object.assign(move, args.p_arrived === false ? { type: 'order' } : { type: 'in', at: new Date().toISOString() });
        return { status: args.p_arrived === false ? 'undone' : 'arrived', id: args.p_id };
      }
      case 'care_use_stock_item': {
        const item = this.stockItems().find((i) => i.id === args.p_id);
        if (!item) return { status: 'not_found', id: args.p_id };
        if (item.state === 'using') return { status: 'already', id: args.p_id };
        for (const old of this.stock.filter((i) => i.kind === item.kind && i.state === 'using')) {
          old.moves.push({ id: crypto.randomUUID(), type: 'count', qty: Math.max(0, this.stockQty(old).qty), at: new Date().toISOString() });
          Object.assign(old, { state: 'waiting', used_from: null });
        }
        Object.assign(item, { state: 'using', used_from: new Date().toISOString() });
        return { status: 'using', id: args.p_id };
      }
      case 'care_cancel_stock_item':
        this.stock = this.stockItems().filter((i) => i.id !== args.p_id);
        return { status: 'cancelled', id: args.p_id };
      case 'care_goods': return { today: this.todayKey(), items: this.goodsItems().map((g) => goodsRow(g, this.todayKey())).sort((a, b) => (a.place ? 0 : 1) - (b.place ? 0 : 1) || a.name.localeCompare(b.name)) };
      case 'care_goods_log': {
        const g = this.goodsItems().find((x) => x.id === args.p_id);
        if (!g) return { status: 'not_found', id: args.p_id, log: [] };
        return { status: 'ok', id: g.id, log: walkGoods(g.moves, g.use_per_day ?? null, this.todayKey()).log.reverse() };
      }
      case 'care_set_goods': return this.setGoods(args.p);
      case 'care_goods_move': {
        const g = this.goodsItems().find((x) => x.id === args.p.goods_id);
        if (!g) return { status: 'not_found', id: args.p.goods_id };
        return { status: 'saved', id: this.goodsMove(g, args.p) };
      }
      case 'care_cancel_goods_move': {
        const back = args.p_cancel === false;
        for (const g of this.goodsItems()) {
          const from = back ? g.gone : g.moves;
          const i = from.findIndex((m) => m.id === args.p_id);
          if (i < 0) continue;
          (back ? g.moves : g.gone).push(...from.splice(i, 1));
          return { status: back ? 'restored' : 'cancelled', id: args.p_id };
        }
        return { status: 'not_found', id: args.p_id };
      }
      case 'care_cancel_goods':
        this.goods = this.goodsItems().filter((g) => g.id !== args.p_id);
        return { status: 'cancelled', id: args.p_id };
      case 'care_set_stock_days':
        this.stockDays = { lead_days: args.p_lead, spare_days: args.p_spare };
        return { status: 'saved', ...this.stockDays };
      case 'care_set_sleep_end': return this.setSleepEnd(args.p_id, args.p_ended_at);
      case 'care_voice_log': {   // 호출어 시험 기록: 미리 보기에서는 화면 시험용으로만 남긴다
        const log = (window.__albamVoiceLog ??= []);
        const i = log.findIndex((r) => r.id === args.p.id);
        if (i >= 0) log[i] = { ...log[i], wrong: args.p.wrong }; else log.push(args.p);
        return null;
      }
      default: throw new Error(`unknown function ${name}`);
    }
  }

  // ── 함수 흉내 ──
  summary() {
    const now = new Date();
    const dayStart = new Date(now); dayStart.setHours(0, 0, 0, 0);
    const all = this.live();
    const feeds = all.filter((e) => e.kind === 'feed');
    const todayFeeds = feeds.filter((e) => new Date(e.occurred_at) >= dayStart);
    const [feed, diaper, sleep] = ['feed', 'diaper', 'sleep'].map((kind) => all.find((e) => e.kind === kind));  // live() 는 실제 시각 역순
    return {
      server_time: now.toISOString(),
      day_start: dayStart.toISOString(),
      last_feed: feed ? { id: feed.id, at: feed.occurred_at, ml: feed.amount_ml, ended_at: feed.ended_at ?? null, feeding: !feed.ended_at && !!feed.detail?.feeding } : null,
      today: { feed_count: todayFeeds.length, feed_ml: todayFeeds.reduce((sum, e) => sum + (e.amount_ml || 0), 0) },
      last_diaper: diaper ? { id: diaper.id, at: diaper.occurred_at, type: diaper.detail.type } : null,
      last_poo: (({ id, occurred_at: at, detail } = {}) => (id ? { id, at, type: detail.type } : null))(all.find((e) => e.kind === 'diaper' && ['poo', 'both'].includes(e.detail?.type))),
      last_sleep: sleep ? { id: sleep.id, at: sleep.occurred_at, ended_at: sleep.ended_at } : null,
      feed_amounts: this.feedAmounts(),
      record_types: this.types,
      baby: DEMO_BABY,
      age: ageOn(now, DEMO_BABY),
      recent: all.slice(0, RECENT_LIMIT).map((e) => ({
        id: e.id, kind: e.kind, at: e.occurred_at, ended_at: e.ended_at ?? null, ml: e.amount_ml ?? null, value: e.value_num ?? null, detail: e.detail, source: e.source,
      })),
      due_chores: [],
      settings: { day_start_hour: 0, dup_window_minutes: DUP_WINDOW_MIN },
    };
  }

  addEvent(p) {
    if (this.events.some((e) => e.id === p.id)) return { status: 'saved', id: p.id, repeat: true };
    const at = new Date(p.occurred_at);
    if (!p.force) {
      const dup = this.live().find((e) => e.kind === p.kind && Math.abs(new Date(e.occurred_at) - at) <= DUP_WINDOW_MIN * 60000);
      if (dup) return { status: 'confirm', existing: { id: dup.id, kind: dup.kind, at: dup.occurred_at, ml: dup.amount_ml, detail: dup.detail } };
    }
    this.events.push({
      id: p.id, kind: p.kind, occurred_at: at.toISOString(), ended_at: p.ended_at ?? null, amount_ml: p.amount_ml ?? null, value_num: p.value_num ?? null,
      detail: p.detail || {}, source: p.source, voice_text: p.voice_text ?? null, recorded_at: new Date().toISOString(),
    });
    this.save();
    return { status: 'saved', id: p.id };
  }

  cancelEvent(id) {
    const e = this.events.find((x) => x.id === id);
    if (!e) return { status: 'not_found', id };
    if (e.deleted_at) return { status: 'already_cancelled', id };
    e.deleted_at = new Date().toISOString();
    this.save();
    return { status: 'cancelled', id };
  }

  /**
   * 가져온 캘린더 일정을 섞는다(supabase/029·030 의 care_upcoming 흉내): 닷새 뒤 이틀짜리 가족 모임, 30일 뒤 독감 2차 접종.
   * 같은 날 알밤보드에 접종 일정이 있으면 캘린더의 접종 일정은 빠지고, 알밤보드 줄이 빈 시간을 빌린다
   */
  withCalendar(list) {
    const today = this.todayKey();
    const mine = this.calendars.filter((c) => c.synced_at).flatMap((c) => [
      { id: `cal:${c.id}`, on_date: addDays(today, 5), end_date: addDays(today, 6), at_time: null, kind: 'appointment',
        title: '가족 모임', place: '할머니 댁', items: [], note: null, days_left: 5, source: 'calendar', calendar: c.name },
      { id: `cal:${c.id}:flu`, on_date: addDays(today, 30), end_date: null, at_time: '10:00', kind: 'vaccine',
        title: '독감 2차 접종', place: null, items: [], note: null, days_left: 30, source: 'calendar', calendar: c.name }]);
    const same = (a, k) => a.kind === 'vaccine' && k.kind === 'vaccine' && !k.end_date && a.on_date === k.on_date;
    const board = list.map((a) => ({ source: 'board', calendar: null, end_date: null, ...a, at_time: a.at_time || mine.find((k) => same(a, k))?.at_time || null }));
    return [...board, ...mine.filter((k) => !list.some((a) => same(a, k)))].sort((a, b) => a.on_date.localeCompare(b.on_date));
  }

  /** 다가오는 일정: 미리 보기라 20일 뒤 예방접종 하나(?demo&appt=2 처럼 남은 날을 바꿔 볼 수 있다) */
  upcoming() {
    if (this.appointments) {
      const today = new Date(); today.setHours(0, 0, 0, 0);
      const left = (a) => Math.round((new Date(`${a.on_date}T00:00:00`) - today) / 86400000);
      return this.appointments.filter((a) => left(a) >= 0).sort((a, b) => a.on_date.localeCompare(b.on_date)).map((a) => ({ ...a, days_left: left(a) }));
    }
    const left = Number(new URLSearchParams(location.search).get('appt') ?? 20);
    const d = new Date(); d.setDate(d.getDate() + left);
    const on = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    return [{ id: 'demo-appointment', on_date: on, at_time: null, kind: 'vaccine', title: '예방접종', place: null, items: ['헥사심 3차', '폐렴구균 3차', '로타텍 3차', '독감 1차'], days_left: left }];
  }

  // ── 할 일 ──
  todayKey() { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }

  todoList() {
    const today = this.todayKey();
    this.todos ??= [
      { id: 'demo-todo-1', title: '젖병 소독', note: null, due_date: today, repeat: 'daily', repeat_days: [], repeat_every: null, done_at: null },
      { id: 'demo-todo-2', title: '분유 주문', note: '압타밀 2통', due_date: addDays(today, -1), repeat: null, repeat_days: [], repeat_every: null, done_at: null },
      { id: 'demo-todo-3', title: '분리수거', note: null, due_date: firstDue({ repeat: 'weekly', repeat_days: [2, 5] }, addDays(today, 1)), repeat: 'weekly', repeat_days: [2, 5], repeat_every: null, done_at: null },
      { id: 'demo-todo-4', title: '카시트 알아보기', note: null, due_date: null, repeat: null, repeat_days: [], repeat_every: null, done_at: null },
      // 이어지는 할 일(supabase/043, ?demo&chain 일 때만): 아기 빨래를 끝내면 건조기/널기, 그다음 개기
      { id: 'demo-todo-5', title: '아기 빨래', note: null, due_date: today, repeat: 'daily', repeat_days: [], repeat_every: null, done_at: null, category: 'house' },
      { id: 'demo-todo-6', title: '건조기/널기', note: null, due_date: null, repeat: null, repeat_days: [], repeat_every: null, done_at: null, category: 'house', after_id: 'demo-todo-5', ready_at: null },
      { id: 'demo-todo-7', title: '개기', note: null, due_date: null, repeat: null, repeat_days: [], repeat_every: null, done_at: null, category: 'house', after_id: 'demo-todo-6', ready_at: null },
    ].filter((t) => !['demo-todo-5', 'demo-todo-6', 'demo-todo-7'].includes(t.id) || new URLSearchParams(location.search).has('chain'));
    const dayOf = (iso) => { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
    const count = (id) => (this.todoLog || []).filter((l) => l.id === id && dayOf(l.at) === today).length;
    const title = (id) => this.todos.find((x) => x.id === id)?.title ?? null;
    return { today, todos: this.todos.map((t) => ({ ...t, done_today: !!t.done_at && dayOf(t.done_at) === today, today_count: count(t.id),
      after_id: t.after_id ?? null, after_title: t.after_id ? title(t.after_id) : null, ready_at: t.ready_at ?? null })) };
  }

  /** 끝낸 할 일 다음 단계의 차례를 연다(이미 차례면 그대로). 연 것의 id 들 */
  readyNext(id, at) {
    const opened = this.todos.filter((x) => x.after_id === id && !x.ready_at);
    for (const x of opened) x.ready_at = at;
    return opened.map((x) => x.id);
  }

  todoDay() {
    const today = this.todayKey();
    const dayOf = (iso) => { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
    const list = this.todoList().todos;
    const done = (this.todoLog || []).filter((l) => dayOf(l.at) === today).map((l) => {
      const t = list.find((x) => x.id === l.id);
      return t && { at: l.at, todo_id: t.id, title: t.title, category: t.category ?? null, repeat: t.repeat, note: null };
    }).filter(Boolean);
    return { day: today, done };
  }

  setTodo(p) {
    const today = this.todayKey();
    const old = this.todoList().todos.find((t) => t.id === p.id);
    const t = { id: p.id || crypto.randomUUID(), title: String(p.title || '').trim(), note: p.note || null, repeat: p.repeat || null,
      repeat_days: p.repeat_days || [], repeat_every: p.repeat_every ?? null, due_date: p.due_date || null, done_at: old?.done_at ?? null,
      category: 'category' in p ? p.category || null : old?.category ?? null };
    if (!t.title) throw new Error('bad_todo');
    if (t.repeat === 'monthly' && !t.repeat_days.length) t.repeat_days = [Number((t.due_date || today).slice(8, 10))];
    // 다음 단계(supabase/043): after_id 를 안 보내면 그대로, 빈 값이면 뺀다. 날짜·되풀이는 없다
    t.after_id = 'after_id' in p ? p.after_id || null : old?.after_id ?? null;
    if (t.after_id && (t.after_id === t.id || !this.todos.some((x) => x.id === t.after_id))) throw new Error('bad_todo');
    for (let cur = t.after_id, i = 0; cur && i < 50; i += 1) { if (cur === t.id) throw new Error('bad_todo'); cur = this.todos.find((x) => x.id === cur)?.after_id; }
    if (t.after_id) Object.assign(t, { repeat: null, repeat_days: [], repeat_every: null, due_date: null });
    t.ready_at = t.after_id && t.after_id === old?.after_id ? old.ready_at : null;
    if (t.repeat && !t.due_date) t.due_date = firstDue(t, today);
    this.todos = [...this.todos.filter((x) => x.id !== t.id), t];
    return { status: 'saved', id: t.id, due_date: t.due_date };
  }

  doneTodo(id, done) {
    const today = this.todayKey();
    const t = this.todoList().todos.find((x) => x.id === id);
    const real = this.todos.find((x) => x.id === id);
    if (!t) return { status: 'not_found', id };
    if (!done) {
      const log = this.todoLog.findLast((l) => l.id === id);
      if (!log) return { status: 'not_done', id };
      this.todoLog = this.todoLog.filter((l) => l !== log);
      Object.assign(real, { due_date: log.prev_due, done_at: log.prev_done_at });
      if (real.after_id) real.ready_at = log.prev_ready_at ?? null;
      for (const x of this.todos) if ((log.readied || []).includes(x.id)) x.ready_at = null;
      return { status: 'undone', id, due_date: log.prev_due };
    }
    if (!t.after_id && (t.repeat ? t.done_today && t.due_date > today : t.done_at)) return { status: 'already', id };
    const at = new Date().toISOString();
    const log = { id, at, prev_due: t.due_date, prev_done_at: t.done_at, prev_ready_at: real.ready_at ?? null };
    this.todoLog.push(log);
    real.done_at = at;
    if (real.after_id) real.ready_at = null;
    if (t.repeat) real.due_date = dueAfterDone(t, today);
    log.readied = this.readyNext(id, at);
    const next = log.readied.map((x) => this.todos.find((y) => y.id === x).title);
    return { status: 'done', id, due_date: real.due_date, next };
  }

  /** 끝낸 때 고치기(supabase/039 care_set_todo_done_at 과 같은 규칙: 미래는 안 되고, 되풀이는 같은 날 안에서) */
  setTodoDoneAt(id, at) {
    const real = this.todoList() && this.todos.find((x) => x.id === id);
    if (!real) return { status: 'not_found', id };
    const log = this.todoLog.findLast((l) => l.id === id);
    if (!log || !real.done_at) return { status: 'not_done', id };
    const when = new Date(at);
    if (when > new Date(Date.now() + 300000)) return { status: 'future_time', id };
    if (real.repeat && when.toDateString() !== new Date(real.done_at).toDateString()) return { status: 'other_day', id };
    log.at = when.toISOString();
    real.done_at = when.toISOString();
    return { status: 'saved', id, done_at: real.done_at };
  }

  /** 오늘 이미 끝낸 되풀이 할 일을 한 번 더(supabase/037 care_again_todo 와 같은 규칙) */
  againTodo(id) {
    const today = this.todayKey();
    const t = this.todoList().todos.find((x) => x.id === id);
    const real = this.todos.find((x) => x.id === id);
    if (!t) return { status: 'not_found', id };
    if (t.after_id) {
      const r = this.doneTodo(id, true);
      return { ...r, count: this.todoList().todos.find((x) => x.id === id).today_count };
    }
    if (!t.repeat) return { status: 'not_repeat', id };
    if (!(t.done_today && t.due_date > today)) return { status: 'not_done_today', id };
    const at = new Date().toISOString();
    const log = { id, at, prev_due: t.due_date, prev_done_at: t.done_at };
    this.todoLog.push(log);
    real.done_at = at;
    log.readied = this.readyNext(id, at);
    const next = log.readied.map((x) => this.todos.find((y) => y.id === x).title);
    return { status: 'done', id, due_date: t.due_date, count: this.todoList().todos.find((x) => x.id === id).today_count, next };
  }

  // ── 재고 ──
  /** 미리 보기: 쓰는 중인 3단계 65매, 와 있는 4단계 104매, 오는 중인 4단계 216매. 하루 8매로 친다 */
  stockItems() {
    const at = new Date().toISOString();
    const move = (type, qty) => ({ id: crypto.randomUUID(), type, qty, at });
    this.stock ??= [
      { id: 'demo-stock-1', kind: 'diaper', name: '맥스드라이 밴드', size: '3단계', state: 'using', used_from: at, moves: [move('count', 65)] },
      { id: 'demo-stock-2', kind: 'diaper', name: '맥스드라이 팬티', size: '4단계', state: 'waiting', used_from: null, moves: [move('count', 104)] },
      { id: 'demo-stock-3', kind: 'diaper', name: '네이처메이드 밤부 팬티', size: '4단계', state: 'waiting', used_from: null, moves: [move('order', 216)] },
    ];
    return this.stock;
  }

  /** 남은 수: 마지막으로 센 수 + 그 뒤 들어온 수 − 그 뒤(쓰기 시작한 뒤) 기저귀 기록 수 */
  stockQty(item) {
    const count = item.moves.filter((m) => m.type === 'count').sort((a, b) => new Date(b.at) - new Date(a.at))[0];
    const added = item.moves.filter((m) => m.type === 'in' && (!count || m.at > count.at)).reduce((n, m) => n + m.qty, 0);
    const since = [count?.at, item.used_from].filter(Boolean).sort().pop() || '';
    const after = item.state !== 'using' ? [] : this.live().filter((e) => new Date(e.occurred_at).toISOString() > since && new Date(e.occurred_at) <= new Date());
    const used = item.kind === 'formula'
      ? Math.round(after.filter((e) => e.kind === 'feed').reduce((n, e) => n + (e.amount_ml || 0), 0) / item.scoop_ml * item.scoop_g / item.pack_g * 100) / 100
      : after.filter((e) => e.kind === 'diaper').length;
    return { qty: (count?.qty ?? 0) + added - used, counted_qty: count?.qty ?? 0, counted_at: count?.at ?? null, used };
  }

  stockList() {
    const items = [...this.stockItems()].sort((a, b) => a.kind.localeCompare(b.kind) || (a.size || '').localeCompare(b.size || '')).map((i) => {
      const orders = i.moves.filter((m) => m.type === 'order').map(({ id, qty, at }) => ({ id, qty, at }));
      const per = i.kind === 'formula' ? Math.round(i.pack_g / i.scoop_g * i.scoop_ml) : null;
      return { id: i.id, kind: i.kind, name: i.name, size: i.size, state: i.state, ...this.stockQty(i), coming: orders.reduce((n, m) => n + m.qty, 0), orders, per, pack_g: i.pack_g ?? null, scoop_g: i.scoop_g ?? null };
    });
    return { today: this.todayKey(), ...this.stockDays, rates: { diaper: 8, formula: 900 }, items };
  }

  setStockItem(p) {
    const name = String(p.name || '').trim();
    if (!name) throw new Error('bad_stock');
    const old = this.stockItems().find((i) => i.id === p.id);
    const kind = p.kind || 'diaper';
    const formula = kind === 'formula' ? { pack_g: p.pack_g, scoop_g: p.scoop_g, scoop_ml: p.scoop_ml } : {};
    if (kind === 'formula' && !(p.pack_g > 0 && p.scoop_g > 0 && p.scoop_ml > 0)) throw new Error('bad_stock');
    if (old) { Object.assign(old, { name, size: p.size || null, ...formula }); return { status: 'saved', id: old.id }; }
    const at = new Date().toISOString();
    const first = !this.stock.some((i) => i.kind === kind && i.state === 'using');
    const item = { id: crypto.randomUUID(), kind, name, size: p.size || null, state: first ? 'using' : 'waiting', used_from: first ? at : null, moves: [], ...formula };
    if (p.qty != null) item.moves.push({ id: crypto.randomUUID(), type: 'count', qty: p.qty, at });
    if (p.coming) item.moves.push({ id: crypto.randomUUID(), type: 'order', qty: p.coming, at });
    this.stock.push(item);
    return { status: 'saved', id: item.id };
  }

  // ── 집안 물건 ──
  /** 미리 보기: 열하루 전에 산 화장지 30롤(아직 쓴 적 없음), 하루 한 장씩 쓰는 드라이 시트, 한 봉지를 다 먹고 새로 산 쌀 */
  goodsItems() {
    const today = this.todayKey();
    const move = (type, qty, daysAgo, more = {}) => ({ id: crypto.randomUUID(), type, qty, on_date: addDays(today, -daysAgo), at: new Date().toISOString(), ...more });
    this.goods ??= [
      { id: 'demo-goods-1', name: '화장지', unit: '롤', place: '생필품', low_at: 6, url: 'https://example.com/tissue', use_per_day: null, gone: [],
        moves: [move('buy', 30, 11, { price: 22490, store: '코스트코 고척점' })] },
      { id: 'demo-goods-2', name: '드라이 시트', unit: '장', place: '생필품', low_at: 20, url: null, use_per_day: 1, gone: [], moves: [move('buy', 200, 127)] },
      { id: 'demo-goods-3', name: '쌀', unit: 'kg', place: '식재료', low_at: 1, url: null, use_per_day: null, gone: [],
        moves: [move('buy', 5, 43, { note: '고시히카리 5kg' }), move('use', 5, 1), move('buy', 4, 0)] },
    ];
    return this.goods;
  }

  goodsMove(g, p) {
    if (!['buy', 'use', 'count'].includes(p.type) || !(p.qty >= 0) || (p.type !== 'count' && !p.qty) || (p.on_date && p.on_date > this.todayKey())) throw new Error('bad_goods');
    const buy = p.type === 'buy';
    const m = { id: crypto.randomUUID(), type: p.type, qty: p.qty, on_date: p.on_date || this.todayKey(), at: new Date().toISOString(),
      price: buy ? p.price ?? null : null, store: buy ? p.store || null : null, note: p.note || null };
    g.moves.push(m);
    return m.id;
  }

  setGoods(p) {
    const name = String(p.name || '').trim();
    if (!name) throw new Error('bad_goods');
    const fields = { name, unit: p.unit || '개', place: p.place || null, low_at: p.low_at ?? 1, url: p.url || null, use_per_day: p.use_per_day === '' || p.use_per_day == null ? null : Number(p.use_per_day) };
    const old = this.goodsItems().find((g) => g.id === p.id);
    if (old) { Object.assign(old, fields); return { status: 'saved', id: old.id }; }
    const g = { id: crypto.randomUUID(), ...fields, moves: [], gone: [] };
    const moveId = p.first ? this.goodsMove(g, p.first) : null;
    this.goods.push(g);
    return { status: 'saved', id: g.id, move_id: moveId };
  }

  /** 측정 기록: 미리 보기라 지난번 값 두 개를 넣어 둔다(성별도 예시) */
  measures() {
    const sample = [{ kind: 'weight', at: minutesAgo(60 * 24 * 13), value: 7.2 }, { kind: 'height', at: minutesAgo(60 * 24 * 13), value: 65 }];
    const mine = this.live().filter((e) => (e.kind === 'weight' || e.kind === 'height') && e.value_num != null)
      .map((e) => ({ id: e.id, kind: e.kind, at: e.occurred_at, value: e.value_num }));
    return { baby: { birth_date: DEMO_BABY.birth_date, due_date: DEMO_BABY.due_date, sex: 'boy' }, measures: [...sample, ...mine] };
  }

  /** 최근 n일 날짜별 통계. 미리 보기라 지난날은 그럴듯한 가짜 숫자로 채운다 */
  stats(days = 7) {
    const out = [];
    for (let i = days - 1; i >= 0; i -= 1) {
      const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - i);
      const next = new Date(d); next.setDate(d.getDate() + 1);
      const inDay = this.live().filter((e) => new Date(e.occurred_at) >= d && new Date(e.occurred_at) < next);
      const feeds = inDay.filter((e) => e.kind === 'feed');
      const diapers = inDay.filter((e) => e.kind === 'diaper');
      const fake = i > 0;   // 오늘은 실제 미리 보기 기록, 지난날은 고정 예시
      const seed = (d.getDate() * 37) % 7;
      out.push({
        day: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`,
        feed_count: fake ? 4 + (seed % 2) : feeds.length,
        feed_ml: fake ? 760 + seed * 20 : feeds.reduce((s, e) => s + (e.amount_ml || 0), 0),
        feed_min: fake ? 10 + (seed % 3) : null,
        solid_count: fake ? 1 + (seed % 2) : inDay.filter((e) => e.kind === 'solid').length,
        solid_ml: fake ? 40 + seed * 10 : inDay.filter((e) => e.kind === 'solid').reduce((s, e) => s + (Number(e.value_num) || 0), 0),
        diaper_total: fake ? 6 + (seed % 3) : diapers.length,
        diaper_pee: fake ? 4 : diapers.filter((e) => e.detail.type === 'pee').length,
        diaper_poo: fake ? 1 + (seed % 2) : diapers.filter((e) => e.detail.type === 'poo').length,
        diaper_both: fake ? 1 : diapers.filter((e) => e.detail.type === 'both').length,
        nap_min: fake ? 120 + seed * 10 : 0,
        night_min: fake ? 600 + seed * 5 : 0,
        sleep_min: fake ? 720 + seed * 15 : 0,
      });
    }
    return out;
  }

  updateEvent(p) {
    const e = this.events.find((x) => x.id === p.id && !x.deleted_at);
    if (!e) return { status: 'not_found', id: p.id };
    if (p.occurred_at) e.occurred_at = new Date(p.occurred_at).toISOString();
    if ('ended_at' in p) e.ended_at = p.ended_at ?? null;
    if (p.amount_ml != null) e.amount_ml = p.amount_ml;
    if (p.value_num != null) e.value_num = p.value_num;
    if (p.detail) e.detail = { ...(e.detail || {}), ...p.detail };
    this.save();
    return { status: 'saved', id: p.id };
  }

  /** 하루 기록(개인 폰 화면의 기록 쪽). 전날 잠들어 그날 깬 잠도 넣는다 */
  day(key) {
    const from = key ? new Date(`${key}T00:00:00`) : new Date(new Date().setHours(0, 0, 0, 0));
    const to = new Date(from.getTime() + 86400000);
    const inDay = (e) => {
      const at = new Date(e.occurred_at);
      if (at >= from && at < to) return true;
      return e.kind === 'sleep' && at < from && at >= new Date(from.getTime() - 86400000) && (!e.ended_at || new Date(e.ended_at) > from);
    };
    const real = this.live().filter(inDay).reverse();
    const ago = Math.round((new Date(new Date().setHours(0, 0, 0, 0)) - from) / 86400000);
    const events = (real.length || ago < 1 || ago > 6 ? real : sampleDay(from)).map((e) => ({ id: e.id, kind: e.kind, at: e.occurred_at, ended_at: e.ended_at ?? null,
      ml: e.amount_ml ?? null, value: e.value_num ?? null, type: e.detail?.type ?? null, memo: e.detail?.memo ?? null, feeding: !!e.detail?.feeding, detail: e.detail || {} }));
    const pad = (n) => String(n).padStart(2, '0');
    return { day: `${from.getFullYear()}-${pad(from.getMonth() + 1)}-${pad(from.getDate())}`, from: from.toISOString(), to: to.toISOString(), events };
  }

  timeline(days = 3) {
    const from = new Date(); from.setHours(0, 0, 0, 0); from.setDate(from.getDate() - (days - 1));
    return this.live().filter((e) => new Date(e.occurred_at) >= from || (e.kind === 'sleep' && (!e.ended_at || new Date(e.ended_at) >= from)))
      .reverse().map((e) => ({ id: e.id, kind: e.kind, at: e.occurred_at, ended_at: e.ended_at ?? null, ml: e.amount_ml ?? null, value: e.value_num ?? null,
        type: e.detail?.type ?? null, memo: e.detail?.memo ?? null, feeding: !!e.detail?.feeding, detail: e.detail || {} }));
  }

  setSleepEnd(id, endedAt) {
    const e = this.events.find((x) => x.id === id && x.kind === 'sleep' && !x.deleted_at);
    if (!e) return { status: 'not_found', id };
    e.ended_at = endedAt ?? null;
    this.save();
    return { status: 'saved', id, ended_at: e.ended_at };
  }

  setFeedAmounts(amounts) {
    const clean = [...new Set(amounts)].sort((a, b) => a - b);
    if (!clean.length || clean.length > 6 || clean.some((a) => a < 10 || a > 500)) throw new Error('bad_feed_amounts');
    localStorage.setItem(AMOUNTS_KEY, JSON.stringify(clean));
    return { status: 'saved', feed_amounts: clean };
  }

  feedAmounts() {
    try { return JSON.parse(localStorage.getItem(AMOUNTS_KEY) || 'null') ?? DEFAULT_FEED_AMOUNTS; } catch (e) { return DEFAULT_FEED_AMOUNTS; }
  }

  // ── 저장 ──
  live() {
    return this.events.filter((e) => !e.deleted_at).sort((a, b) => new Date(b.occurred_at) - new Date(a.occurred_at));
  }
  load() { try { return JSON.parse(localStorage.getItem(EVENTS_KEY) || 'null'); } catch (e) { return null; } }
  save() { try { localStorage.setItem(EVENTS_KEY, JSON.stringify(this.events)); } catch (e) { /* 미리 보기라 괜찮음 */ } }
}

/** @returns {import('./index.js').CareApi & {demo: true}} */
export function createDemoApi() {
  const api = createApi({}, { transport: new DemoServer(), storage: STORAGE.demo });
  return { ...api, demo: true };
}

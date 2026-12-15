// 할 일(한 번짜리 + 되풀이, supabase/028): 글·묶기·다음 날짜를 맡는 순수 함수와, 받은 목록을 들고 있는 곳.
// DOM 을 모른다. 폰 화면(m/plan.js, m/home.js)이 쓰고, 거실 화면·보드로 넓힐 때도 그대로 쓴다.
//
//   한 번짜리   기한은 있어도 되고 없어도 된다. 끝내면 '끝낸 것'으로
//   되풀이      매일 / 요일(화·금) / 며칠마다(끝낸 날부터) / 매달 25일. 끝내면 다음 날짜로 넘어간다
//
// 날짜는 모두 'YYYY-MM-DD' 글자다(서울). 오늘은 서버가 준 today 를 쓴다.

const DAY_MS = 86400000;
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
export const REPEATS = ['daily', 'weekly', 'every', 'monthly'];
export const TITLE_MAX = 60;
/** 분류(supabase/036). 순서가 화면 순서 */
export const CATEGORIES = Object.freeze([['baby', '육아'], ['house', '집안일'], ['work', '업무'], ['me', '개인'], ['meal', '식사']]);
export const categoryLabel = (key) => CATEGORIES.find(([k]) => k === key)?.[1] ?? '';
/** 메모 속 주소가 어느 가게인지(버튼 글). 없는 곳은 주소의 호스트를 그대로 쓴다 */
const LINK_LABELS = [[/(^|\.)naver\.com$/, '네이버'], [/(^|\.)coupang\.com$/, '쿠팡'], [/(^|\.)kakao\.com$/, '카카오'], [/(^|\.)kurly\.com$/, '컬리']];
const linkLabel = (url) => {
  let host = '';
  try { host = new URL(url).hostname.replace(/^www\./, ''); } catch { return '링크'; }
  return LINK_LABELS.find(([re]) => re.test(host))?.[1] ?? host;
};
/**
 * 메모에서 주소를 떼어 낸다(순수 함수). 주소는 화면에 글로 보이지 않고 버튼이 된다.
 * "40병 https://smartstore.naver.com/… / 평소 17,010원" → {text: "40병 / 평소 17,010원", links: [{url, label: "네이버"}]}
 * @param {string|null|undefined} note
 * @returns {{text: string, links: {url: string, label: string}[]}}
 */
export function splitNote(note) {
  const links = [];
  const text = String(note ?? '').replace(/https?:\/\/[^\s<>"']+/gi, (url) => { links.push({ url, label: linkLabel(url) }); return ''; })
    .replace(/\s{2,}/g, ' ').replace(/^[\s/·,]+|[\s/·,]+$/g, '');
  return { text, links };
}
const EVERY_MIN = 2;
const EVERY_MAX = 365;

const toDate = (key) => { const [y, m, d] = key.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const toKey = (date) => date.toISOString().slice(0, 10);
/** 날짜에 며칠 더하기 */
export const addDays = (key, n) => toKey(new Date(toDate(key).getTime() + n * DAY_MS));
/** b - a (날 수) */
export const daysBetween = (a, b) => Math.round((toDate(b) - toDate(a)) / DAY_MS);

/**
 * @typedef {Object} Todo
 * @property {string} id
 * @property {string} title
 * @property {string|null} [note]
 * @property {string|null} due_date      한 번짜리: 기한 / 되풀이: 다음에 할 날
 * @property {'daily'|'weekly'|'every'|'monthly'|null} repeat
 * @property {number[]} [repeat_days]    weekly: 0=일 … 6=토 / monthly: [날짜]
 * @property {number|null} [repeat_every]
 * @property {string|null} [done_at]     한 번짜리: 끝낸 때 / 되풀이: 마지막으로 끝낸 때
 * @property {boolean} [done_today]
 */

/**
 * 되풀이 할 일이 after 다음에 처음 돌아오는 날(after 는 넣지 않음). supabase/028 의 care_todo_next 와 같은 규칙
 * @param {{repeat: string|null, repeat_days?: number[], repeat_every?: number|null}} t
 * @param {string} after
 * @returns {string|null}
 */
export function nextDue(t, after) {
  if (t.repeat === 'daily') return addDays(after, 1);
  if (t.repeat === 'every') return addDays(after, t.repeat_every);
  if (t.repeat === 'weekly') {
    for (let i = 1; i <= 7; i += 1) {
      const day = addDays(after, i);
      if ((t.repeat_days || []).includes(toDate(day).getUTCDay())) return day;
    }
  }
  if (t.repeat === 'monthly') {
    const from = toDate(after);
    for (let i = 0; i <= 1; i += 1) {
      const last = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + i + 1, 0)).getUTCDate();
      const day = toKey(new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + i, Math.min(t.repeat_days?.[0] ?? 1, last))));
      if (day > after) return day;
    }
  }
  return null;
}

/** 되풀이를 처음 넣을 때의 날짜: 오늘부터 처음 돌아오는 날(매일·며칠마다는 오늘) */
export const firstDue = (t, today) => (t.repeat === 'daily' || t.repeat === 'every' ? today : nextDue(t, addDays(today, -1)));

/** 끝냈을 때 넘어갈 날짜: 며칠마다는 끝낸 날부터, 나머지는 이번 차례(밀렸으면 오늘) 다음 */
export const dueAfterDone = (t, today) => nextDue(t, t.repeat === 'every' || !t.due_date || t.due_date < today ? today : t.due_date);

/** "매일" / "매주 화·금" / "3일마다" / "매달 25일". 한 번짜리는 '' */
export function repeatText(t) {
  if (t.repeat === 'daily') return '매일';
  if (t.repeat === 'weekly') {
    const days = [...(t.repeat_days || [])].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));   // 월요일부터
    return days.length === 7 ? '매일' : `매주 ${days.map((d) => WEEKDAYS[d]).join('·')}`;
  }
  if (t.repeat === 'every') return `${t.repeat_every}일마다`;
  if (t.repeat === 'monthly') return `매달 ${t.repeat_days?.[0] ?? ''}일`;
  return '';
}

/** 남은 날 글: "3일 지남" / "오늘" / "내일" / "D-5". 기한이 없으면 '' */
export function dueText(t, today) {
  if (!t.due_date) return '';
  const left = daysBetween(today, t.due_date);
  return left < 0 ? `${-left}일 지남` : left === 0 ? '오늘' : left === 1 ? '내일' : `D-${left}`;
}

/** "12월 25일 금" */
export function dateText(key) {
  const d = toDate(key);
  return `${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일 ${WEEKDAYS[d.getUTCDay()]}`;
}

/**
 * 끝낸 때 글(한국 시간): 오늘 "오후 7:02 완료", 어제 "어제 오후 7:02 완료", 그 전 "12/10 오후 7:02 완료". 없으면 ''
 * 보드는 한국에서 쓰니 기기 시간대와 상관없이 +09:00 으로 읽는다(순수 함수)
 */
export function doneText(doneAt, today) {
  if (!doneAt) return '';
  const t = new Date(doneAt);
  if (Number.isNaN(t.getTime())) return '';
  const k = new Date(t.getTime() + 9 * 3600000);
  const h = k.getUTCHours();
  const clock = `${h < 12 ? '오전' : '오후'} ${h % 12 || 12}:${String(k.getUTCMinutes()).padStart(2, '0')}`;
  const ago = daysBetween(toKey(k), today);
  const day = ago <= 0 ? '' : ago === 1 ? '어제 ' : `${k.getUTCMonth() + 1}/${k.getUTCDate()} `;
  return `${day}${clock} 완료`;
}

/**
 * 되풀이 할 일의 오늘 횟수와 마지막으로 한 뒤 지난 시간: "오늘 2회 · 2시간 42분 전". 오늘 안 했으면 ''(순수 함수)
 * @param {{repeat?: string|null, today_count?: number, done_at?: string|null}} t
 * @param {Date} now
 */
export function todayCountText(t, now) {
  const n = Number(t.today_count) || 0;
  if ((!t.repeat && !t.after_id) || n < 1 || !t.done_at) return '';
  const min = Math.max(0, Math.floor((now - new Date(t.done_at)) / 60000));
  const h = Math.floor(min / 60);
  const m = min % 60;
  const ago = min < 1 ? '방금' : `${h ? `${h}시간` : ''}${h && m ? ' ' : ''}${m ? `${m}분` : ''} 전`;
  return `오늘 ${n}회 · ${ago}`;
}

/** 끝낸 때의 한국 날짜(YYYY-MM-DD). 없거나 못 읽으면 '' */
export function doneDay(doneAt) {
  const t = doneAt ? new Date(doneAt) : null;
  if (!t || Number.isNaN(t.getTime())) return '';
  return toKey(new Date(t.getTime() + 9 * 3600000));
}

/** 앞 할 일을 끝내면 차례가 오는 다음 단계인가(supabase/043) */
export const isStep = (t) => !!t.after_id;

/**
 * 끝낸 것인가: 한 번짜리는 끝낸 때가 있으면, 되풀이는 오늘 끝내서 다음 날짜로 넘어가 있으면,
 * 다음 단계는 오늘 끝냈고 그 뒤로 새 차례가 오지 않았으면
 */
export const isDone = (t, today) => (isStep(t) ? !t.ready_at && !!t.done_today
  : t.repeat ? !!t.done_today && !!t.due_date && t.due_date > today : !!t.done_at);

/** 다음 단계의 작은 글: 기다리는 중이면 "아기 빨래 끝나면", 차례가 왔으면 "아기 빨래 다음 차례"(순수 함수) */
export function stepText(t) {
  if (!isStep(t)) return '';
  const head = t.after_title || '앞 할 일';
  return t.ready_at ? `${head} 다음 차례` : `${head} 끝나면`;
}

/** 할 일 id → 그것을 끝내면 차례가 오는 다음 단계들의 제목(순수 함수) */
export function nextTitles(list) {
  const out = new Map();
  for (const t of list || []) if (t.after_id) out.set(t.after_id, [...(out.get(t.after_id) || []), t.title]);
  return out;
}

/** id 의 앞 할 일을 afterId 로 두면 고리가 되는가(앞 할 일을 따라가다 자기를 만나면). 순수 함수 */
export function wouldLoop(list, id, afterId) {
  if (!afterId) return false;
  if (!id) return false;
  const byId = new Map((list || []).map((t) => [t.id, t]));
  let cur = afterId;
  for (let i = 0; cur && i < 50; i += 1) {
    if (cur === id) return true;
    cur = byId.get(cur)?.after_id;
  }
  return false;
}

/**
 * 목록을 다섯 묶음으로(순수 함수).
 *   now      오늘 할 것과 밀린 것(기한이 오늘이거나 지남). 차례가 온 다음 단계가 맨 위, 그다음 많이 밀린 것
 *   anytime  기한 없는 한 번짜리
 *   later    앞으로 올 것, 가까운 순
 *   waiting  앞 할 일이 끝나기를 기다리는 다음 단계(supabase/043)
 *   done     오늘(한국 시간) 끝낸 것만, 방금 끝낸 것이 위. 어제와 그 전에 끝낸 한 번짜리는 목록에서 빠진다
 *            (기록은 디비에 그대로 남고, 오늘 끝낸 일은 '오늘 한눈에'에도 나온다)
 * @param {Todo[]} list
 * @param {string} today
 */
export function groupTodos(list, today) {
  const out = { now: [], anytime: [], later: [], waiting: [], done: [] };
  for (const t of list || []) {
    if (isDone(t, today)) { if (doneDay(t.done_at) === today) out.done.push(t); }
    else if (isStep(t)) (t.ready_at ? out.now : out.waiting).push(t);
    else if (!t.due_date) out.anytime.push(t);
    else if (t.due_date <= today) out.now.push(t);
    else out.later.push(t);
  }
  const byDue = (a, b) => String(a.due_date || '').localeCompare(String(b.due_date || '')) || a.title.localeCompare(b.title, 'ko');
  const readyFirst = (a, b) => (!!b.ready_at - !!a.ready_at) || String(a.ready_at || '').localeCompare(String(b.ready_at || '')) || byDue(a, b);
  out.now.sort(readyFirst);
  out.waiting.sort((a, b) => String(a.after_title || '').localeCompare(String(b.after_title || ''), 'ko') || a.title.localeCompare(b.title, 'ko'));
  out.later.sort(byDue);
  out.done.sort((a, b) => String(b.done_at || '').localeCompare(String(a.done_at || '')));
  return out;
}

/**
 * 할 일 칸 → care_set_todo 입력, 또는 못 넣는 이유(순수 함수)
 * @param {{id?: string|null, title: string, note?: string, repeat?: string, due_date?: string, repeat_days?: number[], repeat_every?: number|string}} f
 * @returns {{p?: object, error?: string}}
 */
export function buildTodo({ id = null, title, note = '', repeat = '', due_date = '', repeat_days = [], repeat_every = '', category = '', after_id }) {
  const name = String(title || '').trim();
  if (!name) return { error: '무슨 일인지 써 주세요' };
  if (name.length > TITLE_MAX) return { error: `${TITLE_MAX}자까지 쓸 수 있어요` };
  if (category && !CATEGORIES.some(([k]) => k === category)) return { error: '분류를 다시 골라 주세요' };
  if (id && after_id && id === after_id) return { error: '자기 자신을 앞 할 일로 둘 수 없어요' };
  // 다음 단계는 날짜·되풀이 없이 앞 할 일을 따른다. 빈 after_id 는 '다음 단계에서 뺀다'
  const p = { title: name, note: String(note || '').trim(), due_date: after_id ? '' : due_date || '', category: category || '' };
  if (after_id !== undefined) p.after_id = after_id || '';
  if (repeat && !after_id) {
    if (!REPEATS.includes(repeat)) return { error: '되풀이를 다시 골라 주세요' };
    p.repeat = repeat;
    if (repeat === 'weekly') {
      if (!repeat_days.length) return { error: '요일을 골라 주세요' };
      p.repeat_days = [...repeat_days].sort((a, b) => a - b);
    }
    if (repeat === 'every') {
      const n = Number(repeat_every);
      if (!Number.isInteger(n) || n < EVERY_MIN || n > EVERY_MAX) return { error: `며칠마다인지 ${EVERY_MIN}~${EVERY_MAX} 사이로 넣어 주세요` };
      p.repeat_every = n;
    }
    // 매달은 넣은 날짜의 일을 따른다(날짜를 비우면 서버가 오늘의 일로)
    if (repeat === 'monthly' && due_date) p.repeat_days = [Number(due_date.slice(8, 10))];
  }
  if (id) p.id = id;
  return { p };
}

/**
 * 받은 목록을 들고 있는 곳. 연결이 안 되면 마지막으로 받은 것을 쓴다(오늘은 기기 날짜로 다시 잡는다).
 * @param {{getTodos: () => Promise<{today: string, todos: Todo[]}>}} api
 * @param {string} cacheKey
 * @param {() => Date} now
 */
export function createTodoStore(api, cacheKey, now) {
  let data = { today: '', todos: [] };
  let loaded = false;
  try { data = JSON.parse(localStorage.getItem(cacheKey) || 'null') || data; } catch (e) { /* 없어도 됨 */ }
  const deviceToday = () => { const d = now(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

  /** @returns {Promise<boolean>} 서버에서 새로 받았는가 */
  async function load() {
    try {
      const got = await api.getTodos();
      if (got && Array.isArray(got.todos)) {
        data = got;
        loaded = true;
        try { localStorage.setItem(cacheKey, JSON.stringify(data)); } catch (e) { /* 저장 못 해도 됨 */ }
        return true;
      }
    } catch (e) { /* 연결 안 됨: 지난번 것 */ }
    return false;
  }

  /** 오늘: 기기 날짜가 서버가 준 날짜를 지났으면 기기 날짜(자정을 넘긴 뒤 아직 못 받았을 때) */
  const today = () => { const mine = deviceToday(); return data.today && data.today > mine ? data.today : mine; };
  /** 자정을 넘기면 '오늘 끝냄' 표시는 지난 것이 된다 */
  const list = () => (data.today && data.today < today() ? data.todos.map((t) => ({ ...t, done_today: false })) : data.todos);

  return { load, today, list, groups: () => groupTodos(list(), today()), loaded: () => loaded };
}

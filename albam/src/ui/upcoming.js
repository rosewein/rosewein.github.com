// 다가오는 일정(예방접종 예약 등): care_upcoming()(supabase/015)으로 받아 시계 쪽 맨 아랫줄에 가장 가까운 것 하나를 띄운다.
//   12월 22일 화 예방접종 D-2 · 헥사심 3차 외 3
// 미리부터 띄우지 않는다: 이틀 전(config.js upcomingNoticeDays)부터 시계 쪽 맨 아랫줄과 대시보드 나이 줄 자리에 보인다.
// 연결이 안 되면 마지막으로 받은 것을 쓴다(남은 날은 기기 날짜로 다시 센다).
// 아이폰 캘린더에서 가져온 일정(supabase/029)도 같이 온다: source 가 'calendar', 여러 날이면 end_date.
//   12월 31일 목~1월 2일 토 할머니 댁     진행 중이면 끝나는 날까지 '오늘'로 남는다

const DAY_MS = 86400000;
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

/** 'YYYY-MM-DD' → 그날 0시(기기 시간대) */
const dayOf = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };

/**
 * 일정 한 줄 글(순수 함수). 지난 일정이면 null, past 를 켜면 "3일 지남"으로(할 일·일정 쪽 목록)
 * 여러 날 일정(end_date)은 끝나는 날까지 지난 일정이 아니다: 시작한 뒤에는 '오늘'
 * @param {{on_date: string, end_date?: string|null, title: string, items?: string[], at_time?: string|null}} a
 * @param {Date} now
 * @returns {{date: string, title: string, left: string, items: string, all: string[], days: number}|null}
 */
export function describeAppointment(a, now, { past = false } = {}) {
  const day = dayOf(a.on_date);
  const end = a.end_date && a.end_date > a.on_date ? dayOf(a.end_date) : null;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let left = Math.round((day - today) / DAY_MS);
  if (left < 0 && end) left = Math.min(0, Math.round((end - today) / DAY_MS));
  if (left < 0 && !past) return null;
  const items = a.items || [];
  const md = (d, withMonth = true) => `${withMonth ? `${d.getMonth() + 1}월 ` : ''}${d.getDate()}일 ${WEEKDAYS[d.getDay()]}`;
  return {
    date: `${md(day)}${a.at_time ? ` ${a.at_time}` : ''}${end ? `~${md(end, end.getMonth() !== day.getMonth())}` : ''}`,
    title: a.title,
    left: left < 0 ? `${-left}일 지남` : left === 0 ? '오늘' : left === 1 ? '내일' : `D-${left}`,
    items: items.length > 1 ? `${items[0]} 외 ${items.length - 1}` : items[0] || '',
    all: items,
    days: left,
  };
}

/**
 * @param {import('../main.js').AppContext} ctx
 * @param {string} cacheKey
 */
export function createUpcoming(ctx, cacheKey) {
  let list = [];
  try { list = JSON.parse(localStorage.getItem(cacheKey) || '[]') || []; } catch (e) { /* 없어도 됨 */ }

  async function load() {
    try {
      const got = await ctx.api.getUpcoming();
      if (Array.isArray(got)) {
        list = got;
        try { localStorage.setItem(cacheKey, JSON.stringify(list)); } catch (e) { /* 저장 못 해도 됨 */ }
      }
    } catch (e) { /* 연결 안 됨: 지난번 것 */ }
  }

  /** 띄울 일정 하나: 가장 가까운 일정이 며칠 안(upcomingNoticeDays, 기본 2)으로 다가왔을 때만. 아니면 null */
  function next(now) {
    const within = Number(ctx.cfg.upcomingNoticeDays ?? 2);
    for (const a of list) {
      const d = describeAppointment(a, now);
      if (d) return d.days <= within ? d : null;
    }
    return null;
  }

  /** 앞으로 있을 일정 전부, 가까운 순(개인 폰 화면은 미리부터 다 보여 준다) */
  const all = (now) => list.map((a) => describeAppointment(a, now)).filter(Boolean);

  return { load, next, all };
}

// 이유식 식단표: 날짜별로 그날 먹일 메뉴(베이스·토핑·새 재료)와 큐브 만드는 날. 순수 함수.
//
// 「세훈이 초기 이유식 한 달 식단(12/21~1/19)」 문서의 '30일 식단표'·'주별로 만들 것'을 옮겼다(2026-12-15).
// 양은 ml(1작은술 = 5ml). 식단이 바뀌면 PLAN·COOK 만 고친다. 둘째 달 식단이 정해지면 PLAN 뒤에 이어 붙인다.
//
//   solidPlanFor('2026-12-25')
//   → { n: 5, day: '2026-12-25', base: '쌀죽 15', toppings: ['소고기 10', '애호박 5'], isNew: '애호박', note: '', total: '30' }
//   solidMenuText(plan)  → '쌀죽 15 + 소고기 10, 애호박 5'
//   solidPieces(plan)    → [['쌀죽 15', ''], [' + ', ''], ['소고기 10', ''], [', ', ''], ['애호박 5', 'acc']]   새 재료가 든 칸만 'acc'
//   solidCookFor('2026-12-26') → { day, uses: '12/26~1/1', cubes: [...], onDay: '…' }

const START = '2026-12-21';
const OAT3 = '쌀오트밀(3:1) 30';   // 9일차부터 쌀죽 30ml 에 오트밀 가루를 섞는다(3:1 → 15일차 2:1 → 22일차 1:1)
const OAT2 = '쌀오트밀(2:1) 30';
const OAT1 = '쌀오트밀(1:1) 30';
const p = (base, toppings, total, isNew = '', note = '') => ({ base, toppings: toppings ? toppings.split(', ') : [], total, isNew, note });

/** 1일차(12/21)부터 하루 한 줄 */
const ROWS = [
  p('쌀죽 5~10', '', '5~10', '쌀', '첫날은 한두 숟가락'),
  p('쌀죽 10~15', '', '10~15', '', '6개월 접종'),
  p('쌀죽 15', '소고기 5', '20', '소고기', '영유아검진'),
  p('쌀죽 15', '소고기 10', '25'),
  p('쌀죽 15', '소고기 10, 애호박 5', '30', '애호박'),
  p('쌀죽 15', '소고기 10, 애호박 5', '30'),
  p('쌀죽 10', '소고기 10, 애호박 5, 청경채 5', '30', '청경채'),
  p('쌀죽 20', '소고기 10, 청경채 10', '40', '', '분유 전환 시작'),
  p(OAT3, '소고기 10, 애호박 10', '50', '오트밀', '오트밀(거버)에 밀이 들어 있음'),
  p(OAT3, '소고기 10, 청경채 10', '50'),
  p(OAT3, '소고기 10, 애호박 5, 노른자 1/8개(약 2g)', '약 45', '노른자', '10분 이상 완숙'),
  p(OAT3, '소고기 10, 청경채 10', '50'),
  p(OAT3, '소고기 10, 감자 5, 단호박 5', '50', '감자·단호박'),
  p(OAT3, '소고기 10, 단호박 5, 노른자 1/4개(약 4g)', '약 50', '', '분유 전환 끝'),
  p(`${OAT2} + 밀가루 1~2g`, '소고기 10, 감자 10', '50', '밀가루', '베이스에 넣고 충분히 끓임'),
  p(OAT2, '소고기 10, 감자 10, 노른자 1/4개', '약 55'),
  p(OAT2, '소고기 10, 브로콜리 5, 양배추 5', '50', '브로콜리·양배추'),
  p(`${OAT2} + 밀가루`, '소고기 10, 브로콜리 10, 청경채 10', '60'),
  p(OAT2, '소고기 10, 양배추 10, 흰자(완숙 2g)', '약 50', '흰자'),
  p(OAT2, '소고기 10, 애호박 10, 감자 10', '60'),
  p(OAT2, '소고기 10, 당근 5', '45', '당근'),
  p(`${OAT1} + 밀가루`, '소고기 15, 당근 10, 계란(완숙) 1작은술', '60'),
  p(`${OAT1} + 땅콩버터 1~2g`, '소고기 15, 애호박 15', '60', '땅콩', '물에 풀어 베이스에 넣고 끓임'),
  p(`${OAT1} + 땅콩버터`, '소고기 15, 당근 10, 감자 10', '65'),
  p(OAT1, '닭고기 10, 애호박 15', '55', '닭고기', '이날은 소고기 대신'),
  p(`${OAT1} + 밀가루`, '소고기 15, 계란 1작은술, 당근 10', '60'),
  p(OAT1, '소고기 15, 시금치 10', '55', '시금치'),
  p(`${OAT1} + 땅콩버터`, '소고기 15, 시금치 10, 양배추 15', '70'),
  p(OAT1, '소고기 15, 흰살생선 5, 시금치 10', '60', '흰살생선'),
  p(`${OAT1} + 밀가루`, '소고기 15, 계란 2작은술, 브로콜리 15', '70'),
];

const dayOf = (s) => { const [y, m, d] = String(s).slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d); };
const keyOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const plus = (key, n) => { const d = dayOf(key); d.setDate(d.getDate() + n); return keyOf(d); };

/** 날짜가 붙은 식단표(1일차부터) */
export const PLAN = ROWS.map((r, i) => ({ n: i + 1, day: plus(START, i), ...r }));

/** 토요일마다 큐브 만드는 날: 쓰는 기간, 만들 큐브(15ml), 먹는 날 따로 준비할 것 */
export const COOK = [
  { day: '2026-12-19', uses: '12/21~12/25', cubes: ['쌀죽 5일분', '소고기 4', '애호박 2'], onDay: '' },
  { day: '2026-12-26', uses: '12/26~1/1', cubes: ['쌀죽 7일분', '소고기 8', '애호박 5', '청경채 5'], onDay: '12/29부터 매일 오트밀, 12/31 노른자' },
  { day: '2027-01-02', uses: '1/2~1/8', cubes: ['쌀죽 7일분', '소고기 8', '감자 4', '단호박 3', '브로콜리 3', '양배추 3', '청경채 2'], onDay: '매일 오트밀, 노른자·밀가루·흰자' },
  { day: '2027-01-09', uses: '1/9~1/15', cubes: ['쌀죽 7일분', '소고기 7', '당근 5', '애호박 4', '감자 3', '닭고기 2'], onDay: '매일 오트밀, 계란·밀가루·땅콩버터' },
  { day: '2027-01-16', uses: '1/16~', cubes: ['쌀죽', '소고기', '시금치', '양배추', '브로콜리', '흰살생선'], onDay: '매일 오트밀, 땅콩버터·계란·밀가루' },
];

/** 그날 식단. 식단표 밖의 날이면 null. @param {string} day 'YYYY-MM-DD' */
export const solidPlanFor = (day) => PLAN.find((x) => x.day === day) ?? null;

/** 그날이 큐브 만드는 날이면 그 내용, 아니면 null */
export const solidCookFor = (day) => COOK.find((x) => x.day === day) ?? null;

/** '쌀죽 15 + 소고기 10, 애호박 5' */
export const solidMenuText = (plan) => (plan.toppings.length ? `${plan.base} + ${plan.toppings.join(', ')}` : plan.base);

/**
 * 한 줄로 띄울 때의 조각들(순수 함수): [글, 꾸밈 class]. 새 재료가 든 칸은 'acc'(주황)
 * 새 재료 이름은 '감자·단호박'처럼 둘일 수 있고, '쌀'은 '쌀죽', '땅콩'은 '땅콩버터' 칸에 들어 있다
 * @returns {[string, string][]}
 */
export function solidPieces(plan) {
  const news = plan.isNew ? plan.isNew.split('·') : [];
  const cls = (text) => (news.some((n) => text.includes(n)) ? 'acc' : '');
  const out = [];
  plan.base.split(' + ').forEach((t, i) => { if (i) out.push([' + ', '']); out.push([t, cls(t)]); });
  plan.toppings.forEach((t, i) => { out.push([i ? ', ' : ' + ', '']); out.push([t, cls(t)]); });
  return out;
}

/**
 * 할 일·일정 쪽 이유식 칸에 띄울 것(순수 함수): 오늘 식단, 그 뒤 며칠, 오늘이 만드는 날인지, 시작 전이면 며칠 남았는지.
 * @param {string} today 'YYYY-MM-DD'
 * @param {number} [ahead] 오늘 뒤로 보여 줄 날수
 * @returns {{today: object|null, next: object[], cook: object|null, startsIn: number|null, nextCook: object|null}|null} 식단표가 다 끝났으면 null
 */
export function solidPlanView(today, ahead = 3) {
  const last = PLAN[PLAN.length - 1].day;
  if (today > last) return null;
  const startsIn = today < START ? Math.round((dayOf(START) - dayOf(today)) / 86400000) : null;
  const next = PLAN.filter((x) => x.day > today).slice(0, ahead);
  return { today: solidPlanFor(today), next, cook: solidCookFor(today), startsIn, nextCook: COOK.find((x) => x.day > today) ?? null };
}

/** '12/25(금)' */
export const solidDayLabel = (day) => { const d = dayOf(day); return `${d.getMonth() + 1}/${d.getDate()}(${'일월화수목금토'[d.getDay()]})`; };

// 이유식 식단표: 날짜별로 그날 먹일 메뉴(베이스·토핑·새 재료)와 큐브 만드는 날. 순수 함수.
//
// 처음에는 「세훈이 초기 이유식 한 달 식단(12/21~1/19)」 문서를 옮겼고(2026-12-15),
// 2027-01-01 에 그날까지는 먹은 기록(care_events 의 solid)대로, 1/2부터는 그 양(80ml 안팎)에서 이어 가게 고쳤다.
// 실제 큐브 칸에 맞춘다: 1/2는 남은 쌀죽 30 + 채소 세 칸, 1/3부터 애호박죽 50 + 채소 두 가지(15, 브로콜리만 10). 고기는 10.
// 2027-01-02 에 하루 두 끼(11시·15시)로 늘리고 땅콩·사과·달고기를 당겼다. 땅콩은 일주일 3번쯤, 계란·밀가루는 2~3번, 생선은 2번까지.
// 정한 것: 새 재료는 하루 하나, 먹어 본 재료는 계속 돌려 먹이기, 알레르기 식품을 처음 넣는 날은 평일, 계란은 노른자·흰자를 나누지 않고 완숙으로 같이.
// 양은 ml(1작은술 = 5ml). 식단이 바뀌면 PLAN·COOK 과 펌웨어 care_text.c 의 SOLID_MENU 를 같이 고친다(시험이 견줘 본다).
//
//   solidPlanFor('2027-01-03')
//   → { n: 14, day: '2027-01-03', base: '애호박죽 50 + 오트밀 반티스푼', toppings: ['소고기 10', '단호박 15', '브로콜리 10'], isNew: '단호박', note: '…', total: '85', pm: { base: '애호박죽 50', … } }
//   solidMenuText(plan)  → '애호박죽 50 + 오트밀 반티스푼 + 소고기 10, 단호박 15, 브로콜리 10'
//   solidPieces(plan)    → [['애호박죽', ''], [' + ', ''], …, ['단호박', 'acc'], …]   거실 화면용 짧은 글(이름만). 새 재료가 든 칸만 'acc'
//   solidCookFor('2026-12-26') → { day, uses: '12/26~1/1', cubes: [...], onDay: '…' }

const START = '2026-12-21';
const RICE = '쌀죽 30 + 오트밀 반티스푼';   // 쌀죽 큐브 한 칸(30ml)에 오트밀 가루를 따로 섞는다
const ZUC = '애호박죽 50 + 오트밀 반티스푼';   // 1/3부터 애호박을 섞어 얼린 죽 한 칸(50ml)
const p = (base, toppings, total, isNew = '', note = '') => ({ base, toppings: toppings ? toppings.split(', ') : [], total, isNew, note });

/** 1/3부터 하루 두 끼. 위는 11시(새 재료는 11시에만), pm 은 15시(먹어 본 재료만) */
const two = (am, pm) => ({ ...am, pm });
const PM_RICE = p('애호박죽 50', '', '50');
const PM = p('애호박죽 50', '소고기 10, 단호박 15', '75');
const PM_APPLE = p('애호박죽 50', '소고기 10, 사과 15', '75');
/** 거실 화면이 15시 메뉴로 넘어가는 시각 */
const PM_FROM_HOUR = 13;

/** 1일차(12/21)부터 하루 한 줄. 1/1까지는 실제로 먹은 것(재료별 양은 기록에 없어 합계만), 1/2부터는 먹일 것 */
const ROWS = [
  p('쌀죽', '', '10', '쌀'),
  p('쌀죽', '', '30', '', '6개월 접종'),
  p('쌀죽', '소고기', '50', '소고기', '영유아검진'),
  p('쌀죽', '소고기', '40'),
  p('쌀죽', '소고기, 애호박', '60', '애호박'),
  p('쌀죽', '소고기, 애호박', '60'),
  p('쌀죽', '소고기, 애호박, 청경채', '80', '청경채'),
  p('쌀죽', '소고기, 애호박, 청경채', '75'),
  p('쌀죽 + 오트밀', '소고기, 애호박, 청경채', '75', '오트밀', '오트밀(거버)에 밀이 들어 있음'),
  p('쌀죽 + 오트밀', '소고기, 청경채, 브로콜리', '75', '브로콜리'),
  p('쌀죽 + 오트밀', '소고기, 청경채, 브로콜리, 감자', '80', '감자'),
  p('쌀죽 + 오트밀', '소고기, 청경채, 브로콜리, 감자', '80'),
  p(RICE, '소고기 10, 청경채 15, 감자 15, 브로콜리 10', '80', '', '남은 큐브로'),
  two(p(ZUC, '소고기 10, 단호박 15, 브로콜리 10', '85', '단호박', '단호박이 없으면 청경채로'), PM_RICE),
  two(p(ZUC, '소고기 10, 감자 15, 브로콜리 10, 계란 1/4티스푼', '약 85', '계란', '10분 이상 완숙해서 통째로 으깨기'), PM_RICE),
  two(p(ZUC, '소고기 10, 청경채 15, 단호박 15, 계란 1/2티스푼', '약 90', '', '계란은 완숙'), PM_RICE),
  two(p(`${ZUC} + 밀가루 1~2g`, '소고기 10, 감자 15, 브로콜리 10', '85', '밀가루', '죽에 넣고 충분히 끓임'), PM),
  two(p(`${ZUC} + 밀가루 1~2g`, '소고기 10, 단호박 15, 청경채 15, 계란 5', '95', '', '계란은 완숙, 1티스푼'), PM),
  two(p(`${ZUC} + 땅콩버터 조금`, '소고기 10, 감자 15, 브로콜리 10', '85', '땅콩', '땅콩 100% 무가당으로 아주 조금, 죽에 묽게 풀기'), PM),
  two(p(`${ZUC} + 밀가루 1~2g`, '소고기 10, 청경채 15, 단호박 15, 사과 조금', '약 90', '사과', '사과는 익혀서 으깨기'), PM),
  two(p(ZUC, '소고기 10, 당근 15, 브로콜리 10', '85', '당근'), PM),
  two(p(ZUC, '소고기 10, 당근 15, 감자 15, 달고기 2g', '약 90', '달고기', '가시 바르고 푹 익혀서'), PM),
  two(p(`${ZUC} + 땅콩버터 조금`, '소고기 10, 청경채 15, 브로콜리 10', '85'), PM_APPLE),
  two(p(`${ZUC} + 밀가루 1~2g`, '소고기 10, 감자 15, 당근 15, 계란 5', '95', '', '계란은 완숙, 1티스푼'), PM),
  two(p(ZUC, '닭고기 10, 당근 15, 브로콜리 10', '85', '닭고기', '11시에는 소고기 대신'), PM),
  two(p(`${ZUC} + 땅콩버터 조금`, '소고기 10, 청경채 15, 감자 15, 달고기 5', '95'), PM),
  two(p(`${ZUC} + 밀가루 1~2g`, '소고기 10, 시금치 15, 브로콜리 10, 계란 5', '90', '시금치', '계란은 완숙, 1티스푼'), PM_APPLE),
  two(p(`${ZUC} + 땅콩버터 조금`, '소고기 10, 양배추 15, 당근 15', '90', '양배추'), PM),
  two(p(`${ZUC} + 밀가루 1~2g`, '소고기 10, 시금치 15, 양배추 15, 계란 10', '100', '', '계란은 완숙, 2티스푼'), PM),
  two(p(`${ZUC} + 땅콩버터 조금`, '소고기 10, 양배추 15, 브로콜리 10, 달고기 5', '90'), PM_APPLE),
];

const dayOf = (s) => { const [y, m, d] = String(s).slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d); };
const keyOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const plus = (key, n) => { const d = dayOf(key); d.setDate(d.getDate() + n); return keyOf(d); };

/** 날짜가 붙은 식단표(1일차부터) */
export const PLAN = ROWS.map((r, i) => ({ n: i + 1, day: plus(START, i), ...r }));

/** 토요일마다 큐브 만드는 날: 쓰는 기간, 만들 큐브(15ml), 먹는 날 따로 준비할 것 */
export const COOK = [
  { day: '2026-12-19', uses: '12/21~12/25', cubes: ['쌀죽 5일분', '소고기 4', '애호박 2'], onDay: '' },
  { day: '2026-12-26', uses: '12/26~1/1', cubes: ['쌀죽 7일분', '소고기 8', '애호박 5', '청경채 5'], onDay: '12/29부터 매일 오트밀' },
  // 애호박죽 한 칸 50(쌀죽 40 + 애호박 10쯤), 채소 한 칸 15(브로콜리만 10), 고기 한 칸 10. 새 재료는 죽에 섞지 않고 따로 얼린다
  { day: '2027-01-02', uses: '1/3~1/9', cubes: ['애호박죽 13', '소고기 10', '단호박 8', '청경채 3'], onDay: '매일 오트밀, 계란·밀가루·땅콩버터·사과. 브로콜리·감자는 남은 큐브로, 1/3 15시는 남은 쌀죽으로' },
  { day: '2027-01-09', uses: '1/10~1/15', cubes: ['애호박죽 12', '소고기 11', '닭고기 1', '달고기 2', '단호박 5', '당근 4', '브로콜리 3', '감자 3', '청경채 2', '사과 1'], onDay: '매일 오트밀, 계란·밀가루·땅콩버터' },
  { day: '2027-01-16', uses: '1/16~1/19', cubes: ['애호박죽 8', '소고기 8', '달고기 1', '양배추 3', '단호박 2', '시금치 2', '브로콜리 2', '사과 2', '당근 1'], onDay: '매일 오트밀, 땅콩버터·계란·밀가루' },
];

/** 그날 식단. 식단표 밖의 날이면 null. @param {string} day 'YYYY-MM-DD' */
export const solidPlanFor = (day) => PLAN.find((x) => x.day === day) ?? null;

/** 그날이 큐브 만드는 날이면 그 내용, 아니면 null */
export const solidCookFor = (day) => COOK.find((x) => x.day === day) ?? null;

/** '쌀죽 30 + 오트밀 반티스푼 + 소고기 10, 청경채 15, 브로콜리 15, 감자 15' */
export const solidMenuText = (plan) => (plan.toppings.length ? `${plan.base} + ${plan.toppings.join(', ')}` : plan.base);

/**
 * 거실 화면 한 줄에 띄울 때의 조각들(순수 함수): [글, 꾸밈 class]. 새 재료가 든 칸은 'acc'(주황)
 * 칸이 좁아서 이름만 쓴다. 양까지 적은 글은 solidMenuText(폰)
 *   애호박죽 + 오트밀 + 소고기, 단호박, 브로콜리
 * @returns {[string, string][]}
 */
export function solidPieces(plan) {
  const piece = (t) => [t.split(' ')[0], plan.isNew && t.includes(plan.isNew) ? 'acc' : ''];
  const out = [];
  plan.base.split(' + ').forEach((t, i) => { if (i) out.push([' + ', '']); out.push(piece(t)); });
  plan.toppings.forEach((t, i) => { out.push([i ? ', ' : ' + ', '']); out.push(piece(t)); });
  return out;
}

/** 그 시각에 거실 화면에 띄울 끼니(순수 함수): 두 끼인 날은 13시부터 15시 메뉴. @returns {{label: string, meal: object}} */
export const solidMealAt = (plan, hour) => (!plan.pm ? { label: '이유식', meal: plan }
  : hour < PM_FROM_HOUR ? { label: '이유식 11시', meal: plan } : { label: '이유식 15시', meal: plan.pm });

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

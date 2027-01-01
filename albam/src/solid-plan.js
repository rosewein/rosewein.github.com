// 이유식 식단표: 날짜별로 그날 먹일 메뉴(베이스·토핑·새 재료)와 큐브 만드는 날. 순수 함수.
//
// 처음에는 「세훈이 초기 이유식 한 달 식단(12/21~1/19)」 문서를 옮겼고(2026-12-15),
// 2027-01-01 에 그날까지는 먹은 기록(care_events 의 solid)대로, 1/2부터는 그 양(80ml 안팎)에서 이어 가게 고쳤다.
// 실제 큐브 칸에 맞춘다: 1/2는 남은 쌀죽 30 + 채소 세 칸, 1/3부터 애호박죽 50 + 채소 15 두 가지. 고기는 10.
// 정한 것: 새 재료는 하루 하나, 먹어 본 재료는 계속 돌려 먹이기, 알레르기 식품을 처음 넣는 날은 평일, 계란은 노른자·흰자를 나누지 않고 완숙으로 같이.
// 양은 ml(1작은술 = 5ml). 식단이 바뀌면 PLAN·COOK 과 펌웨어 care_text.c 의 SOLID_MENU 를 같이 고친다(시험이 견줘 본다).
//
//   solidPlanFor('2027-01-03')
//   → { n: 14, day: '2027-01-03', base: '애호박죽 50 + 오트밀 반티스푼', toppings: ['소고기 10', '단호박 15', '브로콜리 15'], isNew: '단호박', note: '…', total: '90' }
//   solidMenuText(plan)  → '애호박죽 50 + 오트밀 반티스푼 + 소고기 10, 단호박 15, 브로콜리 15'
//   solidPieces(plan)    → [['애호박죽 50', ''], [' + ', ''], …, ['단호박', 'acc'], [' 15', '']]   거실 화면용 짧은 글. 새 재료가 든 칸만 'acc'
//   solidCookFor('2026-12-26') → { day, uses: '12/26~1/1', cubes: [...], onDay: '…' }

const START = '2026-12-21';
const RICE = '쌀죽 30 + 오트밀 반티스푼';   // 쌀죽 큐브 한 칸(30ml)에 오트밀 가루를 따로 섞는다
const ZUC = '애호박죽 50 + 오트밀 반티스푼';   // 1/3부터 애호박을 섞어 얼린 죽 한 칸(50ml)
const p = (base, toppings, total, isNew = '', note = '') => ({ base, toppings: toppings ? toppings.split(', ') : [], total, isNew, note });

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
  p(RICE, '소고기 10, 청경채 15, 브로콜리 15, 감자 15', '85', '', '남은 큐브로'),
  p(ZUC, '소고기 10, 단호박 15, 브로콜리 15', '90', '단호박', '단호박이 없으면 청경채로'),
  p(ZUC, '소고기 10, 브로콜리 15, 감자 15, 계란 1/4티스푼', '약 90', '계란', '10분 이상 완숙, 노른자·흰자 같이 으깨서'),
  p(ZUC, '소고기 10, 청경채 15, 단호박 15, 계란 1/2티스푼', '약 90', '', '계란은 완숙, 노른자·흰자 같이'),
  p(`${ZUC} + 밀가루 1~2g`, '소고기 10, 감자 15, 브로콜리 15', '90', '밀가루', '죽에 넣고 충분히 끓임'),
  p(`${ZUC} + 밀가루 1~2g`, '소고기 10, 단호박 15, 청경채 15', '90'),
  p(ZUC, '소고기 10, 브로콜리 15, 감자 15, 계란 5', '95', '', '계란은 완숙, 1티스푼'),
  p(`${ZUC} + 밀가루 1~2g`, '소고기 10, 청경채 15, 단호박 15', '90'),
  p(ZUC, '소고기 10, 당근 15, 브로콜리 15', '90', '당근'),
  p(`${ZUC} + 밀가루`, '소고기 10, 당근 15, 감자 15, 계란 5', '95', '', '계란은 완숙, 1티스푼'),
  p(`${ZUC} + 땅콩버터 1~2g`, '소고기 10, 브로콜리 15, 청경채 15', '90', '땅콩', '물에 풀어 죽에 넣고 끓임'),
  p(`${ZUC} + 땅콩버터`, '소고기 10, 감자 15, 당근 15', '90'),
  p(ZUC, '닭고기 10, 당근 15, 브로콜리 15', '90', '닭고기', '이날은 소고기 대신'),
  p(`${ZUC} + 밀가루`, '소고기 10, 청경채 15, 감자 15, 계란 5', '95', '', '계란은 완숙, 1티스푼'),
  p(ZUC, '소고기 10, 시금치 15, 브로콜리 15', '90', '시금치'),
  p(`${ZUC} + 땅콩버터`, '소고기 10, 양배추 15, 당근 15', '90', '양배추'),
  p(ZUC, '소고기 10, 시금치 15, 양배추 15, 흰살생선 5', '95', '흰살생선'),
  p(`${ZUC} + 밀가루`, '소고기 10, 양배추 15, 브로콜리 15, 계란 10', '100', '', '계란은 완숙, 2티스푼'),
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
  // 애호박죽 한 칸 50(쌀죽 40 + 애호박 10쯤), 채소 한 칸 15, 고기 한 칸 10. 새 재료는 죽에 섞지 않고 따로 얼린다
  { day: '2027-01-02', uses: '1/3~1/8', cubes: ['애호박죽 6', '소고기 6', '브로콜리 4', '단호박 3', '감자 3', '청경채 2'], onDay: '매일 오트밀, 계란·밀가루' },
  { day: '2027-01-09', uses: '1/9~1/15', cubes: ['애호박죽 7', '소고기 6', '닭고기 1', '당근 4', '브로콜리 3', '청경채 3', '감자 3', '단호박 1'], onDay: '매일 오트밀, 계란·밀가루·땅콩버터' },
  { day: '2027-01-16', uses: '1/16~1/19', cubes: ['애호박죽 4', '소고기 4', '양배추 3', '시금치 2', '브로콜리 2', '당근 1', '흰살생선 1'], onDay: '매일 오트밀, 땅콩버터·계란·밀가루' },
];

/** 그날 식단. 식단표 밖의 날이면 null. @param {string} day 'YYYY-MM-DD' */
export const solidPlanFor = (day) => PLAN.find((x) => x.day === day) ?? null;

/** 그날이 큐브 만드는 날이면 그 내용, 아니면 null */
export const solidCookFor = (day) => COOK.find((x) => x.day === day) ?? null;

/** '쌀죽 30 + 오트밀 반티스푼 + 소고기 10, 청경채 15, 브로콜리 15, 감자 15' */
export const solidMenuText = (plan) => (plan.toppings.length ? `${plan.base} + ${plan.toppings.join(', ')}` : plan.base);

/**
 * 거실 화면 한 줄에 띄울 때의 조각들(순수 함수): [글, 꾸밈 class]. 새 재료가 든 칸은 'acc'(주황)
 * 칸이 좁아서 줄여 쓴다: 큐브가 아닌 것(오트밀·밀가루·계란처럼 조금 넣는 것)은 양을 빼고, 15씩인 채소는 묶는다. 다 적은 글은 solidMenuText(폰)
 *   쌀죽 30 + 오트밀 + 소고기 10, 청경채·브로콜리·감자 15
 * @returns {[string, string][]}
 */
export function solidPieces(plan) {
  const cls = (text) => (plan.isNew && text.includes(plan.isNew) ? 'acc' : '');
  const short = (t) => (/^(쌀죽|애호박죽|소고기|닭고기) \d+$/.test(t) ? t : t.split(' ')[0]);
  const veg = plan.toppings.filter((t) => t.endsWith(' 15'));
  const out = [];
  plan.base.split(' + ').forEach((t, i) => { if (i) out.push([' + ', '']); out.push([short(t), cls(t)]); });
  plan.toppings.forEach((t, i) => {
    const k = veg.indexOf(t);
    out.push([!i ? ' + ' : k > 0 ? '·' : ', ', ''], [short(t), cls(t)]);
    if (k >= 0 && k === veg.length - 1) out.push([' 15', '']);
  });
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

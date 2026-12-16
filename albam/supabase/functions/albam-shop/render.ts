// 알밤보드 '재고·살 것' 보기를 사람과 AI 브라우저가 읽기 쉬운 글로 바꾼다.
// care_shop_view() 의 결과(JSON)를 받아 글자(text/plain)로 돌려준다. 자바스크립트 없이 그대로 읽힌다.

export type Buy = { on_date: string; qty: number | string | null; price: number | null; store: string | null };
export type Goods = {
  name: string; qty: number | string; unit: string; place: string | null; low: boolean;
  per_day: number | string | null; days_left: number | null; run_out: string | null; url: string | null; last_buy: Buy | null;
};
export type Shop = { title: string; note: string | null; due_date: string | null; days_left: number | null; repeat: string | null };
export type Inbox = { name: string; bought_on: string; qty: number | string; unit: string | null; price: number | null; store: string | null; match: string | null };
export type View = { today: string; at: string; goods: Goods[]; shopping: Shop[]; inbox?: Inbox[] };

const SOON_DAYS = 14; // 이만큼 안에 떨어질 물건은 '곧 떨어질 것'에 따로 모은다
const WEEK = ['일', '월', '화', '수', '목', '금', '토'];

const num = (v: number | string | null | undefined): number => Number(v ?? 0);
const qtyText = (v: number | string | null | undefined): string => {
  const n = num(v);
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
};
const won = (n: number): string => n.toLocaleString('ko-KR') + '원';

// 날짜는 '12월 26일(토)'. 오늘과 해가 다르면 '2027년 2월 4일(목)'처럼 연도를 붙인다.
export function day(iso: string | null, today: string): string {
  if (!iso) return '';
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  const w = WEEK[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  const year = y !== Number(today.slice(0, 4)) ? `${y}년 ` : '';
  return `${year}${m}월 ${d}일(${w})`;
}

function stamp(at: string, today: string): string {
  const t = new Date(new Date(at).getTime() + 9 * 3600 * 1000); // 한국 시간
  const h = t.getUTCHours();
  const mm = String(t.getUTCMinutes()).padStart(2, '0');
  const ampm = h < 12 ? '오전' : '오후';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${day(t.toISOString().slice(0, 10), today)} ${ampm} ${h12}:${mm}`;
}

function left(n: number | null): string {
  if (n === null || n === undefined) return '';
  if (n === 0) return '오늘까지';
  return n > 0 ? `${n}일 남음` : `${-n}일 지남`;
}

function rate(g: Goods): string {
  const p = num(g.per_day);
  if (!(p > 0)) return '';
  if (p >= 1) return `하루 약 ${qtyText(p)}${g.unit}`;
  return `약 ${Math.round(1 / p)}일에 1${g.unit}`;
}

function lastBuy(b: Buy | null, unit: string, today: string): string {
  if (!b) return '';
  const parts = [`마지막 구입 ${day(b.on_date, today)}`];
  if (b.store) parts.push(`${b.store}에서`);
  if (b.qty !== null && b.qty !== undefined) parts.push(`${qtyText(b.qty)}${unit}`);
  if (b.price) parts.push(won(b.price));
  return parts.join(' ');
}

function goodsLine(g: Goods, today: string): string {
  const bits = [`${g.name}: ${qtyText(g.qty)}${g.unit} 남음`];
  if (g.low) bits.push('살 때 됨(남은 수가 기준 이하)');
  if (g.run_out) {
    const r = rate(g);
    bits.push(`${day(g.run_out, today)}쯤 다 떨어질 예상(${left(g.days_left)}${r ? `, ${r}` : ''})`);
  }
  const lb = lastBuy(g.last_buy, g.unit, today);
  if (lb) bits.push(lb);
  if (g.url) bits.push(`상품 주소 ${g.url}`);
  return '- ' + bits.join(' · ');
}

export function renderText(v: View, formUrl = ''): string {
  const out: string[] = [];
  out.push('알밤보드 장보기 목록 (읽기 전용)');
  out.push(`기준 시각: ${stamp(v.at, v.today)} (한국 시간)`);
  out.push('집안 물건 재고와 사야 할 것만 보여 줍니다. 여기서는 아무것도 바꿀 수 없습니다.');
  out.push('');

  out.push(`[사야 할 것] ${v.shopping.length}건, 기한이 가까운 순`);
  if (v.shopping.length === 0) out.push('- 지금은 없습니다.');
  v.shopping.forEach((s, i) => {
    const due = s.due_date ? ` (${day(s.due_date, v.today)}까지, ${left(s.days_left)})` : ' (기한 없음)';
    out.push(`${i + 1}. ${s.title}${due}`);
    if (s.note) out.push(`   메모: ${s.note.replace(/\s*\n\s*/g, ' / ')}`);
  });
  out.push('');

  const soon = v.goods.filter((g) => g.low || (g.days_left !== null && g.days_left <= SOON_DAYS));
  out.push(`[곧 떨어지거나 기준보다 적은 물건] ${soon.length}가지 (${SOON_DAYS}일 안에 떨어질 예상이거나, 남은 수가 '살 때' 기준 이하)`);
  if (soon.length === 0) out.push('- 지금은 없습니다.');
  soon.sort((a, b) => (a.days_left ?? -1) - (b.days_left ?? -1)).forEach((g) => out.push(goodsLine(g, v.today)));
  out.push('');

  out.push(`[집에 있는 물건 전체] ${v.goods.length}가지, 분류별`);
  const places: string[] = [];
  for (const g of v.goods) if (!places.includes(g.place ?? '기타')) places.push(g.place ?? '기타');
  for (const p of places) {
    out.push('');
    out.push(`${p}`);
    for (const g of v.goods.filter((x) => (x.place ?? '기타') === p)) out.push(goodsLine(g, v.today));
  }
  out.push('');
  const inbox = v.inbox ?? [];
  out.push(`[입고 대기함] ${inbox.length}건, 등록됐지만 아직 재고에 더하지 않은 것`);
  if (inbox.length === 0) out.push('- 지금은 없습니다.');
  for (const i of inbox) {
    const bits = [`${i.name} ${qtyText(i.qty)}${i.unit ?? ''}`, `${day(i.bought_on, v.today)} 구입`];
    if (i.store) bits.push(i.store);
    if (i.price) bits.push(won(i.price));
    bits.push(i.match ? `재고의 '${i.match}'에 더할 후보` : '재고에 없는 이름');
    out.push('- ' + bits.join(' · '));
  }
  if (formUrl) {
    out.push('');
    out.push(`산 물건 등록: ${formUrl}`);
    out.push('위 주소의 폼으로 한 번에 한 건씩 등록합니다. 이 주소로 열면 열쇠 칸이 미리 채워져 있습니다. 비어 있으면 지금 보고 있는 이 주소의 k= 뒤 값을 그대로 넣습니다.');
    out.push('재고 목록에 있는 물건이나 같은 종류의 소모품만 등록하고, 한 번 사고 마는 물건은 등록하지 않습니다. 위 대기함에 이미 있는 것은 다시 넣지 않습니다.');
  }
  out.push('');
  out.push('떨어질 예상일은 지금까지 쓴 속도로 어림한 값입니다. 예상일이 없는 물건은 아직 쓴 기록이 모자라서입니다.');
  return out.join('\n') + '\n';
}

// 할 일·일정 쪽의 집안 물건 재고: 화장지·세제·쌀처럼 기록으로는 줄지 않는 것이 몇 개 남았고 언제쯤 떨어질지.
//
//   집안 물건                                                  [+ 물건]
//     욕실
//       화장지                                          30롤  [−1]     ← 글을 누르면 창, [−1] 은 하나 썼어요(바로 [취소])
//       12/4 코스트코 고척점 22,490원 · 언제 떨어질지는 써 보면 알려 드려요
//     세탁
//       드라이 시트                                     73장            ← 하루에 쓰는 수를 적어 둔 것은 저절로 줄어든다([−1] 없음)
//       하루 1장 · 2월 26일 금쯤 떨어져요
//
// 창: 물건 칸(이름·세는 말·하루에 쓰는 수·살 때·분류·상품 주소) + 들고 남 한 건(샀어요 / 썼어요 / 다시 세기, 지난 날짜로도) + 내역.
// 내역의 줄마다 그 뒤 남은 수가 붙는다("언제 얼마나 줄었는지"). 잘못 넣은 줄은 [지우기](바로 [취소]).
// 남은 수·하루에 쓰는 수는 서버가 센다(supabase/041). 재고처럼 연결돼 있을 때만 바꿀 수 있다(쌓아 두지 않는다).

import { buildGoods, buildGoodsMove, goodsHint, leftText, logLine, byPlace, qtyText, rateText, PLACES } from '../src/goods.js';
import { dayKey } from './records.js';

const $ = (s) => document.querySelector(s);
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const DELETE_CONFIRM_MS = 3000;
const QTY_LABEL = { buy: '산 수', use: '쓴 수', count: '지금 있는 수' };

/**
 * @param {{api: object, now: () => Date, notify: (text: string, tone?: string) => void,
 *          notifyUndo: (text: string, revert: () => Promise<any>) => void, goods: ReturnType<import('../src/goods.js').createGoodsStore>}} ctx
 */
export function setupGoods(ctx) {
  const dialog = $('#goods');
  let editing = null;
  let move = 'buy';
  let deleteUntil = 0;
  const today = () => ctx.goods.today() || dayKey(ctx.now());

  function row(g) {
    const box = el('div', `goodsRow${g.low ? ' low' : ''}`);
    const body = el('button', 'body');
    body.type = 'button';
    const hint = goodsHint(g);
    body.append(el('span', 'name', g.name), el('span', `hint${hint.warn ? ' warn' : ''}`, hint.text));
    body.setAttribute('aria-label', `${g.name} 고치기`);
    body.addEventListener('click', () => open(g));
    box.append(body, el('span', 'val left', leftText(g)));
    // 하루에 쓰는 수를 적어 둔 것은 저절로 줄어드니 [−1] 이 없다
    if (!g.use_per_day && g.qty > 0) {
      const one = el('button', 'again', '−1');
      one.type = 'button';
      one.setAttribute('aria-label', `${g.name} 1${g.unit} 썼어요`);
      one.addEventListener('click', () => useOne(g, one));
      box.append(one);
    }
    return box;
  }
  function render() {
    const nodes = [];
    for (const group of byPlace(ctx.goods.items())) {
      if (group.place) nodes.push(el('div', 'todoGroup', group.place));
      nodes.push(...group.items.map(row));
    }
    $('#goodsList').replaceChildren(...nodes);
    $('#goodsEmpty').hidden = nodes.length > 0;
    $('#goodsEmpty').textContent = ctx.goods.loaded() ? '화장지·세제·쌀처럼 사 두고 쓰는 것을 넣어 두면, 몇 개 남았고 언제쯤 떨어질지 알려 드려요.' : '집안 물건을 받는 중이에요';
  }
  async function load() {
    const ok = await ctx.goods.load();
    render();
    if (!ok && !ctx.goods.items().length) $('#goodsEmpty').textContent = '집안 물건을 못 받았어요. 연결을 확인해 주세요';
  }

  /** [−1]: 하나 썼어요(오늘). 바로 [취소]를 띄운다 */
  async function useOne(g, btn) {
    if (btn.disabled) return;
    btn.disabled = true;   // 두 번 눌려 둘이 줄지 않게
    let r;
    try { r = await ctx.api.goodsMove({ goods_id: g.id, type: 'use', qty: 1, on_date: today() }); } catch (e) { ctx.notify('못 줄였어요. 연결을 확인해 주세요', 'warn'); btn.disabled = false; return; }
    await load();
    if (r.status !== 'saved') { ctx.notify('그 물건을 못 찾았어요', 'warn'); return; }
    ctx.notifyUndo(`${g.name} 1${g.unit} 썼어요 · ${qtyText(g.qty - 1)}${g.unit} 남음`, async () => { await ctx.api.cancelGoodsMove(r.id); await load(); });
  }

  function renderForm() {
    for (const b of document.querySelectorAll('#goodsMove [data-move]')) b.classList.toggle('on', b.dataset.move === move);
    $('#goodsQtyLabel').textContent = `${QTY_LABEL[move]}${editing ? '(안 넣으면 물건 칸만 고쳐요)' : ''}`;
    $('#goodsBuyFields').hidden = move !== 'buy';
    const armed = Date.now() < deleteUntil;
    $('#goodsDelete').hidden = !editing;
    $('#goodsDelete').textContent = armed ? '한 번 더 누르면 지워요' : '지우기';
    $('#goodsDelete').classList.toggle('warnBtn', armed);
  }
  function renderLog(log, unit) {
    $('#goodsLogBox').hidden = !log.length;
    $('#goodsLog').replaceChildren(...log.map((m) => {
      const line = logLine(m, unit);
      const r = el('div', 'goodsLogRow');
      const text = el('span', 'body');
      text.append(el('span', null, line.text), el('span', 'hint', `그 뒤 ${line.left} 남음`));
      const del = el('button', 'btn small', '지우기');
      del.type = 'button';
      del.setAttribute('aria-label', `${line.text} 지우기`);
      del.addEventListener('click', () => removeMove(m, line.text));
      r.append(text, del);
      return r;
    }));
  }
  async function loadLog(g) {
    try {
      const got = await ctx.api.getGoodsLog(g.id);
      if (editing?.id === g.id) renderLog(got.log || [], g.unit);
    } catch (e) { /* 내역은 못 받아도 넣고 고칠 수는 있다 */ }
  }
  /** 내역의 한 줄 지우기(잘못 넣은 것). 바로 [취소]를 띄운다 */
  async function removeMove(m, text) {
    const g = editing;
    try { await ctx.api.cancelGoodsMove(m.id); } catch (e) { $('#goodsMsg').textContent = '지우지 못했어요. 연결을 확인해 주세요'; return; }
    dialog.close();
    await load();
    ctx.notifyUndo(`지웠어요 · ${g.name} ${text}`, async () => { await ctx.api.cancelGoodsMove(m.id, false); await load(); });
  }

  /** @param {object|null} g  고칠 물건(없으면 새로) */
  // 분류 고르기: 누르면 칸에 들어가고, 다시 누르면 비운다. 직접 써도 된다
  function drawPlaces() {
    const now = $('#goodsPlace').value.trim();
    $('#goodsPlaces').replaceChildren(...PLACES.map((name) => {
      const b = el('button', `chip${name === now ? ' on' : ''}`, name);
      b.type = 'button';
      b.addEventListener('click', () => { $('#goodsPlace').value = name === now ? '' : name; drawPlaces(); });
      return b;
    }));
  }
  $('#goodsPlace').addEventListener('input', drawPlaces);

  function open(g) {
    editing = g;
    move = 'buy';
    deleteUntil = 0;
    $('#goodsTitle').textContent = g ? `${g.name} · ${leftText(g)}` : '집안 물건 넣기';
    $('#goodsName').value = g?.name ?? '';
    $('#goodsUnit').value = g?.unit ?? '';
    $('#goodsRate').value = g?.use_per_day ?? '';
    $('#goodsLow').value = g ? g.low_at : '';
    $('#goodsPlace').value = g?.place ?? '';
    drawPlaces();
    $('#goodsUrl').value = g?.url ?? '';
    $('#goodsLink').hidden = !g?.url;
    if (g?.url) $('#goodsLink').href = g.url;
    for (const id of ['#goodsQty', '#goodsPrice', '#goodsStore', '#goodsNote']) $(id).value = '';
    $('#goodsDate').value = today();
    $('#goodsDate').max = today();
    const rate = g && g.per_day > 0 ? `${rateText(g.per_day, g.unit)}${g.rate_from === 'set' ? '(적어 둔 것)' : '(쓴 것으로 셈)'}` : '';
    $('#goodsInfo').textContent = [rate, g ? goodsHint(g).text : ''].filter(Boolean).join(' · ');
    $('#goodsInfo').hidden = !g;
    $('#goodsMsg').textContent = '';
    renderLog([], g?.unit || '');
    renderForm();
    dialog.showModal();
    if (g) loadLog(g);
  }

  $('#goodsAdd').addEventListener('click', () => open(null));
  $('#goodsClose').addEventListener('click', () => dialog.close());
  for (const b of document.querySelectorAll('#goodsMove [data-move]')) {
    b.addEventListener('click', () => { move = b.dataset.move; $('#goodsMsg').textContent = ''; renderForm(); });
  }
  $('#goodsForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = $('#goodsMsg');
    if ($('#goodsDate').validity.badInput) { msg.textContent = '날짜를 끝까지 넣어 주세요'; return; }
    // 들고 남: 새 물건은 꼭, 고칠 때는 수를 넣었을 때만
    let first = null;
    if (!editing || $('#goodsQty').value.trim()) {
      const m = buildGoodsMove({ type: move, qty: $('#goodsQty').value, on_date: $('#goodsDate').value, price: $('#goodsPrice').value,
        store: $('#goodsStore').value, note: $('#goodsNote').value, today: today() });
      if (m.error) { msg.textContent = m.error; return; }
      first = m.p;
    }
    const { p, error } = buildGoods({ id: editing?.id, name: $('#goodsName').value, unit: $('#goodsUnit').value, place: $('#goodsPlace').value,
      low_at: $('#goodsLow').value, url: $('#goodsUrl').value, use_per_day: $('#goodsRate').value, first });
    if (error) { msg.textContent = error; return; }
    try {
      const r = await ctx.api.setGoods(p);
      if (r.status === 'not_found') { msg.textContent = '그 물건을 못 찾았어요'; return; }
      if (editing && first) await ctx.api.goodsMove({ goods_id: editing.id, ...first });
    } catch (err) { msg.textContent = '저장 못 했어요. 연결을 확인해 주세요'; return; }
    dialog.close();
    const q = first ? `${qtyText(first.qty)}${p.unit}` : '';
    ctx.notify(!editing ? `${p.name}를 넣었어요` : !first ? '고쳤어요' : first.type === 'buy' ? `${p.name} ${q} 샀어요` : first.type === 'use' ? `${p.name} ${q} 썼어요` : `${p.name} ${q}(으)로 다시 셌어요`);
    await load();
  });
  $('#goodsDelete').addEventListener('click', async () => {
    if (!editing) return;
    if (Date.now() >= deleteUntil) {
      deleteUntil = Date.now() + DELETE_CONFIRM_MS;
      renderForm();
      setTimeout(renderForm, DELETE_CONFIRM_MS + 50);
      return;
    }
    try { await ctx.api.cancelGoods(editing.id); } catch (err) { $('#goodsMsg').textContent = '지우지 못했어요. 연결을 확인해 주세요'; return; }
    dialog.close();
    ctx.notify('지웠어요');
    await load();
  });

  return { render, load };
}

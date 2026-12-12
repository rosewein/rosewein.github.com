// 할 일·일정 쪽 맨 위의 재고(기저귀): 단계별로 남은 수, 며칠분인지, 언제까지 주문할지.
//
//   기저귀 재고                                      [+ 기저귀 넣기]
//     169매 · 21일분                                               ›   ← 누르면 주문 기준(배송·여유 며칠)
//     하루 8매(지난 7일) · 1월 2일 토쯤 다 써요
//     오는 중 216매 · 주문은 1월 24일 일까지 (D-43)
//     3단계
//       맥스드라이 밴드 · 쓰는 중                              65매 ›
//     4단계
//       맥스드라이 팬티                                       104매 ›
//       네이처메이드 밤부 팬티 · 오는 중 216매                   0매 ›
//
// 남은 수는 서버가 센다(마지막으로 센 수 + 들어온 수 − 그 뒤 기저귀 기록 수, supabase/031). 쓰는 중인 품목 하나만 줄어든다.
// 줄을 누르면 고치기 창: 다시 세기 / 들어옴 / 주문함, [도착했어요], [이걸로 바꿔 쓰기], [지우기].
// 할 일처럼 연결돼 있을 때만 바꿀 수 있다(쌓아 두지 않는다).

import { buildStockItem, buildStockDays, summaryText, itemHint, countedText, UNIT } from '../src/stock.js';
import { dayKey } from './records.js';

const $ = (s) => document.querySelector(s);
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const DELETE_CONFIRM_MS = 3000;
const KIND = 'diaper';
const MOVE_LABEL = { count: '지금 있는 수(매)', in: '들어온 수(매)', order: '주문한 수(매)' };

/**
 * @param {{api: object, notify: (text: string, tone?: string) => void, notifyUndo: (text: string, revert: () => Promise<any>) => void,
 *          stock: ReturnType<import('../src/stock.js').createStockStore>}} ctx
 */
export function setupStock(ctx) {
  const dialog = $('#stock');
  const daysDialog = $('#stockDays');
  const unit = UNIT[KIND];
  let editing = null;
  let move = 'count';
  let deleteUntil = 0;

  function render() {
    const s = ctx.stock.summary(KIND);
    const t = summaryText(s, KIND);
    $('#stockSum').hidden = !s.sizes.length;
    $('#stockHead').textContent = t.head;
    $('#stockSub').textContent = t.sub;
    $('#stockOrder').textContent = t.order;
    $('#stockOrder').hidden = !t.order;
    $('#stockOrder').classList.toggle('due', t.due);
    const nodes = [];
    for (const g of s.sizes) {
      nodes.push(el('div', 'todoGroup', g.size || '단계 없음'));
      for (const i of g.items) {
        const b = el('button', `rec stock${i.state === 'using' ? ' using' : ''}`);
        const body = el('span', 'body');
        body.append(el('span', 'name', i.name));
        const hint = itemHint(i);
        if (hint) body.append(el('span', `hint${i.state === 'using' && i.qty <= 0 ? ' warn' : ''}`, hint));
        b.append(body, el('span', 'val', `${Math.max(0, i.qty)}${unit}`), el('span', 'go', '›'));
        b.setAttribute('aria-label', `${g.size} ${i.name} 고치기`.trim());
        b.addEventListener('click', () => open(i));
        nodes.push(b);
      }
    }
    $('#stockList').replaceChildren(...nodes);
    $('#stockEmpty').hidden = nodes.length > 0;
    $('#stockEmpty').textContent = ctx.stock.loaded() ? '지금 있는 기저귀를 단계별로 넣어 두면, 기록한 만큼 줄어들고 언제 주문할지 알려 드려요.' : '재고를 받는 중이에요';
  }
  async function load() {
    const ok = await ctx.stock.load();
    render();
    if (!ok && !ctx.stock.data().items.length) $('#stockEmpty').textContent = '재고를 못 받았어요. 연결을 확인해 주세요';
  }

  function renderForm() {
    const i = editing;
    $('#stockNewFields').hidden = !!i;
    $('#stockEditFields').hidden = !i;
    for (const b of document.querySelectorAll('#stockMove [data-move]')) b.classList.toggle('on', b.dataset.move === move);
    $('#stockQtyLabel').textContent = MOVE_LABEL[move];
    const order = i?.orders?.[0];
    $('#stockArrive').hidden = !order;
    if (order) $('#stockArrive').textContent = `도착했어요 · ${order.qty}${unit}`;
    $('#stockUse').hidden = !i || i.state === 'using';
    const armed = Date.now() < deleteUntil;
    $('#stockDelete').hidden = !i;
    $('#stockDelete').textContent = armed ? '한 번 더 누르면 지워요' : '지우기';
    $('#stockDelete').classList.toggle('warnBtn', armed);
  }
  function open(i) {
    editing = i;
    move = 'count';
    deleteUntil = 0;
    $('#stockTitle').textContent = i ? '기저귀 고치기' : '기저귀 넣기';
    $('#stockName').value = i?.name ?? '';
    $('#stockSize').value = i?.size ?? '';
    $('#stockQty').value = '';
    $('#stockNow').value = '';
    $('#stockComing').value = '';
    $('#stockInfo').textContent = i ? [`지금 ${Math.max(0, i.qty)}${unit}`, countedText(i, (at) => dayKey(new Date(at)))].filter(Boolean).join(' · ') : '';
    $('#stockInfo').hidden = !i;
    $('#stockMsg').textContent = '';
    renderForm();
    dialog.showModal();
  }
  /** 창에서 한 일을 서버에 보내고 닫는다 */
  async function act(run, done, failText) {
    try { await run(); } catch (e) { $('#stockMsg').textContent = `${failText} 연결을 확인해 주세요`; return false; }
    dialog.close();
    if (done) ctx.notify(done);
    await load();
    return true;
  }

  $('#stockAdd').addEventListener('click', () => open(null));
  $('#stockClose').addEventListener('click', () => dialog.close());
  for (const b of document.querySelectorAll('#stockMove [data-move]')) {
    b.addEventListener('click', () => { move = b.dataset.move; $('#stockMsg').textContent = ''; renderForm(); });
  }
  $('#stockForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const { p, move: m, error } = buildStockItem({ id: editing?.id, kind: KIND, name: $('#stockName').value, size: $('#stockSize').value,
      qty: editing ? $('#stockQty').value : $('#stockNow').value, coming: $('#stockComing').value, move });
    if (error) { $('#stockMsg').textContent = error; return; }
    const done = !editing ? '기저귀를 넣었어요' : !m ? '고쳤어요' : m.type === 'count' ? `${m.qty}${unit}로 다시 셌어요` : m.type === 'in' ? `${m.qty}${unit} 들어왔어요` : `${m.qty}${unit} 주문했어요`;
    await act(async () => {
      await ctx.api.setStockItem(p);
      if (m) await ctx.api.stockMove({ item_id: editing.id, ...m });
    }, done, '저장 못 했어요.');
  });
  // 도착했어요: 오는 중이던 것이 재고로. 바로 [취소]를 띄운다
  $('#stockArrive').addEventListener('click', async () => {
    const order = editing?.orders?.[0];
    if (!order) return;
    const name = editing.name;
    const ok = await act(() => ctx.api.stockArrive(order.id), '', '도착 표시를 못 했어요.');
    if (ok) ctx.notifyUndo(`도착했어요 · ${name} ${order.qty}${unit}`, async () => { await ctx.api.stockArrive(order.id, false); await load(); });
  });
  $('#stockUse').addEventListener('click', () => {
    if (editing) act(() => ctx.api.useStockItem(editing.id), `이제 ${[editing.size, editing.name].filter(Boolean).join(' ')}에서 줄어들어요`, '바꾸지 못했어요.');
  });
  $('#stockDelete').addEventListener('click', () => {
    if (!editing) return;
    if (Date.now() >= deleteUntil) {
      deleteUntil = Date.now() + DELETE_CONFIRM_MS;
      renderForm();
      setTimeout(renderForm, DELETE_CONFIRM_MS + 50);
      return;
    }
    act(() => ctx.api.cancelStockItem(editing.id), '지웠어요', '지우지 못했어요.');
  });

  // ── 주문 기준: 배송 며칠 + 여유 며칠 ──
  $('#stockSum').addEventListener('click', () => {
    const d = ctx.stock.data();
    $('#stockLead').value = d.lead_days;
    $('#stockSpare').value = d.spare_days;
    $('#stockDaysMsg').textContent = '';
    daysDialog.showModal();
  });
  $('#stockDaysClose').addEventListener('click', () => daysDialog.close());
  $('#stockDaysForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const { lead, spare, error } = buildStockDays({ lead: $('#stockLead').value, spare: $('#stockSpare').value });
    if (error) { $('#stockDaysMsg').textContent = error; return; }
    try { await ctx.api.setStockDays(lead, spare); } catch (err) { $('#stockDaysMsg').textContent = '저장 못 했어요. 연결을 확인해 주세요'; return; }
    daysDialog.close();
    ctx.notify('주문 기준을 바꿨어요');
    await load();
  });

  return { render, load };
}

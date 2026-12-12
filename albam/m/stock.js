// 할 일·일정 쪽 맨 위의 재고: 기저귀(단계별)·분유가 얼마나 남았고, 며칠분인지, 언제까지 주문할지.
//
//   재고                                        [+ 기저귀] [+ 분유]
//     기저귀
//     169매 · 21일분                                               ›   ← 누르면 주문 기준(배송·여유 며칠)
//     하루 8매(지난 7일) · 1월 2일 토쯤 다 써요
//     오는 중 216매 · 주문은 1월 24일 일까지 (D-43)
//     3단계
//       맥스드라이 밴드 · 쓰는 중                              65매 ›
//     4단계
//       맥스드라이 팬티                                       104매 ›
//       네이처메이드 밤부 팬티 · 오는 중 216매                   0매 ›
//     분유                                                             ← 품목을 넣은 종류만 보인다
//     2통 · 12일분 …
//
// 남은 수는 서버가 센다(마지막으로 센 수 + 들어온 수 − 그 뒤 쓴 수, supabase/031). 종류마다 쓰는 중인 품목 하나만 줄어든다.
//   기저귀: 기저귀 기록 한 건에 1매 / 분유: 수유량(ml)을 스푼·통 무게로 통으로 바꾼다(한 스푼의 완성량은 설정의 분유 값)
// 줄을 누르면 고치기 창: 다시 세기 / 들어옴 / 주문함, [도착했어요], [이걸로 바꿔 쓰기], [지우기].
// 할 일처럼 연결돼 있을 때만 바꿀 수 있다(쌓아 두지 않는다).

import { buildStockItem, buildStockDays, summaryText, itemHint, countedText, qtyText, asQty, UNIT, KINDS, KIND_LABEL } from '../src/stock.js';
import { dayKey } from './records.js';

const $ = (s) => document.querySelector(s);
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const DELETE_CONFIRM_MS = 3000;
const MOVE_LABEL = { count: '지금 있는 수', in: '들어온 수', order: '주문한 수' };
const NAME_HINT = { diaper: '예: 맥스드라이 팬티', formula: '예: 압타밀' };
const SIZE_HINT = { diaper: '예: 4단계', formula: '예: 2단계' };

/**
 * @param {{api: object, cfg: {formula?: {mlPerScoop: number}}, notify: (text: string, tone?: string) => void,
 *          notifyUndo: (text: string, revert: () => Promise<any>) => void, stock: ReturnType<import('../src/stock.js').createStockStore>}} ctx
 */
export function setupStock(ctx) {
  const dialog = $('#stock');
  const daysDialog = $('#stockDays');
  let editing = null;
  let kind = 'diaper';
  let move = 'count';
  let deleteUntil = 0;
  const q = (n, k = kind) => `${qtyText(n, k)}${UNIT[k]}`;

  function renderKind(k) {
    const s = ctx.stock.summary(k);
    if (!s.sizes.length) return null;
    const t = summaryText(s, k);
    const box = el('div', 'kind');
    box.id = k === 'diaper' ? 'stockDiaper' : 'stockFormula';
    const sum = el('button', 'rec two stockSum');
    sum.setAttribute('aria-label', `${KIND_LABEL[k]} 주문 기준 바꾸기`);
    const body = el('span', 'body');
    body.append(el('span', 'hint', KIND_LABEL[k]), el('span', 'val head', t.head), el('span', 'hint sub', t.sub));
    if (t.order) body.append(el('span', `hint order${t.due ? ' due' : ''}`, t.order));
    sum.append(body, el('span', 'go', '›'));
    sum.addEventListener('click', openDays);
    const list = el('div', 'list');
    for (const g of s.sizes) {
      list.append(el('div', 'todoGroup', g.size || '단계 없음'));
      for (const i of g.items) {
        const b = el('button', `rec stock${i.state === 'using' ? ' using' : ''}`);
        const text = el('span', 'body');
        text.append(el('span', 'name', i.name));
        const hint = itemHint(i);
        if (hint) text.append(el('span', `hint${i.state === 'using' && i.qty <= 0 ? ' warn' : ''}`, hint));
        b.append(text, el('span', 'val', q(i.qty, k)), el('span', 'go', '›'));
        b.setAttribute('aria-label', `${g.size} ${i.name} 고치기`.trim());
        b.addEventListener('click', () => open(i, k));
        list.append(b);
      }
    }
    box.append(sum, list);
    return box;
  }
  function render() {
    const boxes = KINDS.map(renderKind).filter(Boolean);
    $('#stockKinds').replaceChildren(...boxes);
    $('#stockEmpty').hidden = boxes.length > 0;
    $('#stockEmpty').textContent = ctx.stock.loaded() ? '지금 있는 기저귀·분유를 넣어 두면, 기록한 만큼 줄어들고 언제 주문할지 알려 드려요.' : '재고를 받는 중이에요';
  }
  async function load() {
    const ok = await ctx.stock.load();
    render();
    if (!ok && !ctx.stock.data().items.length) $('#stockEmpty').textContent = '재고를 못 받았어요. 연결을 확인해 주세요';
  }

  function renderForm() {
    const i = editing;
    const unit = UNIT[kind];
    $('#stockFormulaFields').hidden = kind !== 'formula';
    $('#stockNewFields').hidden = !!i;
    $('#stockEditFields').hidden = !i;
    $('#stockNowLabel').textContent = `지금 있는 수(${unit})`;
    $('#stockComingLabel').textContent = `오는 중(${unit}, 없으면 비움)`;
    for (const b of document.querySelectorAll('#stockMove [data-move]')) b.classList.toggle('on', b.dataset.move === move);
    $('#stockQtyLabel').textContent = `${MOVE_LABEL[move]}(${unit})`;
    const order = i?.orders?.[0];
    $('#stockArrive').hidden = !order;
    if (order) $('#stockArrive').textContent = `도착했어요 · ${q(order.qty)}`;
    $('#stockUse').hidden = !i || i.state === 'using';
    const armed = Date.now() < deleteUntil;
    $('#stockDelete').hidden = !i;
    $('#stockDelete').textContent = armed ? '한 번 더 누르면 지워요' : '지우기';
    $('#stockDelete').classList.toggle('warnBtn', armed);
  }
  /** @param {object|null} i  고칠 품목(없으면 새로)  @param {string} k  종류 */
  function open(i, k) {
    editing = i;
    kind = k;
    move = 'count';
    deleteUntil = 0;
    $('#stockTitle').textContent = `${KIND_LABEL[k]} ${i ? '고치기' : '넣기'}`;
    $('#stockName').value = i?.name ?? '';
    $('#stockName').placeholder = NAME_HINT[k];
    $('#stockSize').value = i?.size ?? '';
    $('#stockSize').placeholder = SIZE_HINT[k];
    $('#stockPack').value = i?.pack_g ?? '';
    $('#stockScoop').value = i?.scoop_g ?? '';
    $('#stockQty').value = '';
    $('#stockNow').value = '';
    $('#stockComing').value = '';
    $('#stockInfo').textContent = i ? [`지금 ${q(i.qty)}`, countedText(i, (at) => dayKey(new Date(at)))].filter(Boolean).join(' · ') : '';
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

  $('#stockAdd').addEventListener('click', () => open(null, 'diaper'));
  $('#stockAddFormula').addEventListener('click', () => open(null, 'formula'));
  $('#stockClose').addEventListener('click', () => dialog.close());
  for (const b of document.querySelectorAll('#stockMove [data-move]')) {
    b.addEventListener('click', () => { move = b.dataset.move; $('#stockMsg').textContent = ''; renderForm(); });
  }
  $('#stockForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const { p, move: m, error } = buildStockItem({ id: editing?.id, kind, name: $('#stockName').value, size: $('#stockSize').value,
      qty: editing ? $('#stockQty').value : $('#stockNow').value, coming: $('#stockComing').value, move,
      pack_g: $('#stockPack').value, scoop_g: $('#stockScoop').value, scoop_ml: ctx.cfg.formula?.mlPerScoop ?? 100 / 3 });
    if (error) { $('#stockMsg').textContent = error; return; }
    const done = !editing ? `${KIND_LABEL[kind]}를 넣었어요` : !m ? '고쳤어요' : m.type === 'count' ? `${asQty(q(m.qty))} 다시 셌어요` : m.type === 'in' ? `${q(m.qty)} 들어왔어요` : `${q(m.qty)} 주문했어요`;
    await act(async () => {
      await ctx.api.setStockItem(p);
      if (m) await ctx.api.stockMove({ item_id: editing.id, ...m });
    }, done, '저장 못 했어요.');
  });
  // 도착했어요: 오는 중이던 것이 재고로. 바로 [취소]를 띄운다
  $('#stockArrive').addEventListener('click', async () => {
    const order = editing?.orders?.[0];
    if (!order) return;
    const text = `도착했어요 · ${editing.name} ${q(order.qty)}`;
    const ok = await act(() => ctx.api.stockArrive(order.id), '', '도착 표시를 못 했어요.');
    if (ok) ctx.notifyUndo(text, async () => { await ctx.api.stockArrive(order.id, false); await load(); });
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

  // ── 주문 기준: 배송 며칠 + 여유 며칠(기저귀·분유가 같이 쓴다) ──
  function openDays() {
    const d = ctx.stock.data();
    $('#stockLead').value = d.lead_days;
    $('#stockSpare').value = d.spare_days;
    $('#stockDaysMsg').textContent = '';
    daysDialog.showModal();
  }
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

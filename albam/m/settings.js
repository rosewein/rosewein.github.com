// 설정 쪽: 예방접종 일정표, 영유아 건강검진, 자주 쓰는 문구 모아 보기, 더 넣기 버튼 고르기·순서, 알림, 로그아웃.
// (일정 넣기·고치기는 할 일·일정 쪽 m/plan.js 로 옮겼다. 여기서는 예약을 접종표·검진표에 맞춰 보려고 읽기만 한다.)
//
//   예방접종 일정표    맞음 14 · 예약 5 · 지금 맞을 때 0 · 시기 지남 0
//                      6개월(12/18~)  DTaP 3차 …… 예약 12/22         ← 표준예방접종일정표에 맞은 기록·예약을 맞춰 본다
//   영유아 건강검진    건강검진 2차 4~6개월 …… 지금 받을 때(1/17까지) [받았어요]
//   자주 쓰는 문구     수유 · 유산균, 비타민D ›   목욕 · 보습로션 ›  …
//   더 넣기 버튼       [▲][▼] 산책 [보임]   …                        ← 모든 화면에 같이 적용
//
// 여기서 바꾼 것은 Supabase 에 들어가서 거실 화면·보드에도 같이 적용된다. 연결돼 있을 때만 된다.

import { isBuiltinKind, recordTypes } from '../src/domain.js';
import { vaccineStatus, statusText } from '../src/vaccines.js';
import { checkupStatus } from '../src/checkups.js';

const $ = (s) => document.querySelector(s);
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };

/**
 * @param {{api: object, now: () => Date, refresh: () => Promise<void>, notify: (text: string, tone?: string) => void,
 *          phrases: {of: Function, manage: Function, labelOf: Function}, push: {render: Function, disable: Function},
 *          openEntry: (kind: string, opts?: {memo?: string}) => void}} ctx
 */
export function setupSettings(ctx) {
  /** 앞으로의 일정(예약): 접종표·검진표의 '예약 12/22'에 쓴다 */
  let list = [];
  const fail = (what) => ctx.notify(`${what} 못 했어요. 연결을 확인해 주세요`, 'warn');
  async function loadAppointments() {
    try { list = await ctx.api.getAppointments(); renderVaccines(); renderCheckups(); } catch (e) { /* 예약 없이 보여 준다 */ }
  }

  // ── 예방접종 일정표 ──
  let vax = null;
  let vaxAll = false;
  function renderVaccines() {
    if (!vax?.baby?.birth_date) return;
    const now = ctx.now();
    const s = vaccineStatus({ birth: vax.baby.birth_date, sex: vax.baby.sex, records: vax.records, appointments: list, now });
    const c = s.counts;
    $('#vaxSummary').textContent = `맞음 ${c.done} · 예약 ${c.booked} · 지금 맞을 때 ${c.due} · 시기 지남 ${c.overdue}`;
    // 처음엔 지난 것과 곧 올 것(아직 안 온 시기 둘)까지만. [전체 일정 보기]로 12세까지
    const started = s.periods.filter((p) => p.rows.some((r) => r.status !== 'later'));
    const coming = s.periods.filter((p) => p.rows.every((r) => r.status === 'later'));
    const shown = vaxAll ? s.periods : [...started, ...coming.slice(0, 2)];
    const nodes = [];
    for (const p of shown) {
      const open = p.rows.find((r) => r.status !== 'done');
      const head = el('div', 'vaxPeriod');
      head.append(el('span', '', p.label), el('span', '', open ? '' : '모두 맞음'));
      nodes.push(head);
      for (const r of p.rows) {
        const row = el('div', `vaxRow ${r.status}`);
        // 표는 질병별이라, 맞은(맞을) 백신의 상품명을 이름 아래 작게 보인다: "폐렴구균 1차" / "프리베나20"
        const name = el('span', '', `${r.name}${r.of > 1 ? ` ${r.dose}차` : ''}`);
        if (r.product) name.append(el('span', 'prod', r.product));
        row.append(name, el('span', 'st', statusText(r)));
        nodes.push(row);
      }
    }
    const fluHead = el('div', 'vaxPeriod'); fluHead.append(el('span', '', '6개월부터 매년'));
    const flu = el('div', `vaxRow ${s.flu.booked.length ? 'booked' : s.flu.done.length ? 'done' : s.flu.started ? 'due' : 'later'}`);
    const md = (k) => { const [, m, d] = k.split('-').map(Number); return `${m}/${d}`; };
    flu.append(el('span', '', `${s.flu.name} · 첫해는 4주 간격 2회`),
      el('span', 'st', s.flu.booked.length ? `예약 ${md(s.flu.booked[0])}` : s.flu.done.length ? `맞음 ${s.flu.done.map(md).join(', ')}` : s.flu.started ? '지금 맞을 때' : `${md(s.flu.from)}부터`));
    nodes.push(fluHead, flu);
    if (s.others.length) {
      const head = el('div', 'vaxPeriod'); head.append(el('span', '', '표에 없는 접종'));
      nodes.push(head, ...s.others.map((o) => { const row = el('div', 'vaxRow done'); const d = new Date(o.at); row.append(el('span', '', o.text), el('span', 'st', `맞음 ${d.getMonth() + 1}/${d.getDate()}`)); return row; }));
    }
    $('#vaxList').replaceChildren(...nodes);
    $('#vaxMore').hidden = !coming.length;
    $('#vaxMore').textContent = vaxAll ? '곧 올 것까지만 보기' : '전체 일정 보기(12세까지)';
  }
  // ── 영유아 건강검진 ──
  let checkAll = false;
  function renderCheckups() {
    if (!vax?.baby?.birth_date) return;
    const s = checkupStatus({ birth: vax.baby.birth_date, records: vax.checkups || [], appointments: list, now: ctx.now() });
    const c = s.counts;
    $('#checkSummary').textContent = `받음 ${c.done} · 예약 ${c.booked} · 지금 받을 때 ${c.due} · 시기 지남 ${c.overdue}`;
    // 처음엔 지난 것과 곧 올 것 하나씩(건강·구강)까지만
    const later = s.rows.filter((r) => r.status === 'later');
    const firstLater = new Set(['health', 'dental'].map((k) => later.find((r) => r.key === k)).filter(Boolean));
    const shown = checkAll ? s.rows : s.rows.filter((r) => r.status !== 'later' || firstLater.has(r));
    $('#checkList').replaceChildren(...shown.map((r) => {
      const open = r.status === 'due' || r.status === 'overdue' || r.status === 'booked';
      const row = el('div', `vaxRow ${r.status}${open ? ' act' : ''}`);
      const text = statusText(r).replace('맞음', '받음').replace('맞을 때', '받을 때');
      row.append(el('span', 'grow', `${r.name} ${r.n}차 · ${r.period}`), el('span', 'st', text));
      if (open) {
        // 받았어요: 영유아검진 기록 창을 "2차"가 채워진 채로 연다(날짜는 창에서 고친다)
        const b = el('button', 'btn', '받았어요');
        b.setAttribute('aria-label', `${r.name} ${r.n}차 받았어요`);
        b.addEventListener('click', () => ctx.openEntry('checkup', { memo: `${r.key === 'dental' ? '구강검진 ' : ''}${r.n}차` }));
        row.append(b);
      }
      return row;
    }));
    $('#checkMore').hidden = later.length <= firstLater.size;
    $('#checkMore').textContent = checkAll ? '곧 올 것까지만 보기' : '전체 검진 보기(71개월까지)';
  }
  $('#checkMore').addEventListener('click', () => { checkAll = !checkAll; renderCheckups(); });

  async function loadVaccines() {
    try { vax = await ctx.api.getVaccines(); renderVaccines(); renderCheckups(); } catch (e) { $('#vaxSummary').textContent = '접종 기록을 못 받았어요. 연결을 확인해 주세요'; }
  }
  $('#vaxMore').addEventListener('click', () => { vaxAll = !vaxAll; renderVaccines(); });

  // ── 자주 쓰는 문구: 종류마다 한 줄, 누르면 더하기·지우기 창 ──
  function renderPhrases() {
    const kinds = ['feed', ...recordTypes().filter((t) => !isBuiltinKind(t.key)).map((t) => t.key)];
    $('#phraseKinds').replaceChildren(...kinds.map((kind) => {
      const texts = ctx.phrases.of(kind);
      const b = el('button', 'rec two');
      const body = el('span', 'body');
      body.append(el('span', 'val', ctx.phrases.labelOf(kind)), texts.length ? ` ${texts.join(', ')}` : '');
      if (!texts.length) body.append(el('span', 'hint', ' 문구 없음'));
      b.append(body, el('span', 'go', '›'));
      b.addEventListener('click', () => ctx.phrases.manage(kind));
      return b;
    }));
  }

  // ── 더 넣기 버튼: 보임/숨김, 순서 ──
  function renderTypes() {
    const types = recordTypes().filter((t) => !isBuiltinKind(t.key));
    $('#typeList').replaceChildren(...types.map((t, i) => {
      const row = el('div', 'typeRow');
      const up = el('button', 'btn step', '▲'); up.setAttribute('aria-label', `${t.label} 위로`); up.disabled = i === 0;
      const down = el('button', 'btn step', '▼'); down.setAttribute('aria-label', `${t.label} 아래로`); down.disabled = i === types.length - 1;
      const move = async (to) => {
        const keys = types.map((x) => x.key);
        keys.splice(to, 0, keys.splice(i, 1)[0]);
        try { await ctx.api.orderRecordTypes(keys); await ctx.refresh(); render(); } catch (e) { fail('순서를 바꾸지'); }
      };
      up.addEventListener('click', () => move(i - 1));
      down.addEventListener('click', () => move(i + 1));
      const show = el('button', `btn toggle${t.in_more ? ' on' : ''}`, t.in_more ? '보임' : '숨김');
      show.setAttribute('aria-pressed', String(!!t.in_more));
      show.setAttribute('aria-label', `${t.label} 더 넣기에 ${t.in_more ? '보임' : '숨김'}`);
      show.addEventListener('click', async () => {
        try { await ctx.api.showRecordType(t.key, !t.in_more); await ctx.refresh(); render(); } catch (e) { fail('바꾸지'); }
      });
      row.append(up, down, el('span', 'grow', t.label), show);
      return row;
    }));
  }

  function render() {
    renderPhrases();
    renderTypes();
    $('#account').textContent = ctx.api.demo ? '미리 보기(가짜 데이터)' : ctx.api.email();
    $('#logout').hidden = !!ctx.api.demo;
    ctx.push.render();
  }
  // 로그아웃하면 이 기기로 알림이 더 가지 않게 구독부터 뺀다
  $('#logout').addEventListener('click', async () => { await ctx.push.disable().catch(() => {}); ctx.api.signOut(); });

  return { show() { render(); loadAppointments(); loadVaccines(); }, render };
}

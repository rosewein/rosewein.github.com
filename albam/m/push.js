// 새 기록 알림(웹 푸시) 켜기·끄기. 설정 쪽의 "알림" 칸.
//
//   알림   새 수유·기저귀·잠을 알려 줘요(이 폰에서 넣은 기록은 빼고)      [알림 켜기]
//   알림   켜짐 · 다른 기기에서 넣은 기록을 알려 줘요          [시험 알림] [끄기]
//
// 켜면 브라우저가 준 구독(주소·열쇠)을 서버에 넣는다(supabase/024 care_push_subscribe). 알림은 서버가 보내고
// 서비스 워커(sw.js 의 push)가 띄운다. 아이폰은 홈 화면에 추가한 아이콘으로 열었을 때만 된다(iOS 16.4+).
// 화면을 열 때마다 sync() 가 구독을 다시 알린다: 서버가 "이 기기가 넣은 기록"을 로그인 세션으로 가리기 때문.

const $ = (s) => document.querySelector(s);

/**
 * 이 기기에서 알림을 켤 수 있나(순수 함수)
 * @param {{hasSW: boolean, hasPush: boolean, hasNotification: boolean, permission: string, ios: boolean, standalone: boolean}} env
 * @returns {'ok'|'ios_tab'|'denied'|'unsupported'}
 */
export function pushSupport(env) {
  if (env.ios && !env.standalone) return 'ios_tab';
  if (!env.hasSW || !env.hasPush || !env.hasNotification) return 'unsupported';
  if (env.permission === 'denied') return 'denied';
  return 'ok';
}

/** base64url → Uint8Array (applicationServerKey 용, 순수 함수) */
export function keyBytes(text) {
  const s = atob(String(text).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

/** 어느 기기인지 짧게(순수 함수) */
export function deviceLabel(ua) {
  if (/iPhone|iPad|iPod/.test(ua)) return '아이폰';
  if (/Android/.test(ua)) return '안드로이드';
  if (/Macintosh/.test(ua)) return '맥';
  if (/Windows/.test(ua)) return '윈도우';
  return '브라우저';
}

/** 브라우저 구독(toJSON) → care_push_subscribe 입력(순수 함수). 열쇠가 없으면 null */
export function subscriptionRow(json, ua = '') {
  const { endpoint, keys } = json || {};
  if (!endpoint || !keys?.p256dh || !keys?.auth) return null;
  return { endpoint, p256dh: keys.p256dh, auth: keys.auth, label: deviceLabel(ua) };
}

const TEXT = {
  unsupported: '이 브라우저는 알림을 받을 수 없어요',
  ios_tab: '아이폰은 홈 화면에 추가한 알밤보드 아이콘으로 열어야 알림을 켤 수 있어요',
  denied: '알림이 막혀 있어요. 폰의 설정 → 알림 → 알밤보드에서 허용해 주세요',
  off: '새 수유·기저귀·잠 기록을 알려 줘요. 이 폰에서 넣은 기록은 빼고요',
  on: '켜짐 · 다른 기기에서 넣은 수유·기저귀·잠을 알려 줘요',
};

/** @param {{api: object, notify: (text: string, tone?: string) => void}} ctx */
export function setupPush(ctx) {
  const env = () => ({
    hasSW: 'serviceWorker' in navigator,
    hasPush: 'PushManager' in window,
    hasNotification: 'Notification' in window,
    permission: 'Notification' in window ? Notification.permission : 'default',
    ios: /iPhone|iPad|iPod/.test(navigator.userAgent),
    standalone: navigator.standalone === true || matchMedia('(display-mode: standalone)').matches,
  });
  const usable = () => !ctx.api.demo && pushSupport(env()) === 'ok';
  let busy = false;

  async function current() {
    if (!usable()) return null;
    const reg = await navigator.serviceWorker.ready;
    return reg.pushManager.getSubscription();
  }

  async function render() {
    const support = ctx.api.demo ? 'unsupported' : pushSupport(env());
    let sub = null;
    try { sub = support === 'ok' ? await current() : null; } catch (e) { /* 못 읽으면 꺼진 것으로 */ }
    const on = !!sub && Notification.permission === 'granted';
    $('#pushText').textContent = ctx.api.demo ? '미리 보기에서는 알림을 켤 수 없어요' : support !== 'ok' ? TEXT[support] : on ? TEXT.on : TEXT.off;
    $('#pushToggle').hidden = support !== 'ok';
    $('#pushToggle').textContent = on ? '끄기' : '알림 켜기';
    $('#pushToggle').setAttribute('aria-pressed', String(on));
    $('#pushToggle').disabled = busy;
    $('#pushTest').hidden = !on;
    $('#pushTest').disabled = busy;
  }

  async function enable() {
    // 아이폰은 누른 바로 그 자리에서 물어야 허용 창이 뜬다(첫 await 가 이것이어야 한다)
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') { ctx.notify('알림을 허용하지 않았어요', 'warn'); return; }
    const key = await ctx.api.pushKey();
    if (!key) { ctx.notify('서버에 알림 설정이 아직 없어요', 'warn'); return; }
    const reg = await navigator.serviceWorker.ready;
    const opts = { userVisibleOnly: true, applicationServerKey: keyBytes(key) };
    let sub;
    try {
      sub = await reg.pushManager.subscribe(opts);
    } catch (e) {
      // 예전 서버 열쇠로 된 구독이 남아 있으면 지우고 다시
      const old = await reg.pushManager.getSubscription();
      if (!old) throw e;
      await old.unsubscribe();
      sub = await reg.pushManager.subscribe(opts);
    }
    const row = subscriptionRow(sub.toJSON(), navigator.userAgent);
    if (!row) throw new Error('no_keys');
    await ctx.api.pushSubscribe(row);
    await ctx.api.pushTest(row.endpoint).catch(() => {});
    ctx.notify('알림을 켰어요. 곧 시험 알림이 와요');
  }

  /** 끄기(로그아웃 때도 부른다). 서버에서 먼저 빼고 브라우저 구독을 없앤다 */
  async function disable() {
    const sub = await current();
    if (!sub) return;
    await ctx.api.pushUnsubscribe(sub.endpoint).catch(() => {});
    await sub.unsubscribe();
  }

  const act = (fn, failText) => async () => {
    if (busy) return;
    busy = true; render();
    try { await fn(); } catch (e) { ctx.notify(failText, 'warn'); }
    busy = false; render();
  };
  $('#pushToggle').addEventListener('click', (ev) => {
    const on = ev.currentTarget.getAttribute('aria-pressed') === 'true';
    act(on ? async () => { await disable(); ctx.notify('알림을 껐어요'); } : enable, on ? '알림을 끄지 못했어요' : '알림을 켜지 못했어요. 연결을 확인해 주세요')();
  });
  $('#pushTest').addEventListener('click', act(async () => {
    const sub = await current();
    const r = sub ? await ctx.api.pushTest(sub.endpoint) : { status: 'not_found' };
    if (r?.status === 'not_found') { await ctx.api.pushSubscribe(subscriptionRow(sub.toJSON(), navigator.userAgent)); await ctx.api.pushTest(sub.endpoint); }
    ctx.notify('시험 알림을 보냈어요');
  }, '시험 알림을 보내지 못했어요'));

  return {
    render,
    disable,
    /** 켜져 있으면 구독을 서버에 다시 알린다(화면을 열 때. 조용히) */
    async sync() {
      try {
        const sub = await current();
        const row = sub && Notification.permission === 'granted' ? subscriptionRow(sub.toJSON(), navigator.userAgent) : null;
        if (row) await ctx.api.pushSubscribe(row);
      } catch (e) { /* 다음에 열 때 다시 */ }
    },
  };
}

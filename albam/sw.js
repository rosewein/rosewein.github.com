// 알밤보드 오프라인 캐시(서비스 워커).
// 파일을 더하거나 이름을 바꾸면 FILES 에 반영하고 VERSION 을 올린다.
// (tests/unit/service-worker.test.mjs 가 src·styles 의 파일이 모두 들어 있는지 확인한다.)
// Supabase 요청(다른 출처)은 건드리지 않는다. 기록 다시 보내기는 src/api/queue.js 가 맡는다.

const VERSION = 'albam-v84';
const FILES = [
  './',
  './index.html',
  './config.js',
  './manifest.webmanifest',
  './icon-180.png',
  './icon-192.png',
  './icon-512.png',
  './styles/app.css',
  './fonts/Pretendard-Regular.subset.woff2',
  './fonts/Pretendard-SemiBold.subset.woff2',
  './sprites/albam.png',
  './sprites/icons.png',
  './src/main.js',
  './src/config.js',
  './src/domain.js',
  './src/time.js',
  './src/formula.js',
  './src/growth.js',
  './src/vaccines.js',
  './src/checkups.js',
  './src/solid-plan.js',
  './src/growth-data.js',
  './src/voice-parse.js',
  './src/voice-wake.js',
  './src/voice-model.js',
  './src/api/index.js',
  './src/api/supabase-rest.js',
  './src/api/queue.js',
  './src/api/pending.js',
  './src/api/errors.js',
  './src/api/demo.js',
  './src/ui/dom.js',
  './src/ui/sound.js',
  './src/ui/stage.js',
  './src/ui/sheets.js',
  './src/ui/status.js',
  './src/ui/night.js',
  './src/ui/recorder.js',
  './src/ui/amount.js',
  './src/ui/quick-record.js',
  './src/ui/feed-amounts.js',
  './src/ui/late-entry.js',
  './src/ui/voice-input.js',
  './src/ui/login.js',
  './src/ui/stats.js',
  './src/ui/measures.js',
  './src/ui/upcoming.js',
  './m/',
  './m/index.html',
  './m/app.css',
  './m/manifest.webmanifest',
  './m/main.js',
  './m/home.js',
  './m/entry.js',
  './m/notice.js',
  './m/phrases.js',
  './m/records.js',
  './m/stats.js',
  './m/settings.js',
  './m/plan.js',
  './m/glance.js',
  './m/dash.js',
  './m/goods.js',
  './m/stock.js',
  './m/push.js',
  './src/ui/pages.js',
  './src/ui/wheel.js',
  './src/ui/timeline.js',
  './src/ui/clock-page.js',
  './src/ui/day-list.js',
  './src/ui/more.js',
  './src/sun.js',
  './src/todos.js',
  './src/stock.js',
  './src/goods.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('albam-') && k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// 먼저 네트워크(고친 파일이 바로 보이게), 안 되면 캐시.
// cache: 'no-cache' 로 브라우저 HTTP 캐시(GitHub Pages 는 10분)도 매번 서버에 확인한다(바뀌지 않았으면 304 라 가볍다).
// 이게 없으면 배포 직후 새 index.html 에 옛 app.css 가 섞일 수 있다.
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  // 음성 모델·엔진(80MB 넘음)은 앱 캐시에 넣지 않는다. 호출어 화면이 따로 보관한다(voice-test.html)
  if (/\/(voice|vendor)\//.test(new URL(e.request.url).pathname)) return;
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' })
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(VERSION).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match('./index.html'))),
  );
});

// 새 기록 알림(supabase/024, Edge Function care-push). 내용은 {title, body, tag}.
// 아이폰은 받은 푸시마다 알림을 띄워야 한다(안 띄우면 구독이 끊긴다). 그래서 내용을 못 읽어도 띄운다.
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { /* 못 읽으면 이름만 */ }
  e.waitUntil(self.registration.showNotification(d.title || '알밤보드', {
    body: d.body || '',
    tag: d.tag || undefined,
    icon: new URL('./icon-192.png', self.registration.scope).href,
  }));
});

// 알림을 누르면 폰 화면을 연다(열려 있으면 그 창으로)
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const target = new URL('./m/', self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    const open = list.find((c) => c.url.startsWith(target));
    return open ? open.focus() : self.clients.openWindow(target);
  }));
});

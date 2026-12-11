// 웹 푸시(supabase/functions/care-push/webpush.js)와 폰 화면의 알림 도우미(m/push.js).
// 암호화는 받는 쪽(브라우저)이 하는 대로 Node 의 crypto 로 다시 풀어 본다(RFC 8291).
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { encrypt, generateVapidKeys, vapidHeader, sendPush, b64url, fromB64url } from '../../supabase/functions/care-push/webpush.js';

const hkdf = (salt, ikm, info, len) => Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, len));

/** 받는 쪽 풀기: 본문 = salt(16) | rs(4) | idlen(1) | 보낸 쪽 공개 열쇠 | 암호문 */
function decrypt(body, ua, auth) {
  const buf = Buffer.from(body);
  const salt = buf.subarray(0, 16);
  const idlen = buf[20];
  const asPublic = buf.subarray(21, 21 + idlen);
  const cipher = buf.subarray(21 + idlen);
  const shared = ua.computeSecret(asPublic);
  const ikm = hkdf(auth, shared, Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPublic]), 32);
  const cek = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(cipher.subarray(cipher.length - 16));
  const plain = Buffer.concat([d.update(cipher.subarray(0, cipher.length - 16)), d.final()]);
  assert.equal(plain[plain.length - 1], 2, '마지막 덩어리 표시');
  return { text: plain.subarray(0, plain.length - 1).toString(), rs: buf.readUInt32BE(16), idlen };
}

function receiver() {
  const ua = crypto.createECDH('prime256v1');
  ua.generateKeys();
  const auth = crypto.randomBytes(16);
  return { ua, auth, sub: { endpoint: 'https://web.push.apple.com/abc', p256dh: b64url(ua.getPublicKey()), auth: b64url(auth) } };
}

test('암호화한 내용을 받는 쪽 열쇠로 풀 수 있다', async () => {
  const { ua, auth, sub } = receiver();
  const text = JSON.stringify({ title: '수유 200ml', body: '21:32 · 워치' });
  const out = decrypt(await encrypt(text, sub), ua, auth);
  assert.equal(out.text, text);
  assert.equal(out.rs, 4096);
  assert.equal(out.idlen, 65);
});

test('보낼 때마다 다른 암호문이 나온다(salt·임시 열쇠)', async () => {
  const { sub } = receiver();
  const a = await encrypt('x', sub);
  const b = await encrypt('x', sub);
  assert.notDeepEqual([...a], [...b]);
});

test('열쇠 길이가 틀린 구독은 거절한다', async () => {
  await assert.rejects(encrypt('x', { p256dh: b64url(new Uint8Array(10)), auth: b64url(new Uint8Array(16)) }), /bad_subscription_keys/);
});

test('VAPID 머리말: 서명이 공개 열쇠로 확인되고 aud 는 푸시 서버 주소다', async () => {
  const keys = await generateVapidKeys();
  assert.equal(fromB64url(keys.publicKey).length, 65);
  const header = await vapidHeader('https://fcm.googleapis.com/fcm/send/abc', { ...keys, subject: 'https://rosewein.github.io/albam/' }, 1_800_000_000);
  const [, jwt, k] = /^vapid t=(.+), k=(.+)$/.exec(header);
  assert.equal(k, keys.publicKey);
  const [h, b, s] = jwt.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url')), { typ: 'JWT', alg: 'ES256' });
  assert.deepEqual(JSON.parse(Buffer.from(b, 'base64url')), { aud: 'https://fcm.googleapis.com', exp: 1_800_000_000 + 12 * 3600, sub: 'https://rosewein.github.io/albam/' });
  const raw = fromB64url(k);
  const pub = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64url(raw.slice(1, 33)), y: b64url(raw.slice(33)) }, format: 'jwk' });
  assert.ok(crypto.verify('sha256', Buffer.from(`${h}.${b}`), { key: pub, dsaEncoding: 'ieee-p1363' }, fromB64url(s)));
});

test('sendPush: 머리말을 붙여 보내고 푸시 서버의 상태를 돌려준다', async () => {
  const { ua, auth, sub } = receiver();
  const keys = await generateVapidKeys();
  let seen;
  const status = await sendPush(sub, { title: '깼어요' }, { ...keys, subject: 'https://example.com/' }, {
    fetchImpl: async (url, init) => { seen = { url, init }; return { status: 201 }; },
  });
  assert.equal(status, 201);
  assert.equal(seen.url, sub.endpoint);
  assert.equal(seen.init.headers['Content-Encoding'], 'aes128gcm');
  assert.equal(seen.init.headers.TTL, '3600');
  assert.equal(seen.init.headers.Urgency, 'normal');
  assert.match(seen.init.headers.Authorization, /^vapid t=.+, k=.+$/);
  assert.equal(decrypt(seen.init.body, ua, auth).text, '{"title":"깼어요"}');
});

test('폰 화면: 알림을 켤 수 있는 기기인지', async () => {
  const { pushSupport, keyBytes, deviceLabel, subscriptionRow } = await import('../../m/push.js');
  const base = { hasSW: true, hasPush: true, hasNotification: true, permission: 'default', ios: false, standalone: false };
  assert.equal(pushSupport(base), 'ok');
  assert.equal(pushSupport({ ...base, ios: true }), 'ios_tab');                       // 아이폰 사파리 탭
  assert.equal(pushSupport({ ...base, ios: true, standalone: true }), 'ok');           // 홈 화면 아이콘
  assert.equal(pushSupport({ ...base, permission: 'denied' }), 'denied');
  assert.equal(pushSupport({ ...base, hasPush: false }), 'unsupported');
  assert.deepEqual([...keyBytes('AQID-_8')], [1, 2, 3, 251, 255]);
  assert.equal(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X)'), '아이폰');
  assert.equal(deviceLabel('Mozilla/5.0 (Linux; Android 12; SM-G973N)'), '안드로이드');
  assert.deepEqual(subscriptionRow({ endpoint: 'https://p/x', keys: { p256dh: 'P', auth: 'A' } }, 'iPhone'), { endpoint: 'https://p/x', p256dh: 'P', auth: 'A', label: '아이폰' });
  assert.equal(subscriptionRow({ endpoint: 'https://p/x' }), null);
});

test('sendPush: 유효 시간과 급한 정도를 바꿀 수 있다', async () => {
  const { sub } = receiver();
  const keys = await generateVapidKeys();
  let headers;
  await sendPush(sub, { title: 'x' }, { ...keys, subject: 'https://example.com/' }, { ttl: 600, urgency: 'high', fetchImpl: async (url, init) => { headers = init.headers; return { status: 201 }; } });
  assert.equal(headers.TTL, '600');
  assert.equal(headers.Urgency, 'high');
});

// ── 서비스 워커(sw.js)의 push · notificationclick ──
import { readFileSync } from 'node:fs';

function loadServiceWorker({ clients = [] } = {}) {
  const listeners = {};
  const shown = [];
  const opened = [];
  const self = {
    addEventListener: (type, fn) => { listeners[type] = fn; },
    registration: { scope: 'https://rosewein.github.io/albam/', showNotification: async (title, opts) => { shown.push({ title, ...opts }); } },
    clients: { matchAll: async () => clients, openWindow: async (url) => { opened.push(url); } },
    skipWaiting() {},
  };
  new Function('self', 'caches', 'location', readFileSync(new URL('../../sw.js', import.meta.url), 'utf8'))(self, {}, { origin: 'https://rosewein.github.io' });
  const fire = async (type, event) => { let p; listeners[type]({ ...event, waitUntil: (x) => { p = x; } }); await p; };
  return { fire, shown, opened };
}

test('서비스 워커: 푸시가 오면 알림을 띄운다', async () => {
  const sw = loadServiceWorker();
  await sw.fire('push', { data: { json: () => ({ title: '수유 200ml', body: '21:32 · 워치', tag: 'e1' }) } });
  assert.deepEqual(sw.shown, [{ title: '수유 200ml', body: '21:32 · 워치', tag: 'e1', icon: 'https://rosewein.github.io/albam/icon-192.png' }]);
});

test('서비스 워커: 내용을 못 읽어도 알림은 띄운다(아이폰은 안 띄우면 구독이 끊긴다)', async () => {
  const sw = loadServiceWorker();
  await sw.fire('push', { data: { json: () => { throw new Error('not json'); } } });
  await sw.fire('push', { data: null });
  assert.deepEqual(sw.shown.map((n) => n.title), ['알밤보드', '알밤보드']);
});

test('서비스 워커: 알림을 누르면 폰 화면을 연다(열려 있으면 그 창으로)', async () => {
  let closed = 0;
  const notification = { close: () => { closed += 1; } };
  const none = loadServiceWorker({ clients: [{ url: 'https://rosewein.github.io/albam/', focus: async () => { throw new Error('거실 화면은 아님'); } }] });
  await none.fire('notificationclick', { notification });
  assert.deepEqual(none.opened, ['https://rosewein.github.io/albam/m/']);
  let focused = 0;
  const open = loadServiceWorker({ clients: [{ url: 'https://rosewein.github.io/albam/m/?x', focus: async () => { focused += 1; } }] });
  await open.fire('notificationclick', { notification });
  assert.equal(focused, 1);
  assert.deepEqual(open.opened, []);
  assert.equal(closed, 2);
});

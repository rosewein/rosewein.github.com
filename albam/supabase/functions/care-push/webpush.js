// 웹 푸시 보내기(의존성 없음, WebCrypto 만 씀). Deno(Edge Function)와 Node 22 에서 같이 돈다.
//   - 내용 암호화: RFC 8291(aes128gcm)
//   - 보내는 쪽 증명: RFC 8292(VAPID, ES256 JWT)
// 시험은 tests/unit/webpush.test.mjs (받는 쪽 열쇠로 다시 풀어 보고, 서명을 확인한다).

const enc = new TextEncoder();

export function b64url(bytes) {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function fromB64url(text) {
  const s = atob(String(text).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
async function hmac(key, data) {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
}

/** VAPID 열쇠 한 쌍. publicKey 는 화면의 applicationServerKey(65바이트, base64url), privateJwk 는 서버만 가진다 */
export async function generateVapidKeys() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  return {
    publicKey: b64url(await crypto.subtle.exportKey('raw', pair.publicKey)),
    privateJwk: JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey)),
  };
}

/** Authorization 머리말: "vapid t=<JWT>, k=<공개 열쇠>" */
export async function vapidHeader(endpoint, vapid, nowSeconds = Math.floor(Date.now() / 1000)) {
  const key = await crypto.subtle.importKey('jwk', JSON.parse(vapid.privateJwk), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const head = b64url(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const body = b64url(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: nowSeconds + 12 * 3600, sub: vapid.subject })));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(`${head}.${body}`));
  return `vapid t=${head}.${body}.${b64url(sig)}, k=${vapid.publicKey}`;
}

/**
 * 내용 암호화(aes128gcm, 한 덩어리)
 * @param {string} text 보낼 글(JSON)
 * @param {{p256dh: string, auth: string}} sub 받는 쪽 열쇠(base64url)
 * @returns {Promise<Uint8Array>} 요청 본문
 */
export async function encrypt(text, sub) {
  const uaPublic = fromB64url(sub.p256dh);
  const authSecret = fromB64url(sub.auth);
  if (uaPublic.length !== 65 || authSecret.length !== 16) throw new Error('bad_subscription_keys');

  const mine = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', mine.publicKey));
  const theirs = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: theirs }, mine.privateKey, 256));

  const one = new Uint8Array([1]);
  const ikm = await hmac(await hmac(authSecret, shared), concat(enc.encode('WebPush: info\0'), uaPublic, asPublic, one));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, concat(enc.encode('Content-Encoding: aes128gcm\0'), one))).slice(0, 16);
  const nonce = (await hmac(prk, concat(enc.encode('Content-Encoding: nonce\0'), one))).slice(0, 12);

  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const plain = concat(enc.encode(text), new Uint8Array([2]));   // 2 = 마지막 덩어리
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, plain));
  const rs = new Uint8Array([0, 0, 16, 0]);                       // 덩어리 크기 4096
  return concat(salt, rs, new Uint8Array([asPublic.length]), asPublic, cipher);
}

/**
 * 구독 하나에 보낸다. 받는 서버의 HTTP 상태를 돌려준다(201 이면 받음, 404·410 이면 없어진 구독).
 * @param {{endpoint: string, p256dh: string, auth: string}} sub
 * @param {object} payload 서비스 워커가 받을 JSON
 * @param {{publicKey: string, privateJwk: string, subject: string}} vapid
 */
export async function sendPush(sub, payload, vapid, { ttl = 3600, urgency = 'normal', fetchImpl = fetch } = {}) {
  const body = await encrypt(JSON.stringify(payload), sub);
  const res = await fetchImpl(sub.endpoint, {
    method: 'POST',
    headers: {
      Authorization: await vapidHeader(sub.endpoint, vapid),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: String(ttl),
      Urgency: urgency,
    },
    body,
  });
  return res.status;
}

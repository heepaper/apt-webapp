// 비밀번호 로그인 - Stock-Cloudflare/summary/src/session.js와 같은 방식(쿠키 이름·서명 키 접두어만 다름).
// 비밀번호(LOGIN_PASSWORD, Worker 비밀값) 하나만 둔다. 맞으면 서명한 쿠키를 90일 준다 - 서명 키를 비밀번호에서
// 만들어서, 비밀번호를 바꾸면 기존 로그인이 모두 풀린다. 쿠키는 HttpOnly·Secure·SameSite=Strict.
export const SESSION_COOKIE = 'apt_session';
export const SESSION_DAYS = 90;

const enc = new TextEncoder();

function b64url(bytes) {
  let s = '';
  new Uint8Array(bytes).forEach((b) => { s += String.fromCharCode(b); });
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function sha256(text) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}

async function hmacKey(password) {
  const raw = await sha256(`apt-price-session-v1:${password}`);
  return crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}

async function sign(password, message) {
  return b64url(await crypto.subtle.sign('HMAC', await hmacKey(password), enc.encode(message)));
}

// 길이·내용과 상관없이 같은 시간(해시끼리 비교 - 입력 길이가 드러나지 않게)
async function sameSecret(a, b) {
  const x = await sha256(String(a || ''));
  const y = await sha256(String(b || ''));
  let diff = 0;
  for (let i = 0; i < x.length; i++) { diff |= x[i] ^ y[i]; }
  return diff === 0;
}

export async function checkPassword(given, password) {
  if (!password) { return false; }
  return sameSecret(given, password);
}

export async function makeSessionCookie(password, nowMs = Date.now()) {
  const exp = Math.floor(nowMs / 1000) + SESSION_DAYS * 86400;
  const body = `v1.${exp}`;
  const value = `${body}.${await sign(password, body)}`;
  return `${SESSION_COOKIE}=${value}; Path=/; Max-Age=${SESSION_DAYS * 86400}; HttpOnly; Secure; SameSite=Strict`;
}

export function clearSessionCookie() {
  return `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`;
}

export async function hasValidSession(request, password, nowMs = Date.now()) {
  if (!password) { return false; }
  const m = (request.headers.get('cookie') || '').match(new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([^;]+)`));
  if (!m) { return false; }
  const parts = m[1].split('.');
  if (parts.length !== 3 || parts[0] !== 'v1' || !/^\d+$/.test(parts[1])) { return false; }
  if (Number(parts[1]) < Math.floor(nowMs / 1000)) { return false; }
  return sameSecret(parts[2], await sign(password, `${parts[0]}.${parts[1]}`));
}

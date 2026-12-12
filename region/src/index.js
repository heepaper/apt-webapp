// apt-price: 국토교통부 아파트 매매 실거래가 화면. 구조는 Stock-Cloudflare(stock-summary)와 같다 -
// 정적 파일(public/)은 Cloudflare가 바로 내보내고 /api/*만 이 코드를 거친다. 데이터 API는 비밀번호 로그인 쿠키가 있어야 한다
// (서비스키 호출 한도를 남이 쓰지 못하게). 로그인 비밀번호가 없으면 잠김, 로컬 개발만 ALLOW_NO_ACCESS=1로 푼다.
// 이 파일이 내보내는 이름은 모두 진입점으로 보이므로 상수·도우미는 molit.js/session.js에 둔다.
import { checkPassword, makeSessionCookie, clearSessionCookie, hasValidSession } from './session.js';
import { getMonthText, validYm, MolitError } from './molit.js';

function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra } });
}

function withCookie(response, cookie) {
  const r = new Response(response.body, response);
  r.headers.append('set-cookie', cookie);
  return r;
}

async function checkAccess(request, env) {
  if (env.ALLOW_NO_ACCESS === '1') { return null; }
  if (!env.LOGIN_PASSWORD) {
    return json({ ok: false, code: 'access_not_configured', error: '로그인 비밀번호가 아직 설정되지 않아 잠가 두었습니다' }, 503);
  }
  if (await hasValidSession(request, env.LOGIN_PASSWORD)) { return null; }
  return json({ ok: false, code: 'login_required', error: '비밀번호로 로그인하세요' }, 401);
}

async function handleLogin(request, env) {
  if (request.method !== 'POST') { return json({ ok: false, error: 'POST만 받습니다' }, 405); }
  // JSON으로만 받는다 - 다른 사이트의 <form>이 몰래 보내는 요청(CSRF)은 이 형식을 못 만든다
  if (!(request.headers.get('content-type') || '').startsWith('application/json')) {
    return json({ ok: false, error: 'JSON으로 보내세요' }, 415);
  }
  if (!env.LOGIN_PASSWORD) { return json({ ok: false, code: 'access_not_configured', error: '비밀번호가 설정되지 않았습니다' }, 503); }
  // 맞는 시도도 센다: 틀린 것만 세면 한도에 걸린 뒤에도 비밀번호를 계속 맞혀 볼 수 있다(맞으면 200이 나오므로)
  if (env.LOGIN_LIMITER) {
    const ip = request.headers.get('cf-connecting-ip') || 'unknown';
    const { success } = await env.LOGIN_LIMITER.limit({ key: `login:${ip}` });
    if (!success) { return json({ ok: false, code: 'rate_limited', error: '시도가 너무 많습니다. 1분 뒤 다시' }, 429); }
  }
  let body = {};
  try { body = await request.json(); } catch (e) { /* 빈 몸통 */ }
  const given = body && typeof body === 'object' ? body.password : undefined; // null·숫자 같은 몸통도 '틀림'으로
  if (!(await checkPassword(given, env.LOGIN_PASSWORD))) {
    return json({ ok: false, code: 'wrong_password', error: '비밀번호가 틀립니다' }, 401);
  }
  return withCookie(json({ ok: true }), await makeSessionCookie(env.LOGIN_PASSWORD));
}

// /api/trades?lawd=11680&ym=202611 -> { lawd, ym, fetchedAt, service, totalCount, rows: [...] }
async function handleTrades(request, env, ctx, fetchImpl) {
  const url = new URL(request.url);
  const lawd = url.searchParams.get('lawd') || '';
  const ym = url.searchParams.get('ym') || '';
  if (!/^\d{5}$/.test(lawd)) { return json({ ok: false, code: 'bad_request', error: '시군구 코드(5자리)가 필요합니다' }, 400); }
  if (!validYm(ym)) { return json({ ok: false, code: 'bad_request', error: '계약월(YYYYMM, 2006년~이번 달)이 필요합니다' }, 400); }
  if (!env.MOLIT_SERVICE_KEY) {
    return json({ ok: false, code: 'key_not_configured', error: '공공데이터포털 서비스키(MOLIT_SERVICE_KEY)가 설정되지 않았습니다' }, 503);
  }
  try {
    const { text, cached } = await getMonthText(lawd, ym, env, ctx, fetchImpl);
    // 몸통은 해석하지 않고 앞에 ok만 붙인다
    return new Response(`{"ok":true,"cached":${cached},${text.slice(1)}`, {
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, max-age=600' },
    });
  } catch (e) {
    if (e instanceof MolitError) { return json({ ok: false, code: e.code, error: e.message }, e.status); }
    return json({ ok: false, code: 'internal', error: String(e && e.message || e) }, 500);
  }
}

export default {
  // 처리 못 한 오류도 화면이 읽을 수 있는 JSON으로(Cloudflare 오류 페이지 대신)
  async fetch(request, env, ctx, fetchImpl = fetch) {
    try {
      return await route(request, env, ctx, fetchImpl);
    } catch (e) {
      return json({ ok: false, code: 'internal', error: String(e && e.message || e) }, 500);
    }
  },
};

async function route(request, env, ctx, fetchImpl) {
    const url = new URL(request.url);
    if (url.pathname === '/api/login') { return handleLogin(request, env); }
    if (url.pathname === '/api/logout') {
      if (request.method !== 'POST') { return json({ ok: false, error: 'POST만 받습니다' }, 405); }
      return withCookie(json({ ok: true }), clearSessionCookie());
    }
    if (url.pathname === '/api/me' || url.pathname === '/api/trades') {
      if (request.method !== 'GET') { return json({ ok: false, error: 'GET만 받습니다' }, 405); }
      const denied = await checkAccess(request, env);
      if (denied) { return denied; }
      if (url.pathname === '/api/me') { return json({ ok: true, keyConfigured: !!env.MOLIT_SERVICE_KEY }); }
      return handleTrades(request, env, ctx, fetchImpl);
    }
    if (url.pathname.startsWith('/api/')) { return json({ ok: false, error: 'not found' }, 404); }
    return env.ASSETS.fetch(request);
}

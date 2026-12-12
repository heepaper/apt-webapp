// Worker(로그인·/api/trades·공공데이터포털 응답 해석·캐시)를 네트워크 없이 확인한다.  npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { parseResponse, normalizeItem, encodeServiceKey, isRecentMonth, validYm, resetMemo, cacheKey, MolitError } from '../src/molit.js';
import { makeSessionCookie } from '../src/session.js';
import { item, tradeXml, gatewayError, fakeKv } from './fixtures.js';

const PW = 'pw-123';
async function cookieHeader() { return (await makeSessionCookie(PW)).split(';')[0]; }
const assets = { fetch: async () => new Response('static') };
function baseEnv(extra = {}) { return { LOGIN_PASSWORD: PW, MOLIT_SERVICE_KEY: 'abc+/=', APT_CACHE: fakeKv(), ASSETS: assets, ...extra }; }
async function get(path, env, fetchImpl, withCookie = true) {
  const headers = withCookie ? { cookie: await cookieHeader() } : {};
  return worker.fetch(new Request(`https://apt.x.workers.dev${path}`, { headers }), env, { waitUntil() {} }, fetchImpl);
}

test('응답 해석: 정상·여러 건·특수문자, 게이트웨이 오류 코드 분류', () => {
  const r = parseResponse(tradeXml([item({ aptNm: 'A&B 아파트' }), item({ dealAmount: '9,800' })], { totalCount: 2 }));
  assert.equal(r.totalCount, 2);
  assert.equal(r.items.length, 2);
  assert.equal(normalizeItem(r.items[0]).a, 'A&B 아파트');
  assert.equal(parseResponse(tradeXml([])).items.length, 0);
  const codeOf = (xml) => { try { parseResponse(xml); return null; } catch (e) { assert.ok(e instanceof MolitError); return e.code; } };
  assert.equal(codeOf(gatewayError('30', '등록되지 않은 서비스키')), 'bad_key');
  assert.equal(codeOf(gatewayError('20', '서비스 접근 거부')), 'access_denied');
  assert.equal(codeOf(gatewayError('22', '한도 초과')), 'quota_exceeded');
  assert.equal(codeOf('<response><header><resultCode>03</resultCode><resultMsg>NO_DATA</resultMsg></header></response>'), 'api_error');
});

test('거래 정규화: 금액(콤마)·면적·날짜·해제·직거래·단지키', () => {
  const r = normalizeItem(item({ dealMonth: '1', dealDay: '9', cdealType: 'O', cdealDay: '26.01.20', dealingGbn: '직거래', aptDong: '101' }));
  assert.deepEqual(
    { d: r.d, p: r.p, ar: r.ar, f: r.f, by: r.by, k: r.k, s: r.s, x: r.x, g: r.g, dn: r.dn },
    { d: '2026-01-09', p: 235000, ar: 84.97, f: 12, by: 2018, k: '11680|개포동|12|테스트아파트', s: '11680-1234', x: '26.01.20', g: 1, dn: '101' },
  );
  // 단지키는 서비스와 관계없이 같다(기본 자료엔 aptSeq가 없음)
  const n = normalizeItem(item({ aptSeq: undefined }));
  assert.equal(n.k, r.k);
  assert.equal(n.s, undefined);
  assert.equal(n.x, undefined); // 공백(' ')은 해제 아님
  assert.equal(n.g, undefined);
  assert.equal(normalizeItem(item({ aptDong: '-' })).dn, undefined); // '-'도 빈 칸
  assert.equal(normalizeItem(item({ dealAmount: ' ' })), null);    // 금액 없음 -> 버림
  assert.equal(normalizeItem(item({ excluUseAr: '' })), null);
  assert.equal(normalizeItem(item({ dealDay: '' })), null);
});

test('항목 이름이 예상과 다르면(쓸 수 있는 행이 0개) 받은 항목 이름을 담아 오류', async () => {
  resetMemo();
  const env = baseEnv();
  const fetchImpl = async () => new Response(tradeXml([{ 거래금액: '1,000', 아파트: 'X', 년: '2026' }]));
  const res = await get('/api/trades?lawd=11680&ym=202611', env, fetchImpl);
  const b = await res.json();
  assert.equal(b.code, 'bad_response');
  assert.match(b.error, /받은 항목: 거래금액, 아파트, 년/);
  assert.equal(env.APT_CACHE.store.size, 0);
  // 일부만 못 쓰면 버리고 dropped로 알림
  resetMemo();
  const ok = await (await get('/api/trades?lawd=11680&ym=202610', env, async () => new Response(tradeXml([item({}), item({ dealAmount: '' })])))).json();
  assert.equal(ok.rows.length, 1);
  assert.equal(ok.dropped, 1);
});

test('서비스키: 인코딩 키·디코딩 키 어느 쪽이든 한 번만 인코딩', () => {
  assert.equal(encodeServiceKey('ab+c/d=='), 'ab%2Bc%2Fd%3D%3D');
  assert.equal(encodeServiceKey('ab%2Bc%2Fd%3D%3D'), 'ab%2Bc%2Fd%3D%3D');
});

test('계약월 검사·최근 달 판정(한국 시간)', () => {
  const now = Date.parse('2026-12-12T00:00:00Z');
  assert.ok(validYm('202612', now));
  assert.ok(!validYm('202701', now));
  assert.ok(!validYm('200512', now));
  assert.ok(!validYm('202613', now));
  assert.ok(isRecentMonth('202610', now));
  assert.ok(!isRecentMonth('202609', now));
  // 12-31 15:30 UTC = 한국 1월 1일 -> 1월이 이번 달
  assert.ok(validYm('202701', Date.parse('2026-12-31T15:30:00Z')));
});

test('로그인 없으면 401, 비밀번호 미설정이면 503, 정적 파일은 공개', async () => {
  assert.equal((await get('/api/trades?lawd=11680&ym=202611', baseEnv(), null, false)).status, 401);
  assert.equal((await get('/api/me', baseEnv({ LOGIN_PASSWORD: '' }), null, false)).status, 503);
  assert.equal(await (await get('/index.html', baseEnv(), null, false)).text(), 'static');
  const me = await (await get('/api/me', baseEnv())).json();
  assert.deepEqual(me, { ok: true, keyConfigured: true });
});

test('로그인: 맞으면 쿠키, 틀리면 401, JSON 아니면 415', async () => {
  const env = baseEnv();
  const post = (body, type = 'application/json') => worker.fetch(new Request('https://x/api/login', { method: 'POST', headers: { 'content-type': type }, body }), env, {});
  assert.equal((await post(JSON.stringify({ password: 'no' }))).status, 401);
  assert.equal((await post('password=pw-123', 'application/x-www-form-urlencoded')).status, 415);
  const ok = await post(JSON.stringify({ password: PW }));
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get('set-cookie'), /^apt_session=v1\.\d+\..+HttpOnly; Secure; SameSite=Strict$/);
});

test('/api/trades: 입력 검사, 서비스키 없음', async () => {
  assert.equal((await get('/api/trades?lawd=1168&ym=202611', baseEnv())).status, 400);
  assert.equal((await get('/api/trades?lawd=11680&ym=2026-11', baseEnv())).status, 400);
  assert.equal((await get('/api/trades?lawd=11680&ym=202611', baseEnv({ MOLIT_SERVICE_KEY: '' }))).status, 503);
});

test('/api/trades: 여러 쪽 받기, 캐시 저장 후 다시 요청하면 API를 부르지 않음', async () => {
  resetMemo();
  const env = baseEnv();
  const calls = [];
  const all = Array.from({ length: 2300 }, (_, i) => item({ dealDay: String((i % 28) + 1), dealAmount: String(100000 + i) }));
  const fetchImpl = async (url) => {
    calls.push(url);
    const u = new URL(url);
    const page = Number(u.searchParams.get('pageNo'));
    return new Response(tradeXml(all.slice((page - 1) * 1000, page * 1000), { totalCount: all.length, pageNo: page }));
  };
  const r1 = await (await get('/api/trades?lawd=11680&ym=202405', env, fetchImpl)).json();
  assert.equal(r1.ok, true);
  assert.equal(r1.cached, false);
  assert.equal(r1.rows.length, 2300);
  assert.equal(r1.service, 'dev');
  assert.equal(calls.length, 3);
  assert.match(calls[0], /^https:\/\/apis\.data\.go\.kr\/1613000\/RTMSDataSvcAptTradeDev\/getRTMSDataSvcAptTradeDev\?serviceKey=abc%2B%2F%3D&LAWD_CD=11680&DEAL_YMD=202405&pageNo=1&numOfRows=1000$/);
  assert.equal(env.APT_CACHE.opts.get(cacheKey('11680', '202405')).expirationTtl, 30 * 86400);
  const r2 = await (await get('/api/trades?lawd=11680&ym=202405', env, fetchImpl)).json();
  assert.equal(r2.cached, true);
  assert.equal(r2.rows.length, 2300);
  assert.equal(calls.length, 3);
});

test('/api/trades: 상세 자료가 활용신청 안 됐으면 기본 자료로, https 연결 실패면 그 요청만 http로(기억 안 함)', async () => {
  resetMemo();
  const env = baseEnv();
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.startsWith('https:')) { throw new TypeError('connect timeout'); }
    if (url.includes('TradeDev')) { return new Response(gatewayError('20', 'SERVICE ACCESS DENIED'), { status: 403 }); }
    return new Response(tradeXml([item({ aptSeq: undefined })]));
  };
  const r = await (await get('/api/trades?lawd=11680&ym=202611', env, fetchImpl)).json();
  assert.equal(r.ok, true);
  assert.equal(r.service, 'basic');
  assert.equal(r.rows[0].k, '11680|개포동|12|테스트아파트');
  assert.deepEqual(calls.map((u) => u.split('/1613000/')[0] + ' ' + (u.includes('TradeDev') ? 'dev' : 'basic')),
    ['https://apis.data.go.kr dev', 'http://apis.data.go.kr dev', 'https://apis.data.go.kr basic', 'http://apis.data.go.kr basic']);
  // 같은 isolate의 다음 달 요청: 서비스는 기본 자료를 기억하지만, 주소는 다시 https부터
  calls.length = 0;
  await get('/api/trades?lawd=11680&ym=202610', env, fetchImpl);
  assert.equal(calls.length, 2);
  assert.match(calls[0], /^https:\/\/.*RTMSDataSvcAptTrade\/getRTMSDataSvcAptTrade\?/);
  assert.match(calls[1], /^http:\/\/.*RTMSDataSvcAptTrade\/getRTMSDataSvcAptTrade\?/);
});

test('/api/trades: https 시간 초과면 http로 넘기지 않고(키 평문 전송 방지) 504, 캐시 안 함', async () => {
  resetMemo();
  const env = baseEnv();
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    const e = new Error('The operation was aborted due to timeout'); e.name = 'TimeoutError'; throw e;
  };
  const res = await get('/api/trades?lawd=11680&ym=202611', env, fetchImpl);
  assert.equal(res.status, 504);
  assert.equal((await res.json()).code, 'timeout');
  assert.ok(calls.length > 0 && calls.every((u) => u.startsWith('https:')));
  assert.equal(env.APT_CACHE.store.size, 0);
});

test('/api/trades: 거래 0건은 짧게(6시간) 캐시, 1만 건 넘는 달은 잘린 건수를 알리고 짧게 캐시', async () => {
  resetMemo();
  const env = baseEnv();
  const r0 = await (await get('/api/trades?lawd=11680&ym=202405', env, async () => new Response(tradeXml([], { totalCount: 0 })))).json();
  assert.equal(r0.rows.length, 0);
  assert.equal(env.APT_CACHE.opts.get(cacheKey('11680', '202405')).expirationTtl, 6 * 3600);
  const page = Array.from({ length: 1000 }, () => item());
  const big = async () => new Response(tradeXml(page, { totalCount: 10500 }));
  const r1 = await (await get('/api/trades?lawd=11680&ym=202404', env, big)).json();
  assert.equal(r1.rows.length, 10000);
  assert.equal(r1.truncated, 500);
  assert.equal(env.APT_CACHE.opts.get(cacheKey('11680', '202404')).expirationTtl, 6 * 3600);
});

test('로그인: 몸통이 null·숫자여도 500이 아니라 401, 처리 못 한 오류도 JSON', async () => {
  const env = baseEnv();
  for (const body of ['null', '42', '"x"']) {
    const res = await worker.fetch(new Request('https://apt.x.workers.dev/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body }), env, {});
    assert.equal(res.status, 401, body);
    assert.equal((await res.json()).code, 'wrong_password');
  }
  const broken = { ...env, ASSETS: { fetch: async () => { throw new Error('boom'); } } };
  const res = await worker.fetch(new Request('https://apt.x.workers.dev/'), broken, {});
  assert.equal(res.status, 500);
  assert.equal((await res.json()).code, 'internal');
});

test('/api/trades: 키 오류는 사용자에게 그대로, 캐시는 쓰지 않음', async () => {
  resetMemo();
  const env = baseEnv();
  const fetchImpl = async () => new Response(gatewayError('30', '등록되지 않은 서비스키'), { status: 401 });
  const res = await get('/api/trades?lawd=11680&ym=202611', env, fetchImpl);
  assert.equal(res.status, 502);
  const b = await res.json();
  assert.equal(b.code, 'bad_key');
  assert.match(b.error, /등록되지 않은 서비스키/);
  assert.equal(env.APT_CACHE.store.size, 0);
});

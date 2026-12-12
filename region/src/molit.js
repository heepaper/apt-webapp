// 국토교통부 아파트 매매 실거래가(공공데이터포털 apis.data.go.kr)를 받아 작은 JSON으로 바꾸고 KV에 캐시한다.
// - 요청 하나 = 시군구(LAWD_CD 5자리) x 계약월(DEAL_YMD) 하나. 여러 달은 화면이 병렬로 나눠 요청한다(무료 CPU 10ms).
// - XML은 캐시가 없을 때 한 번만 해석하고, KV에는 해석한 행만 둔다 -> 다음부터는 글자째 내보냄(해석 없음).
// - 서비스: '상세 자료'(RTMSDataSvcAptTradeDev, 단지 일련번호 aptSeq 포함)를 먼저, 활용신청이 안 돼 거절되면 기본 자료로.

export const SERVICES = [
  { id: 'dev', path: '/1613000/RTMSDataSvcAptTradeDev/getRTMSDataSvcAptTradeDev' },
  { id: 'basic', path: '/1613000/RTMSDataSvcAptTrade/getRTMSDataSvcAptTrade' },
];
export const PAGE_ROWS = 1000;
export const MAX_PAGES = 10;
export const CACHE_VERSION = 'v2'; // v2: 단지키 k를 두 서비스 공통(시군구|동|지번|이름)으로, aptSeq는 s로
const RECENT_TTL_S = 12 * 3600; // 최근 3개월: 신고 기한(30일)·해제 반영 때문에 12시간
const OLD_TTL_S = 30 * 86400;   // 그 이전 달: 30일
const EMPTY_TTL_S = 6 * 3600;   // 거래 0건·잘린 달: 장애로 빈 응답이 올 수 있어 짧게
const FETCH_TIMEOUT_MS = 12000;

export class MolitError extends Error {
  constructor(message, code, status = 502) { super(message); this.code = code; this.status = status; }
}

// 공공데이터포털은 '인코딩 키'(%가 들어 있음)와 '디코딩 키' 둘 다 준다. 어느 쪽을 넣어도 되게 한 번 풀어서 다시 인코딩.
export function encodeServiceKey(key) {
  let k = String(key || '').trim();
  if (/%[0-9A-Fa-f]{2}/.test(k)) { try { k = decodeURIComponent(k); } catch (e) { /* 그대로 */ } }
  return encodeURIComponent(k);
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function unescapeXml(s) {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (m, e) => {
    if (e[0] === '#') { return String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)); }
    return ENTITIES[e];
  });
}

function tagText(xml, tag) {
  const m = xml.match(new RegExp(`<${tag}>([^<]*)</${tag}>`));
  return m ? unescapeXml(m[1]).trim() : '';
}

// 응답 XML 해석. { totalCount, items: [{태그: 값}] } 또는 MolitError.
export function parseResponse(xml) {
  const text = String(xml || '');
  if (text.includes('<OpenAPI_ServiceResponse>')) {
    // 게이트웨이 오류: 키 미등록(30)·활용신청 없음(20)·호출 한도(22) 등
    const reason = tagText(text, 'returnReasonCode');
    const msg = tagText(text, 'returnAuthMsg') || tagText(text, 'errMsg');
    const code = reason === '20' ? 'access_denied' : reason === '22' ? 'quota_exceeded'
      : reason === '30' || reason === '31' ? 'bad_key' : 'gateway_error';
    throw new MolitError(`공공데이터포털: ${msg} (${reason || '?'})`, code);
  }
  const resultCode = tagText(text, 'resultCode');
  if (!/^0+$/.test(resultCode)) {
    if (!resultCode && text.trim().startsWith('{')) { throw new MolitError('예상과 다른 응답(JSON)', 'bad_response'); }
    throw new MolitError(`국토교통부 API: ${tagText(text, 'resultMsg') || '알 수 없는 오류'} (${resultCode || '응답 없음'})`, 'api_error');
  }
  // 무료 CPU 10ms 안에 들도록 정규식 하나로 훑는다: <item>에서 새 객체, <태그>값 은 그 객체에(닫는 태그는 확인 안 함 - 값에 '<'는 없다)
  const items = [];
  const tagRe = /<([^\s>/!?]+)>([^<]*)/g; // 태그 이름은 영문만이 아닐 수 있다(옛 버전은 '거래금액' 같은 한글)
  let cur = null;
  let m;
  const start = text.indexOf('<items>');
  tagRe.lastIndex = start < 0 ? text.length : start;
  while ((m = tagRe.exec(text))) {
    if (m[1] === 'item') { cur = {}; items.push(cur); } else if (cur && m[2]) { cur[m[1]] = m[2]; }
    if (m[1] === 'numOfRows' || m[1] === 'totalCount') { break; }
  }
  return { totalCount: Number(tagText(text, 'totalCount')) || 0, items };
}

const pad2 = (n) => String(n).padStart(2, '0');
const num = (s) => { const v = Number(String(s || '').replace(/,/g, '').trim()); return Number.isFinite(v) ? v : null; };
// 빈 칸은 ' ' 또는 '-'로 온다
const str = (s) => { const v = s == null ? '' : unescapeXml(String(s)).trim(); return v === '-' ? '' : v; };

// 한 거래를 화면용 작은 객체로. 금액은 만원, 면적은 ㎡. 계약일·금액·면적 중 하나라도 없으면 null(버림).
export function normalizeItem(it) {
  const y = num(it.dealYear); const mo = num(it.dealMonth); const d = num(it.dealDay);
  if (!y || !mo || !d || !num(it.dealAmount) || !num(it.excluUseAr)) { return null; }
  const apt = str(it.aptNm); const umd = str(it.umdNm); const jibun = str(it.jibun);
  const sgg = str(it.sggCd);
  const row = {
    d: `${y}-${pad2(mo)}-${pad2(d)}`,
    u: umd,
    a: apt,
    j: jibun,
    ar: num(it.excluUseAr),
    f: num(it.floor),
    p: num(it.dealAmount),
    by: num(it.buildYear),
  };
  // 단지 구분: 두 서비스 모두 있는 시군구+동+지번+이름(서비스가 바뀌어도 같은 단지는 같은 키).
  // 상세 자료의 단지 일련번호(aptSeq)는 s로 따로(v1 캐시 때 aptSeq로 저장한 관심 그룹 항목과 맞추는 용도)
  row.k = `${sgg}|${umd}|${jibun}|${apt}`;
  const seq = str(it.aptSeq); if (seq) { row.s = seq; }
  const dong = str(it.aptDong); if (dong) { row.dn = dong; }
  if (str(it.cdealType)) { row.x = str(it.cdealDay) || '해제'; } // 해제(취소)된 거래
  const g = str(it.dealingGbn); if (g === '직거래') { row.g = 1; }
  const rd = str(it.rgstDate); if (rd) { row.rg = rd; }
  return row;
}

// 지금(한국 시간) 기준으로 이 계약월이 최근 3개월 안인지
export function isRecentMonth(ym, nowMs = Date.now()) {
  const k = new Date(nowMs + 9 * 3600 * 1000);
  const cur = k.getUTCFullYear() * 12 + k.getUTCMonth();
  const y = Number(ym.slice(0, 4)); const m = Number(ym.slice(4, 6)) - 1;
  return cur - (y * 12 + m) <= 2;
}

export function validYm(ym, nowMs = Date.now()) {
  if (!/^\d{6}$/.test(ym || '')) { return false; }
  const y = Number(ym.slice(0, 4)); const m = Number(ym.slice(4, 6));
  if (y < 2006 || m < 1 || m > 12) { return false; } // 실거래가 신고제는 2006년부터
  const k = new Date(nowMs + 9 * 3600 * 1000);
  return y * 12 + m <= k.getUTCFullYear() * 12 + k.getUTCMonth() + 1;
}

// 서비스 선택 기억(같은 isolate 안에서만)
const memo = { service: null };
export function resetMemo() { memo.service = null; }

async function fetchText(url, fetchImpl) {
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { accept: 'application/xml' } });
  const text = await res.text();
  if (!res.ok && !text.includes('<OpenAPI_ServiceResponse>') && !text.includes('<resultCode>')) {
    throw new MolitError(`공공데이터포털 HTTP ${res.status}`, 'http_error');
  }
  return text;
}

// 서비스키가 주소에 들어가므로 https가 기본. https **연결 자체가 실패**했을 때만 그 요청 한 번을 http로(기억하지 않음).
// 시간 초과(느린 응답)는 http로 넘기지 않는다 - 느릴 때마다 키가 평문으로 나가고 시간도 두 배가 된다.
function isTimeout(e) { return e && (e.name === 'TimeoutError' || e.name === 'AbortError'); }
async function fetchPage(service, lawd, ym, page, env, fetchImpl) {
  const qs = `serviceKey=${encodeServiceKey(env.MOLIT_SERVICE_KEY)}&LAWD_CD=${lawd}&DEAL_YMD=${ym}&pageNo=${page}&numOfRows=${PAGE_ROWS}`;
  // MOLIT_ORIGIN: 로컬 개발에서 가짜 API로 돌릴 때만(.dev.vars). 운영은 비워 둔다
  const bases = env.MOLIT_ORIGIN ? [env.MOLIT_ORIGIN.replace(/\/+$/, '')] : ['https://apis.data.go.kr', 'http://apis.data.go.kr'];
  let lastErr;
  for (const base of bases) {
    try {
      return parseResponse(await fetchText(`${base}${service.path}?${qs}`, fetchImpl));
    } catch (e) {
      if (e instanceof MolitError) { throw e; }
      lastErr = e;
      if (isTimeout(e)) { break; }
    }
  }
  if (isTimeout(lastErr)) { throw new MolitError('공공데이터포털 응답이 늦습니다(시간 초과). 잠시 뒤 다시 시도하세요', 'timeout', 504); }
  throw new MolitError(`공공데이터포털 연결 실패: ${lastErr && lastErr.message}`, 'network');
}

async function fetchAllPages(service, lawd, ym, env, fetchImpl) {
  const first = await fetchPage(service, lawd, ym, 1, env, fetchImpl);
  let items = first.items;
  const pages = Math.min(MAX_PAGES, Math.ceil(first.totalCount / PAGE_ROWS));
  for (let p = 2; p <= pages; p++) {
    items = items.concat((await fetchPage(service, lawd, ym, p, env, fetchImpl)).items);
  }
  // MAX_PAGES x PAGE_ROWS(1만 건)를 넘는 달은 잘린다 - 몇 건 빠졌는지 알린다
  return { totalCount: first.totalCount, items, truncated: Math.max(0, first.totalCount - pages * PAGE_ROWS) };
}

// 정규화하고 못 쓰는 행은 버린다. 거래가 왔는데 하나도 못 쓰면 응답 항목 이름이 예상과 다른 것 -
// 조용히 빈 화면을 보여 주지 않고 실제 항목 이름을 담아 오류로(src/molit.js normalizeItem의 이름을 고칠 것)
export function toRows(items) {
  const rows = [];
  for (const it of items) { const r = normalizeItem(it); if (r) { rows.push(r); } }
  if (items.length && !rows.length) {
    throw new MolitError(`응답 항목 이름이 예상과 다릅니다 - 받은 항목: ${Object.keys(items[0]).join(', ')}`, 'bad_response');
  }
  return { rows, dropped: items.length - rows.length };
}

// 서비스 두 개 중 활용신청된 쪽으로 받는다
export async function fetchMonth(lawd, ym, env, fetchImpl = fetch) {
  const order = memo.service ? [memo.service, ...SERVICES.filter((s) => s.id !== memo.service.id)] : SERVICES;
  let lastErr;
  for (const s of order) {
    try {
      const r = await fetchAllPages(s, lawd, ym, env, fetchImpl);
      memo.service = s;
      return { service: s.id, totalCount: r.totalCount, truncated: r.truncated, ...toRows(r.items) };
    } catch (e) {
      lastErr = e;
      if (!(e instanceof MolitError) || (e.code !== 'access_denied' && e.code !== 'bad_key')) { throw e; }
    }
  }
  throw lastErr;
}

export const cacheKey = (lawd, ym) => `trades:${CACHE_VERSION}:${lawd}:${ym}`;

// KV에 있으면 글자째, 없으면 받아서 저장. 결과는 JSON 문자열(그대로 응답 몸통).
export async function getMonthText(lawd, ym, env, ctx, fetchImpl = fetch, nowMs = Date.now()) {
  const key = cacheKey(lawd, ym);
  if (env.APT_CACHE) {
    const hit = await env.APT_CACHE.get(key);
    if (hit) { return { text: hit, cached: true }; }
  }
  const r = await fetchMonth(lawd, ym, env, fetchImpl);
  const text = JSON.stringify({ lawd, ym, fetchedAt: new Date(nowMs).toISOString(), service: r.service, totalCount: r.totalCount, dropped: r.dropped, truncated: r.truncated, rows: r.rows });
  if (env.APT_CACHE) {
    const ttl = !r.rows.length || r.truncated ? EMPTY_TTL_S : isRecentMonth(ym, nowMs) ? RECENT_TTL_S : OLD_TTL_S;
    const put = env.APT_CACHE.put(key, text, { expirationTtl: ttl });
    if (ctx && ctx.waitUntil) { ctx.waitUntil(put); } else { await put; }
  }
  return { text, cached: false };
}

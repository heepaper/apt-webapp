// 국토교통부 아파트 매매 실거래가 상세 자료 API 호출과 XML 해석
//
// 확인 필요: 공공데이터포털 소개 페이지에는 기본 주소와 요청 변수
// (serviceKey, LAWD_CD, DEAL_YMD, pageNo, numOfRows)만 나와 있어요.
// 메서드 경로(getRTMSDataSvcAptTradeDev)와 응답 항목 이름(aptNm, excluUseAr,
// floor, dealAmount, dealYear, dealMonth, dealDay, cdealType, cdealDay,
// aptDong, umdNm, dealingGbn)은 공식 문서에서 확인하지 못한 추정이에요.
// 첫 수동 갱신(POST /api/refresh) 응답의 sampleFields 로 실제 이름을 확인하세요.

export interface Trade {
  ym: string;
  seq: number;
  deal_date: string;
  apt_name: string;
  umd_name: string | null;
  apt_dong: string | null;
  area: number;
  floor: number | null;
  price: number;
  cancelled: number;
  cancel_date: string | null;
  deal_kind: string | null;
}

export interface MonthResult {
  ym: string;
  totalCount: number;
  trades: Trade[];
  sampleFields: string[];
}

type Item = Record<string, string>;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decode(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos);/gi, (m, e: string) => {
      if (e[0] === "#") {
        const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(n) ? String.fromCodePoint(n) : m;
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .trim();
}

/** 응답이 단순한 평면 XML이라 정규식으로 충분해요. */
export function parseXml(xml: string): { code: string; msg: string; totalCount: number; items: Item[] } {
  const tag = (name: string, src = xml) => {
    const m = src.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`));
    return m ? decode(m[1]) : "";
  };
  const items: Item[] = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const item: Item = {};
    for (const f of m[1].matchAll(/<([A-Za-z0-9_]+)>([\s\S]*?)<\/\1>/g)) item[f[1]] = decode(f[2]);
    items.push(item);
  }
  // 인증키 오류 등은 OpenAPI_ServiceResponse 형식으로 와요.
  const code = tag("resultCode") || tag("returnReasonCode");
  const msg = tag("resultMsg") || tag("returnAuthMsg") || tag("errMsg");
  return { code, msg, totalCount: Number(tag("totalCount") || 0), items };
}

const num = (s: string | undefined) => Number((s ?? "").replace(/,/g, "").trim());
const pad = (s: string | undefined) => (s ?? "").trim().padStart(2, "0");
const opt = (s: string | undefined) => {
  const v = (s ?? "").trim();
  return v === "" || v === "-" ? null : v;
};

export function toTrade(it: Item, ym: string, seq: number): Trade | null {
  const price = num(it.dealAmount);
  const area = num(it.excluUseAr);
  const year = (it.dealYear ?? "").trim();
  if (!price || !area || !year) return null;
  const floor = num(it.floor);
  const cdeal = (it.cdealType ?? "").trim();
  return {
    ym,
    seq,
    deal_date: `${year}-${pad(it.dealMonth)}-${pad(it.dealDay)}`,
    apt_name: (it.aptNm ?? "").trim(),
    umd_name: opt(it.umdNm),
    apt_dong: opt(it.aptDong),
    area,
    floor: Number.isFinite(floor) && (it.floor ?? "").trim() !== "" ? floor : null,
    price,
    cancelled: cdeal !== "" ? 1 : 0,
    cancel_date: opt(it.cdealDay),
    deal_kind: opt(it.dealingGbn),
  };
}

export interface FetchOptions {
  url: string;
  key: string;
  lawdCd: string;
  aptName: string;
  umdName: string;
}

const PAGE_SIZE = 1000;

/** 한 달치를 모두 받아 단지 이름으로 걸러요. 실패하면 예외를 던져서 기존 데이터를 지우지 않게 해요. */
export async function fetchMonth(o: FetchOptions, ym: string): Promise<MonthResult> {
  const matched: Item[] = [];
  let totalCount = 0;
  let sampleFields: string[] = [];
  for (let page = 1; page <= 20; page++) {
    const qs = new URLSearchParams({
      serviceKey: o.key,
      LAWD_CD: o.lawdCd,
      DEAL_YMD: ym,
      pageNo: String(page),
      numOfRows: String(PAGE_SIZE),
    });
    const res = await fetch(`${o.url}?${qs}`, { headers: { accept: "application/xml" } });
    const body = await res.text(); // 한 페이지는 수백 KB 이하라 버퍼링해도 괜찮아요.
    if (!res.ok) throw new Error(`MOLIT HTTP ${res.status} (${ym}): ${body.slice(0, 200)}`);
    const r = parseXml(body);
    if (r.code && !["00", "000"].includes(r.code)) throw new Error(`MOLIT 오류 ${r.code} (${ym}): ${r.msg}`);
    if (!r.code && r.items.length === 0 && !body.includes("<body")) {
      throw new Error(`MOLIT 응답을 해석하지 못했어요 (${ym}): ${body.slice(0, 200)}`);
    }
    totalCount = r.totalCount;
    if (sampleFields.length === 0 && r.items[0]) sampleFields = Object.keys(r.items[0]);
    for (const it of r.items) {
      if (!(it.aptNm ?? "").includes(o.aptName)) continue;
      if (o.umdName && it.umdNm && !it.umdNm.includes(o.umdName)) continue;
      matched.push(it);
    }
    if (page * PAGE_SIZE >= totalCount || r.items.length === 0) break;
  }
  const trades: Trade[] = [];
  for (const it of matched) {
    const t = toTrade(it, ym, trades.length);
    if (t) trades.push(t);
  }
  return { ym, totalCount, trades, sampleFields };
}

/** 이번 달부터 거슬러 n개월 (YYYYMM), 한국 시간 기준 */
export function recentMonths(n: number, from?: string): string[] {
  let y: number, m: number;
  if (from && /^\d{6}$/.test(from)) {
    y = Number(from.slice(0, 4));
    m = Number(from.slice(4));
  } else {
    const kst = new Date(Date.now() + 9 * 3600_000);
    y = kst.getUTCFullYear();
    m = kst.getUTCMonth() + 1;
  }
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    out.push(`${y}${String(m).padStart(2, "0")}`);
    if (--m === 0) { m = 12; y--; }
  }
  return out;
}

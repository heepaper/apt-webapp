import type { Trade } from "./molit";

/**
 * 받은 달들의 거래를 통째로 바꿔요. 같은 달을 다시 받으면 해제 신고나 늦은 신고가
 * 그대로 반영되고 중복도 생기지 않아요. 두 문장을 한 batch(트랜잭션)로 보내고,
 * 행 데이터는 JSON 하나로 묶어 넘겨서 D1 바인딩 개수 제한(100개)에 걸리지 않게 해요.
 */
export async function replaceMonths(db: D1Database, months: string[], trades: Trade[], note = "") {
  const now = new Date().toISOString();
  const rows = trades.map((t) => ({ ...t, updated_at: now }));
  await db.batch([
    db.prepare("DELETE FROM trades WHERE ym IN (SELECT value FROM json_each(?1))").bind(JSON.stringify(months)),
    db
      .prepare(
        `INSERT INTO trades (ym, seq, deal_date, apt_name, umd_name, apt_dong, area, floor, price,
                             cancelled, cancel_date, deal_kind, updated_at)
         SELECT j->>'ym', j->>'seq', j->>'deal_date', j->>'apt_name', j->>'umd_name', j->>'apt_dong',
                j->>'area', j->>'floor', j->>'price', j->>'cancelled', j->>'cancel_date',
                j->>'deal_kind', j->>'updated_at'
         FROM (SELECT value AS j FROM json_each(?1))`,
      )
      .bind(JSON.stringify(rows)),
    db
      .prepare("INSERT OR REPLACE INTO refresh_log (ran_at, months, rows, note) VALUES (?1, ?2, ?3, ?4)")
      .bind(now, months.join(","), rows.length, note),
  ]);
}

export interface TradeRow {
  deal_date: string;
  apt_dong: string | null;
  area: number;
  floor: number | null;
  price: number;
  cancelled: number;
  cancel_date: string | null;
  deal_kind: string | null;
}

export async function listTrades(db: D1Database, opts: { from?: string; area?: number; limit: number }) {
  const { results } = await db
    .prepare(
      `SELECT deal_date, apt_dong, area, floor, price, cancelled, cancel_date, deal_kind
       FROM trades
       WHERE deal_date >= ?1 AND (?2 IS NULL OR CAST(area AS INTEGER) = ?2)
       ORDER BY deal_date DESC, seq DESC
       LIMIT ?3`,
    )
    .bind(opts.from ?? "0000-00-00", opts.area ?? null, opts.limit)
    .all<TradeRow>();
  return results;
}

export async function lastRefresh(db: D1Database) {
  return db.prepare("SELECT ran_at, months, rows, note FROM refresh_log ORDER BY ran_at DESC LIMIT 1").first<{
    ran_at: string;
    months: string;
    rows: number;
    note: string;
  }>();
}

/** 평형(전용면적 소수점 버림, 84.82㎡ → 84)별, 월별 중위가. 해제된 거래는 빼요. */
export function monthlyMedians(rows: TradeRow[]) {
  const groups = new Map<number, Map<string, number[]>>();
  for (const r of rows) {
    if (r.cancelled) continue;
    const a = Math.floor(r.area);
    const ym = r.deal_date.slice(0, 7);
    const g = groups.get(a) ?? new Map<string, number[]>();
    groups.set(a, g);
    const list = g.get(ym) ?? [];
    g.set(ym, list);
    list.push(r.price);
  }
  const out: Record<string, { month: string; median: number; count: number }[]> = {};
  for (const [a, g] of [...groups].sort((x, y) => x[0] - y[0])) {
    out[a] = [...g]
      .sort((x, y) => x[0].localeCompare(y[0]))
      .map(([month, prices]) => {
        const s = prices.sort((x, y) => x - y);
        const mid = s.length >> 1;
        const median = s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
        return { month, median, count: s.length };
      });
  }
  return out;
}

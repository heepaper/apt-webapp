import { fetchMonth, recentMonths, type MonthResult, type Trade } from "./molit";
import { lastRefresh, listTrades, monthlyMedians, replaceMonths } from "./db";
import { PAGE_HTML } from "./page";

const MAX_MONTHS = 36; // 한 번 호출에서 받는 최대 개월 수 (하위 요청 수 제한 고려)

const json = (data: unknown, init: ResponseInit = {}) =>
  Response.json(data, {
    ...init,
    headers: { "cache-control": "public, max-age=300", ...init.headers },
  });

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function log(level: "info" | "error", msg: string, extra: Record<string, unknown> = {}) {
  console[level](JSON.stringify({ level, msg, ...extra }));
}

/** 여러 달을 받아 성공한 달만 D1에 반영해요. */
async function refresh(env: Env, months: string[], note: string) {
  if (!env.MOLIT_KEY) throw new Error("MOLIT_KEY 비밀값이 없어요. `wrangler secret put MOLIT_KEY` 로 넣어 주세요.");
  const ok: MonthResult[] = [];
  const errors: string[] = [];
  for (const ym of months) {
    try {
      ok.push(
        await fetchMonth(
          { url: env.MOLIT_URL, key: env.MOLIT_KEY, lawdCd: env.LAWD_CD, aptName: env.APT_NAME, umdName: env.UMD_NAME },
          ym,
        ),
      );
    } catch (e) {
      errors.push(String(e instanceof Error ? e.message : e));
    }
  }
  const trades: Trade[] = ok.flatMap((m) => m.trades);
  if (ok.length) await replaceMonths(env.DB, ok.map((m) => m.ym), trades, note);
  const result = {
    months: ok.map((m) => ({ ym: m.ym, districtTotal: m.totalCount, saved: m.trades.length })),
    saved: trades.length,
    errors,
    // 응답 항목 이름 확인용: 첫 거래 항목에 실제로 들어 있던 필드 이름들
    sampleFields: ok.find((m) => m.sampleFields.length)?.sampleFields ?? [],
  };
  log(errors.length ? "error" : "info", "refresh", { note, saved: result.saved, errors });
  return result;
}

async function authorized(req: Request, env: Env): Promise<boolean> {
  const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!env.ADMIN_TOKEN || !token) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(token)),
    crypto.subtle.digest("SHA-256", enc.encode(env.ADMIN_TOKEN)),
  ]);
  return crypto.subtle.timingSafeEqual(a, b);
}

export default {
  async fetch(req, env): Promise<Response> {
    const url = new URL(req.url);
    try {
      if (url.pathname === "/" && req.method === "GET") {
        return new Response(PAGE_HTML.replaceAll("{{APT_NAME}}", escapeHtml(env.APT_NAME)), {
          headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=300" },
        });
      }

      if (url.pathname === "/api/trades" && req.method === "GET") {
        const area = url.searchParams.get("area");
        const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 200, 1), 5000);
        const rows = await listTrades(env.DB, {
          from: url.searchParams.get("from") ?? undefined,
          area: area ? Number(area) : undefined,
          limit,
        });
        return json({ apt: env.APT_NAME, count: rows.length, trades: rows });
      }

      if (url.pathname === "/api/summary" && req.method === "GET") {
        const rows = await listTrades(env.DB, { from: url.searchParams.get("from") ?? undefined, limit: 5000 });
        return json({ apt: env.APT_NAME, medians: monthlyMedians(rows), lastRefresh: await lastRefresh(env.DB) });
      }

      if (url.pathname === "/api/refresh" && req.method === "POST") {
        if (!(await authorized(req, env))) return Response.json({ error: "unauthorized" }, { status: 401 });
        const n = Math.min(Math.max(Number(url.searchParams.get("months")) || Number(env.REFRESH_MONTHS) || 3, 1), MAX_MONTHS);
        const months = recentMonths(n, url.searchParams.get("from") ?? undefined);
        const result = await refresh(env, months, "manual");
        return Response.json(result, { status: result.errors.length && !result.months.length ? 502 : 200 });
      }

      return new Response("Not found", { status: 404 });
    } catch (e) {
      log("error", "request failed", { path: url.pathname, error: String(e) });
      return Response.json({ error: "internal error" }, { status: 500 });
    }
  },

  async scheduled(_event, env, ctx) {
    const months = recentMonths(Math.min(Number(env.REFRESH_MONTHS) || 3, MAX_MONTHS));
    ctx.waitUntil(
      refresh(env, months, "cron").catch((e) => log("error", "cron refresh failed", { error: String(e) })),
    );
  },
} satisfies ExportedHandler<Env>;

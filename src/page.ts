// 시세 그래프 페이지 (서버 렌더링 없이 /api 를 불러 그려요)
export const PAGE_HTML = /* html */ `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{{APT_NAME}} 실거래가</title>
<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.7/dist/chart.umd.min.js"></script>
<style>
  :root { --bg:#f7f7f5; --card:#fff; --text:#1d1d1f; --muted:#6e6e73; --line:#e5e5ea; --accent:#2563eb; }
  @media (prefers-color-scheme: dark) {
    :root { --bg:#111214; --card:#1b1c1f; --text:#f2f2f2; --muted:#9a9aa0; --line:#2c2d31; --accent:#60a5fa; }
  }
  * { box-sizing: border-box; }
  body { margin:0; font-family: -apple-system, "Pretendard", "Apple SD Gothic Neo", "Noto Sans KR", sans-serif;
         background:var(--bg); color:var(--text); }
  main { max-width: 1040px; margin: 0 auto; padding: 24px 16px 48px; }
  h1 { font-size: 24px; margin: 0 0 4px; }
  .sub { color: var(--muted); font-size: 13px; margin-bottom: 20px; }
  .tiles { display:grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 12px; margin-bottom: 16px; }
  .tile, .card { background: var(--card); border: 1px solid var(--line); border-radius: 14px; }
  .tile { padding: 14px 16px; }
  .tile .k { font-size: 13px; color: var(--muted); }
  .tile .v { font-size: 22px; font-weight: 700; margin-top: 4px; font-variant-numeric: tabular-nums; }
  .tile .d { font-size: 12px; color: var(--muted); margin-top: 2px; }
  .card { padding: 16px; margin-bottom: 16px; }
  .bar { display:flex; flex-wrap:wrap; gap: 8px; align-items:center; margin-bottom: 12px; }
  .chip { border:1px solid var(--line); background:transparent; color:var(--text); border-radius: 999px;
          padding: 6px 12px; font-size: 13px; cursor:pointer; }
  .chip[aria-pressed="true"] { background: var(--text); color: var(--bg); border-color: var(--text); }
  .spacer { flex:1; }
  .chart-box { position: relative; height: 380px; }
  table { width:100%; border-collapse: collapse; font-size: 14px; font-variant-numeric: tabular-nums; }
  th, td { padding: 9px 8px; border-bottom: 1px solid var(--line); text-align: right; }
  th:first-child, td:first-child { text-align: left; }
  th { color: var(--muted); font-weight: 500; font-size: 12px; }
  tr.cancel td { color: var(--muted); text-decoration: line-through; }
  .badge { font-size: 11px; padding: 2px 6px; border-radius: 6px; background: #ef444422; color: #ef4444; margin-left: 6px; text-decoration:none; display:inline-block; }
  .empty { color: var(--muted); padding: 40px 0; text-align:center; }
</style>
</head>
<body>
<main>
  <h1>{{APT_NAME}} 매매 실거래가</h1>
  <div class="sub" id="sub">불러오는 중…</div>
  <div class="tiles" id="tiles"></div>
  <section class="card">
    <div class="bar" id="areas"></div>
    <div class="bar">
      <span class="spacer"></span>
      <button class="chip" data-range="12">1년</button>
      <button class="chip" data-range="36" aria-pressed="true">3년</button>
      <button class="chip" data-range="0">전체</button>
    </div>
    <div class="chart-box"><canvas id="chart"></canvas></div>
  </section>
  <section class="card">
    <div class="bar"><strong>최근 거래</strong></div>
    <table>
      <thead><tr><th>계약일</th><th>전용</th><th>층</th><th>동</th><th>금액</th></tr></thead>
      <tbody id="rows"></tbody>
    </table>
  </section>
</main>
<script>
const PALETTE = ["#2563eb", "#16a34a", "#ea580c", "#9333ea", "#db2777", "#0891b2"];
const eok = (man) => {
  const e = Math.floor(man / 10000), r = man % 10000;
  return e ? e + "억" + (r ? " " + r.toLocaleString() : "") : man.toLocaleString() + "만";
};
const eokShort = (man) => (man / 10000).toFixed(man % 10000 ? 1 : 0) + "억";
const ts = (d) => new Date(d + "T00:00:00+09:00").getTime();
const el = (tag, text, cls) => { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; };

let trades = [], medians = {}, selected = new Set(), range = 36, chart;

async function load() {
  const [t, s] = await Promise.all([
    fetch("/api/trades?limit=5000").then((r) => r.json()),
    fetch("/api/summary").then((r) => r.json()),
  ]);
  trades = t.trades; medians = s.medians;
  const areas = Object.keys(medians).map(Number).sort((a, b) => a - b);
  selected = new Set(areas);
  const lr = s.lastRefresh;
  document.getElementById("sub").textContent =
    "거래 " + trades.length + "건" + (lr ? " · 마지막 갱신 " + new Date(lr.ran_at).toLocaleString("ko-KR") : "") +
    " · 해제된 거래는 그래프에서 빼요";
  renderTiles(areas); renderAreaChips(areas); renderChart(); renderTable();
}

function renderTiles(areas) {
  const box = document.getElementById("tiles"); box.replaceChildren();
  for (const a of areas) {
    const live = trades.filter((t) => !t.cancelled && Math.floor(t.area) === a);
    if (!live.length) continue;
    const last = live[0];
    const year = live.filter((t) => ts(t.deal_date) > Date.now() - 365 * 864e5);
    const max = year.length ? Math.max(...year.map((t) => t.price)) : null;
    const tile = el("div", null, "tile");
    tile.append(el("div", "전용 " + a + "㎡", "k"), el("div", eok(last.price), "v"),
      el("div", last.deal_date + " · " + (last.floor ?? "-") + "층" + (max ? " · 1년 최고 " + eokShort(max) : ""), "d"));
    box.append(tile);
  }
}

function renderAreaChips(areas) {
  const bar = document.getElementById("areas"); bar.replaceChildren();
  areas.forEach((a, i) => {
    const b = el("button", a + "㎡", "chip");
    b.setAttribute("aria-pressed", "true");
    b.style.borderColor = PALETTE[i % PALETTE.length];
    b.onclick = () => {
      selected.has(a) ? selected.delete(a) : selected.add(a);
      b.setAttribute("aria-pressed", String(selected.has(a)));
      renderChart(); renderTable();
    };
    bar.append(b);
  });
}

document.querySelectorAll("[data-range]").forEach((b) => b.onclick = () => {
  range = Number(b.dataset.range);
  document.querySelectorAll("[data-range]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
  renderChart();
});

function renderChart() {
  const areas = Object.keys(medians).map(Number).sort((a, b) => a - b);
  const since = range ? Date.now() - range * 30.4 * 864e5 : 0;
  const datasets = [];
  areas.forEach((a, i) => {
    if (!selected.has(a)) return;
    const color = PALETTE[i % PALETTE.length];
    // 시세선: 월별 중위가를 부드럽게 이은 선
    datasets.push({
      type: "line", label: a + "㎡ 월 중위가", borderColor: color, backgroundColor: color,
      borderWidth: 2.5, pointRadius: 0, pointHoverRadius: 5, tension: 0.35, spanGaps: true,
      data: medians[a].map((m) => ({ x: ts(m.month + "-15"), y: m.median, n: m.count }))
        .filter((p) => p.x >= since),
    });
    // 개별 거래 점
    datasets.push({
      type: "scatter", label: a + "㎡ 거래", backgroundColor: color + "55", borderColor: color,
      borderWidth: 1, pointRadius: 3.5, pointHoverRadius: 6,
      data: trades.filter((t) => !t.cancelled && Math.floor(t.area) === a && ts(t.deal_date) >= since)
        .map((t) => ({ x: ts(t.deal_date), y: t.price, t })),
    });
  });
  const muted = getComputedStyle(document.documentElement).getPropertyValue("--muted");
  const grid = getComputedStyle(document.documentElement).getPropertyValue("--line");
  const cfg = {
    data: { datasets },
    options: {
      responsive: true, maintainAspectRatio: false, animation: false,
      interaction: { mode: "nearest", intersect: false },
      plugins: {
        legend: { labels: { color: muted, filter: (l) => l.text.endsWith("중위가"), usePointStyle: true } },
        tooltip: { callbacks: {
          title: (items) => { const r = items[0].raw; return r.t ? r.t.deal_date : new Date(r.x).toISOString().slice(0, 7); },
          label: (c) => c.raw.t
            ? " " + Math.floor(c.raw.t.area) + "㎡ " + (c.raw.t.floor ?? "-") + "층 " + eok(c.raw.y)
            : " " + c.dataset.label + " " + eok(c.raw.y) + " (" + c.raw.n + "건)",
        } },
      },
      scales: {
        x: { type: "linear", grid: { color: grid }, ticks: { color: muted, maxTicksLimit: 8,
             callback: (v) => { const d = new Date(v); return String(d.getFullYear()).slice(2) + "." + String(d.getMonth() + 1).padStart(2, "0"); } } },
        y: { grid: { color: grid }, ticks: { color: muted, callback: (v) => eokShort(v) } },
      },
    },
  };
  if (chart) chart.destroy();
  chart = new Chart(document.getElementById("chart"), cfg);
}

function renderTable() {
  const body = document.getElementById("rows"); body.replaceChildren();
  const list = trades.filter((t) => selected.has(Math.floor(t.area))).slice(0, 30);
  if (!list.length) { const tr = el("tr"); const td = el("td", "아직 저장된 거래가 없어요", "empty"); td.colSpan = 5; tr.append(td); body.append(tr); return; }
  for (const t of list) {
    const tr = el("tr", null, t.cancelled ? "cancel" : "");
    const date = el("td", t.deal_date);
    if (t.cancelled) date.append(el("span", "해제", "badge"));
    tr.append(date, el("td", t.area + "㎡"), el("td", (t.floor ?? "-") + "층"), el("td", t.apt_dong ?? "-"), el("td", eok(t.price)));
    body.append(tr);
  }
}

load().catch((e) => { document.getElementById("sub").textContent = "불러오지 못했어요: " + e; });
</script>
</body>
</html>`;

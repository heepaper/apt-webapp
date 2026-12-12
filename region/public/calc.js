// 화면 계산(브라우저·Node 테스트 공용). 거래 행 모양은 src/molit.js normalizeItem 참고:
// { d:'2026-11-03', u:동, a:단지, j:지번, ar:전용㎡, f:층, p:만원, by:건축년도, k:단지키, dn?:동, x?:해제일, g?:직거래, rg?:등기일 }
(function (root) {
  var PYEONG = 3.3058;

  function median(xs) {
    if (!xs.length) { return null; }
    var s = xs.slice().sort(function (a, b) { return a - b; });
    var m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  // 만원 -> '12억 3,500' / '9,800'
  function formatPrice(manwon) {
    if (manwon == null || !isFinite(manwon)) { return '-'; }
    var v = Math.round(manwon);
    var eok = Math.floor(v / 10000);
    var rest = v % 10000;
    if (!eok) { return rest.toLocaleString('ko-KR'); }
    return eok + '억' + (rest ? ' ' + rest.toLocaleString('ko-KR') : '');
  }

  // 억 단위 소수(차트 축)
  function toEok(manwon) { return Math.round(manwon / 100) / 100; }

  function pyeong(ar) { return ar / PYEONG; }
  // 전용 평당가(만원)
  function pricePerPyeong(row) { return row.ar ? row.p / pyeong(row.ar) : null; }

  // 면적 타입: 전용㎡ 소수점 버림(59.98 -> 59, 84.97 -> 84 - 흔히 부르는 '84㎡'). 같은 단지 같은 타입끼리 묶는 용도
  function areaType(ar) { return Math.floor(ar); }

  function ymList(months, nowMs) {
    var k = new Date((nowMs == null ? Date.now() : nowMs) + 9 * 3600 * 1000);
    var y = k.getUTCFullYear(); var m = k.getUTCMonth() + 1;
    var out = [];
    for (var i = 0; i < months; i++) {
      out.push(String(y) + (m < 10 ? '0' : '') + m);
      m -= 1; if (m === 0) { m = 12; y -= 1; }
    }
    return out; // 최근 달이 먼저
  }

  function sortDeals(rows) {
    return rows.slice().sort(function (a, b) {
      if (a.d !== b.d) { return a.d < b.d ? 1 : -1; }
      return (b.p || 0) - (a.p || 0);
    });
  }

  // 필터: { q, nameOnly(단지명만 검색), areaMin, areaMax, areaType(평형 하나), includeCancelled, complexKey }
  function filterDeals(rows, opt) {
    opt = opt || {};
    var q = (opt.q || '').trim().toLowerCase().replace(/\s+/g, '');
    return rows.filter(function (r) {
      if (!opt.includeCancelled && r.x) { return false; }
      if (opt.complexKey && r.k !== opt.complexKey) { return false; }
      if (opt.areaMin != null && !(r.ar > opt.areaMin)) { return false; }
      if (opt.areaMax != null && !(r.ar <= opt.areaMax)) { return false; }
      if (opt.areaType != null && areaType(r.ar) !== opt.areaType) { return false; }
      if (q && ((opt.nameOnly ? r.a : r.a + ' ' + r.u) || '').toLowerCase().replace(/\s+/g, '').indexOf(q) < 0) { return false; }
      return true;
    });
  }

  // ---------- 관심 그룹: [{ id, name, items: [{ lawd, k, a, t }] }] (t: 평형=전용㎡ 버림, null이면 모든 평형) ----------
  var GROUP_MAX = 8; // 그래프 색 수
  function sameItem(x, y) { return x.lawd === y.lawd && x.k === y.k && (x.t == null ? null : x.t) === (y.t == null ? null : y.t); }
  // it.k가 예전 캐시의 단지 일련번호(aptSeq)여도 행의 s로 맞춘다
  function matchItem(r, it) { return (r.k === it.k || (r.s != null && r.s === it.k)) && (it.t == null || areaType(r.ar) === it.t); }
  // 그룹에 담기. gid가 없으면 name으로 새 그룹. 결과 { groups, id, error? } - 원본은 바꾸지 않음
  function addGroupItem(groups, gid, name, item, newId) {
    var list = JSON.parse(JSON.stringify(groups || []));
    var g = gid ? list.find(function (x) { return x.id === gid; }) : null;
    if (gid && !g) { return { groups: groups, error: '그룹이 없습니다.' }; }
    if (!g) {
      name = String(name || '').trim();
      if (!name) { return { groups: groups, error: '그룹 이름을 넣으세요.' }; }
      g = { id: newId || String(Date.now()), name: name, items: [] };
      list.push(g);
    }
    if (g.items.some(function (x) { return sameItem(x, item); })) { return { groups: groups, id: g.id, error: '이미 담겨 있습니다.' }; }
    if (g.items.length >= GROUP_MAX) { return { groups: groups, id: g.id, error: '한 그룹에 ' + GROUP_MAX + '개까지 담을 수 있습니다.' }; }
    g.items.push({ lawd: item.lawd, k: item.k, a: item.a, t: item.t == null ? null : item.t });
    return { groups: list, id: g.id };
  }
  function removeGroupItem(groups, gid, idx) {
    return (groups || []).map(function (g) {
      return g.id !== gid ? g : { id: g.id, name: g.name, items: g.items.filter(function (_, i) { return i !== idx; }) };
    });
  }

  // 단지 목록: 해제 거래 제외하고 단지키로 묶음
  function groupComplexes(rows) {
    var map = {};
    rows.forEach(function (r) {
      if (r.x) { return; }
      var c = map[r.k];
      if (!c) { c = map[r.k] = { k: r.k, a: r.a, u: r.u, j: r.j, by: r.by, count: 0, deals: [], areas: {} }; }
      c.count += 1;
      c.deals.push(r);
      var t = areaType(r.ar); c.areas[t] = (c.areas[t] || 0) + 1;
    });
    return Object.keys(map).map(function (key) {
      var c = map[key];
      c.deals = sortDeals(c.deals);
      c.last = c.deals[0];
      c.ppp = median(c.deals.map(pricePerPyeong).filter(function (v) { return v != null; }));
      c.areaTypes = Object.keys(c.areas).map(Number).sort(function (a, b) { return a - b; });
      return c;
    });
  }

  // 월별 요약(해제 제외): [{ ym:'2026-11', count, medianPrice, medianPpp }]
  function monthlySeries(rows) {
    var by = {};
    rows.forEach(function (r) {
      if (r.x || !r.d) { return; }
      var ym = r.d.slice(0, 7);
      (by[ym] = by[ym] || []).push(r);
    });
    return Object.keys(by).sort().map(function (ym) {
      var list = by[ym];
      return {
        ym: ym,
        count: list.length,
        medianPrice: median(list.map(function (r) { return r.p; })),
        medianPpp: median(list.map(pricePerPyeong).filter(function (v) { return v != null; })),
      };
    });
  }

  // 같은 단지·같은 면적 타입에서 이 거래가 지금까지(기간 안) 최고가인지
  function markHighs(deals) {
    var best = {};
    var asc = deals.slice().sort(function (a, b) { return a.d < b.d ? -1 : a.d > b.d ? 1 : 0; });
    var highs = new Set();
    asc.forEach(function (r) {
      if (r.x) { return; }
      var key = r.k + '|' + areaType(r.ar);
      if (best[key] == null || r.p > best[key]) {
        if (best[key] != null) { highs.add(r); }
        best[key] = r.p;
      }
    });
    return highs;
  }

  var api = { PYEONG: PYEONG, median: median, formatPrice: formatPrice, toEok: toEok, pyeong: pyeong, pricePerPyeong: pricePerPyeong,
    areaType: areaType, ymList: ymList, sortDeals: sortDeals, filterDeals: filterDeals, groupComplexes: groupComplexes,
    monthlySeries: monthlySeries, markHighs: markHighs,
    GROUP_MAX: GROUP_MAX, sameItem: sameItem, matchItem: matchItem, addGroupItem: addGroupItem, removeGroupItem: removeGroupItem };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; } else { root.AptCalc = api; }
})(typeof window !== 'undefined' ? window : globalThis);

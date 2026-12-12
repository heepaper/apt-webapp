// 아파트 실거래가 화면. 데이터: /api/trades?lawd=&ym= (한 달씩 병렬). 계산은 calc.js(AptCalc).
(function () {
  'use strict';
  var C = window.AptCalc;
  var FAV_KEY = 'aptFavs';
  var LAST_KEY = 'aptLast';
  var CHART_KEY = 'aptChartOn'; // 그래프 켜기/끄기(최근 거래 검색·단지 화면 공용)
  var PAGE = 200;

  var state = {
    lawd: null, name: '', months: 12,
    rows: [], loadedYms: [], failedYms: [],
    tab: 'deals', dealLimit: PAGE, cxLimit: PAGE, dealAreaType: null,
    complex: null, complexArea: null,
    loadSeq: 0,
  };
  var charts = {};

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function load(key, def) { try { var v = JSON.parse(localStorage.getItem(key)); return v == null ? def : v; } catch (e) { return def; } }
  function save(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) { /* 저장 안 됨 */ } }
  function regionOf(code) { return (window.REGIONS || []).find(function (r) { return r[0] === code; }); }
  function regionLabel(code) { var r = regionOf(code); return r ? r[2] : code; }
  function fmtArea(ar) { return ar == null ? '-' : ar.toFixed(2).replace(/\.?0+$/, '') + '㎡'; }
  function fmtPy(ar) { return ar == null ? '' : Math.round(C.pyeong(ar)) + '평'; }
  function fmtDate(d) { return d ? d.slice(2).replace(/-/g, '.') : '-'; }
  function setStatus(html, isErr) { var el = $('status'); el.innerHTML = html; el.className = 'note' + (isErr ? ' err' : ''); }

  // ---------- 로그인 ----------
  function showLogin(msg) {
    $('app').style.display = 'none';
    $('loginBox').style.display = '';
    $('loginMsg').textContent = msg || '비밀번호로 로그인하세요.';
    $('loginPassword').focus();
  }
  function showApp() {
    $('loginBox').style.display = 'none';
    $('app').style.display = '';
  }
  function submitLogin(ev) {
    ev.preventDefault();
    var btn = $('loginBtn'); btn.disabled = true;
    fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: $('loginPassword').value }) })
      .then(function (r) { return r.json(); })
      .then(function (b) {
        btn.disabled = false;
        if (!b.ok) { $('loginMsg').textContent = b.error || '로그인 실패'; return; }
        $('loginPassword').value = '';
        start();
      })
      .catch(function (e) { btn.disabled = false; $('loginMsg').textContent = '로그인 실패: ' + e.message; });
  }
  function logout() {
    fetch('/api/logout', { method: 'POST' }).then(function () { location.reload(); });
  }

  function apiGet(url) {
    return fetch(url, { credentials: 'same-origin' }).then(function (r) {
      return r.json().catch(function () { return { ok: false, error: 'HTTP ' + r.status }; }).then(function (b) {
        if (!b.ok) { var e = new Error(b.error || ('HTTP ' + r.status)); e.code = b.code; throw e; }
        return b;
      });
    });
  }

  // ---------- 지역 선택 ----------
  function fillSido() {
    var sidos = [];
    (window.REGIONS || []).forEach(function (r) { if (sidos.indexOf(r[1]) < 0) { sidos.push(r[1]); } });
    $('sidoSel').innerHTML = sidos.map(function (s) { return '<option>' + esc(s) + '</option>'; }).join('');
  }
  function fillSgg(sido, selectCode) {
    var list = (window.REGIONS || []).filter(function (r) { return r[1] === sido; });
    $('sggSel').innerHTML = list.map(function (r) {
      return '<option value="' + r[0] + '">' + esc(r[2]) + (r[3] ? ' (' + esc(r[3]) + ')' : '') + '</option>';
    }).join('');
    if (selectCode) { $('sggSel').value = selectCode; }
  }
  function selectRegionUi(code) {
    var r = regionOf(code);
    if (!r) { return; }
    $('sidoSel').value = r[1];
    fillSgg(r[1], code);
  }

  // ---------- 관심 ----------
  function favs() { return load(FAV_KEY, []); }
  function isFavRegion(code) { return favs().some(function (f) { return f.type === 'region' && f.lawd === code; }); }
  function isFavComplex(lawd, k) { return favs().some(function (f) { return f.type === 'complex' && f.lawd === lawd && f.k === k; }); }
  function toggleFav(item) {
    var list = favs();
    var i = list.findIndex(function (f) { return f.type === item.type && f.lawd === item.lawd && f.k === item.k; });
    if (i >= 0) { list.splice(i, 1); } else { list.push(item); }
    save(FAV_KEY, list);
    renderFavs();
  }
  function renderFavs() {
    var list = favs();
    $('favRegionBtn').textContent = state.lawd && isFavRegion(state.lawd) ? '★' : '☆';
    if (!list.length) { $('favs').innerHTML = '<span class="note">☆로 관심 지역을, 단지 화면의 ☆로 관심 단지를 저장할 수 있습니다(이 브라우저에만).</span>'; return; }
    $('favs').innerHTML = list.map(function (f, i) {
      var label = f.type === 'region' ? f.name : f.name + ' · ' + regionLabel(f.lawd);
      return '<button type="button" class="chip' + (f.type === 'complex' ? ' cx' : '') + '" data-fav="' + i + '">' + esc(label) + '</button>';
    }).join('');
  }
  function openFav(i) {
    var f = favs()[i];
    if (!f) { return; }
    selectRegionUi(f.lawd);
    loadRegion(f.lawd, f.type === 'region' ? f.name : regionLabel(f.lawd), state.months).then(function () {
      if (f.type === 'complex') { openComplex(f.k); }
    });
  }

  // ---------- 데이터 받기 ----------
  function loadRegion(lawd, name, months) {
    var seq = ++state.loadSeq;
    state.lawd = lawd; state.name = name; state.months = months;
    state.rows = []; state.loadedYms = []; state.failedYms = [];
    state.complex = null; state.dealLimit = PAGE; state.cxLimit = PAGE; state.dealAreaType = null;
    save(LAST_KEY, { lawd: lawd, name: name, months: months });
    renderFavs();
    var yms = C.ymList(months);
    var done = 0; var cachedCount = 0; var errors = [];
    var t0 = Date.now();
    $('loadBtn').disabled = true;
    setStatus(esc(name) + ' 불러오는 중... 0/' + yms.length + '개월');
    var queue = yms.slice();
    function worker() {
      var ym = queue.shift();
      if (!ym) { return Promise.resolve(); }
      return apiGet('/api/trades?lawd=' + lawd + '&ym=' + ym).then(function (b) {
        if (seq !== state.loadSeq) { return; }
        b.rows.forEach(function (r) { state.rows.push(r); });
        state.loadedYms.push(ym);
        if (b.cached) { cachedCount++; }
      }).catch(function (e) {
        if (seq !== state.loadSeq) { return; }
        state.failedYms.push(ym);
        errors.push({ ym: ym, code: e.code, msg: e.message });
      }).then(function () {
        if (seq !== state.loadSeq) { return; }
        done++;
        setStatus(esc(name) + ' 불러오는 중... ' + done + '/' + yms.length + '개월');
        if (done % 6 === 0) { renderAll(); }
        return worker();
      });
    }
    var workers = [];
    for (var i = 0; i < 4; i++) { workers.push(worker()); }
    return Promise.all(workers).then(function () {
      if (seq !== state.loadSeq) { return; }
      $('loadBtn').disabled = false;
      if (errors.some(function (e) { return e.code === 'login_required'; })) { showLogin('로그인이 풀렸습니다. 다시 로그인하세요.'); return; }
      var sec = ((Date.now() - t0) / 1000).toFixed(1);
      var msg = '<b>' + esc(name) + '</b> 최근 ' + months + '개월 거래 ' + state.rows.filter(function (r) { return !r.x; }).length.toLocaleString('ko-KR') + '건' +
        ' · 응답 ' + sec + '초(캐시 ' + cachedCount + '/' + yms.length + ')';
      if (errors.length) {
        msg += '<br>⚠ ' + errors.length + '개월 실패: ' + esc(errors[0].msg) + (errors.length > 1 ? ' 외' : '') +
          ' <span class="link" id="retryBtn">다시 시도</span>';
      }
      setStatus(msg, errors.length > 0 && errors.length === yms.length);
      var rb = $('retryBtn'); if (rb) { rb.onclick = function () { loadRegion(lawd, name, months); }; }
      renderAll();
    });
  }

  // ---------- 그리기 ----------
  function renderAll() {
    $('regionTitle').textContent = (state.name || '') + ' 지역 추이';
    renderDeals();
    renderComplexes();
    if (state.complex) { renderComplexDetail(); }
    if (state.tab === 'region') { renderRegion(); }
  }

  function dealFilter() {
    var a = $('dealArea').value.split('-');
    return {
      q: $('dealSearch').value,
      areaMin: a.length === 2 ? Number(a[0]) : null,
      areaMax: a.length === 2 ? Number(a[1]) : null,
      includeCancelled: $('dealCancelled').checked,
    };
  }

  function dealRowsHtml(rows, opts) {
    opts = opts || {};
    var highs = C.markHighs(state.rows);
    return rows.map(function (r) {
      var tags = '';
      if (r.x) { tags += '<span class="tag x">해제' + (r.x === '해제' ? '' : ' ' + esc(r.x)) + '</span>'; }
      if (r.g) { tags += '<span class="tag">직거래</span>'; }
      if (highs.has(r)) { tags += '<span class="tag new">기간 최고</span>'; }
      return '<tr class="' + (r.x ? 'cancelled' : '') + '">' +
        '<td>' + fmtDate(r.d) + '</td>' +
        (opts.noComplex ? '' : '<td class="cx-cell"><span class="link" data-cx="' + esc(r.k) + '">' + esc(r.a) + '</span> <span class="sub hide-sm">' + esc(r.u) + '</span></td>') +
        '<td class="num"><b>' + C.formatPrice(r.p) + '</b></td>' +
        '<td class="num">' + fmtArea(r.ar) + ' <span class="sub hide-sm">' + fmtPy(r.ar) + '</span></td>' +
        '<td class="num">' + (r.f == null ? '-' : r.f + '층') + '</td>' +
        '<td class="num hide-sm">' + C.formatPrice(C.pricePerPyeong(r)) + '</td>' +
        '<td>' + tags + (r.dn ? ' <span class="sub">' + esc(r.dn) + '동</span>' : '') + '</td>' +
        '</tr>';
    }).join('');
  }
  function dealTableHtml(rows, limit, opts) {
    opts = opts || {};
    var head = '<tr><th>계약일</th>' + (opts.noComplex ? '' : '<th>단지</th>') +
      '<th class="num">거래금액</th><th class="num">전용</th><th class="num">층</th><th class="num hide-sm">평당가</th><th></th></tr>';
    var more = rows.length > limit ? '<button type="button" class="secondary more" data-more="' + (opts.moreKey || 'deal') + '">더 보기 (' + (rows.length - limit).toLocaleString('ko-KR') + '건 남음)</button>' : '';
    return '<div class="table-wrap"><table><thead>' + head + '</thead><tbody>' + dealRowsHtml(rows.slice(0, limit), opts) + '</tbody></table></div>' + more;
  }

  function chartOn() { return load(CHART_KEY, true) !== false; }
  function syncChartToggles() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-chart-toggle]'), function (c) { c.checked = chartOn(); });
  }

  // 평형 버튼: 전체 + 전용㎡(소수점 버림)별, 거래 수
  function areaCounts(rows) {
    var areas = {};
    rows.forEach(function (r) { if (!r.x) { var t = C.areaType(r.ar); areas[t] = (areas[t] || 0) + 1; } });
    return areas;
  }
  // 평은 목록과 같게 반올림. 타입(84)은 84.00~84.99라 가운데(84.5)로 환산
  function areaLabel(t) { return t + '㎡(' + Math.round((t + 0.5) / C.PYEONG) + '평)'; }

  function renderDeals() {
    if (!state.lawd) { $('dealTable').innerHTML = '<div class="note">지역을 고르고 조회를 누르세요.</div>'; $('dealSearchExtra').style.display = 'none'; return; }
    var rows = C.sortDeals(C.filterDeals(state.rows, dealFilter()));
    // 검색했을 때만: 평형 고르기 + 그래프(표 위)
    var searching = $('dealSearch').value.trim() !== '';
    $('dealSearchExtra').style.display = searching && rows.length ? '' : 'none';
    destroy('deal');
    if (searching && rows.length) {
      var areas = areaCounts(rows);
      var types = Object.keys(areas).map(Number).sort(function (a, b) { return a - b; });
      if (state.dealAreaType != null && types.indexOf(state.dealAreaType) < 0) { state.dealAreaType = null; }
      $('dealAreaBtns').innerHTML = '<button type="button" data-deal-area="" class="' + (state.dealAreaType == null ? 'on' : '') + '">전체</button>' +
        types.map(function (t) {
          return '<button type="button" data-deal-area="' + t + '" class="' + (t === state.dealAreaType ? 'on' : '') + '">' + areaLabel(t) + ' · ' + areas[t] + '건</button>';
        }).join('');
      if (state.dealAreaType != null) { rows = rows.filter(function (r) { return C.areaType(r.ar) === state.dealAreaType; }); }
      $('dealChartWrap').style.display = chartOn() ? '' : 'none';
      if (chartOn()) { drawDealChart('deal', 'dealChart', rows.filter(function (r) { return !r.x; })); }
    }
    var valid = rows.filter(function (r) { return !r.x; });
    var med = C.median(valid.map(function (r) { return r.p; }));
    $('dealSummary').textContent = rows.length.toLocaleString('ko-KR') + '건' + (valid.length ? ' · 중앙값 ' + C.formatPrice(med) + '만원' : '');
    $('dealTable').innerHTML = rows.length ? dealTableHtml(rows, state.dealLimit) : '<div class="note">거래가 없습니다.</div>';
  }

  function renderComplexes() {
    if (!state.lawd) { $('cxTable').innerHTML = '<div class="note">지역을 고르고 조회를 누르세요.</div>'; return; }
    var q = $('cxSearch').value.trim().toLowerCase();
    var list = C.groupComplexes(state.rows).filter(function (c) { return !q || (c.a + ' ' + c.u).toLowerCase().indexOf(q) >= 0; });
    var sort = $('cxSort').value;
    list.sort(function (a, b) {
      if (sort === 'recent') { return a.last.d < b.last.d ? 1 : a.last.d > b.last.d ? -1 : b.count - a.count; }
      if (sort === 'ppp') { return (b.ppp || 0) - (a.ppp || 0); }
      if (sort === 'name') { return a.a.localeCompare(b.a, 'ko'); }
      return b.count - a.count;
    });
    if (!list.length) { $('cxTable').innerHTML = '<div class="note">단지가 없습니다.</div>'; return; }
    var body = list.slice(0, state.cxLimit).map(function (c) {
      return '<tr><td><span class="link" data-cx="' + esc(c.k) + '">' + esc(c.a) + '</span>' + (isFavComplex(state.lawd, c.k) ? ' ★' : '') +
        ' <span class="sub">' + esc(c.u) + (c.by ? ' · ' + c.by + '년' : '') + '</span></td>' +
        '<td class="num">' + c.count + '</td>' +
        '<td class="num">' + C.formatPrice(c.last.p) + ' <span class="sub">' + fmtDate(c.last.d) + ' · ' + fmtPy(c.last.ar) + '</span></td>' +
        '<td class="num hide-sm">' + C.formatPrice(c.ppp) + '</td></tr>';
    }).join('');
    var more = list.length > state.cxLimit ? '<button type="button" class="secondary more" data-more="cx">더 보기 (' + (list.length - state.cxLimit) + '곳 남음)</button>' : '';
    $('cxTable').innerHTML = '<div class="note">' + list.length + '개 단지(해제 거래 제외)</div><div class="table-wrap"><table><thead><tr><th>단지</th><th class="num">거래</th><th class="num">최근 거래</th><th class="num hide-sm">평당가 중앙값</th></tr></thead><tbody>' + body + '</tbody></table></div>' + more;
  }

  function openComplex(k) {
    state.complex = k;
    state.complexArea = null;
    showTab('complexes');
    renderComplexDetail();
    $('complexDetail').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function renderComplexDetail() {
    var box = $('complexDetail');
    var all = state.rows.filter(function (r) { return r.k === state.complex; });
    if (!all.length) { box.style.display = 'none'; return; }
    box.style.display = '';
    var valid = all.filter(function (r) { return !r.x; });
    var info = all[0];
    var areas = {};
    valid.forEach(function (r) { var t = C.areaType(r.ar); areas[t] = (areas[t] || 0) + 1; });
    var types = Object.keys(areas).map(Number).sort(function (a, b) { return a - b; });
    if (state.complexArea != null && types.indexOf(state.complexArea) < 0) { state.complexArea = null; }
    if (state.complexArea == null && types.length) {
      // 거래가 가장 많은 면적을 먼저
      state.complexArea = types.slice().sort(function (a, b) { return areas[b] - areas[a]; })[0];
    }
    var sel = all.filter(function (r) { return state.complexArea == null || C.areaType(r.ar) === state.complexArea; });
    var selValid = sel.filter(function (r) { return !r.x; });
    var sorted = C.sortDeals(selValid);
    var prices = selValid.map(function (r) { return r.p; });
    var fav = isFavComplex(state.lawd, state.complex);
    box.innerHTML =
      '<div class="pick-row" style="justify-content:space-between"><h2>' + esc(info.a) + ' <span class="sub">' + esc(info.u) + ' ' + esc(info.j) + (info.by ? ' · ' + info.by + '년 준공' : '') + '</span></h2>' +
      '<span><label class="check"><input type="checkbox" data-chart-toggle' + (chartOn() ? ' checked' : '') + '> 그래프</label> ' +
      '<button type="button" class="secondary small" id="cxFavBtn">' + (fav ? '★ 관심' : '☆ 관심') + '</button> ' +
      '<button type="button" class="secondary small" id="cxCloseBtn">닫기</button></span></div>' +
      '<div class="area-btns">' + types.map(function (t) {
        return '<button type="button" data-area="' + t + '" class="' + (t === state.complexArea ? 'on' : '') + '">' + areaLabel(t) + ' · ' + areas[t] + '건</button>';
      }).join('') + '</div>' +
      '<div class="stats">' +
      stat('최근 거래', sorted.length ? C.formatPrice(sorted[0].p) : '-', sorted.length ? fmtDate(sorted[0].d) + ' · ' + (sorted[0].f == null ? '' : sorted[0].f + '층') : '') +
      stat('기간 최고', prices.length ? C.formatPrice(Math.max.apply(null, prices)) : '-', '') +
      stat('기간 최저', prices.length ? C.formatPrice(Math.min.apply(null, prices)) : '-', '') +
      stat('거래 수', selValid.length + '건', state.months + '개월') +
      '</div>' +
      (chartOn() ? '<div class="chart-box"><canvas id="cxChart"></canvas></div>' : '') +
      '<div class="note">점: 거래 하나(해제 제외), 선: 월 중앙값. 동은 소유권 이전 등기가 끝난 거래에만 나옵니다(최근 거래는 비어 있을 수 있음). ' +
      '원본 확인: <a href="https://rt.molit.go.kr" target="_blank" rel="noopener">국토교통부 실거래가 공개시스템</a></div>' +
      dealTableHtml(C.sortDeals(sel), 9999, { noComplex: true });
    destroy('cx');
    if (chartOn()) { drawDealChart('cx', 'cxChart', selValid); }
  }
  function stat(label, v, sub) {
    return '<div class="stat"><div class="l">' + esc(label) + '</div><div class="v">' + esc(v) + '</div><div class="sub">' + esc(sub) + '</div></div>';
  }

  function css(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }
  function destroy(id) { if (charts[id]) { charts[id].destroy(); delete charts[id]; } }
  function dateMs(d) { return Date.parse(d + 'T00:00:00+09:00'); }
  function fmtTick(ms) { var k = new Date(ms + 9 * 3600 * 1000); return String(k.getUTCFullYear()).slice(2) + '.' + String(k.getUTCMonth() + 1).padStart(2, '0'); }

  // 거래 점 + 월 중앙값 선. 평형이 하나면 점(파랑)·선(빨강), 여럿이면 평형마다 같은 색으로 점+선(거래 많은 6개까지)
  var SERIES_COLORS = ['#2563eb', '#dc2626', '#16a34a', '#9333ea', '#ea580c', '#0891b2'];
  function drawDealChart(key, canvasId, rows) {
    destroy(key);
    if (!window.Chart || !rows.length || !$(canvasId)) { return; }
    var muted = css('--muted'); var line = css('--line');
    var areas = areaCounts(rows);
    var types = Object.keys(areas).map(Number).sort(function (a, b) { return areas[b] - areas[a]; }).slice(0, SERIES_COLORS.length)
      .sort(function (a, b) { return a - b; });
    var datasets = [];
    types.forEach(function (t, i) {
      var list = rows.filter(function (r) { return C.areaType(r.ar) === t; });
      var single = types.length === 1;
      var dot = single ? css('--accent') : SERIES_COLORS[i];
      var med = single ? css('--up') : SERIES_COLORS[i];
      datasets.push({ type: 'scatter', label: single ? '거래' : areaLabel(t), data: list.map(function (r) { return { x: dateMs(r.d), y: C.toEok(r.p), r: r }; }),
        backgroundColor: dot + '99', borderColor: dot, pointRadius: 4 });
      datasets.push({ type: 'line', label: single ? '월 중앙값' : areaLabel(t) + ' 중앙값', data: C.monthlySeries(list).map(function (m) { return { x: dateMs(m.ym + '-15'), y: C.toEok(m.medianPrice) }; }),
        borderColor: med, backgroundColor: med, pointRadius: single ? 2 : 0, borderWidth: single ? 2 : 1.5, cubicInterpolationMode: 'monotone' });
    });
    charts[key] = new Chart($(canvasId), {
      data: { datasets: datasets },
      options: {
        responsive: true, maintainAspectRatio: false, animation: false,
        scales: {
          x: { type: 'linear', ticks: { color: muted, callback: fmtTick, maxTicksLimit: 8 }, grid: { color: line } },
          y: { ticks: { color: muted, callback: function (v) { return v + '억'; } }, grid: { color: line } },
        },
        plugins: {
          legend: { labels: { color: muted, filter: function (it) { return types.length === 1 || !/중앙값$/.test(it.text); } } },
          tooltip: { callbacks: { label: function (ctx) {
            var r = ctx.raw.r;
            if (r) { return (r.a ? r.a + ' ' : '') + fmtDate(r.d) + ' ' + C.formatPrice(r.p) + ' · ' + areaLabel(C.areaType(r.ar)) + (r.f == null ? '' : ' · ' + r.f + '층'); }
            return '중앙값 ' + ctx.raw.y + '억';
          }, title: function (items) { return fmtTick(items[0].raw.x); } } },
        },
      },
    });
  }

  function renderRegion() {
    destroy('region');
    if (!state.lawd) { $('regionTable').innerHTML = ''; return; }
    var series = C.monthlySeries(state.rows);
    var recent = C.ymList(2); // 신고 기한(30일)이 안 지난 달 - 건수가 더 늘어난다
    $('regionTable').innerHTML = '<div class="table-wrap"><table><thead><tr><th>월</th><th class="num">거래</th><th class="num">중앙값</th><th class="num">평당가 중앙값</th></tr></thead><tbody>' +
      series.slice().reverse().map(function (m) {
        return '<tr><td>' + m.ym.replace('-', '.') + (recent.indexOf(m.ym.replace('-', '')) >= 0 ? ' <span class="sub">신고 중</span>' : '') + '</td><td class="num">' + m.count + '</td><td class="num">' + C.formatPrice(m.medianPrice) + '</td><td class="num">' + C.formatPrice(m.medianPpp) + '</td></tr>';
      }).join('') + '</tbody></table></div>';
    if (!window.Chart || !series.length) { return; }
    var accent = css('--accent'); var muted = css('--muted'); var line = css('--line'); var up = css('--up');
    charts.region = new Chart($('regionChart'), {
      data: {
        labels: series.map(function (m) { return m.ym.slice(2).replace('-', '.'); }),
        datasets: [
          { type: 'bar', label: '거래 건수', data: series.map(function (m) { return m.count; }), backgroundColor: accent + '66', yAxisID: 'y1' },
          { type: 'line', label: '평당가 중앙값(만원)', data: series.map(function (m) { return Math.round(m.medianPpp); }), borderColor: up, backgroundColor: up, pointRadius: 2, yAxisID: 'y', cubicInterpolationMode: 'monotone' },
        ],
      },
      options: {
        responsive: true, maintainAspectRatio: false, animation: false,
        scales: {
          x: { ticks: { color: muted }, grid: { color: line } },
          y: { position: 'left', ticks: { color: muted, callback: function (v) { return v.toLocaleString('ko-KR'); } }, grid: { color: line } },
          y1: { position: 'right', ticks: { color: muted }, grid: { display: false } },
        },
        plugins: { legend: { labels: { color: muted } } },
      },
    });
  }

  function showTab(tab) {
    state.tab = tab;
    Array.prototype.forEach.call(document.querySelectorAll('.tab-btn'), function (b) { b.classList.toggle('active', b.getAttribute('data-tab') === tab); });
    Array.prototype.forEach.call(document.querySelectorAll('.tab-panel'), function (p) { p.classList.toggle('active', p.id === 'tab-' + tab); });
    if (tab === 'region') { renderRegion(); }
  }

  // ---------- 이벤트 ----------
  function bind() {
    $('loginForm').addEventListener('submit', submitLogin);
    $('logoutBtn').addEventListener('click', logout);
    $('sidoSel').addEventListener('change', function () { fillSgg(this.value); });
    $('loadBtn').addEventListener('click', function () {
      var code = $('sggSel').value;
      loadRegion(code, regionLabel(code), Number($('monthsSel').value));
    });
    $('monthsSel').addEventListener('change', function () { if (state.lawd) { loadRegion(state.lawd, state.name, Number(this.value)); } });
    $('codeBtn').addEventListener('click', function () {
      var code = $('codeInput').value.trim();
      if (!/^\d{5}$/.test(code)) { setStatus('시군구 코드는 숫자 5자리입니다.', true); return; }
      loadRegion(code, $('codeName').value.trim() || regionLabel(code), Number($('monthsSel').value));
    });
    $('favRegionBtn').addEventListener('click', function () {
      if (!state.lawd) { return; }
      toggleFav({ type: 'region', lawd: state.lawd, name: state.name });
    });
    $('favs').addEventListener('click', function (ev) {
      var b = ev.target.closest('[data-fav]'); if (b) { openFav(Number(b.getAttribute('data-fav'))); }
    });
    $('tabNav').addEventListener('click', function (ev) {
      var b = ev.target.closest('[data-tab]'); if (b) { showTab(b.getAttribute('data-tab')); }
    });
    ['dealSearch', 'dealArea', 'dealCancelled'].forEach(function (id) {
      $(id).addEventListener(id === 'dealSearch' ? 'input' : 'change', function () {
        state.dealLimit = PAGE;
        if (id === 'dealSearch') { state.dealAreaType = null; }
        renderDeals();
      });
    });
    document.addEventListener('change', function (ev) {
      if (!ev.target.matches('[data-chart-toggle]')) { return; }
      save(CHART_KEY, ev.target.checked);
      syncChartToggles();
      renderDeals();
      if (state.complex) { renderComplexDetail(); }
    });
    ['cxSearch', 'cxSort'].forEach(function (id) {
      $(id).addEventListener(id === 'cxSearch' ? 'input' : 'change', function () { state.cxLimit = PAGE; renderComplexes(); });
    });
    document.addEventListener('click', function (ev) {
      var cx = ev.target.closest('[data-cx]'); if (cx) { openComplex(cx.getAttribute('data-cx')); return; }
      var more = ev.target.closest('[data-more]');
      if (more) {
        if (more.getAttribute('data-more') === 'cx') { state.cxLimit += PAGE; renderComplexes(); } else { state.dealLimit += PAGE; renderDeals(); }
        return;
      }
      var dArea = ev.target.closest('[data-deal-area]');
      if (dArea) { var v = dArea.getAttribute('data-deal-area'); state.dealAreaType = v === '' ? null : Number(v); state.dealLimit = PAGE; renderDeals(); return; }
      var area = ev.target.closest('[data-area]'); if (area) { state.complexArea = Number(area.getAttribute('data-area')); renderComplexDetail(); return; }
      if (ev.target.id === 'cxCloseBtn') { state.complex = null; $('complexDetail').style.display = 'none'; destroy('cx'); return; }
      if (ev.target.id === 'cxFavBtn') {
        var info = state.rows.find(function (r) { return r.k === state.complex; });
        if (info) { toggleFav({ type: 'complex', lawd: state.lawd, k: state.complex, name: info.a }); renderComplexDetail(); renderComplexes(); }
      }
    });
  }

  function start() {
    apiGet('/api/me').then(function (b) {
      showApp();
      $('logoutBtn').style.display = '';
      if (!b.keyConfigured) { setStatus('⚠ 공공데이터포털 서비스키(MOLIT_SERVICE_KEY)가 아직 설정되지 않았습니다. README "처음 한 번 설정" 참고.', true); }
      var last = load(LAST_KEY, null);
      if (last && last.lawd) {
        $('monthsSel').value = String(last.months || 12);
        selectRegionUi(last.lawd);
        if (b.keyConfigured) { loadRegion(last.lawd, last.name || regionLabel(last.lawd), last.months || 12); }
      } else {
        selectRegionUi('11680');
        renderAll();
      }
      renderFavs();
    }).catch(function (e) {
      if (e.code === 'login_required') { showLogin(); return; }
      showApp();
      setStatus(esc(e.message), true);
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    fillSido();
    fillSgg($('sidoSel').value);
    syncChartToggles();
    bind();
    start();
  });
})();

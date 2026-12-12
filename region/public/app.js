// 아파트 실거래가 화면. 데이터: /api/trades?lawd=&ym= (한 달씩 병렬). 계산은 calc.js(AptCalc).
(function () {
  'use strict';
  var C = window.AptCalc;
  var FAV_KEY = 'aptFavs';
  var LAST_KEY = 'aptLast';
  var CHART_KEY = 'aptChartOn'; // 그래프 켜기/끄기(최근 거래·단지·그룹 화면 공용)
  var GROUP_KEY = 'aptGroups';  // 관심 그룹: 단지+평형 묶음(calc.js addGroupItem 참고)
  var THEME_KEY = 'aptTheme';   // auto | light | dark (index.html 머리 스크립트도 같은 키를 읽음)
  var PAGE = 200;
  var MEM_TTL = 10 * 60 * 1000; // 받은 달 자료를 이 탭에서 다시 쓰는 시간(서버 KV 캐시와 별개)

  var state = {
    lawd: null, name: '', months: 12,
    rows: [], loadedYms: [], failedYms: [],
    tab: 'deals', dealLimit: PAGE, cxLimit: PAGE, dealArea: '',
    complex: null, complexArea: null,
    loadSeq: 0,
    groupId: null, groupSeq: 0, groupLoaded: null, groupLoading: null, groupErrors: [],
  };
  var charts = {};
  var monthMem = {}; // 'lawd:ym' -> { rows, at, truncated }
  var inflight = {}; // 'lawd:ym' -> 받는 중인 Promise(같은 달을 동시에 두 번 요청하지 않게)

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
  function groups() { return load(GROUP_KEY, []); }
  function inAnyGroup(lawd, k) { return groups().some(function (g) { return g.items.some(function (it) { return it.lawd === lawd && it.k === k; }); }); }
  // 예전 '관심 단지'(평형 없음)는 '관심 단지' 그룹의 모든 평형 항목으로 옮긴다
  function migrateComplexFavs() {
    var list = favs(); var g = groups(); var keep = []; var moved = false;
    list.forEach(function (f) {
      if (f.type !== 'complex') { keep.push(f); return; }
      var old = g.find(function (x) { return x.name === '관심 단지'; });
      var r = C.addGroupItem(g, old ? old.id : null, '관심 단지', { lawd: f.lawd, k: f.k, a: f.name, t: null }, 'g' + Date.now());
      if (r.error && !/이미/.test(r.error)) { keep.push(f); return; }
      g = r.groups; moved = true;
    });
    if (moved) { save(GROUP_KEY, g); save(FAV_KEY, keep); }
  }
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
    var gs = groups();
    if (!list.length && !gs.length) { $('favs').innerHTML = '<span class="note">☆로 관심 지역을 저장하고, 단지는 "☆ 그룹에 담기"로 단지+평형을 관심 그룹에 묶을 수 있습니다(이 브라우저에만).</span>'; return; }
    $('favs').innerHTML = list.map(function (f, i) {
      var label = f.type === 'region' ? f.name : f.name + ' · ' + regionLabel(f.lawd);
      return '<button type="button" class="chip' + (f.type === 'complex' ? ' cx' : '') + '" data-fav="' + i + '">' + esc(label) + '</button>';
    }).join('') + gs.map(function (g) {
      return '<button type="button" class="chip grp" data-group="' + esc(g.id) + '">' + esc(g.name) + ' (' + g.items.length + ')</button>';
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
  function memGet(lawd, ym) { var m = monthMem[lawd + ':' + ym]; return m && Date.now() - m.at < MEM_TTL ? m.rows : null; }
  // 한 시군구의 여러 달을 4개씩 병렬로. onMonth(ym, rows|null, err)는 달마다, 결과는 { errors, cached }
  function fetchMonths(lawd, yms, onMonth) {
    var queue = yms.slice(); var errors = []; var cached = 0; var truncated = [];
    function worker() {
      var ym = queue.shift();
      if (!ym) { return Promise.resolve(); }
      var key = lawd + ':' + ym;
      var hit = memGet(lawd, ym);
      var p = hit ? Promise.resolve({ rows: hit, cached: true, truncated: monthMem[key].truncated }) : inflight[key] || (inflight[key] = apiGet('/api/trades?lawd=' + lawd + '&ym=' + ym).then(function (b) {
        monthMem[key] = { rows: b.rows, at: Date.now(), truncated: b.truncated || 0 };
        return b;
      }).finally(function () { delete inflight[key]; }));
      return p.then(function (b) {
        if (b.cached) { cached++; }
        if (b.truncated) { truncated.push({ ym: ym, n: b.truncated }); }
        onMonth(ym, b.rows, null);
      }).catch(function (e) {
        errors.push({ ym: ym, code: e.code, msg: e.message });
        onMonth(ym, null, e);
      }).then(worker);
    }
    var workers = [];
    for (var i = 0; i < 4; i++) { workers.push(worker()); }
    return Promise.all(workers).then(function () { return { errors: errors, cached: cached, truncated: truncated }; });
  }

  function loadRegion(lawd, name, months) {
    var seq = ++state.loadSeq;
    state.lawd = lawd; state.name = name; state.months = months;
    state.rows = []; state.loadedYms = []; state.failedYms = [];
    state.complex = null; state.dealLimit = PAGE; state.cxLimit = PAGE;
    save(LAST_KEY, { lawd: lawd, name: name, months: months });
    renderFavs();
    var yms = C.ymList(months);
    var done = 0;
    var t0 = Date.now();
    $('loadBtn').disabled = true;
    setStatus(esc(name) + ' 불러오는 중... 0/' + yms.length + '개월');
    return fetchMonths(lawd, yms, function (ym, rows) {
      if (seq !== state.loadSeq) { return; }
      if (rows) { rows.forEach(function (r) { state.rows.push(r); }); state.loadedYms.push(ym); } else { state.failedYms.push(ym); }
      done++;
      setStatus(esc(name) + ' 불러오는 중... ' + done + '/' + yms.length + '개월');
      if (done % 6 === 0) { renderAll(); }
    }).then(function (res) {
      if (seq !== state.loadSeq) { return; }
      var errors = res.errors; var cachedCount = res.cached;
      $('loadBtn').disabled = false;
      if (errors.some(function (e) { return e.code === 'login_required'; })) { showLogin('로그인이 풀렸습니다. 다시 로그인하세요.'); return; }
      var sec = ((Date.now() - t0) / 1000).toFixed(1);
      var msg = '<b>' + esc(name) + '</b> 최근 ' + months + '개월 거래 ' + state.rows.filter(function (r) { return !r.x; }).length.toLocaleString('ko-KR') + '건' +
        ' · 응답 ' + sec + '초(캐시 ' + cachedCount + '/' + yms.length + ')';
      if (res.truncated.length) {
        msg += '<br>⚠ 거래가 1만 건을 넘는 달은 일부만 받았습니다: ' + res.truncated.map(function (t) { return t.ym.slice(0, 4) + '.' + t.ym.slice(4) + '(' + t.n.toLocaleString('ko-KR') + '건 빠짐)'; }).join(', ');
      }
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

  // 평형 선택 값: '' 전체 | 'r:60-85' 면적 구간 | 't:84' 평형 하나(전용㎡ 버림)
  var AREA_RANGES = [['0-60', '60㎡ 이하'], ['60-85', '60~85㎡'], ['85-135', '85~135㎡'], ['135-9999', '135㎡ 초과']];
  function dealFilter() {
    var v = state.dealArea || '';
    var f = { q: $('dealSearch').value, nameOnly: true, includeCancelled: $('dealCancelled').checked };
    if (v.indexOf('r:') === 0) { var a = v.slice(2).split('-'); f.areaMin = Number(a[0]); f.areaMax = Number(a[1]); }
    if (v.indexOf('t:') === 0) { f.areaType = Number(v.slice(2)); }
    return f;
  }
  // 평형 목록은 단지명 검색 결과 기준 거래 수. 고른 평형은 검색을 바꿔도 유지(0건이면 0건으로 표시)
  function fillDealArea() {
    var areas = areaCounts(C.filterDeals(state.rows, { q: $('dealSearch').value, nameOnly: true }));
    var cur = state.dealArea || '';
    var types = Object.keys(areas).map(Number);
    if (cur.indexOf('t:') === 0 && types.indexOf(Number(cur.slice(2))) < 0) { types.push(Number(cur.slice(2))); }
    types.sort(function (a, b) { return a - b; });
    $('dealArea').innerHTML = '<option value="">전체 평형</option>' +
      '<optgroup label="면적 구간">' + AREA_RANGES.map(function (r) { return '<option value="r:' + r[0] + '">' + r[1] + '</option>'; }).join('') + '</optgroup>' +
      '<optgroup label="평형 하나 (거래 수)">' + types.map(function (t) { return '<option value="t:' + t + '">' + areaLabel(t) + ' · ' + (areas[t] || 0) + '건</option>'; }).join('') + '</optgroup>';
    $('dealArea').value = cur;
  }

  function dealRowsHtml(rows, opts) {
    opts = opts || {};
    var highs = C.markHighs(opts.highsFrom || state.rows);
    return rows.map(function (r) {
      var tags = '';
      if (r.x) { tags += '<span class="tag x">해제' + (r.x === '해제' ? '' : ' ' + esc(r.x)) + '</span>'; }
      if (r.g) { tags += '<span class="tag">직거래</span>'; }
      if (highs.has(r)) { tags += '<span class="tag new">기간 최고</span>'; }
      return '<tr class="' + (r.x ? 'cancelled' : '') + '">' +
        '<td>' + fmtDate(r.d) + '</td>' +
        (opts.noComplex ? '' : '<td class="cx-cell">' + (opts.colorOf ? '<span class="swatch" style="background:' + opts.colorOf.get(r) + '"></span>' : '') +
          (opts.noLink ? esc(r.a) : '<span class="link" data-cx="' + esc(r.k) + '">' + esc(r.a) + '</span>') + ' <span class="sub hide-sm">' + esc(r.u) + '</span></td>') +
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
    destroy('deal');
    if (!state.lawd) {
      $('dealTable').innerHTML = '<div class="note">지역을 고르고 조회를 누르세요.</div>';
      $('dealChartWrap').style.display = 'none'; $('dealChartNote').style.display = 'none'; $('dealAddGroup').style.display = 'none';
      return;
    }
    fillDealArea();
    var f = dealFilter();
    var rows = C.sortDeals(C.filterDeals(state.rows, f));
    var valid = rows.filter(function (r) { return !r.x; });
    var searching = f.q.trim() !== '';
    var keys = []; valid.forEach(function (r) { if (keys.indexOf(r.k) < 0) { keys.push(r.k); } });
    // 단지가 한 곳으로 좁혀지면 그룹에 담기
    state.dealOne = keys.length === 1 ? valid[0] : null;
    $('dealAddGroup').style.display = state.dealOne ? '' : 'none';
    // 그래프(표 위): 단지명을 검색했거나 평형 하나를 골랐을 때
    var want = (searching || f.areaType != null) && valid.length > 0;
    var note = '';
    if (!searching && f.areaType == null) { note = '단지명을 검색하거나 평형 하나를 고르면 그래프가 나옵니다.'; }
    else if (want && f.areaType != null && keys.length > 1 && keys.length <= C.GROUP_MAX) { note = '단지마다 색이 다릅니다(점: 거래, 선: 월 중앙값).'; }
    else if (want && f.areaType == null && keys.length > 1) { note = '여러 단지를 평형별 색으로 합쳐 보여 줍니다. 단지별로 비교하려면 평형 하나를 고르세요.'; }
    $('dealChartNote').textContent = note;
    $('dealChartNote').style.display = note ? '' : 'none';
    $('dealChartWrap').style.display = want && chartOn() ? '' : 'none';
    if (want && chartOn()) {
      var series = f.areaType != null && keys.length > 1 && keys.length <= C.GROUP_MAX ? seriesByComplex(valid) : seriesByArea(valid);
      drawSeries('deal', 'dealChart', series);
    }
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
      return '<tr><td><span class="link" data-cx="' + esc(c.k) + '">' + esc(c.a) + '</span>' + (inAnyGroup(state.lawd, c.k) ? ' ★' : '') +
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
    var fav = inAnyGroup(state.lawd, state.complex);
    box.innerHTML =
      '<div class="pick-row" style="justify-content:space-between"><h2>' + esc(info.a) + ' <span class="sub">' + esc(info.u) + ' ' + esc(info.j) + (info.by ? ' · ' + info.by + '년 준공' : '') + '</span></h2>' +
      '<span><label class="check"><input type="checkbox" data-chart-toggle' + (chartOn() ? ' checked' : '') + '> 그래프</label> ' +
      '<button type="button" class="secondary small" id="cxFavBtn">' + (fav ? '★' : '☆') + ' 그룹에 담기</button> ' +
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
    if (chartOn()) { drawSeries('cx', 'cxChart', [{ label: '거래', rows: selValid }]); }
  }
  function stat(label, v, sub) {
    return '<div class="stat"><div class="l">' + esc(label) + '</div><div class="v">' + esc(v) + '</div><div class="sub">' + esc(sub) + '</div></div>';
  }

  function css(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }
  function destroy(id) { if (charts[id]) { charts[id].destroy(); delete charts[id]; } }
  function dateMs(d) { return Date.parse(d + 'T00:00:00+09:00'); }
  function fmtTick(ms) { var k = new Date(ms + 9 * 3600 * 1000); return String(k.getUTCFullYear()).slice(2) + '.' + String(k.getUTCMonth() + 1).padStart(2, '0'); }

  // 그래프: 시리즈마다 거래 점 + 월 중앙값 선. 시리즈가 하나면 점(파랑)·선(빨강), 여럿이면 시리즈마다 같은 색
  var SERIES_COLORS = ['#2563eb', '#dc2626', '#16a34a', '#9333ea', '#ea580c', '#0891b2', '#ca8a04', '#db2777'];
  // 평형별(거래 많은 6개, 작은 평형부터)
  function seriesByArea(rows) {
    var areas = areaCounts(rows);
    return Object.keys(areas).map(Number).sort(function (a, b) { return areas[b] - areas[a]; }).slice(0, 6)
      .sort(function (a, b) { return a - b; })
      .map(function (t) { return { label: areaLabel(t), rows: rows.filter(function (r) { return C.areaType(r.ar) === t; }) }; });
  }
  // 단지별(거래 많은 순)
  function seriesByComplex(rows) {
    var by = {};
    rows.forEach(function (r) { (by[r.k] = by[r.k] || []).push(r); });
    return Object.keys(by).sort(function (a, b) { return by[b].length - by[a].length; }).slice(0, SERIES_COLORS.length)
      .map(function (k) { return { label: by[k][0].a, rows: by[k] }; });
  }
  // 대출 기준선(억). 거래가 근처(18~32억)에 있으면 축에 넣고 점선으로 강조
  var LOAN_LINE = 25;
  var loanLinePlugin = {
    id: 'loanLine',
    afterDatasetsDraw: function (chart) {
      var y = chart.scales.y; var area = chart.chartArea;
      if (!y || LOAN_LINE < y.min || LOAN_LINE > y.max) { return; }
      var py = y.getPixelForValue(LOAN_LINE); var ctx = chart.ctx; var color = css('--warn');
      ctx.save();
      ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.setLineDash([6, 4]);
      ctx.beginPath(); ctx.moveTo(area.left, py); ctx.lineTo(area.right, py); ctx.stroke();
      ctx.setLineDash([]);
      ctx.font = 'bold 12px sans-serif'; ctx.fillStyle = color; ctx.textAlign = 'right'; ctx.textBaseline = 'bottom';
      ctx.fillText(LOAN_LINE + '억 대출 기준', area.right - 4, py - 3);
      ctx.restore();
    },
  };
  function drawSeries(key, canvasId, series) {
    destroy(key);
    series = series.filter(function (s) { return s.rows.length; });
    if (!window.Chart || !series.length || !$(canvasId)) { return; }
    var muted = css('--muted'); var line = css('--line');
    var single = series.length === 1 && !series[0].color;
    var datasets = [];
    series.forEach(function (s, i) {
      var dot = s.color || (single ? css('--accent') : SERIES_COLORS[i % SERIES_COLORS.length]);
      var med = s.color || (single ? css('--up') : dot);
      datasets.push({ type: 'scatter', label: single ? '거래' : s.label, data: s.rows.map(function (r) { return { x: dateMs(r.d), y: C.toEok(r.p), r: r }; }),
        backgroundColor: dot + '99', borderColor: dot, pointRadius: 4 });
      datasets.push({ type: 'line', label: single ? '월 중앙값' : s.label + ' 중앙값', data: C.monthlySeries(s.rows).map(function (m) { return { x: dateMs(m.ym + '-15'), y: C.toEok(m.medianPrice) }; }),
        borderColor: med, backgroundColor: med, pointRadius: single ? 2 : 0, borderWidth: single ? 2 : 1.5, cubicInterpolationMode: 'monotone' });
    });
    var ys = []; series.forEach(function (s) { s.rows.forEach(function (r) { ys.push(C.toEok(r.p)); }); });
    var minY = Math.min.apply(null, ys); var maxY = Math.max.apply(null, ys);
    var showLoan = maxY >= LOAN_LINE - 7 && minY <= LOAN_LINE + 7;
    charts[key] = new Chart($(canvasId), {
      data: { datasets: datasets },
      plugins: showLoan ? [loanLinePlugin] : [],
      options: {
        responsive: true, maintainAspectRatio: false, animation: false,
        scales: {
          x: { type: 'linear', ticks: { color: muted, callback: fmtTick, maxTicksLimit: 8 }, grid: { color: line } },
          y: { suggestedMin: showLoan ? Math.min(minY, LOAN_LINE - 0.5) : undefined, suggestedMax: showLoan ? Math.max(maxY, LOAN_LINE + 0.5) : undefined,
            ticks: { color: muted, callback: function (v) { return v + '억'; } }, grid: { color: line } },
        },
        plugins: {
          legend: { labels: { color: muted, filter: function (it) { return single || !/중앙값$/.test(it.text); } } },
          tooltip: { callbacks: { label: function (ctx) {
            var r = ctx.raw.r;
            if (r) { return (r.a ? r.a + ' ' : '') + fmtDate(r.d) + ' ' + C.formatPrice(r.p) + ' · ' + areaLabel(C.areaType(r.ar)) + (r.f == null ? '' : ' · ' + r.f + '층'); }
            return ctx.dataset.label + ' ' + ctx.raw.y + '억';
          }, title: function (items) { return fmtTick(items[0].raw.x); } } },
        },
      },
    });
  }

  // ---------- 관심 그룹 ----------
  function itemLabel(it) { return it.a + ' ' + (it.t == null ? '전체 평형' : areaLabel(it.t)); }
  function saveGroups(list) { save(GROUP_KEY, list); renderFavs(); renderComplexes(); }
  function currentGroup() {
    var list = groups();
    var g = list.find(function (x) { return x.id === state.groupId; }) || list[0] || null;
    state.groupId = g ? g.id : null;
    return g;
  }
  function renderGroups() {
    destroy('grp');
    var list = groups();
    var g = currentGroup();
    $('groupChips').innerHTML = list.map(function (x) {
      return '<button type="button" class="chip grp' + (g && x.id === g.id ? ' on' : '') + '" data-group="' + esc(x.id) + '">' + esc(x.name) + ' (' + x.items.length + ')</button>';
    }).join('');
    var body = $('groupBody');
    if (!g) {
      body.innerHTML = '<div class="note">아직 그룹이 없습니다. 최근 거래에서 단지명을 검색해 한 단지로 좁히거나 단지 화면을 열고 "☆ 그룹에 담기"를 누르세요. 단지+평형을 여러 개 묶어 한 그래프에서 색으로 비교합니다(그룹마다 ' + C.GROUP_MAX + '개까지).</div>';
      return;
    }
    var months = Number($('monthsSel').value);
    var yms = C.ymList(months);
    var lawds = []; g.items.forEach(function (it) { if (lawds.indexOf(it.lawd) < 0) { lawds.push(it.lawd); } });
    var missing = lawds.some(function (l) { return yms.some(function (ym) { return !memGet(l, ym); }); });
    var loadKey = g.id + '|' + months + '|' + lawds.join(',');
    var last = state.groupLoaded;
    if (state.groupLoading === loadKey) { body.innerHTML = '<div class="note">' + esc(g.name) + ' 불러오는 중...</div>'; return; } // 끝나면 다시 그림
    var failedRecently = last && last.key === loadKey && last.failed && Date.now() - last.at < MEM_TTL;
    if (missing && !failedRecently) {
      state.groupLoading = loadKey; state.groupErrors = [];
      var seq = ++state.groupSeq;
      var total = lawds.length * yms.length; var done = 0;
      body.innerHTML = '<div class="note">' + esc(g.name) + ' 불러오는 중... 0/' + total + '</div>';
      lawds.reduce(function (p, l) {
        return p.then(function () {
          return fetchMonths(l, yms, function () {
            done++;
            if (seq === state.groupSeq && state.tab === 'groups') { body.innerHTML = '<div class="note">' + esc(g.name) + ' 불러오는 중... ' + done + '/' + total + '</div>'; }
          }).then(function (res) { res.errors.forEach(function (e) { e.lawd = l; state.groupErrors.push(e); }); });
        });
      }, Promise.resolve()).then(function () {
        if (state.groupLoading === loadKey) { state.groupLoading = null; }
        if (seq !== state.groupSeq) { return; }
        state.groupLoaded = { key: loadKey, at: Date.now(), failed: state.groupErrors.length > 0 };
        if (state.groupErrors.some(function (e) { return e.code === 'login_required'; })) { showLogin('로그인이 풀렸습니다. 다시 로그인하세요.'); return; }
        if (state.tab === 'groups') { renderGroups(); }
      });
      return;
    }
    // 항목마다 기간 안 거래(해제 포함, 같은 거래는 앞 항목 하나에만)
    var seen = new Set(); var all = []; var colorOf = new Map();
    var perItem = g.items.map(function (it, i) {
      var color = SERIES_COLORS[i % SERIES_COLORS.length];
      var rows = [];
      yms.forEach(function (ym) { (memGet(it.lawd, ym) || []).forEach(function (r) { if (C.matchItem(r, it)) { rows.push(r); } }); });
      rows.forEach(function (r) { if (!seen.has(r)) { seen.add(r); all.push(r); colorOf.set(r, color); } });
      return { it: it, color: color, rows: rows, valid: rows.filter(function (r) { return !r.x; }) };
    });
    var html = '<div class="pick-row" style="justify-content:space-between"><h2>' + esc(g.name) + '</h2><span>' +
      '<label class="check"><input type="checkbox" data-chart-toggle' + (chartOn() ? ' checked' : '') + '> 그래프</label> ' +
      '<button type="button" class="secondary small" data-gact="rename">이름 바꾸기</button> ' +
      '<button type="button" class="secondary small" data-gact="delete">그룹 삭제</button></span></div>' +
      '<div class="note">최근 ' + months + '개월(위의 기간 선택을 따름). 항목은 최근 거래 검색이나 단지 화면의 "☆ 그룹에 담기"로 추가합니다.</div>';
    if (state.groupErrors.length) {
      html += '<div class="note err">⚠ ' + state.groupErrors.length + '개월을 못 받았습니다: ' + esc(state.groupErrors[0].msg) + ' <span class="link" data-gact="reload">다시 불러오기</span></div>';
    }
    html += '<ul class="grp-items">' + perItem.map(function (p, i) {
      var last = C.sortDeals(p.valid)[0];
      return '<li><span class="swatch" style="background:' + p.color + '"></span><span class="grow"><b>' + esc(itemLabel(p.it)) + '</b> <span class="sub">' + esc(regionLabel(p.it.lawd)) + '</span></span>' +
        '<span class="sub">' + (last ? '최근 ' + C.formatPrice(last.p) + ' (' + fmtDate(last.d) + ') · ' : '') + p.valid.length + '건</span>' +
        '<button type="button" class="x-btn" data-gdel="' + i + '" title="그룹에서 빼기" aria-label="그룹에서 빼기">×</button></li>';
    }).join('') + '</ul>';
    if (!g.items.length) { html += '<div class="note">빈 그룹입니다.</div>'; }
    if (chartOn() && all.length) { html += '<div class="chart-box"><canvas id="grpChart"></canvas></div>'; }
    var sorted = C.sortDeals(all);
    html += sorted.length ? dealTableHtml(sorted, 9999, { noLink: true, colorOf: colorOf, highsFrom: all }) : (g.items.length ? '<div class="note">기간 안 거래가 없습니다.</div>' : '');
    body.innerHTML = html;
    if (chartOn()) {
      drawSeries('grp', 'grpChart', perItem.map(function (p) { return { label: itemLabel(p.it), color: p.color, rows: p.valid }; }));
    }
  }
  function openGroup(id) { state.groupId = id; showTab('groups'); }
  function groupAction(act) {
    var g = currentGroup(); if (!g) { return; }
    var list = groups();
    if (act === 'rename') {
      var name = (prompt('그룹 이름', g.name) || '').trim();
      if (!name) { return; }
      saveGroups(list.map(function (x) { return x.id === g.id ? { id: x.id, name: name.slice(0, 30), items: x.items } : x; }));
    } else if (act === 'delete') {
      if (!confirm('"' + g.name + '" 그룹을 지울까요?')) { return; }
      saveGroups(list.filter(function (x) { return x.id !== g.id; }));
      state.groupId = null;
    } else if (act === 'reload') {
      state.groupLoaded = null; state.groupLoading = null; state.groupSeq++;
    }
    renderGroups();
  }

  // 그룹에 담기 창. base: { lawd, k, a }, t: 기본 평형(없으면 거래 많은 평형)
  var dlgBase = null;
  function openGroupDialog(base, t) {
    dlgBase = base;
    var areas = areaCounts(state.rows.filter(function (r) { return r.k === base.k; }));
    var types = Object.keys(areas).map(Number).sort(function (a, b) { return a - b; });
    if (t == null && types.length) { t = types.slice().sort(function (a, b) { return areas[b] - areas[a]; })[0]; }
    $('groupDlgItem').innerHTML = '<b>' + esc(base.a) + '</b> <span class="sub">' + esc(regionLabel(base.lawd)) + '</span>';
    $('groupDlgArea').innerHTML = types.map(function (x) { return '<option value="' + x + '">' + areaLabel(x) + ' · ' + areas[x] + '건</option>'; }).join('') +
      '<option value="">전체 평형</option>';
    $('groupDlgArea').value = t == null ? '' : String(t);
    var list = groups();
    $('groupDlgSel').innerHTML = list.map(function (g) { return '<option value="' + esc(g.id) + '">' + esc(g.name) + ' (' + g.items.length + '/' + C.GROUP_MAX + ')</option>'; }).join('') +
      '<option value="">+ 새 그룹 만들기</option>';
    $('groupDlgSel').value = list.some(function (g) { return g.id === state.groupId; }) ? state.groupId : (list[0] ? list[0].id : '');
    $('groupDlgName').value = '';
    $('groupDlgName').style.display = $('groupDlgSel').value ? 'none' : '';
    $('groupDlgMsg').textContent = '';
    $('groupDlg').showModal();
  }
  function confirmGroupDialog() {
    if (!dlgBase) { return; }
    var v = $('groupDlgArea').value;
    var item = { lawd: dlgBase.lawd, k: dlgBase.k, a: dlgBase.a, t: v === '' ? null : Number(v) };
    var gid = $('groupDlgSel').value || null;
    var r = C.addGroupItem(groups(), gid, $('groupDlgName').value, item, 'g' + Date.now());
    if (r.error) { $('groupDlgMsg').textContent = r.error; return; }
    saveGroups(r.groups);
    state.groupId = r.id; state.groupLoaded = null;
    $('groupDlg').close();
    var g = r.groups.find(function (x) { return x.id === r.id; });
    setStatus('"' + esc(g.name) + '"에 ' + esc(itemLabel(item)) + '을(를) 담았습니다. <span class="link" data-group="' + esc(g.id) + '">관심 그룹에서 보기</span>');
    if (state.complex) { renderComplexDetail(); }
  }

  // ---------- 테마 ----------
  var THEME_LABEL = { auto: '🌓 자동', light: '☀️ 라이트', dark: '🌙 다크' };
  function applyTheme(t) {
    if (t === 'light' || t === 'dark') { document.documentElement.setAttribute('data-theme', t); } else { document.documentElement.removeAttribute('data-theme'); t = 'auto'; }
    $('themeBtn').textContent = THEME_LABEL[t];
  }
  function redrawCharts() {
    renderAll();
    if (state.tab === 'groups') { renderGroups(); }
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
    if (tab === 'groups') { renderGroups(); }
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
    $('monthsSel').addEventListener('change', function () {
      if (state.lawd) { loadRegion(state.lawd, state.name, Number(this.value)); }
      if (state.tab === 'groups') { renderGroups(); }
    });
    $('themeBtn').addEventListener('click', function () {
      var order = ['auto', 'light', 'dark'];
      var next = order[(order.indexOf(load(THEME_KEY, 'auto')) + 1) % order.length];
      save(THEME_KEY, next);
      applyTheme(next);
      redrawCharts();
    });
    if (window.matchMedia) {
      var mq = window.matchMedia('(prefers-color-scheme: dark)');
      var onScheme = function () { if (load(THEME_KEY, 'auto') === 'auto') { redrawCharts(); } };
      if (mq.addEventListener) { mq.addEventListener('change', onScheme); } else if (mq.addListener) { mq.addListener(onScheme); }
    }
    $('groupDlgSel').addEventListener('change', function () { $('groupDlgName').style.display = this.value ? 'none' : ''; if (!this.value) { $('groupDlgName').focus(); } });
    $('groupDlgOk').addEventListener('click', confirmGroupDialog);
    $('groupDlgName').addEventListener('keydown', function (ev) { if (ev.key === 'Enter') { ev.preventDefault(); confirmGroupDialog(); } });
    $('dealAddGroup').addEventListener('click', function () {
      var r = state.dealOne; if (!r) { return; }
      var f = dealFilter();
      openGroupDialog({ lawd: state.lawd, k: r.k, a: r.a }, f.areaType);
    });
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
    $('dealArea').addEventListener('change', function () { state.dealArea = this.value; state.dealLimit = PAGE; renderDeals(); });
    $('tabNav').addEventListener('click', function (ev) {
      var b = ev.target.closest('[data-tab]'); if (b) { showTab(b.getAttribute('data-tab')); }
    });
    ['dealSearch', 'dealCancelled'].forEach(function (id) {
      $(id).addEventListener(id === 'dealSearch' ? 'input' : 'change', function () { state.dealLimit = PAGE; renderDeals(); });
    });
    document.addEventListener('change', function (ev) {
      if (!ev.target.matches('[data-chart-toggle]')) { return; }
      save(CHART_KEY, ev.target.checked);
      syncChartToggles();
      renderDeals();
      if (state.complex) { renderComplexDetail(); }
      if (state.tab === 'groups') { renderGroups(); }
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
      var grp = ev.target.closest('[data-group]'); if (grp) { openGroup(grp.getAttribute('data-group')); return; }
      var gact = ev.target.closest('[data-gact]'); if (gact) { groupAction(gact.getAttribute('data-gact')); return; }
      var gdel = ev.target.closest('[data-gdel]');
      if (gdel) { var cg = currentGroup(); if (cg) { saveGroups(C.removeGroupItem(groups(), cg.id, Number(gdel.getAttribute('data-gdel')))); renderGroups(); } return; }
      var area = ev.target.closest('[data-area]'); if (area) { state.complexArea = Number(area.getAttribute('data-area')); renderComplexDetail(); return; }
      if (ev.target.id === 'cxCloseBtn') { state.complex = null; $('complexDetail').style.display = 'none'; destroy('cx'); return; }
      if (ev.target.id === 'cxFavBtn') {
        var info = state.rows.find(function (r) { return r.k === state.complex; });
        if (info) { openGroupDialog({ lawd: state.lawd, k: state.complex, a: info.a }, state.complexArea); }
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
    applyTheme(load(THEME_KEY, 'auto'));
    migrateComplexFavs();
    fillSido();
    fillSgg($('sidoSel').value);
    syncChartToggles();
    bind();
    start();
  });
})();

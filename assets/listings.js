/* 루트부동산 단지별 전용 매물 페이지 스크립트
 *
 * 데이터 출처
 *   네이버 부동산 중개사 상세 페이지(https://fin.land.naver.com/realtors/Q6ZnGWXcEO)에
 *   등록된 더루트공인중개사사무소 매물만 수집한 정적 스냅샷 data/listings.json 을 읽어 표시한다.
 *   - 매물마다 네이버 부동산 개별 매물 상세 URL(https://fin.land.naver.com/articles/{articleNumber})을
 *     가지고 있으며, 카드를 누르면 그 주소로 바로 이동한다.
 *   - fin.land 목록 API 는 브라우저 앱 전용(교차 출처 CORS 미허용)이라 페이지에서 실시간 호출하지 않는다.
 *     매물 갱신은 scripts/fetch_naver_listings.py 로 data/listings.json 을 새로 만들어 배포한다.
 *
 * 페이지 구분: window.RUT_COMPLEX = 'lotte' | 'winners' | 'hoban'
 *   (lotte.html / winners.html / hoban.html 에서 지정)
 *
 * 타입(평형) 필터 행 + 정렬(우선순위) 탭
 *   - typeTabs : 현재 단지·거래유형에 실제로 있는 평형만 자동 생성 (기본: 전용면적 큰 묶음 "84㎡",
 *                ?detail=1 또는 '세부 타입 보기'를 누르면 "84A" 세부 타입 모드, 상가는 10평 단위)
 *   - sortTabs : 최신순 · 낮은 가격순 · 높은 가격순
 */
(function () {
  'use strict';

  var DATA_URL = 'data/listings.json';
  var DETAIL_URL = 'https://fin.land.naver.com/articles/{id}';
  var PYEONG_M2 = 3.3058;

  var META = {
    lotte: {
      name: '계양 롯데캐슬 파크시티',
      units: [
        { code: '177777', label: '1단지' },
        { code: '179961', label: '2단지' }
      ]
    },
    winners: {
      name: '제일풍경채 계양 위너스카이',
      units: [
        { code: '167438', label: '1단지' },
        { code: '167439', label: '2단지' },
        { code: '167918', label: '오피스텔' },
        { code: 'shop', label: '상가' }
      ]
    },
    hoban: {
      name: '인천연희공원 호반써밋 파크에디션',
      units: [
        { code: '159659', label: '아파트' }
      ]
    }
  };

  var KEY = META[window.RUT_COMPLEX] ? window.RUT_COMPLEX : 'lotte';

  var DEALS = [
    { key: 'all', label: '전체' },
    { key: '매매', label: '매매' },
    { key: '전세', label: '전세' },
    { key: '월세', label: '월세' }
  ];
  var DEAL_CLASS = { '매매': 'deal-sale', '전세': 'deal-jeonse', '월세': 'deal-monthly' };

  var SORTS = [
    { key: 'latest', label: '최신순' },
    { key: 'price_asc', label: '낮은 가격순' },
    { key: 'price_desc', label: '높은 가격순' }
  ];

  var base = [];               // 이 단지의 전체 매물 (최신 등록순)
  var snapshotStamp = '';      // 스냅샷 기준 시각 문자열
  var state = { unit: 'all', deal: 'all', type: 'all', sort: 'latest', detail: false };
  var currentTypeTabs = [];    // 현재 단지·거래유형 기준 타입 칩 목록
  var resetTypeScroll = false; // 단지·거래유형·모드가 바뀌면 타입 칩 가로 스크롤을 맨 앞으로

  var $ = function (id) { return document.getElementById(id); };

  function make(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }

  function formatStamp(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(iso || '');
    if (!m) return '';
    return m[1] + '.' + m[2] + '.' + m[3] + ' ' + m[4] + ':' + m[5];
  }

  function formatDate(d) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d || '');
    if (!m) return d || '';
    return m[1].slice(2) + '.' + m[2] + '.' + m[3];
  }

  function detailUrl(item) {
    if (item.naverUrl) return item.naverUrl;
    return DETAIL_URL.replace('{id}', encodeURIComponent(item.naverArticleNo || item.id));
  }

  /* ---------- 가격 · 면적 파싱 ---------- */

  // "6억5천" -> 65000, "5억5212만" -> 55212, "8억262" -> 80262, "9,700만" -> 9700
  // "3억 8,000" -> 38000, "4억" -> 40000, "2,000" -> 2000   (단위: 만원)
  // 단위가 없는 숫자는 만원으로 본다("8억262", 월세 "65만" 등).
  function parseAmount(text) {
    var s = String(text == null ? '' : text).replace(/[\s,]/g, '').replace(/원$/, '');
    if (!s) return null;
    var total = 0;
    var rx = /^(\d+(?:\.\d+)?)(억|천만|백만|천|백|만)?/;
    while (s.length) {
      var m = rx.exec(s);
      if (!m) return null;
      var unit = m[2];
      var scale = 1;
      if (unit === '억') scale = 10000;
      else if (unit === '천만' || unit === '천') scale = 1000;
      else if (unit === '백만' || unit === '백') scale = 100;
      total += parseFloat(m[1]) * scale;
      s = s.slice(m[0].length);
    }
    return total > 0 ? total : null;
  }

  // 가격 문자열 -> { main, deposit, monthly } | null
  //   매매·전세 : main = 총 가격(만원)
  //   월세 "4,000/310만" : main = 월세(뒤 숫자), deposit = 보증금(앞 숫자)
  //   파싱할 수 없으면 null (정렬에서는 항상 맨 뒤로 보낸다)
  function parsePrice(text) {
    var raw = String(text == null ? '' : text).trim();
    if (!raw) return null;
    if (raw.indexOf('/') !== -1) {
      var bits = raw.split('/');
      if (bits.length !== 2) return null;
      var dep = parseAmount(bits[0]);
      var mon = parseAmount(bits[1]);
      if (dep === null || mon === null) return null;
      return { main: mon, deposit: dep, monthly: true };
    }
    var amt = parseAmount(raw);
    if (amt === null) return null;
    return { main: amt, deposit: null, monthly: false };
  }

  // areaText "111A㎡ (전용84.95A)" -> { jeon: 84.95, letter: 'A' }
  // 전용면적 표기가 없으면 앞의 공급(계약)면적으로 대신한다.
  function parseArea(item) {
    var text = String(item.areaText || '');
    var jeon = null;
    var letter = '';
    var m = /전용\s*([\d.]+)\s*([A-Za-z])?/.exec(text);
    if (m) {
      jeon = parseFloat(m[1]);
      letter = m[2] ? m[2].toUpperCase() : '';
    }
    if (jeon === null || isNaN(jeon)) {
      var m2 = /([\d.]+)/.exec(text);
      jeon = m2 ? parseFloat(m2[1]) : (typeof item.area === 'number' ? item.area : null);
      letter = '';
    }
    if (jeon === null || isNaN(jeon)) jeon = null;
    return { jeon: jeon, letter: letter };
  }

  function isShopItem(item) {
    return item.propertyType === '상가점포' || item.unit === 'shop';
  }

  // 타입 필터 칩 정보
  //   아파트·오피스텔(평형 묶음) : 전용면적 정수부 기준 "84㎡"
  //   아파트·오피스텔(세부 타입) : "84A"
  //   상가                      : 전용면적 10평 단위 "상가 10~20평"
  function typeInfo(item, detail) {
    var a = parseArea(item);
    if (isShopItem(item)) {
      if (a.jeon === null) return { key: 'sother', label: '상가 면적 기타', order: 20000 };
      var pyeong = a.jeon / PYEONG_M2;
      var band = Math.floor((pyeong + 1e-9) / 10) * 10;
      if (band <= 0) return { key: 's0', label: '상가 10평 이하', order: 10000 };
      return { key: 's' + band, label: '상가 ' + band + '~' + (band + 10) + '평', order: 10000 + band };
    }
    if (a.jeon === null) return { key: detail ? 'dother' : 'gother', label: '면적 기타', order: 30000 };
    var g = Math.floor(a.jeon + 1e-9);
    if (detail) {
      var order = g * 100 + (a.letter ? a.letter.charCodeAt(0) - 64 : 0);
      return { key: 'd' + g + a.letter, label: a.letter ? g + a.letter : g + '㎡', order: order };
    }
    return { key: 'g' + g, label: g + '㎡', order: g };
  }

  function buildTypeTabs(items) {
    var map = {};
    var list = [];
    items.forEach(function (item) {
      var info = typeInfo(item, state.detail);
      var t = map[info.key];
      if (!t) {
        t = { key: info.key, label: info.label, order: info.order, count: 0 };
        map[info.key] = t;
        list.push(t);
      }
      t.count++;
    });
    list.sort(function (a, b) { return a.order - b.order; });
    return list;
  }

  // 정렬: 파싱 실패는 정렬 방향과 상관없이 항상 맨 뒤, 동률은 최신순(원래 순서)
  function sortList(items) {
    if (state.sort === 'latest') return items.slice();
    var rows = items.map(function (it, i) { return { it: it, i: i }; });

    if (state.sort === 'price_asc' || state.sort === 'price_desc') {
      var dir = state.sort === 'price_asc' ? 1 : -1;
      rows.forEach(function (r) { r.p = parsePrice(r.it.price); });
      rows.sort(function (a, b) {
        var ap = a.p, bp = b.p;
        if (!ap && !bp) return a.i - b.i;
        if (!ap) return 1;
        if (!bp) return -1;
        if (ap.main !== bp.main) return (ap.main - bp.main) * dir;
        var ad = ap.deposit == null ? -1 : ap.deposit;
        var bd = bp.deposit == null ? -1 : bp.deposit;
        if (ad !== bd) return (ad - bd) * dir;
        return a.i - b.i;
      });
    }
    return rows.map(function (r) { return r.it; });
  }

  /* ---------- 화면 그리기 ---------- */

  function showState(title, body) {
    var list = $('list');
    var stateBox = $('stateBox');
    list.innerHTML = '';
    list.hidden = true;
    stateBox.innerHTML = '';
    stateBox.appendChild(make('strong', null, title));
    if (body) stateBox.appendChild(document.createTextNode(body));
    stateBox.hidden = false;
  }

  function renderStaticHeader() {
    var meta = META[KEY];
    $('complexName').textContent = meta.name;
    var unitNames = meta.units.map(function (u) {
      return u.label === '오피스텔' ? '1단지 오피스텔' : u.label;
    });
    $('unitSummary').textContent = unitNames.join(' · ');
  }

  function renderHeader() {
    $('stamp').textContent = snapshotStamp ? snapshotStamp + ' 기준' : '';
    $('totalCount').textContent = base.length + '건';
  }

  function renderUnitTabs() {
    var wrap = $('unitTabs');
    wrap.innerHTML = '';
    // 단지가 하나뿐인 복합(연희호반 등)은 단지 선택 탭을 숨긴다
    if (META[KEY].units.length < 2) {
      wrap.style.display = 'none';
      return;
    }
    var dealFiltered = base.filter(function (l) {
      return state.deal === 'all' || l.deal === state.deal;
    });

    var tabs = [{ code: 'all', label: '전체', count: dealFiltered.length }];
    META[KEY].units.forEach(function (u) {
      tabs.push({
        code: u.code,
        label: u.label,
        count: dealFiltered.filter(function (l) { return l.unit === u.code; }).length
      });
    });

    tabs.forEach(function (t) {
      var b = make('button', 'unit-tab');
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', state.unit === t.code ? 'true' : 'false');
      b.appendChild(document.createTextNode(t.label));
      b.appendChild(make('span', 'n', String(t.count)));
      b.addEventListener('click', function () {
        if (state.unit === t.code) return;
        state.unit = t.code;
        // 선택한 단지에 현재 거래유형 매물이 없으면 '전체'로 되돌림
        if (state.deal !== 'all') {
          var has = base.some(function (l) {
            return (state.unit === 'all' || l.unit === state.unit) && l.deal === state.deal;
          });
          if (!has) state.deal = 'all';
        }
        resetTypeScroll = true;
        render();
      });
      wrap.appendChild(b);
    });
  }

  function renderDealTabs() {
    var wrap = $('dealTabs');
    wrap.innerHTML = '';
    var unitFiltered = base.filter(function (l) {
      return state.unit === 'all' || l.unit === state.unit;
    });

    DEALS.forEach(function (d) {
      var count = d.key === 'all'
        ? unitFiltered.length
        : unitFiltered.filter(function (l) { return l.deal === d.key; }).length;
      var b = make('button', 'deal-tab');
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', state.deal === d.key ? 'true' : 'false');
      b.setAttribute('aria-label', d.label + ' ' + count + '건');
      if (d.key !== 'all' && count === 0) b.disabled = true;
      b.appendChild(make('span', null, d.label));
      b.appendChild(make('span', 'n', String(count)));
      b.addEventListener('click', function () {
        if (state.deal === d.key) return;
        state.deal = d.key;
        resetTypeScroll = true;
        render();
      });
      wrap.appendChild(b);
    });
  }

  function makeTypeTab(t) {
    var b = make('button', 'type-tab');
    b.type = 'button';
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', state.type === t.key ? 'true' : 'false');
    b.setAttribute('aria-label', t.label + ' ' + t.count + '건');
    b.appendChild(make('span', null, t.label));
    b.appendChild(make('span', 'n', String(t.count)));
    b.addEventListener('click', function () {
      if (state.type === t.key) return;
      state.type = t.key;
      render();
    });
    return b;
  }

  function renderTypeTabs() {
    var wrap = $('typeTabs');
    if (!wrap) return;
    var prevScroll = wrap.scrollLeft;
    wrap.innerHTML = '';

    var pool = base.filter(function (l) {
      return (state.unit === 'all' || l.unit === state.unit) &&
             (state.deal === 'all' || l.deal === state.deal);
    });
    var tabs = buildTypeTabs(pool);
    if (state.type !== 'all' && !tabs.some(function (t) { return t.key === state.type; })) {
      state.type = 'all';
      resetTypeScroll = true;
    }
    currentTypeTabs = tabs;

    // 평형이 하나뿐이면 '전체 5 / 84㎡ 5' 같은 중복 행은 숨기고 타입 선택도 풀어 둔다
    if (tabs.length < 2) {
      state.type = 'all';
      wrap.hidden = true;
      resetTypeScroll = false;
      return;
    }
    wrap.hidden = false;

    wrap.appendChild(makeTypeTab({ key: 'all', label: '전체', count: pool.length }));
    tabs.forEach(function (t) { wrap.appendChild(makeTypeTab(t)); });

    wrap.scrollLeft = resetTypeScroll ? 0 : prevScroll;
    resetTypeScroll = false;
  }

  function renderSortTabs() {
    var wrap = $('sortTabs');
    if (!wrap) return;
    wrap.innerHTML = '';
    SORTS.forEach(function (s) {
      var b = make('button', 'sort-tab', s.label);
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', state.sort === s.key ? 'true' : 'false');
      b.setAttribute('aria-label', s.label + '으로 정렬');
      b.addEventListener('click', function () {
        if (state.sort === s.key) return;
        state.sort = s.key;
        render();
      });
      wrap.appendChild(b);
    });
  }

  function renderModeToggle() {
    var btn = $('modeToggle');
    if (!btn) return;
    btn.hidden = false;
    btn.setAttribute('aria-pressed', state.detail ? 'true' : 'false');
    var txt = $('modeToggleText');
    if (txt) txt.textContent = state.detail ? '평형 묶음 보기' : '세부 타입 보기';
  }

  function syncDetailUrl() {
    try {
      var q = location.search.replace(/^\?/, '').split('&').filter(function (p) {
        return p && p.indexOf('detail=') !== 0;
      });
      if (state.detail) q.push('detail=1');
      var next = location.pathname + (q.length ? '?' + q.join('&') : '') + location.hash;
      history.replaceState(null, '', next);
    } catch (e) { /* 주소 변경이 막힌 환경에서는 그냥 넘어간다 */ }
  }

  function bindModeToggle() {
    var btn = $('modeToggle');
    if (!btn) return;
    btn.addEventListener('click', function () {
      state.detail = !state.detail;
      state.type = 'all';
      resetTypeScroll = true;
      syncDetailUrl();
      render();
    });
  }

  function renderCard(item) {
    var naverNo = item.naverArticleNo || item.id;
    var a = make('a', 'card');
    a.href = detailUrl(item);
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.setAttribute('aria-label',
      item.deal + ' ' + item.price + ', ' + item.unitLabel + ' ' + item.building + ' ' +
      item.areaText + ' — 네이버 부동산에서 상세 보기 (새 창)');

    var top = make('div', 'card-top');
    top.appendChild(make('span', 'badge ' + (DEAL_CLASS[item.deal] || 'deal-sale'), item.deal));
    var unitLabel = item.unitLabel === item.propertyType ? null : item.unitLabel;
    var unitBits = [unitLabel, item.propertyType].filter(Boolean);
    top.appendChild(make('span', 'card-unit', unitBits.join(' · ')));
    if (item.listedAt) top.appendChild(make('span', 'card-date', formatDate(item.listedAt)));
    a.appendChild(top);

    a.appendChild(make('div', 'card-price', item.price));

    var specs = make('div', 'card-specs');
    var specBits = [];
    if (item.building) specBits.push(item.building);
    if (item.areaText) specBits.push(item.areaText);
    specBits.forEach(function (t, i) {
      if (i > 0) specs.appendChild(make('span', 'dot', '·'));
      specs.appendChild(document.createTextNode(t));
    });
    a.appendChild(specs);

    if (item.desc) a.appendChild(make('p', 'card-desc', item.desc));

    var foot = make('div', 'card-foot');
    foot.appendChild(make('span', null, '네이버 매물번호 ' + naverNo));
    var more = make('span', 'card-more', '네이버에서 보기');
    var svgNS = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2.4');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    var p = document.createElementNS(svgNS, 'path');
    p.setAttribute('d', 'M7 17 17 7M8.5 7H17v8.5');
    svg.appendChild(p);
    more.appendChild(svg);
    foot.appendChild(more);
    a.appendChild(foot);

    return a;
  }

  function render() {
    if (base.length === 0) {
      var nav = document.querySelector('.filters');
      if (nav) nav.style.display = 'none';
      $('listLabel').textContent = '전체 매물';
      $('listCountNum').textContent = '0건';
      var sw = $('sortTabs');
      if (sw) sw.innerHTML = '';
      var mt = $('modeToggle');
      if (mt) mt.hidden = true;
      showState('현재 등록 준비 중인 매물입니다.', '전화 문의 시 빠른 안내 도와드리겠습니다.');
      return;
    }

    renderTypeTabs();
    renderUnitTabs();
    renderDealTabs();
    renderSortTabs();
    renderModeToggle();

    var list = $('list');
    var stateBox = $('stateBox');
    list.innerHTML = '';
    stateBox.hidden = true;

    var filtered = base.filter(function (l) {
      return (state.unit === 'all' || l.unit === state.unit) &&
             (state.deal === 'all' || l.deal === state.deal) &&
             (state.type === 'all' || typeInfo(l, state.detail).key === state.type);
    });

    var labelBits = [];
    if (state.unit !== 'all') {
      var u = META[KEY].units.filter(function (x) { return x.code === state.unit; })[0];
      if (u) labelBits.push(u.label);
    }
    if (state.deal !== 'all') labelBits.push(state.deal);
    if (state.type !== 'all') {
      var tt = currentTypeTabs.filter(function (x) { return x.key === state.type; })[0];
      if (tt) labelBits.push(tt.label);
    }

    if (filtered.length === 0) {
      list.hidden = true;
      $('listLabel').textContent = labelBits.length ? labelBits.join(' · ') + ' 매물' : '전체 매물';
      $('listCountNum').textContent = '0건';
      showState('해당 조건의 매물이 없습니다.', '다른 단지나 거래유형을 선택해 보세요.');
      return;
    }
    list.hidden = false;

    var sorted = sortList(filtered);
    var frag = document.createDocumentFragment();
    sorted.forEach(function (item) { frag.appendChild(renderCard(item)); });
    list.appendChild(frag);

    $('listLabel').textContent = labelBits.length ? labelBits.join(' · ') + ' 매물' : '전체 매물';
    $('listCountNum').textContent = sorted.length + '건';
  }

  /* ---------- 시작 ---------- */

  function loadSnapshot() {
    return fetch(DATA_URL, { cache: 'no-cache' })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (data) {
        base = (data.listings || []).filter(function (l) { return l.complex === KEY; });
        snapshotStamp = formatStamp(data.generatedAt);
        return true;
      })
      .catch(function () {
        return false;
      });
  }

  function boot() {
    if (/(?:^|[?&])detail=1(?:&|$)/.test(location.search)) state.detail = true;
    bindModeToggle();
    renderStaticHeader();
    loadSnapshot().then(function (ok) {
      if (ok) {
        renderHeader();
        render();
      } else {
        var mt = $('modeToggle');
        if (mt) mt.hidden = true;
        showState('매물 정보를 불러오지 못했습니다.', '잠시 후 다시 시도해 주세요. 문제가 계속되면 사무실로 연락 주세요.');
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();

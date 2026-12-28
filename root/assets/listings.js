/* 루트부동산 단지별 전용 매물 페이지 스크립트
 *
 * 데이터 출처
 *   네이버 부동산 중개사 상세 페이지(https://fin.land.naver.com/realtors/r9BRLO7uViAI)에
 *   등록된 루트공인중개사사무소 매물만 수집한 정적 스냅샷 data/listings.json 을 읽어 표시한다.
 *   - 매물마다 네이버 부동산 개별 매물 상세 URL(https://fin.land.naver.com/articles/{articleNumber})을
 *     가지고 있으며, 카드를 누르면 그 주소로 바로 이동한다.
 *   - fin.land 목록 API 는 브라우저 앱 전용(교차 출처 CORS 미허용)이라 페이지에서 실시간 호출하지 않는다.
 *     매물 갱신은 scripts/fetch_naver_listings.py 로 data/listings.json 을 새로 만들어 배포한다.
 *
 * 페이지 구분: window.RUT_COMPLEX = 'lotte' | 'winners' | 'hoban'
 *   (lotte.html / winners.html / hoban.html 에서 지정)
 */
(function () {
  'use strict';

  var DATA_URL = 'data/listings.json';
  var DETAIL_URL = 'https://fin.land.naver.com/articles/{id}';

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

  var base = [];               // 이 단지의 전체 매물 (최신 등록순)
  var snapshotStamp = '';      // 스냅샷 기준 시각 문자열
  var state = { unit: 'all', deal: 'all' };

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
        render();
      });
      wrap.appendChild(b);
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
    renderUnitTabs();
    renderDealTabs();

    var list = $('list');
    var stateBox = $('stateBox');
    list.innerHTML = '';
    stateBox.hidden = true;

    // 아직 등록된 루트 매물이 없는 단지: 깔끔한 안내 + 하단 전화 버튼
    if (base.length === 0) {
      var nav = document.querySelector('.filters');
      if (nav) nav.style.display = 'none';
      $('listLabel').textContent = '전체 매물';
      $('listCountNum').textContent = '0건';
      showState('현재 등록 준비 중인 매물입니다.', '전화 문의 시 빠른 안내 도와드리겠습니다.');
      return;
    }

    var filtered = base.filter(function (l) {
      return (state.unit === 'all' || l.unit === state.unit) &&
             (state.deal === 'all' || l.deal === state.deal);
    });

    if (filtered.length === 0) {
      list.hidden = true;
      showState('해당 조건의 매물이 없습니다.', '다른 단지나 거래유형을 선택해 보세요.');
      return;
    }
    list.hidden = false;

    var frag = document.createDocumentFragment();
    filtered.forEach(function (item) { frag.appendChild(renderCard(item)); });
    list.appendChild(frag);

    var labelBits = [];
    if (state.unit !== 'all') {
      var u = META[KEY].units.filter(function (x) { return x.code === state.unit; })[0];
      if (u) labelBits.push(u.label);
    }
    if (state.deal !== 'all') labelBits.push(state.deal);
    $('listLabel').textContent = labelBits.length ? labelBits.join(' · ') + ' 매물' : '전체 매물';
    $('listCountNum').textContent = filtered.length + '건';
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
    renderStaticHeader();
    loadSnapshot().then(function (ok) {
      if (ok) {
        renderHeader();
        render();
      } else {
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

/* 루트부동산 단지별 전용 매물 페이지 스크립트
 *
 * 데이터 흐름
 *   1) 먼저 정적 스냅샷 data/listings.json 을 읽어 즉시 화면에 표시 (빠른 첫 화면 · 폴백)
 *   2) 이어서 아실 회원 매물 API(realty.asil.kr/api_asil/data_sale_of_member.aspx)를
 *      단지별로 순차 호출해 실시간 매물을 확인한다. (CORS 허용 확인됨)
 *      - 전부 성공하면 실시간 목록으로 조용히 교체
 *      - 하나라도 실패하면(네트워크·차단 등) 스냅샷을 그대로 유지
 *
 * 페이지 구분: window.RUT_COMPLEX = 'lotte' | 'winners' (lotte.html / winners.html 에서 지정)
 */
(function () {
  'use strict';

  var KEY = window.RUT_COMPLEX === 'winners' ? 'winners' : 'lotte';
  var DATA_URL = 'data/listings.json';

  var API_URL = 'https://realty.asil.kr/api_asil/data_sale_of_member.aspx';
  var API_MEMBER = '52034'; // 아실 회원 페이지 JS에 들어 있는 더루트공인중개사사무소(member=-27172) 내부 회원번호
  var API_DEALMODE = 'A01,B01,B02,B03';
  var API_RLSTTYPE_CD = 'A01,A04,B01,A03,B03,A02';
  var API_PAGE_SIZE = 20;
  var API_MAX_PAGES = 15; // 안전장치 (단지당 최대 300건)
  var DETAIL_URL = 'https://asil.kr/app/sale_info_cp.jsp?os=pc&user=0&offer={id}';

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
        { code: '167918', label: '오피스텔' }
      ]
    }
  };

  var DEALS = [
    { key: 'all', label: '전체' },
    { key: '매매', label: '매매' },
    { key: '전세', label: '전세' },
    { key: '월세', label: '월세' }
  ];
  var DEAL_CLASS = { '매매': 'deal-sale', '전세': 'deal-jeonse', '월세': 'deal-monthly' };

  var base = [];               // 이 단지의 전체 매물 (최신 등록순)
  var snapshotStamp = '';      // 스냅샷 기준 시각 문자열
  var liveStamp = '';          // 실시간 확인 시각 문자열
  var state = { unit: 'all', deal: 'all' };

  var $ = function (id) { return document.getElementById(id); };

  function make(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function formatStamp(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(iso || '');
    if (!m) return '';
    return m[1] + '.' + m[2] + '.' + m[3] + ' ' + m[4] + ':' + m[5];
  }

  function nowStampKst() {
    try {
      var parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Seoul',
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hour12: false
      }).formatToParts(new Date());
      var o = {};
      parts.forEach(function (p) { o[p.type] = p.value; });
      return o.year + '.' + o.month + '.' + o.day + ' ' + o.hour + ':' + o.minute;
    } catch (e) {
      return '';
    }
  }

  function formatDate(d) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d || '');
    if (!m) return d || '';
    return m[1].slice(2) + '.' + m[2] + '.' + m[3];
  }

  /* ---------- 실시간 API 값을 화면 데이터로 변환 (아실 offer_parser.js 와 같은 규칙) ---------- */

  function formatMoney(v) {
    var money = (v === undefined || v === null) ? '' : String(v).trim();
    if (!money) return '';
    if (money.length > 5) {
      var plain = money.replace(/,/g, '');
      if (!/^\d+$/.test(plain)) return money;
      var eog = plain.slice(0, plain.length - 4).replace(/^0+/, '') || '0';
      var won = plain.slice(plain.length - 4);
      var cheon = won.charAt(0);
      var baeg = won.slice(1);
      if (baeg === '000') return eog + '억' + (cheon === '0' ? '' : cheon + '천');
      return eog + '억' + parseInt(won, 10) + '만';
    }
    return money;
  }

  function dealAndPrice(item) {
    var cd = String(item.DEALTYPE_CD || '');
    if (cd === 'A01') return { deal: '매매', price: formatMoney(item.DEAL_AMT) };
    if (cd === 'B01') return { deal: '전세', price: formatMoney(item.WRRNT_AMT) };
    var bits = [];
    [formatMoney(item.WRRNT_AMT), String(item.LEASE_AMT || '').trim()].forEach(function (v) {
      if (v && v !== '0') bits.push(v);
    });
    return { deal: '월세', price: bits.join('/') + '만' };
  }

  function typeLabel(item) {
    var raw = String(item.SUB_RLSTTYPE_NM || '');
    var label = raw
      .replace('주택-', '')
      .replace('공장-', '')
      .replace('원룸-방', '원룸')
      .replace('아파트 분양권', '분양권')
      .replace('아파트분양권', '분양권');
    if (raw.indexOf('건물-기타') === -1) label = label.replace('건물-', '');
    if (String(item.HSCP_NO || '') === '151148') label = '아파트';
    return label;
  }

  function mapApiItem(item, unit) {
    // 안전장치: 응답에 다른 중개사 매물이 섞여 있으면 표시하지 않음
    var brkg = String(item.BRKG_NM || '');
    if (brkg && brkg.indexOf('더루트') === -1) return null;

    var floorNum = String(item.CORES_FLR_CNT_NM || '').trim();
    var floorText = floorNum ? floorNum + '층' : '';
    var dongNum = String(item.BDONG_NM || '').trim();
    var dongText = dongNum ? dongNum + '동' : '';
    var building = [dongText, floorText].filter(Boolean).join(' ');

    var dp = dealAndPrice(item);
    var areaFloat = parseFloat(item.spc_v1);
    var area = (!isNaN(areaFloat) && areaFloat > 0) ? Math.floor(areaFloat) : null;

    var photo = String(item.PHTO_PATH || '').trim();
    if (photo && photo.indexOf('http') !== 0) photo = 'https://realty.asil.kr/' + photo.replace(/^\/+/, '');
    var photoCount = parseInt(item.PHTO_CNT, 10);
    if (isNaN(photoCount)) photoCount = 0;

    return {
      id: String(item.mm_uid || ''),
      complex: KEY,
      unit: unit.code,
      unitLabel: unit.label,
      propertyType: typeLabel(item),
      deal: dp.deal,
      price: dp.price,
      area: area,
      areaText: area ? area + '㎡' : '',
      dong: dongText,
      floor: floorText,
      building: building,
      desc: String(item.FETR_DESC || '').trim(),
      listedAt: String(item.SVC_DATE_STRT || '').trim(),
      photo: photo,
      photoCount: photoCount
    };
  }

  /* ---------- 실시간 호출 (단지별 순차 · 페이지당 20건) ---------- */

  function requestPage(unit, offset) {
    var params = new URLSearchParams();
    params.set('member', API_MEMBER);
    params.set('oidx', '1');
    params.set('oby', 'down');
    params.set('total', String(API_PAGE_SIZE));
    params.set('dealmode', API_DEALMODE);
    params.set('rlsttype_cd', API_RLSTTYPE_CD);
    params.set('hscp_no', unit.code);
    params.set('last_mm_num', String(offset));
    params.set('mm_uid', '');

    var controller = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    var timer = controller ? setTimeout(function () { controller.abort(); }, 8000) : null;

    function done() {
      if (timer) { clearTimeout(timer); timer = null; }
    }

    return fetch(API_URL + '?' + params.toString(), {
      cache: 'no-store',
      signal: controller ? controller.signal : undefined
    }).then(function (res) {
      done();
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    }, function (err) {
      done();
      throw err;
    });
  }

  function fetchUnitLive(unit) {
    var rows = [];
    var seen = {};
    var offset = 0;
    var pages = 0;

    function step() {
      return requestPage(unit, offset).then(function (data) {
        if (!data || !data.result) return rows;
        var items = data.list_result || [];
        if (!items.length) return rows;

        var added = 0;
        items.forEach(function (item) {
          var row = mapApiItem(item, unit);
          if (row && row.id && !seen[row.id]) {
            seen[row.id] = 1;
            rows.push(row);
            added++;
          }
        });
        if (!added) return rows;

        offset += API_PAGE_SIZE;
        pages++;
        if (!data.next_page || pages >= API_MAX_PAGES) return rows;
        return sleep(120).then(step);
      });
    }

    return step();
  }

  function refreshLive() {
    var units = META[KEY].units;
    var collected = [];
    var i = 0;

    function nextUnit() {
      if (i >= units.length) return Promise.resolve(true);
      var unit = units[i++];
      return fetchUnitLive(unit).then(function (rows) {
        if (!rows || !rows.length) return false;
        collected = collected.concat(rows);
        if (i >= units.length) return true;
        return sleep(150).then(nextUnit);
      }).catch(function () {
        return false;
      });
    }

    return nextUnit().then(function (ok) {
      if (!ok || !collected.length) return false;
      base = collected;
      liveStamp = nowStampKst();
      renderHeader();
      render();
      return true;
    }).catch(function () {
      return false;
    });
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
    var stampText = '';
    if (liveStamp) {
      stampText = liveStamp + ' 실시간 기준';
    } else if (snapshotStamp) {
      stampText = snapshotStamp + ' 기준';
    }
    $('stamp').textContent = stampText;
    $('totalCount').textContent = base.length + '건';
  }

  function renderUnitTabs() {
    var wrap = $('unitTabs');
    wrap.innerHTML = '';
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
    var a = make('a', 'card');
    a.href = DETAIL_URL.replace('{id}', encodeURIComponent(item.id));
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.setAttribute('aria-label',
      item.deal + ' ' + item.price + ', ' + item.unitLabel + ' ' + item.building + ' ' +
      item.areaText + ' — 아실에서 상세 보기 (새 창)');

    var top = make('div', 'card-top');
    top.appendChild(make('span', 'badge ' + (DEAL_CLASS[item.deal] || 'deal-sale'), item.deal));
    var unitBits = [item.unitLabel, item.propertyType].filter(Boolean);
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
    foot.appendChild(make('span', null, '아실 매물번호 ' + item.id));
    var more = make('span', 'card-more', '아실에서 보기');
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

    var filtered = base.filter(function (l) {
      return (state.unit === 'all' || l.unit === state.unit) &&
             (state.deal === 'all' || l.deal === state.deal);
    });

    var list = $('list');
    var stateBox = $('stateBox');
    list.innerHTML = '';
    stateBox.hidden = true;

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
        var rows = (data.listings || []).filter(function (l) { return l.complex === KEY; });
        if (!rows.length) throw new Error('empty snapshot');
        base = rows;
        snapshotStamp = formatStamp(data.generatedAt);
        return true;
      })
      .catch(function () {
        return false;
      });
  }

  function boot() {
    renderStaticHeader();
    loadSnapshot().then(function (snapOk) {
      if (snapOk) {
        renderHeader();
        render();
      }
      // 실시간 확인: 성공하면 실시간 목록으로 교체, 실패하면 스냅샷 유지
      refreshLive().then(function (liveOk) {
        if (!snapOk && !liveOk) {
          showState('매물 정보를 불러오지 못했습니다.', '잠시 후 다시 시도해 주세요. 문제가 계속되면 사무실로 연락 주세요.');
        }
      });
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();

#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
더루트공인중개사사무소 네이버 부동산 매물 → data/listings.json 생성 스크립트

대상 단지 (네이버 부동산 단지 = 아실 hscp_no)
  lotte    : 계양 롯데캐슬 파크시티
             177777 (1단지) / 179961 (2단지)
  winners  : 제일풍경채 계양 위너스카이
             167438 (1단지) / 167439 (2단지) / 167918 (1단지 오피스텔) / shop (단지내 상가)
             · 단지내 상가는 네이버 카드 단지명이 '효성동 단지내상가'로 고정돼 있어
               사용승인 표기(카드 요약 첫 항목)가 2025.08·2025.09(위너스카이 판매시설동)인 상가점포만 포함한다.
               (효성동의 다른 단지내상가 2022.06 승인 건 등은 제외)
  hoban    : 인천연희공원 호반써밋 파크에디션 (네이버 단지명: 인천연희공원호반써밋파크에디션)
             159659 (아파트 단일 단지, 1,370세대)

데이터 출처
  네이버 부동산 중개사 상세 페이지
  https://fin.land.naver.com/realtor/choiuk144 → https://fin.land.naver.com/realtors/Q6ZnGWXcEO
  → 이 페이지에는 '더루트공인중개사사무소' 매물만 나온다(타사 0건).
  → 카드마다 개별 매물 상세 링크 https://fin.land.naver.com/articles/{articleNumber} 가 붙는다.

사용법
  python3 scripts/fetch_naver_listings.py --raw-dir DIR   # 카드 덤프(파이프 구분 텍스트)로 재생성
  python3 scripts/fetch_naver_listings.py --live          # Playwright로 중개사 페이지를 직접 읽어 재생성
  python3 scripts/fetch_naver_listings.py --dry-run ...   # 파일을 쓰지 않고 건수만 출력

파일을 직접 열어 수집하는 환경(사무실 PC 등)에서 매물이 바뀌면 --live 로 다시 받아
data/listings.json 을 갱신하고 커밋·푸시하면 된다.
  - fin.land 프런트의 목록 API(POST /front-api/v1/realtor/articles)는 브라우저 앱 전용(교차 출처 CORS 미허용)이라
    GitHub Pages에서 실시간 호출하지 않고, 이 스크립트로 만든 정적 스냅샷(data/listings.json)을 페이지가 읽는다.
  - 과도한 요청을 피하려고 --live 는 단일 페이지를 열어 "End" 키로 목록 끝까지 천천히 내리며 카드 DOM만 읽는다.

--raw-dir 파일 형식 (rows_*.txt, 한 줄에 한 매물)
  순번|articleNo|단지명 동|가격표시|매물유형|면적표시|층/향|확인유형|확인일|설명|아실/부동산써브
  예) 1|2669402647|계양롯데캐슬파크시티1단지 1003동|매매 7억 5,893|아파트분양권|142B㎡ (전용108.94B)|4/25층 남동향|집주인|2026.12.21|마피1.0RUT...|아실
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import sys
import time
from pathlib import Path

REALTOR_URL = "https://fin.land.naver.com/realtors/Q6ZnGWXcEO"
REALTOR_SHORT_URL = "https://fin.land.naver.com/realtor/choiuk144"
DETAIL_URL = "https://fin.land.naver.com/articles/{id}"
BROKER_NAME = "더루트공인중개사사무소"

COMPLEXES = {
    "lotte": {
        "name": "계양 롯데캐슬 파크시티",
        "short": "롯데캐슬 파크시티",
        "units": [
            {"code": "177777", "label": "1단지", "name": "계양롯데캐슬파크시티1단지"},
            {"code": "179961", "label": "2단지", "name": "계양롯데캐슬파크시티2단지"},
        ],
    },
    "winners": {
        "name": "제일풍경채 계양 위너스카이",
        "short": "위너스카이",
        "units": [
            {"code": "167438", "label": "1단지", "name": "제일풍경채계양위너스카이1단지"},
            {"code": "167439", "label": "2단지", "name": "제일풍경채계양위너스카이2단지"},
            {"code": "167918", "label": "오피스텔", "name": "제일풍경채계양위너스카이1단지(오피스텔)"},
            {
                "code": "shop",
                "label": "상가",
                "name": "효성동 단지내상가",
                "kind": "shop",
                "approvals": ["2025.08", "2025.09"],
            },
        ],
    },
    "hoban": {
        "name": "인천연희공원 호반써밋 파크에디션",
        "short": "연희호반",
        "units": [
            {"code": "159659", "label": "아파트", "name": "인천연희공원호반써밋파크에디션"},
        ],
    },
}

ROOT = Path(__file__).resolve().parent.parent
OUT_PATH = ROOT / "data" / "listings.json"


# ---------- 단지 매칭 ----------

def match_unit(name: str, property_type: str, approval: str = "") -> tuple[str, dict] | None:
    """카드의 단지명(예: '계양롯데캐슬파크시티1단지 1003동')을 대상 단지(lotte·winners·hoban)로 매핑."""
    for key, conf in COMPLEXES.items():
        for unit in conf["units"]:
            if unit.get("kind") == "shop":
                # 위너스카이 단지내 상가: 네이버 카드 단지명은 '효성동 단지내상가'로 고정.
                # 사용승인 표기(카드 요약 첫 항목, 예: '2025.08(2년차)')가 위너스카이
                # 판매시설동 승인월(2025.08·2025.09)인 상가점포만 포함한다.
                if (
                    property_type == "상가점포"
                    and name == unit["name"]
                    and any((approval or "").startswith(a) for a in unit.get("approvals", []))
                ):
                    return key, unit
                continue
            base = unit["name"].replace("(오피스텔)", "")
            if unit["code"] == "167918":
                # 위너스카이 1단지 오피스텔은 단지명이 같고 매물유형이 '오피스텔'인 경우만 해당
                if property_type == "오피스텔" and name.startswith(base):
                    return key, unit
            elif unit["code"] == "167438":
                # 위너스카이 1단지 아파트(오피스텔 제외)
                if property_type != "오피스텔" and name.startswith(base):
                    return key, unit
            elif name.startswith(unit["name"]):
                return key, unit
    return None


# ---------- 값 변환 ----------

def format_price(raw: str) -> tuple[str, str]:
    """'매매 7억 5,893' → ('매매', '7억5893만') / '전세 3억 8,000' → ('전세', '3억8천') / '월세 5,000/180' → ('월세', '5,000/180만')"""
    raw = raw.strip()
    deal, _, rest = raw.partition(" ")
    rest = rest.strip()
    if deal == "월세" or "/" in rest:
        return deal or "월세", rest + ("만" if rest and not rest.endswith("만") else "")
    if "억" in rest:
        eog_s, _, man_s = rest.partition("억")
        eog = int(eog_s.replace(",", "") or 0)
        man = int(man_s.replace(",", "").strip() or 0)
        if man == 0:
            return deal, f"{eog}억"
        if man % 1000 == 0:
            cheon = man // 1000
            return deal, f"{eog}억" + (f"{cheon}천" if cheon else "")
        return deal, f"{eog}억{man}만"
    if rest.replace(",", "").isdigit():
        return deal, rest + "만"
    return deal, rest


def parse_area(area_raw: str) -> tuple[int | None, str]:
    """'142B㎡ (전용108.94B)' → (142, '142B㎡ (전용108.94B)')"""
    m = re.match(r"\s*(\d+)", area_raw or "")
    area = int(m.group(1)) if m else None
    return area, (area_raw or "").strip()


def parse_floor(floor_raw: str) -> tuple[str, str]:
    """'4/25층 남동향' → ('4/25층', '남동향')"""
    bits = (floor_raw or "").split()
    floor = bits[0] if bits else ""
    direction = " ".join(bits[1:]) if len(bits) > 1 else ""
    return floor, direction


def to_listing(fields: list[str]) -> dict | None:
    if len(fields) < 11:
        fields = fields + [""] * (11 - len(fields))
    _seq, article_no, name, price_raw, ptype, area_raw, floor_raw, check, date, desc, _out = fields[:11]
    article_no = article_no.strip()
    name = name.strip()
    ptype = ptype.strip()
    if not article_no.isdigit() or not name:
        return None

    matched = match_unit(name, ptype, area_raw)
    if not matched:
        return None  # 대상 단지(lotte·winners·hoban) 외 매물은 제외
    complex_key, unit = matched

    deal, price = format_price(price_raw)

    if unit.get("kind") == "shop":
        # 상가 카드 요약: [상가점포, '2025.08(2년차)', '계약56.19㎡ (전용48.92)', '2/2층']
        # → area_raw=사용승인 표기, floor_raw='계약56.19㎡ (전용48.92) 2/2층'
        spec = floor_raw.strip()
        mfloor = re.search(r"(\d+\s*/\s*\d+층)\s*$", spec)
        dong = ""
        floor = mfloor.group(1).replace(" ", "") if mfloor else ""
        direction = ""
        area_text = (spec[:mfloor.start()] if mfloor else spec).strip()
        marea = re.search(r"계약\s*(\d+)", area_text)
        area = int(marea.group(1)) if marea else None
        building = floor
        property_type = ptype  # '상가점포'
    else:
        dong = name[len(unit["name"].replace("(오피스텔)", "")):].strip() if name.startswith(
            unit["name"].replace("(오피스텔)", "")) else name.split()[-1]
        area, area_text = parse_area(area_raw)
        floor, direction = parse_floor(floor_raw)
        building = " ".join(x for x in (dong, floor) if x)

        property_type = "분양권" if ptype == "아파트분양권" else ptype

    date_s = date.strip().replace(".", "-")
    if re.match(r"^\d{4}-\d{1,2}-\d{1,2}$", date_s):
        y, mo, d = date_s.split("-")
        date_s = f"{y}-{int(mo):02d}-{int(d):02d}"

    return {
        "id": article_no,
        "naverArticleNo": article_no,
        "naverUrl": DETAIL_URL.format(id=article_no),
        "complex": complex_key,
        "unit": unit["code"],
        "unitLabel": unit["label"],
        "propertyType": property_type,
        "deal": deal,
        "price": price,
        "area": area,
        "areaText": area_text,
        "dong": dong,
        "floor": floor,
        "direction": direction,
        "building": building,
        "desc": desc.strip(),
        "listedAt": date_s,
        "checkType": check.strip(),
        "broker": BROKER_NAME,
    }


# ---------- 덤프 파싱 ----------

def load_raw_dir(raw_dir: Path) -> list[dict]:
    rows = []
    seen = set()
    files = sorted(raw_dir.glob("rows_*.txt")) or sorted(raw_dir.glob("*.txt"))
    for path in files:
        for line in path.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            item = to_listing(line.rstrip("\n").split("|"))
            if item and item["id"] not in seen:
                seen.add(item["id"])
                rows.append(item)
    return rows


# ---------- Playwright 실시간 수집 (한국 네트워크에서 직접 열 때) ----------

LIVE_EXTRACT_JS = r"""
() => {
  const cards = [...document.querySelectorAll('li[data-sentry-component="ArticleCard"]')];
  function row(c, i) {
    const links = [...c.querySelectorAll('a')];
    const more = links.find(a => /매물 보러가기/.test(a.textContent || ''));
    const id = (/\/articles\/(\d+)/.exec(more && more.href || '') || [])[1] || '';
    const name = ((c.querySelector('[data-testid="article-card-name"]') || c.querySelector('._4rknnG_name') || {}).textContent || '').trim();
    let price = ((c.querySelector('[data-testid="article-card-price"]') || c.querySelector('._4rknnG_price') || {}).textContent || '').trim()
      .replace(/변동\s*(상승|하락)내역 보기/, '');
    const sum = [...c.querySelectorAll('[data-testid="article-card-summary"]')].map(x => x.textContent.trim());
    const p = c.querySelector('p');
    const lis = [...c.querySelectorAll('li')].map(x => x.textContent.trim());
    const ct = lis.find(x => /^(집주인|현장|소유자)$/.test(x)) || '';
    const cd = (lis.find(x => /^확인매물 /.test(x)) || '').replace('확인매물 ', '');
    const out = ((links.find(a => /out-link-bridge/.test(a.href)) || {}).textContent || '').trim();
    const desc = p ? p.textContent.replace(/^"|"$/g, '').trim() : '';
    return [i + 1, id, name, price, sum[0] || '', sum[1] || '', (sum[2] || '') + ' ' + (sum[3] || ''),
            ct, cd, desc, out].join('|');
  }
  return cards.map(row);
}
"""


def collect_live(timeout_ms: int = 120000) -> list[dict]:
    """fin.land 중개사 상세 페이지를 열어 카드가 끝까지 로드될 때까지 읽는다."""
    try:
        from playwright.sync_api import sync_playwright
    except ImportError as exc:  # pragma: no cover
        raise SystemExit("Playwright가 필요합니다: pip install playwright && playwright install chromium") from exc

    with sync_playwright() as p:
        browser = p.chromium.launch()
        env = browser.new_context(viewport={"width": 1920, "height": 945}, locale="ko-KR")
        page = env.new_page()
        page.goto(REALTOR_URL, wait_until="domcontentloaded", timeout=timeout_ms)
        page.wait_for_selector('li[data-sentry-component="ArticleCard"]', timeout=timeout_ms)

        last = -1
        idle_rounds = 0
        for _ in range(60):
            n = page.evaluate("() => document.querySelectorAll('li[data-sentry-component=\"ArticleCard\"]').length")
            if n == last:
                idle_rounds += 1
                if idle_rounds >= 2:
                    break
            else:
                idle_rounds = 0
            last = n
            # 창 스크롤이 아니라 내부 목록 패널을 End 키로 내린다.
            page.keyboard.press("End")
            time.sleep(1.2)

        rows = page.evaluate(LIVE_EXTRACT_JS)
        browser.close()
    return rows


# ---------- 저장 ----------

def build_payload(listings: list[dict], generated_at: str | None = None) -> dict:
    if generated_at is None:
        now = dt.datetime.now(dt.timezone(dt.timedelta(hours=9)))
        generated_at = now.strftime("%Y-%m-%dT%H:%M:%S+09:00")

    # 최신 등록(확인)순. 같은 날짜는 네이버 중개사 페이지의 기본(랭킹) 순서를 유지한다.
    ordered = sorted(listings, key=lambda x: x.get("listedAt") or "", reverse=True)

    counts = {}
    for key, conf in COMPLEXES.items():
        unit_counts = {u["code"]: 0 for u in conf["units"]}
        for row in ordered:
            if row["complex"] == key:
                unit_counts[row["unit"]] = unit_counts.get(row["unit"], 0) + 1
        counts[key] = {
            "total": sum(unit_counts.values()),
            "units": unit_counts,
        }

    return {
        "generatedAt": generated_at,
        "source": "네이버 부동산 더루트공인중개사사무소 중개사 상세 페이지 매물",
        "sourceUrl": REALTOR_URL,
        "detailUrl": DETAIL_URL,
        "note": "네이버 부동산 중개사 상세 페이지(fin.land.naver.com/realtors/Q6ZnGWXcEO)에 등록된 "
                "더루트공인중개사사무소 매물만 수집했습니다. 타사 매물은 포함되지 않으며, "
                "각 매물 카드는 네이버 부동산의 해당 매물 상세 페이지로 연결됩니다.",
        "complexes": COMPLEXES,
        "counts": counts,
        "listings": ordered,
    }


def main() -> int:
    ap = argparse.ArgumentParser(description="네이버 부동산 더루트 중개사 매물 → data/listings.json")
    ap.add_argument("--raw-dir", help="카드 덤프(rows_*.txt) 디렉터리")
    ap.add_argument("--live", action="store_true", help="Playwright로 fin.land 중개사 페이지를 직접 읽기")
    ap.add_argument("--out", default=str(OUT_PATH), help="출력 JSON 경로")
    ap.add_argument("--dry-run", action="store_true", help="파일 쓰지 않고 결과만 출력")
    args = ap.parse_args()

    if args.live:
        raw_rows = collect_live()
        listings = []
        seen = set()
        for line in raw_rows:
            item = to_listing(line.split("|"))
            if item and item["id"] not in seen:
                seen.add(item["id"])
                listings.append(item)
    elif args.raw_dir:
        listings = load_raw_dir(Path(args.raw_dir))
    else:
        ap.error("--raw-dir 또는 --live 중 하나를 지정하세요")

    payload = build_payload(listings)

    for key, conf in COMPLEXES.items():
        print(f"{key:8s}: {payload['counts'][key]['total']:3d}건 {payload['counts'][key]['units']}")
    print("합계:", len(payload["listings"]), "건")

    if args.dry_run:
        return 0

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(payload, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print("저장:", out)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

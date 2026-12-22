#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
더루트공인중개사사무소 아실(asil.kr) 회원 매물 → data/listings.json 생성 스크립트

대상 단지 (네이버 부동산 단지코드 = 아실 hscp_no)
  lotte    : 계양 롯데캐슬 파크시티
             177777 (1단지) / 179961 (2단지)
  winners  : 제일풍경채 계양 위너스카이
             167438 (1단지) / 167439 (2단지) / 167918 (1단지 오피스텔)

아실 회원 매물 페이지
  https://asil.kr/app/sale_of_member.jsp?os=pc&user=0&member=-27172
  → 페이지 내부에서 realty.asil.kr/api_asil/data_sale_of_member.aspx 를 호출해
    '더루트공인중개사사무소' 회원 매물만 20건씩(무한스크롤) 내려받는다.
  → 이 스크립트는 같은 API를 순차 호출(단지별 1건씩, 페이지당 20건)해 전체 매물을 모은다.
  → 응답에는 타사 매물이 섞이지 않는다(회원 번호 기준).

사용법
  python3 scripts/fetch_asil_listings.py                 # 아실 API에서 새로 받아 data/listings.json 저장
  python3 scripts/fetch_asil_listings.py --raw-dir DIR   # 오프라인 덤프(코드별 raw_<코드>.txt)로 재생성
  python3 scripts/fetch_asil_listings.py --dry-run       # 파일을 쓰지 않고 건수만 출력

주의
  - realty.asil.kr 은 해외 IP/데이터센터에서 접속이 막히는 경우가 있다.
    그럴 때는 한국 네트워크(사무실 PC 등)에서 실행하거나, 브라우저로 아실 회원 페이지에 접속해
    단지별 목록을 텍스트로 저장(--raw-dir 형식)한 뒤 재생성하면 된다.
  - 요청은 단지별로 순차(간격 0.4초) 실행하며, 과도한 병렬 요청을 보내지 않는다.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import sys
import time
from pathlib import Path

API_URL = "https://realty.asil.kr/api_asil/data_sale_of_member.aspx"
# 아실 회원 페이지 JS에 박혀 있는 내부 회원번호(더루트공인중개사사무소, member=-27172)
API_MEMBER = "52034"
MEMBER_URL = "https://asil.kr/app/sale_of_member.jsp?os=pc&user=0&member=-27172"
DETAIL_URL = "https://asil.kr/app/sale_info_cp.jsp?os=pc&user=0&offer={id}"

# 아실 회원 페이지 기본 필터값 (아파트·분양권·오피스텔 / 매매·전세·월세 모두)
DEALMODE = "A01,B01,B02,B03"
RLSTTYPE_CD = "A01,A04,B01,A03,B03,A02"  # 단지 선택 시 페이지가 보내는 값
TOTAL_PER_PAGE = 20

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
        ],
    },
}

ROOT = Path(__file__).resolve().parent.parent
OUT_PATH = ROOT / "data" / "listings.json"


# ---------- 값 변환 (아실 offer_parser.js 와 동일 규칙) ----------

def _num(v) -> str:
    if v is None:
        return ""
    return str(v).strip()


def format_money(v) -> str:
    """아실 parseMoney(): '80,098' → '8억98만', '38,000' → '3억8천', '5,000' → '5,000'"""
    money = _num(v)
    if not money:
        return ""
    if len(money) > 5:
        plain = money.replace(",", "")
        if not plain.isdigit():
            return money
        eog = plain[: len(plain) - 4].lstrip("0") or "0"
        won = plain[len(plain) - 4 :]  # 뒤 4자리(만원 단위)
        cheon = won[0]
        baeg = won[1:]
        if baeg == "000":
            return eog + "억" + ("" if cheon == "0" else cheon + "천")
        return eog + "억" + str(int(won)) + "만"
    return money


def format_price(item: dict) -> tuple[str, str]:
    """(거래유형명, 가격문자열)"""
    deal_cd = _num(item.get("DEALTYPE_CD"))
    if deal_cd == "A01":
        return "매매", format_money(item.get("DEAL_AMT"))
    if deal_cd == "B01":
        return "전세", format_money(item.get("WRRNT_AMT"))
    parts = []
    for v in (format_money(item.get("WRRNT_AMT")), _num(item.get("LEASE_AMT"))):
        if v and v != "0":
            parts.append(v)
    return "월세", "/".join(parts) + "만"


def format_type_label(item: dict) -> str:
    raw = _num(item.get("SUB_RLSTTYPE_NM"))
    label = (
        raw.replace("주택-", "")
        .replace("공장-", "")
        .replace("원룸-방", "원룸")
        .replace("아파트 분양권", "분양권")
        .replace("아파트분양권", "분양권")
    )
    if "건물-기타" not in raw:
        label = label.replace("건물-", "")
    if _num(item.get("HSCP_NO")) == "151148":
        label = "아파트"
    return label


def to_listing(item: dict, complex_key: str, unit: dict) -> dict:
    floor = _num(item.get("CORES_FLR_CNT_NM"))
    floor_text = (floor + "층") if floor else ""
    dong = _num(item.get("BDONG_NM"))
    dong_text = (dong + "동") if dong else ""
    building = " ".join(x for x in (dong_text, floor_text) if x)

    deal, price = format_price(item)
    m2_float = None
    try:
        m2_float = float(item.get("spc_v1"))
    except (TypeError, ValueError):
        pass
    area = int(m2_float) if m2_float else None

    photo = _num(item.get("PHTO_PATH"))
    if photo and not photo.startswith("http"):
        photo = "https://realty.asil.kr/" + photo.lstrip("/")

    try:
        photo_count = int(item.get("PHTO_CNT") or 0)
    except (TypeError, ValueError):
        photo_count = 0

    return {
        "id": _num(item.get("mm_uid")),
        "complex": complex_key,
        "unit": unit["code"],
        "unitLabel": unit["label"],
        "propertyType": format_type_label(item),
        "deal": deal,
        "price": price,
        "area": area,
        "areaText": (f"{area}㎡" if area else ""),
        "dong": dong_text,
        "floor": floor_text,
        "building": building,
        "desc": _num(item.get("FETR_DESC")).strip(),
        "listedAt": _num(item.get("SVC_DATE_STRT")),
        "photo": photo,
        "photoCount": photo_count,
    }


# ---------- 아실 API 수집 ----------

def fetch_unit(complex_key: str, unit: dict, timeout: int = 20, pause: float = 0.4) -> list[dict]:
    import urllib.parse
    import urllib.request

    hscp_no = unit["code"]
    rows: list[dict] = []
    offset = 0
    seen: set[str] = set()

    for _page in range(30):  # 안전장치: 최대 30페이지(600건)
        params = {
            "member": API_MEMBER,
            "oidx": 1,
            "oby": "down",
            "total": TOTAL_PER_PAGE,
            "dealmode": DEALMODE,
            "rlsttype_cd": RLSTTYPE_CD,
            "hscp_no": hscp_no,
            "last_mm_num": offset,
            "mm_uid": "",
        }
        url = API_URL + "?" + urllib.parse.urlencode(params, safe=",")
        req = urllib.request.Request(
            url,
            headers={
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                              "(KHTML, like Gecko) Chrome/120.0 Safari/537.36",
                "Referer": MEMBER_URL,
                "Accept": "application/json, text/javascript, */*; q=0.01",
            },
        )
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            data = json.loads(resp.read().decode("utf-8", errors="replace"))

        if not data.get("result"):
            break
        items = data.get("list_result") or []
        if not items:
            break

        added = 0
        for item in items:
            row = to_listing(item, complex_key, unit)
            if row["id"] and row["id"] not in seen:
                seen.add(row["id"])
                rows.append(row)
                added += 1
        if not added:
            break

        offset += TOTAL_PER_PAGE
        if not data.get("next_page"):
            break
        time.sleep(pause)

    return rows


# ---------- 오프라인 덤프 재생성 ----------
# raw_<hscp_no>.txt : 한 줄에
# uid|label|name|deal|price|area|building|desc|date|photoFile|photoCount

def parse_raw_file(path: Path, complex_key: str, unit: dict) -> list[dict]:
    out = []
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        f = line.split("|")
        if len(f) < 11:
            f += [""] * (11 - len(f))
        uid, label, _name, deal, price, area_s, building, desc, date, photo_file, pcnt = f[:11]
        area = None
        m = re.search(r"(\d+)", area_s)
        if m:
            area = int(m.group(1))
        photo = ""
        if photo_file:
            ym = photo_file[:6]
            if len(ym) == 6 and ym.isdigit():
                photo = f"https://realty.asil.kr/files_new_e/mm/{ym[:4]}/{ym[4:6]}/{photo_file}"
            else:
                photo = photo_file
        try:
            photo_count = int(pcnt or 0)
        except ValueError:
            photo_count = 0
        dong = floor = ""
        bparts = building.split()
        if bparts and bparts[0].endswith("동"):
            dong = bparts[0]
            floor = " ".join(bparts[1:])
        out.append({
            "id": uid.strip(),
            "complex": complex_key,
            "unit": unit["code"],
            "unitLabel": unit["label"],
            "propertyType": label.strip(),
            "deal": deal.strip(),
            "price": price.strip(),
            "area": area,
            "areaText": (f"{area}㎡" if area else area_s.strip()),
            "dong": dong,
            "floor": floor,
            "building": building.strip(),
            "desc": desc.strip(),
            "listedAt": date.strip(),
            "photo": photo,
            "photoCount": photo_count,
        })
    return out


def build_payload(all_listings: list[dict], generated_at: str | None = None) -> dict:
    if generated_at is None:
        now = dt.datetime.now(dt.timezone(dt.timedelta(hours=9)))
        generated_at = now.strftime("%Y-%m-%dT%H:%M:%S+09:00")

    counts = {}
    for key, conf in COMPLEXES.items():
        unit_counts = {u["code"]: 0 for u in conf["units"]}
        for row in all_listings:
            if row["complex"] == key:
                unit_counts[row["unit"]] = unit_counts.get(row["unit"], 0) + 1
        counts[key] = {
            "total": sum(unit_counts.values()),
            "units": unit_counts,
        }

    return {
        "generatedAt": generated_at,
        "source": "아실(asil.kr) 더루트공인중개사사무소 회원 매물",
        "sourceUrl": MEMBER_URL,
        "detailUrl": DETAIL_URL,
        "note": "아실에 등록된 더루트공인중개사사무소(회원번호 -27172) 매물만 수집했습니다. 타사 매물은 포함되지 않습니다.",
        "complexes": COMPLEXES,
        "counts": counts,
        "listings": all_listings,
    }


def main() -> int:
    ap = argparse.ArgumentParser(description="아실 더루트 회원 매물 → data/listings.json")
    ap.add_argument("--raw-dir", help="오프라인 덤프(raw_<코드>.txt) 디렉터리")
    ap.add_argument("--out", default=str(OUT_PATH), help="출력 JSON 경로")
    ap.add_argument("--dry-run", action="store_true", help="파일 쓰지 않고 결과만 출력")
    args = ap.parse_args()

    all_listings: list[dict] = []
    for key, conf in COMPLEXES.items():
        for unit in conf["units"]:
            if args.raw_dir:
                raw_path = Path(args.raw_dir) / f"raw_{unit['code']}.txt"
                if not raw_path.exists():
                    print(f"[skip] {raw_path} 없음", file=sys.stderr)
                    continue
                rows = parse_raw_file(raw_path, key, unit)
            else:
                rows = fetch_unit(key, unit)
            print(f"{key:8s} {unit['label']:6s} {unit['code']} : {len(rows):3d}건")
            all_listings.extend(rows)

    payload = build_payload(all_listings)
    print("합계:", len(all_listings), "건")
    for key, c in payload["counts"].items():
        print(f"  {key}: {c['total']}건 {c['units']}")

    if args.dry_run:
        return 0

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(payload, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print("저장:", out)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

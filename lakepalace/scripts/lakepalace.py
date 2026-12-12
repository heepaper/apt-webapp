"""잠실 레이크팰리스 1년치 매매 실거래가 조회 (국토부 API)
사용법: python3 lakepalace.py 인증키
"""
import sys, csv, datetime, urllib.parse, urllib.request
import xml.etree.ElementTree as ET

URL = "https://apis.data.go.kr/1613000/RTMSDataSvcAptTradeDev/getRTMSDataSvcAptTradeDev"
LAWD_CD = "11710"          # 송파구
APT = "레이크팰리스"
MONTHS = 12

def months_back(n):
    d = datetime.date.today().replace(day=1)
    for _ in range(n):
        yield d.strftime("%Y%m")
        d = (d - datetime.timedelta(days=1)).replace(day=1)

def fetch(key, ymd):
    q = urllib.parse.urlencode({"LAWD_CD": LAWD_CD, "DEAL_YMD": ymd,
                                "pageNo": 1, "numOfRows": 1000})
    url = f"{URL}?serviceKey={urllib.parse.quote(key, safe='')}&{q}"
    with urllib.request.urlopen(url, timeout=30) as r:
        root = ET.fromstring(r.read())
    code = root.findtext(".//resultCode")
    if code not in ("00", "000"):
        raise SystemExit(f"API 오류 {code}: {root.findtext('.//resultMsg')}")
    return root.iter("item")

def main():
    if len(sys.argv) < 2:
        raise SystemExit("사용법: python3 lakepalace.py 인증키")
    key, rows = sys.argv[1], []
    for ymd in months_back(MONTHS):
        for it in fetch(key, ymd):
            g = lambda t: (it.findtext(t) or "").strip()
            if APT not in g("aptNm"):
                continue
            rows.append({
                "계약일": f"{g('dealYear')}-{int(g('dealMonth')):02d}-{int(g('dealDay')):02d}",
                "단지": g("aptNm"),
                "전용면적": g("excluUseAr"),
                "층": g("floor"),
                "금액(만원)": int(g("dealAmount").replace(",", "")),
                "해제": "해제" if g("cdealType") else "",
            })
    rows.sort(key=lambda r: r["계약일"], reverse=True)
    with open("lakepalace.csv", "w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0]) if rows else ["계약일"])
        w.writeheader(); w.writerows(rows)
    for r in rows:
        print(r["계약일"], r["전용면적"] + "㎡", r["층"] + "층",
              f"{r['금액(만원)']:,}만", r["해제"])
    print(f"\n{len(rows)}건, lakepalace.csv 저장")

if __name__ == "__main__":
    main()

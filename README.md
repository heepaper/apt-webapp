# apt-webapp — 아파트 실거래가

국토교통부 아파트 매매 실거래가(공공데이터포털)를 보는 Cloudflare Workers 앱 두 개. 폴더마다 따로 배포한다.

| 폴더 | Worker | 하는 일 | 배포 |
|---|---|---|---|
| [`region/`](region/) | `apt-realprice` | 시군구를 골라 최근 거래·단지별 시세 추이·지역 추이. 요청 때 받아 KV 캐시, 비밀번호 로그인. Stocks_Sumary_webapp `Stock-Cloudflare` 구조 | main 푸시 때 GitHub Actions(`.github/workflows/deploy-region.yml`) |
| [`lakepalace/`](lakepalace/) | `apt-webapp` | 잠실 레이크팰리스 한 단지. 매일 Cron으로 받아 D1에 누적, 평형별 시세선 | 수동(`npm run deploy`) |

- `region/` 구조·진입점·테스트 포인트: [region/ARCHITECTURE.md](region/ARCHITECTURE.md)
- `lakepalace/` 구조: [lakepalace/README.md](lakepalace/README.md)

두 앱 모두 같은 공공데이터포털 인증키("국토교통부_아파트 매매 실거래가 상세 자료" 활용신청)를 쓴다.

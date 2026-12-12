# lakepalace — 잠실 레이크팰리스 (Cloudflare Worker `apt-webapp`)

> 2026-12-12 저장소 루트에서 `lakepalace/`로 옮김. 아래 명령은 모두 이 폴더 안에서 실행.

잠실 레이크팰리스 매매 실거래가를 보는 Cloudflare Worker 앱이에요.
GitHub 저장소와 Cloudflare Worker 이름은 `apt-webapp`, D1 데이터베이스 이름은 `apt-webapp-db`예요.

국토교통부 아파트 매매 실거래가 API에서 매일 거래를 받아 Cloudflare D1에 쌓고,
평형별 시세선 그래프와 최근 거래 표를 보여주는 Worker예요.

- **받기:** 매일 한국 시간 오전 7시(Cron `0 22 * * *` UTC)에 최근 3개월을 다시 받아요.
  계약 후 30일 안에 신고되고 해제 신고도 늦게 들어오기 때문에, 받은 달은 통째로 바꿔서
  늦은 신고와 해제가 그대로 반영되고 중복이 생기지 않아요.
- **저장:** D1 `trades` 테이블 (계약일, 단지, 동, 전용면적, 층, 금액(만원), 해제 여부).
- **보기:** `/` 시세 페이지. 평형별 월 중위가 선(시세선)과 개별 거래 점, 1년/3년/전체 보기, 최근 30건 표.

## API

| 경로 | 설명 |
|---|---|
| `GET /api/trades?from=2024-01-01&area=84&limit=200` | 거래 목록 (최신순). `area`는 전용면적 정수부(84.82㎡ → 84) |
| `GET /api/summary?from=2024-01-01` | 평형별 월 중위가와 마지막 갱신 기록 (해제 거래 제외) |
| `POST /api/refresh?months=36&from=202512` | 수동 갱신. `Authorization: Bearer <ADMIN_TOKEN>` 필요. 한 번에 최대 36개월 |

## 설정 (wrangler.jsonc 의 vars)

| 이름 | 기본값 | 설명 |
|---|---|---|
| `LAWD_CD` | `11710` | 법정동코드 앞 5자리 (송파구) |
| `APT_NAME` | `레이크팰리스` | 단지 이름에 이 글자가 들어간 거래만 저장 |
| `UMD_NAME` | `잠실동` | 법정동 이름으로 한 번 더 거르기. 비우면 안 거름 |
| `REFRESH_MONTHS` | `3` | 매일 다시 받는 개월 수 |
| `MOLIT_URL` | 국토부 상세 API 주소 | 바꿀 일은 거의 없어요 |

비밀값 `MOLIT_KEY`(공공데이터포털 인증키)와 `ADMIN_TOKEN`은 코드나 설정 파일에 넣지 말고
`wrangler secret put` 으로 넣어요.

## 처음 배포하기

1. [공공데이터포털](https://www.data.go.kr/data/15126468/openapi.do)에서 "국토교통부_아파트 매매 실거래가 상세 자료"를 활용 신청하고 일반 인증키를 받아요.
   **Decoding** 키를 쓰세요. 코드가 주소에 넣을 때 알아서 인코딩해요.
2. 저장소를 받아 설치하고 로그인해요.
   ```sh
   git clone https://github.com/heepaper/apt-webapp.git
   cd apt-webapp/lakepalace
   npm install
   npx wrangler login
   ```
3. D1 데이터베이스를 만들고 나온 `database_id`를 `wrangler.jsonc`에 넣어요.
   ```sh
   npx wrangler d1 create apt-webapp-db
   npm run db:init:remote
   ```
4. 비밀값 넣기
   ```sh
   npx wrangler secret put MOLIT_KEY
   npx wrangler secret put ADMIN_TOKEN
   ```
5. 배포
   ```sh
   npm run deploy
   ```
6. 지난 거래 채우기 (3년치). 응답의 `sampleFields`로 API 응답 항목 이름이 코드와 맞는지 확인하세요.
   ```sh
   curl -X POST -H "Authorization: Bearer <ADMIN_TOKEN>" \
     "https://apt-webapp.<내-서브도메인>.workers.dev/api/refresh?months=36"
   ```
   더 오래된 기간은 `from`으로 이어서 받아요. 예: `?months=36&from=202212`

## 로컬에서 돌려 보기

```sh
cp .dev.vars.example .dev.vars   # 인증키 넣기
npm run db:init:local
npm run dev                      # http://localhost:8787
npm run check                    # 타입 검사
```
로컬 Cron 실행: `npx wrangler dev --test-scheduled` 후 `curl "http://localhost:8787/__scheduled?cron=0+22+*+*+*"`

## 확인이 필요한 부분

공공데이터포털 소개 페이지에는 기본 주소와 요청 변수(`serviceKey`, `LAWD_CD`, `DEAL_YMD`, `pageNo`, `numOfRows`)만 나와 있어요.
메서드 경로 `getRTMSDataSvcAptTradeDev`와 응답 항목 이름(`aptNm`, `excluUseAr`, `floor`, `dealAmount`,
`dealYear`, `dealMonth`, `dealDay`, `cdealType`, `cdealDay`, `aptDong`, `umdNm`, `dealingGbn`)은 추정이에요.
첫 수동 갱신 결과의 `sampleFields`가 다르면 `src/molit.ts`의 `toTrade`에서 이름만 바꾸면 돼요.

## 파일

- `src/index.ts` 라우팅, Cron, 수동 갱신
- `src/molit.ts` 국토부 API 호출과 XML 해석
- `src/db.ts` D1 저장(달 단위 교체)과 조회, 월 중위가 계산
- `src/page.ts` 시세 그래프 페이지 (Chart.js)
- `schema.sql` D1 테이블
- `scripts/lakepalace.py` 인증키만 넣고 1년치를 CSV로 받는 파이썬 스크립트
- `docs/research.md` 실거래가 조회 방법, API 정리, 조사한 거래 기록

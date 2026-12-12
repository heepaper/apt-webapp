# region 구조 (Cloudflare Workers `apt-realprice`)

코드가 어디서 시작하고, 무엇이 무엇을 부르고, 어디를 시험하는지 정리한 문서. 화면 기능·설정 방법은 [README.md](README.md).

```
브라우저(public/)                       Worker(src/)                         공공데이터포털
index.html ─▶ app.js ─fetch─▶ /api/* ─▶ index.js ─▶ session.js(로그인)
                │                          └─▶ molit.js getMonthText ─KV 없을 때─▶ apis.data.go.kr
                └─ calc.js(계산)                       └─ KV APT_CACHE(시군구x월 하나당 키 하나)
localStorage: 관심 지역·그룹·테마·마지막 지역
```

## 1. 진입점

### 서버 — `src/index.js` `export default { fetch }`
`wrangler.toml`의 `main`. 정적 파일은 Cloudflare가 `public/`에서 바로 내보내고(`[assets]`), **`/api/*`만** 이 함수로 온다(`run_worker_first`).

| 경로 | 메서드 | 로그인 | 하는 일 | 주요 응답 |
|---|---|---|---|---|
| `/api/login` | POST(JSON) | - | 비밀번호 확인 → 90일 쿠키. IP당 1분 5번, 맞는 시도도 셈(`LOGIN_LIMITER`) | 200 / 401 틀림 / 415 JSON 아님 / 429 |
| `/api/logout` | POST | - | 쿠키 지우기 | 200 |
| `/api/me` | GET | 필요 | 로그인 확인 + 서비스키 설정 여부 | `{ok, keyConfigured}` / 401 `login_required` / 503 `access_not_configured` |
| `/api/trades?lawd=&ym=` | GET | 필요 | 시군구 5자리 x 계약월(YYYYMM) 하나의 거래 | `{ok, cached, lawd, ym, fetchedAt, service, totalCount, dropped, truncated, rows}` / 400 / 503 `key_not_configured` / 502 공공데이터포털 오류 / 504 `timeout` |

- `handleTrades` → `molit.getMonthText`(KV 확인) → 없으면 `fetchMonth`(상세 자료 → 거절되면 기본 자료, https → **연결 실패일 때만** 그 요청 한 번 http(시간 초과는 504), 1,000건씩 최대 10쪽) → `toRows` → KV 저장(최근 3개월 12시간, 그 이전 30일, 0건·잘린 달 6시간).
- 처리 못 한 오류도 `fetch`의 바깥 `try`가 JSON 500(`internal`)으로 바꾼다(Cloudflare 오류 페이지 대신).
- 응답 몸통은 KV에 저장된 JSON 문자열 앞에 `ok`·`cached`만 붙인 것(다시 해석하지 않아 CPU 절약).
- `index.js`가 내보내는 이름은 모두 진입점으로 보이므로 상수·도우미는 `molit.js`/`session.js`에 둔다.
- `ALLOW_NO_ACCESS=1`(로컬 전용)이면 비밀번호 없이 통과, `MOLIT_ORIGIN`(로컬 전용)이면 가짜 API 서버로 요청.

### 화면 — `public/index.html` → `app.js`
- `index.html` `<head>`의 짧은 인라인 스크립트가 **가장 먼저** 테마(`aptTheme`)를 `<html data-theme>`에 적용(깜빡임 방지).
- 그다음 `defer`로 Chart.js(CDN, SRI) → `regions.js`(`window.REGIONS`) → `calc.js`(`window.AptCalc`) → `app.js`.
- `app.js` `DOMContentLoaded`: `applyTheme` → `migrateComplexFavs` → `fillSido`/`fillSgg` → `bind`(이벤트 연결) → **`start()`**.
- `start()`: `/api/me` → 401이면 로그인 화면(`showLogin`), 아니면 `showApp` 후 마지막 지역(`aptLast`)을 `loadRegion`.

### 배포 — `.github/workflows/deploy-region.yml`(저장소 루트)
`main`에 `region/**` 변경이 푸시되거나 수동 실행 → `npm ci` → `npm test` → (Cloudflare 비밀값이 있으면) `wrangler deploy --secrets-file`. 테스트가 실패하면 배포하지 않는다.

### 도구 — `tools/check_reference.mjs`
배포된 사이트에 로그인해 송파구 2026-01~11월을 받고, 레이크팰리스 84㎡ 거래를 `tools/reference_lakepalace_84.json`(16건)과 맞춰 본다. 실제 API 해석이 맞는지 보는 유일한 자동 확인.

## 2. 파일별 역할

| 파일 | 역할 | 바꿀 때 주의 |
|---|---|---|
| `src/index.js` | 라우팅, 로그인 확인, 오류 → JSON | 새 API는 `checkAccess` 뒤에 |
| `src/molit.js` | 공공데이터포털 호출·XML 해석·정규화·KV 캐시 | 행 모양을 바꾸면 `CACHE_VERSION`을 올릴 것(옛 캐시 무시) |
| `src/session.js` | 비밀번호 비교(상수 시간)·HMAC 쿠키 | 비밀번호를 바꾸면 모든 쿠키 무효 |
| `public/calc.js` | 계산(금액 표기·중앙값·평형·필터·단지 묶기·월별·기간 최고·관심 그룹 담기/빼기) | **DOM 없음** - 브라우저·Node 테스트 공용. 계산은 여기에 넣고 테스트 |
| `public/app.js` | 화면 상태·그리기·이벤트·그래프(Chart.js)·localStorage | 테스트 없음 - 아래 4절 수동 확인 |
| `public/regions.js` | 시군구 코드표 `[코드, 시도, 시군구, 메모?]` | README "시군구 코드" 참고 |
| `public/index.html`, `app.css` | 화면 뼈대, 라이트/다크 변수 | 색은 CSS 변수(`--accent` 등) - 그래프도 이 값을 읽음 |

### 거래 행 모양(`molit.normalizeItem` → `calc.js` 전체가 이 모양을 씀)
`{ d:'2026-11-03', u:법정동, a:단지명, j:지번, ar:전용㎡, f:층, p:만원, by:건축년도, k:단지키, s?:aptSeq, dn?:동, x?:해제일|'해제', g?:1(직거래), rg?:등기일 }`
- `k`: 두 서비스 공통 `시군구|법정동|지번|단지명`(캐시 `v2`부터). `s`: 상세 자료의 `aptSeq` - 캐시 `v1` 때 저장된 관심 그룹 항목(`k`가 aptSeq)을 `calc.matchItem`이 이걸로 맞춘다.
- 평형(면적 타입) = `Math.floor(ar)`(84.97 → 84).

### 화면 상태(`app.js` `state`)와 저장소
- `state.rows`: 지금 지역의 기간 전체 거래. `monthMem['lawd:ym']`: 받은 달 자료를 탭 안에서 10분 재사용(관심 그룹이 다른 구를 받을 때 공유). `inflight['lawd:ym']`: 받는 중인 요청 - 지역 조회와 그룹이 같은 달을 동시에 요청해도 한 번만.
- 관심 그룹은 자료가 10분 지나 만료되면 탭을 열 때 다시 받는다(받는 중이면 기다림, 실패한 달은 10분 안에는 "다시 불러오기" 링크로만).
- localStorage 키: `aptFavs`(관심 지역), `aptGroups`(관심 그룹 `[{id,name,items:[{lawd,k,a,t}]}]`, `t=null`은 전체 평형), `aptLast`(마지막 지역·기간), `aptChartOn`(그래프 켜기), `aptTheme`(`auto|light|dark`).
- 화면 상수: `PAGE`(표 한 번에 200줄), `MEM_TTL`, `SERIES_COLORS`(8색 = 그룹 최대 8개, `calc.GROUP_MAX`), `LOAN_LINE`(25억 대출 기준선).

## 3. 자동 테스트 (`npm test` = `node --test test/*.test.js`)

가짜 XML은 `test/fixtures.js`(`item`, `tradeXml`, `gatewayError`, `fakeKv`). 네트워크는 `fetchImpl`을 넘겨 가짜로 바꾼다.

| 테스트 | 확인하는 것 | 깨지면 의심할 곳 |
|---|---|---|
| `worker.test.js` 응답 해석 | 정상·여러 건·특수문자, 게이트웨이 오류 코드(20/22/30) 분류 | `parseResponse` |
| 거래 정규화 | 콤마 금액·면적·날짜·해제·직거래·단지키 | `normalizeItem` |
| 항목 이름이 다르면 오류 | 쓸 수 있는 행 0개 → 받은 항목 이름을 담은 `bad_response`, 한글 태그 | `toRows`, 태그 정규식 |
| 서비스키 인코딩 | 인코딩·디코딩 키 모두 한 번만 인코딩 | `encodeServiceKey` |
| 계약월 검사 | 2006년~이번 달(한국 시간), 최근 3개월 판정 | `validYm`, `isRecentMonth` |
| 로그인 없으면 401 | 비밀번호 미설정 503, 정적 파일은 공개 | `checkAccess` |
| 로그인 | 맞으면 쿠키, 틀리면 401, JSON 아니면 415 | `handleLogin`, `session.js` |
| 로그인 몸통 이상 | `null`·숫자 몸통도 401, 처리 못 한 오류는 JSON 500 | `handleLogin`, `fetch` 바깥 `try` |
| `/api/trades` 입력 검사 | 잘못된 코드·월 400, 서비스키 없음 503 | `handleTrades` |
| 여러 쪽·캐시 | 1,000건 넘으면 다음 쪽, 두 번째 요청은 API를 안 부름 | `fetchAllPages`, `getMonthText` |
| 서비스·https 대체 | 상세 자료 거절 → 기본 자료, https 연결 실패 → 그 요청만 http(다음 요청은 다시 https) | `fetchMonth`, `fetchPage` |
| 시간 초과 | http로 넘기지 않음(키 평문 전송 방지), 504 `timeout`, 캐시 안 함 | `fetchPage` `isTimeout` |
| 0건·잘린 달 | 0건은 6시간 캐시, 1만 건 넘으면 `truncated`(빠진 건수) + 6시간 | `fetchAllPages`, `getMonthText` |
| 키 오류 | 사용자에게 그대로, 캐시에 안 넣음 | `MolitError` 처리 |
| `calc.test.js` 금액·중앙값·평형 | `23억 5,000`, 평당가, 84.97 → 84 | `formatPrice`, `areaType` |
| 계약월 목록 | 한국 시간, 해 넘김 | `ymList` |
| 필터 | 해제 제외 기본, 면적 구간 경계, 단지명만 검색(띄어쓰기 무시), 평형 하나 | `filterDeals` |
| 단지 묶기·월별·기간 최고 | 해제 제외, 같은 단지·평형 최고가 갱신만 표시 | `groupComplexes`, `monthlySeries`, `markHighs` |
| 관심 그룹 | 새 그룹·담기·중복·최대 8개·빼기·원본 불변·`matchItem`(예전 aptSeq 항목도) | `addGroupItem`, `removeGroupItem`, `matchItem` |

**새 기능을 넣을 때**: 계산은 `calc.js`에 넣고 `calc.test.js`에, API 동작은 `worker.test.js`에(가짜 `fetchImpl`·`fakeKv`) 테스트를 더한다.

## 4. 수동 확인 지점 (자동 테스트가 없는 곳)

로컬: 가짜 API 서버(`test/fixtures.js`의 `tradeXml`로 XML을 내주는 작은 http 서버)를 띄우고 `.dev.vars`에 `LOGIN_PASSWORD`, `MOLIT_SERVICE_KEY=dummy`, `MOLIT_ORIGIN=http://127.0.0.1:<포트>` → `npx wrangler dev` → 브라우저(PC 폭 1100, 휴대폰 폭 390)로 확인. 콘솔에 오류가 없어야 한다(로그인 전 `/api/me` 401 한 번은 정상).

| 화면 | 확인할 것 |
|---|---|
| 로그인 | 틀린 비밀번호 메시지, 맞으면 마지막 지역 자동 조회, 로그아웃 |
| 지역 조회 | 진행 표시(n/12개월), 두 번째 조회는 "캐시 12/12", 실패 달은 "다시 시도" |
| 최근 거래 | 필터 없으면 그래프 숨김+안내 / 평형 하나만 → 단지별 색 그래프 / 단지명+평형 → 한 단지 그래프 + "☆ 그룹에 담기" / 단지명 바꿔도 평형 유지 / 해제 포함 / 더 보기 |
| 단지별 | 정렬 4가지, 단지 열기 → 평형 버튼·통계·그래프·표, ★(그룹에 있는 단지) |
| 관심 그룹 | 담기 창(평형·새 그룹 이름), 중복 "이미 담겨 있습니다", 그룹 탭 색별 그래프·표 색 점, 항목 ×, 이름 바꾸기·삭제, 기간 바꾸면 다시 받기(같은 달 중복 요청 없음), 다른 구 단지 섞기, 10분 넘게 다른 탭에 있다 돌아와도 비지 않음 |
| 그래프 | 켜기/끄기가 모든 화면에 같이 적용·새로고침 후 유지, 25억 기준선(거래가 18~32억 근처일 때만) |
| 테마 | 자동 → 라이트 → 다크 순환, 새로고침 후 유지(깜빡임 없음), 바꾸면 그래프 색도 바뀜 |
| 지역 추이 | 막대+선, 최근 2개월 "신고 중" |

## 5. 운영 확인 지점

| 언제 | 무엇 | 방법 |
|---|---|---|
| 배포마다 | Actions 테스트·배포 단계 성공 | GitHub Actions "Deploy apt-realprice" |
| 배포 직후 | 화면 200, `/api/me` 로그인 없이 401, 새 코드가 올라갔는지 | `curl -s <주소>/app.js \| grep <새 이름>` |
| 첫 배포·API 변경 의심 때 | 실제 응답 해석(항목 이름·금액·층·날짜) | `APT_PASSWORD=… node tools/check_reference.mjs <주소>` → "일치 16건" |
| 화면에 `bad_response` | 공공데이터포털 항목 이름 변경 | 메시지의 항목 이름으로 `normalizeItem` 수정, `CACHE_VERSION` 올림 |
| 거래가 아주 많은 달이 실패 | 무료 플랜 CPU 10ms 초과 가능(1,000건 해석 ≈ 5ms) | Cloudflare 대시보드 Workers 로그에서 CPU 초과 확인 |

### 아직 확인 못 한 것
- 실제 공공데이터포털 키로 받은 데이터(로그인 비밀번호가 필요해 `check_reference.mjs`를 아직 못 돌림).
- 거래가 매우 많은 달(예: 2020~2021년 노원구)의 CPU 시간.
- 2026년 신설 구 코드(화성시 일반구, 인천 제물포·영종·검단구).

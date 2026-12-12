# region — 지역 전체 아파트 실거래가 (Cloudflare Workers `apt-realprice`)

국토교통부 아파트 매매 실거래가(공공데이터포털)를 지역별로 받아 보는 화면. 구조는 Stocks_Sumary_webapp의 `Stock-Cloudflare`와 같다
— 정적 화면(`public/`)은 Cloudflare가 바로 내보내고 `/api/*`만 Worker 코드, 비밀번호 로그인, main 푸시 때 GitHub Actions 배포.

```
브라우저 ──비밀번호 로그인──▶ apt-realprice ──(KV에 없을 때만)──▶ apis.data.go.kr 아파트 매매 실거래가
             /api/trades?lawd=시군구&ym=계약월  ◀── KV APT_CACHE(시군구x월 하나당 키 하나)
```

## 화면
- **지역 선택**: 시도 → 시군구, 기간(3개월~5년). ☆로 관심 지역, 단지 화면의 ☆로 관심 단지(이 브라우저 localStorage). 마지막으로 본 지역은 다음에 열 때 바로 조회
- **최근 거래**: 계약일 순. 단지·동 검색, 면적대(60㎡ 이하/60~85/85~135/135 초과), 해제 거래 포함 여부. 표시: 해제(취소선)·직거래·**기간 최고**(같은 단지·같은 면적 타입에서 조회 기간 안의 이전 최고가를 넘은 거래)
- **단지별**: 거래 많은 순/최근 거래 순/평당가 순/이름순. 단지를 누르면 면적 타입(전용㎡ 소수점 버림, 84.97 → 84)별로 최근·최고·최저·거래 수, 거래 점 + 월 중앙값 선 차트, 거래 목록
- **지역 추이**: 월별 거래 건수(막대)와 전용 평당가 중앙값(선). 최근 2개월은 "신고 중"(계약 후 30일 안에 신고 - 건수가 더 늘어난다)
- 평은 **전용면적 기준**(㎡÷3.3058). 흔히 말하는 "34평"(공급면적)과 다르다(전용 84㎡ ≈ 25평)

## 데이터
- 서비스: **국토교통부_아파트 매매 실거래가 상세 자료**(`RTMSDataSvcAptTradeDev`, 단지 일련번호·동·등기일 포함)를 먼저 부르고, 활용신청이 안 돼 거절되면 **기본 자료**(`RTMSDataSvcAptTrade`)로. 둘 중 하나만 신청해도 된다(상세 권장)
- 요청 하나 = 시군구 x 계약월 하나. 화면이 기간만큼 나눠서 4개씩 동시에 요청(무료 플랜 CPU 10ms - 한 달 1,000건 해석이 약 5ms)
- KV 캐시: 최근 3개월은 12시간, 그 이전 달은 30일. 처음 보는 지역·달에만 KV를 쓴다(무료 쓰기 하루 1,000번은 같은 계정의 stock-* Worker와 공유)
- 공공데이터포털 호출 한도(개발계정 하루 1만 번)는 캐시 덕에 거의 닿지 않는다. 5년 조회 = 60번
- https가 막히면 http로 다시(공공데이터포털은 둘 다 받음)
- 단지 구분: 상세 자료면 `aptSeq`, 기본 자료면 시군구+법정동+지번+단지명
- 계약일·금액·면적 중 하나라도 없는 행은 버리고 응답의 `dropped`에 센다. 거래가 왔는데 **하나도 못 쓰면** 받은 항목 이름을 담은 오류(`bad_response`) - 항목 이름이 바뀐 것이므로 `src/molit.js` `normalizeItem`을 고칠 것
- 동(`aptDong`)은 소유권 이전 등기가 끝난 거래에만 붙는다(공공데이터포털 안내) - 최근 거래는 비어 있는 게 정상

### 시군구 코드(`public/regions.js`)
- 출처: PublicDataReader(MIT)의 법정동코드 표(2022-09 기준)에서 시군구 단위만 + 이후 **확실한 변경만** 손으로 반영: 강원특별자치도(42→51), 전북특별자치도(45→52), 군위군(경북→대구 27720), 부천시 일반구(41192·41194·41196), 세종(36110), 출장소 코드 제외
- **2026년 신설 구는 코드를 확인 못 해 목록에 없다**: 화성시 일반구(만세·효행·병점·동탄, 2026-02), 인천 제물포·영종·검단구(2026-07). 화면의 "코드 직접 입력"에 행정표준코드관리시스템의 법정동코드 앞 5자리를 넣으면 조회된다. 확인되면 `regions.js`에 추가하고 옛 코드(화성시 41590, 인천 중구 28110·동구 28140·서구 28260)의 메모를 고칠 것

## 처음 한 번 설정
1. **공공데이터포털**(data.go.kr) 로그인 → "국토교통부_아파트 매매 실거래가 상세 자료" 활용신청(자동 승인, 반영까지 1~2시간 걸릴 수 있음) → 마이페이지에서 **일반 인증키** 확인. 인코딩·디코딩 키 어느 쪽을 넣어도 된다
2. **GitHub Secrets**(이 저장소 Settings → Secrets and variables → Actions)
   - `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`: Stocks_Sumary_webapp에 넣은 것과 같은 값
   - `MOLIT_SERVICE_KEY`: 1번 인증키
   - `APT_LOGIN_PASSWORD`: 화면 로그인 비밀번호(없으면 데이터는 잠긴 채로 배포)
3. **배포**: Actions → Deploy apt-realprice → Run workflow(이후로는 `region/`이 바뀐 main 푸시 때 자동). KV는 첫 배포 때 자동 생성
4. 주소: `https://apt-realprice.heepaper-bd3.workers.dev`
5. **실제 API로 해석 확인**(첫 배포 뒤 한 번): `APT_PASSWORD=<비밀번호> node tools/check_reference.mjs https://apt-realprice.heepaper-bd3.workers.dev`
   — 송파구 2026-01~11월을 받아 레이크팰리스 전용 84㎡ 거래를 `tools/reference_lakepalace_84.json`(16건, `lakepalace/docs/research.md`의 리치고 기록)과 맞춰 본다. "일치 16건"이면 항목 이름·금액·층·날짜 해석이 맞다. 받은 쪽에만 있는 건은 늦은 신고일 수 있음
- 로그인: 맞으면 이 기기에 90일 쿠키(HttpOnly·Secure·SameSite=Strict), 비밀번호를 바꾸면 기존 로그인이 모두 풀림. 틀린 시도는 IP당 1분 5번

## 오류 메시지
| 화면 메시지 | 뜻 |
|---|---|
| 등록되지 않은 서비스키 (30) | 키 오타, 또는 활용신청 직후 아직 반영 전(1~2시간) |
| 서비스 접근 거부 (20) | 두 서비스 모두 활용신청이 안 됨 |
| 한도 초과 (22) | 오늘 호출 한도 소진 - 내일 다시, 또는 운영계정 신청 |
| 서비스키가 설정되지 않았습니다 | GitHub Secrets `MOLIT_SERVICE_KEY` 없이 배포됨 |

## 개발
```
cd region
npm install
npm test     # Worker(로그인·입력 검사·응답 해석·여러 쪽·캐시·서비스/https 대체·키 오류) + 화면 계산
printf 'LOGIN_PASSWORD=local-pass\nMOLIT_SERVICE_KEY=<인증키>\n' > .dev.vars
npx wrangler dev     # http://localhost:8787
```
- 인증키 없이 화면만 보려면 가짜 API 서버를 띄우고 `.dev.vars`에 `MOLIT_ORIGIN=http://127.0.0.1:<포트>`(운영에선 비워 둠). 가짜 XML 모양은 `test/fixtures.js`
- `src/index.js`가 내보내는 이름은 모두 진입점으로 보이므로 상수·도우미는 `molit.js`/`session.js`에
- 화면 계산은 `public/calc.js`(브라우저·Node 테스트 공용)

## 나중에 붙일 만한 것
- 전월세(`RTMSDataSvcAptRent`) 탭 - 같은 방식으로 서비스 하나 추가
- 여러 시군구 동시 조회, 단지 비교

// 배포한 화면의 /api/trades 결과를 알려진 실거래 기록(레이크팰리스 전용 84㎡ 16건)과 맞춰 본다.
// 응답 해석(항목 이름·금액·면적·층·날짜)이 실제 API와 맞는지 첫 배포 뒤 한 번 확인하는 용도.
//   APT_PASSWORD=<로그인 비밀번호> node tools/check_reference.mjs https://apt-realprice.heepaper-bd3.workers.dev
// 로컬(ALLOW_NO_ACCESS=1)이면 APT_PASSWORD 없이.  끝 코드: 모두 일치 0, 아니면 1
import fs from 'node:fs';

const base = (process.argv[2] || 'http://localhost:8787').replace(/\/+$/, '');
const ref = JSON.parse(fs.readFileSync(new URL('./reference_lakepalace_84.json', import.meta.url), 'utf8'));

let cookie = '';
if (process.env.APT_PASSWORD) {
  const r = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: process.env.APT_PASSWORD }) });
  if (!r.ok) { console.error('로그인 실패', r.status, await r.text()); process.exit(1); }
  cookie = (r.headers.get('set-cookie') || '').split(';')[0];
}

const got = [];
for (const ym of ref.months) {
  const r = await fetch(`${base}/api/trades?lawd=${ref.lawd}&ym=${ym}`, { headers: cookie ? { cookie } : {} });
  const b = await r.json();
  if (!b.ok) { console.error(`${ym}: ${b.error}`); process.exit(1); }
  if (ym === ref.months[0]) { console.log(`서비스: ${b.service}, 버린 행: ${b.dropped || 0}`); }
  b.rows.filter((x) => x.a.includes(ref.aptName) && Math.floor(x.ar) === ref.areaType && !x.x).forEach((x) => got.push(x));
}

const key = (t) => `${t.d} ${t.f}층 ${t.p}`;
const gotKeys = new Map(got.map((t) => [key(t), t]));
const refKeys = new Set(ref.trades.map(key));
const missing = ref.trades.filter((t) => !gotKeys.has(key(t)));
const extra = got.filter((t) => !refKeys.has(key(t)));
console.log(`기준 ${ref.trades.length}건 / 받은 ${got.length}건 / 일치 ${ref.trades.length - missing.length}건`);
missing.forEach((t) => console.log('  기준에만:', key(t)));
extra.forEach((t) => console.log('  받은 쪽에만:', key(t), t.a, t.ar + '㎡'));
if (extra.length && !missing.length) { console.log('(받은 쪽에만 있는 건 리치고 확인(12-12) 뒤 늦게 신고된 거래일 수 있음)'); }
process.exit(missing.length ? 1 : 0);

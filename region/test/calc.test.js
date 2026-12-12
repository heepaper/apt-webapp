// 화면 계산(public/calc.js) 확인
import test from 'node:test';
import assert from 'node:assert/strict';
import '../public/calc.js';

const C = globalThis.AptCalc;
const row = (o) => ({ d: '2026-11-03', u: '개포동', a: 'A', j: '1', ar: 84.97, f: 10, p: 200000, by: 2018, k: 'A', ...o });

test('금액 표기', () => {
  assert.equal(C.formatPrice(235000), '23억 5,000');
  assert.equal(C.formatPrice(200000), '20억');
  assert.equal(C.formatPrice(9800), '9,800');
  assert.equal(C.formatPrice(null), '-');
});

test('중앙값·평당가·면적 타입', () => {
  assert.equal(C.median([3, 1, 2]), 2);
  assert.equal(C.median([4, 1, 2, 3]), 2.5);
  assert.equal(C.median([]), null);
  assert.equal(Math.round(C.pricePerPyeong(row({ ar: 3.3058 * 25, p: 100000 }))), 4000);
  assert.equal(C.areaType(59.98), 59);
  assert.equal(C.areaType(84.97), 84);
});

test('계약월 목록(한국 시간, 최근 달 먼저, 해 넘김)', () => {
  assert.deepEqual(C.ymList(3, Date.parse('2026-01-15T00:00:00Z')), ['202601', '202512', '202511']);
  assert.deepEqual(C.ymList(1, Date.parse('2025-12-31T16:00:00Z')), ['202601']);
});

test('필터: 해제 제외 기본, 면적 구간 경계, 검색', () => {
  const rows = [row({ ar: 60 }), row({ ar: 60.01, a: '래미안' }), row({ ar: 84.97, x: '26.11.20' })];
  assert.equal(C.filterDeals(rows).length, 2);
  assert.equal(C.filterDeals(rows, { includeCancelled: true }).length, 3);
  assert.deepEqual(C.filterDeals(rows, { areaMin: 0, areaMax: 60 }).map((r) => r.ar), [60]);
  assert.deepEqual(C.filterDeals(rows, { areaMin: 60, areaMax: 85 }).map((r) => r.ar), [60.01]);
  assert.equal(C.filterDeals(rows, { q: '래미' }).length, 1);
  assert.equal(C.filterDeals(rows, { q: '개포' }).length, 2);
});

test('단지 묶기·월별 요약·기간 최고 표시(해제 제외)', () => {
  const rows = [
    row({ d: '2026-09-01', p: 200000 }),
    row({ d: '2026-10-01', p: 210000 }),
    row({ d: '2026-10-20', p: 250000, x: '26.10.30' }), // 해제 - 무시
    row({ d: '2026-11-01', p: 205000 }),
    row({ d: '2026-11-02', p: 220000 }),
    row({ d: '2026-11-02', p: 90000, k: 'B', a: 'B', ar: 59.9 }),
  ];
  const cx = C.groupComplexes(rows);
  const a = cx.find((c) => c.k === 'A');
  assert.equal(a.count, 4);
  assert.equal(a.last.p, 220000);
  assert.deepEqual(a.areaTypes, [84]);
  const m = C.monthlySeries(rows);
  assert.deepEqual(m.map((x) => [x.ym, x.count, x.medianPrice]), [['2026-09', 1, 200000], ['2026-10', 1, 210000], ['2026-11', 3, 205000]]);
  const highs = C.markHighs(rows);
  assert.deepEqual([...highs].map((r) => r.p).sort(), [210000, 220000]);
});

test('필터: 단지명만 검색(띄어쓰기 무시)·평형 하나', () => {
  const rows = [row({ a: '래미안 블레스티지', u: '개포동', ar: 84.97 }), row({ a: '개포자이', u: '개포동', ar: 59.9 }), row({ a: '개포자이', u: '개포동', ar: 84.5 })];
  assert.equal(C.filterDeals(rows, { q: '개포', nameOnly: true }).length, 2);
  assert.equal(C.filterDeals(rows, { q: '개포' }).length, 3);
  assert.equal(C.filterDeals(rows, { q: '래미안블레', nameOnly: true }).length, 1);
  assert.equal(C.filterDeals(rows, { areaType: 84 }).length, 2);
  assert.equal(C.filterDeals(rows, { q: '자이', nameOnly: true, areaType: 84 }).length, 1);
});

test('관심 그룹: 새 그룹·담기·중복·최대 개수·빼기', () => {
  const it = (k, t) => ({ lawd: '11710', k, a: k, t });
  let r = C.addGroupItem([], null, '', it('A', 84));
  assert.ok(r.error);
  r = C.addGroupItem([], null, '잠실', it('A', 84), 'g1');
  assert.equal(r.id, 'g1');
  assert.deepEqual(r.groups, [{ id: 'g1', name: '잠실', items: [{ lawd: '11710', k: 'A', a: 'A', t: 84 }] }]);
  const before = r.groups;
  r = C.addGroupItem(before, 'g1', '', it('A', 84));
  assert.ok(r.error); assert.equal(r.groups, before);
  r = C.addGroupItem(before, 'g1', '', it('A', 59));
  assert.equal(r.groups[0].items.length, 2);
  assert.equal(before[0].items.length, 1); // 원본 그대로
  let g = before;
  for (let i = 0; i < C.GROUP_MAX - 1; i++) { g = C.addGroupItem(g, 'g1', '', it('B' + i, 84)).groups; }
  assert.equal(g[0].items.length, C.GROUP_MAX);
  assert.ok(C.addGroupItem(g, 'g1', '', it('Z', 84)).error);
  g = C.removeGroupItem(g, 'g1', 0);
  assert.equal(g[0].items.length, C.GROUP_MAX - 1);
  assert.equal(g[0].items[0].k, 'B0');
  assert.ok(C.matchItem(row({ k: 'A', ar: 84.97 }), it('A', 84)));
  assert.ok(!C.matchItem(row({ k: 'A', ar: 59.9 }), it('A', 84)));
  assert.ok(C.matchItem(row({ k: 'A', ar: 59.9 }), it('A', null)));
  // 예전 캐시(v1) 때 단지 일련번호로 저장한 항목도 행의 s로 맞는다
  assert.ok(C.matchItem(row({ k: '11710|잠실동|1|레이크팰리스', s: '11710-99', ar: 84.8 }), it('11710-99', 84)));
  assert.ok(!C.matchItem(row({ k: '11710|잠실동|1|레이크팰리스', ar: 84.8 }), it('11710-99', 84)));
});

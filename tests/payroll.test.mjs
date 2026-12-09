// Run: node tests/payroll.test.mjs   (Node 18+, no packages needed)
// Expected values below were worked out by hand; see the comments.
import assert from 'node:assert/strict';
import {
  pickTables, computeItem, checkInvariant, sssMonthly, philhealthMonthly, pagibigMonthly,
  withholdingSemiMonthly, earnedToDate, buildPayroll,
} from '../js/payroll.js';

const ROWS = [
  { agency: 'sss', effective_from: '2025-01-01', params: { ee_rate: 0.05, er_rate: 0.1, msc_min: 5000, msc_max: 35000, msc_step: 500 }, source: 'SSS' },
  { agency: 'philhealth', effective_from: '2025-01-01', params: { rate: 0.05, ee_share: 0.5, floor: 10000, ceiling: 100000 }, source: 'PH' },
  { agency: 'pagibig', effective_from: '2024-02-01', params: { ee_rate: 0.02, ee_rate_low: 0.01, low_threshold: 1500, max_comp: 10000 }, source: 'HDMF' },
  { agency: 'bir_wht_semimonthly', effective_from: '2023-01-01', params: { mwe_exempt: true, brackets: [
    { over: 0, base: 0, rate: 0 }, { over: 10417, base: 0, rate: 0.15 }, { over: 16667, base: 937.5, rate: 0.2 },
    { over: 33333, base: 4270.7, rate: 0.25 }, { over: 83333, base: 16770.7, rate: 0.3 }, { over: 333333, base: 91770.7, rate: 0.35 }] }, source: 'BIR' },
  // an older SSS row that must NOT be picked
  { agency: 'sss', effective_from: '2023-01-01', params: { ee_rate: 0.045, er_rate: 0.095, msc_min: 4000, msc_max: 30000, msc_step: 500 }, source: 'old' },
];
const T = pickTables(ROWS, '2026-12-15');
const BIZ = { ot_multiplier: 1.25, days_per_year: 313, est_days_per_month: 26 };

let n = 0;
const test = (name, fn) => { fn(); n++; console.log('ok', n, name); };

test('picks the latest effective table', () => assert.equal(T.sss.ee_rate, 0.05));

test('SSS brackets', () => {
  assert.equal(sssMonthly(5249.99, T.sss).msc, 5000);
  assert.equal(sssMonthly(5250, T.sss).msc, 5500);
  assert.equal(sssMonthly(12480, T.sss).msc, 12500);          // ₱480 × 26
  assert.deepEqual(sssMonthly(40000, T.sss), { msc: 35000, ee: 1750 });
  assert.equal(sssMonthly(3000, T.sss).ee, 250);              // floor MSC ₱5,000
});

test('PhilHealth floor and ceiling', () => {
  assert.equal(philhealthMonthly(8000, T.philhealth).ee, 250);     // floor ₱10,000 × 2.5%
  assert.equal(philhealthMonthly(24000, T.philhealth).ee, 600);
  assert.equal(philhealthMonthly(150000, T.philhealth).ee, 2500);  // ceiling
});

test('Pag-IBIG low rate and cap', () => {
  assert.equal(pagibigMonthly(1500, T.pagibig).ee, 15);
  assert.equal(pagibigMonthly(12480, T.pagibig).ee, 200);
});

test('withholding tax brackets', () => {
  assert.equal(withholdingSemiMonthly(10000, T.bir_wht_semimonthly), 0);
  assert.equal(withholdingSemiMonthly(11000, T.bir_wht_semimonthly), 87.45);   // (11,000 − 10,417) × 15%
  assert.equal(withholdingSemiMonthly(20000, T.bir_wht_semimonthly), 1604.1);  // 937.50 + 3,333 × 20%
});

test('earned to date mirrors ewa_quote() in SQL (seed: Ramon 6 days, 22 min late)', () => {
  assert.equal(earnedToDate({ days: 6, lateMin: 22, daily: 480 }), 2858);
});

test('Ramon: daily ₱480, MWE, 6 days, 22 min late, 60 min approved OT, ₱1,025 EWA', () => {
  const it = computeItem({
    employee: { id: 'r', pay_basis: 'daily', rate: 480, is_mwe: true },
    business: BIZ, tables: T, days: 6, lateMin: 22, otMin: 60, ewaDue: 1025,
  });
  // basic 6 × 480 = 2,880; late 22 × 1.00 = 22; OT 1 h × 60 × 1.25 = 75; gross 2,933
  assert.equal(it.basic, 2880); assert.equal(it.late_ded, 22); assert.equal(it.ot_pay, 75); assert.equal(it.gross, 2933);
  // monthly basis = basic 2,880 × 2 = 5,760: SSS MSC 6,000 × 5% = 300/2 = 150;
  // PhilHealth floor 10,000 × 2.5% = 250/2 = 125; Pag-IBIG 5,760 × 2% = 115.20/2 = 57.60
  assert.equal(it.sss, 150); assert.equal(it.philhealth, 125); assert.equal(it.pagibig, 57.6);
  assert.equal(it.wht, 0);
  // net = 2,933 − 332.60 − 1,025 = 1,575.40
  assert.equal(it.net, 1575.4);
  assert.ok(checkInvariant(it));
});

test('Rowena: monthly ₱24,000, taxable', () => {
  const it = computeItem({
    employee: { id: 'w', pay_basis: 'monthly', rate: 24000, is_mwe: false },
    business: BIZ, tables: T, days: 6, lateMin: 0, otMin: 0, ewaDue: 0,
  });
  // basic 12,000; SSS 1,200/2 = 600; PhilHealth 600/2 = 300; Pag-IBIG 100; taxable 11,000 → 87.45
  assert.equal(it.gross, 12000); assert.equal(it.sss, 600); assert.equal(it.philhealth, 300);
  assert.equal(it.pagibig, 100); assert.equal(it.wht, 87.45); assert.equal(it.net, 10912.55);
  assert.ok(checkInvariant(it));
});

test('only APPROVED OT and only DISBURSED EWA count', () => {
  const [it] = buildPayroll({
    employees: [{ id: 'a', full_name: 'A', pay_basis: 'daily', rate: 500, is_mwe: false }],
    business: BIZ, tables: T,
    logs: [{ employee_id: 'a', type: 'in', work_date: '2026-12-01', late_min: 0 },
           { employee_id: 'a', type: 'in', work_date: '2026-12-01', late_min: 0 }, // second in same day: still 1 day
           { employee_id: 'a', type: 'in', work_date: '2026-12-02', late_min: 30 }],
    ots: [{ employee_id: 'a', status: 'approved', minutes: 30 }, { employee_id: 'a', status: 'pending', minutes: 90 },
          { employee_id: 'a', status: 'rejected', minutes: 60 }],
    ewas: [{ employee_id: 'a', status: 'disbursed', amount: 300, fee: 25 }, { employee_id: 'a', status: 'settled', amount: 999, fee: 25 }],
  });
  assert.equal(it.days_worked, 2);
  assert.equal(it.late_min, 30);
  assert.equal(it.ot_min, 30);
  assert.equal(it.ewa_recovered, 325);
  assert.ok(checkInvariant(it));
});

test('a full cutoff (13 days at ₱480) gives the usual monthly basis ₱12,480', () => {
  const it = computeItem({ employee: { id: 'f', pay_basis: 'daily', rate: 480, is_mwe: true },
    business: BIZ, tables: T, days: 13, lateMin: 0, otMin: 0, ewaDue: 0 });
  assert.equal(it.sss, 312.5); assert.equal(it.philhealth, 156); assert.equal(it.pagibig, 100);
});

test('one day worked never goes negative; zero days gives no line', () => {
  const one = computeItem({ employee: { id: 'n', pay_basis: 'daily', rate: 480, is_mwe: true },
    business: BIZ, tables: T, days: 1, lateMin: 0, otMin: 0, ewaDue: 0 });
  assert.ok(one.net > 0, String(one.net));
  const lines = buildPayroll({ employees: [{ id: 'z', full_name: 'Z', pay_basis: 'daily', rate: 480 }],
    business: BIZ, tables: T, logs: [], ots: [], ewas: [] });
  assert.equal(lines.length, 0);
});

test('separation: gone before the cutoff → no line; leaving inside it → final pay, monthly prorated', () => {
  const period = { start_date: '2026-12-01', end_date: '2026-12-15' };
  const lines = buildPayroll({ period, business: BIZ, tables: T, ots: [], ewas: [],
    employees: [
      { id: 'old', full_name: 'Left Nov', pay_basis: 'monthly', rate: 24000, separated_on: '2026-11-28' },
      { id: 'mid', full_name: 'Leaves 5th', pay_basis: 'monthly', rate: 24000, separated_on: '2026-12-05' },
      { id: 'd', full_name: 'Daily leaver', pay_basis: 'daily', rate: 480, separated_on: '2026-12-03' },
    ],
    logs: [{ employee_id: 'd', type: 'in', work_date: '2026-12-01', late_min: 0 }, { employee_id: 'd', type: 'in', work_date: '2026-12-02', late_min: 0 }] });
  assert.equal(lines.length, 2);
  const mid = lines.find((l) => l.employee_id === 'mid');
  assert.equal(mid.basic, 4000);          // 24,000 × 5/15 ÷ 2
  assert.ok(mid.full_name.includes('final pay'));
  assert.equal(lines.find((l) => l.employee_id === 'd').basic, 960);
  lines.forEach((l) => assert.ok(checkInvariant(l)));
});

test('invariant holds across 2,000 random cases (centavo-exact)', () => {
  for (let k = 0; k < 2000; k++) {
    const monthly = Math.random() < 0.3;
    const it = computeItem({
      employee: { id: 'x', pay_basis: monthly ? 'monthly' : 'daily', rate: monthly ? 10000 + Math.random() * 90000 : 400 + Math.random() * 600, is_mwe: Math.random() < 0.4 },
      business: BIZ, tables: T, days: Math.floor(Math.random() * 14), lateMin: Math.floor(Math.random() * 120),
      otMin: Math.floor(Math.random() * 600), ewaDue: Math.floor(Math.random() * 1500),
    });
    assert.ok(checkInvariant(it), JSON.stringify(it));
  }
});

console.log(`\nAll ${n} test groups passed.`);

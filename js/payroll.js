// Payroll engine: pure functions, no DOM, no Supabase. Runs in the browser and in Node tests.
// Rates come from the contribution_tables rows (decision D5), never hardcoded here.
//
// Money is handled in centavos internally so the settlement invariant is exact:
//   gross − (SSS + PhilHealth + Pag-IBIG + withholding) − EWA recovered = net

export const WORK_MINUTES_PER_DAY = 480;

const toCents = (x) => Math.round(Number(x) * 100);
const fromCents = (c) => c / 100;
export const round2 = (x) => fromCents(toCents(x));

/** Pick the latest table per agency effective on or before `asOf` (YYYY-MM-DD). */
export function pickTables(rows, asOf) {
  const out = {};
  for (const r of rows) {
    if (r.effective_from > asOf) continue;
    if (!out[r.agency] || r.effective_from > out[r.agency].effective_from) out[r.agency] = r;
  }
  for (const a of ['sss', 'philhealth', 'pagibig', 'bir_wht_semimonthly']) {
    if (!out[a]) throw new Error(`No ${a} table effective on ${asOf}`);
  }
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, { ...v.params, source: v.source }]));
}

export function dailyRate(emp, biz) {
  if (emp.pay_basis === 'daily') return Number(emp.rate);
  return round2((Number(emp.rate) * 12) / (biz.days_per_year || 313));
}

/**
 * Monthly basis used for statutory contributions.
 * Monthly-rate: the monthly rate. Daily-rate: what this cutoff actually paid in basic × 2
 * (two cutoffs a month), so a worker who started mid-cutoff is not charged a full month.
 */
export function monthlyBasis(emp, biz, cutoffBasic) {
  if (emp.pay_basis === 'monthly') return Number(emp.rate);
  return Math.round(Number(cutoffBasic) * 2 * 100) / 100;
}

/** SSS employee share per MONTH. MSC = compensation rounded to the ₱500 bracket, clamped. */
export function sssMonthly(comp, p) {
  const step = p.msc_step;
  const msc = Math.min(p.msc_max, Math.max(p.msc_min, Math.floor((comp + step / 2) / step) * step));
  return { msc, ee: round2(msc * p.ee_rate) };
}

/** PhilHealth employee share per MONTH. */
export function philhealthMonthly(basic, p) {
  const base = Math.min(p.ceiling, Math.max(p.floor, basic));
  return { base, ee: round2(base * p.rate * p.ee_share) };
}

/** Pag-IBIG employee share per MONTH. */
export function pagibigMonthly(comp, p) {
  const rate = comp <= p.low_threshold ? p.ee_rate_low : p.ee_rate;
  const base = Math.min(p.max_comp, comp);
  return { base, rate, ee: round2(base * rate) };
}

/** Withholding tax on semi-monthly taxable compensation. */
export function withholdingSemiMonthly(taxable, p) {
  let b = p.brackets[0];
  for (const br of p.brackets) if (taxable > br.over) b = br;
  return round2(Math.max(0, b.base + (taxable - b.over) * b.rate));
}

/** Earned to date for EWA. Mirrors ewa_quote() in functions.sql. */
export function earnedToDate({ days, lateMin, daily }) {
  return round2(days * daily - (lateMin * daily) / WORK_MINUTES_PER_DAY);
}

/**
 * One payroll line for one employee for one semi-monthly cutoff.
 * @param employee  employees row
 * @param business  businesses row
 * @param tables    output of pickTables()
 * @param days      distinct days with a clock-in in the cutoff
 * @param lateMin   total late minutes in the cutoff
 * @param otMin     total APPROVED OT minutes in the cutoff
 * @param ewaDue    EWA principal + fees disbursed in the cutoff (recovered on payday)
 */
export function computeItem({ employee, business, tables, days, lateMin, otMin, ewaDue = 0 }) {
  const daily = dailyRate(employee, business);
  const perMin = daily / WORK_MINUTES_PER_DAY;
  const mult = Number(business.ot_multiplier ?? 1.25);

  const basicC = employee.pay_basis === 'daily' ? toCents(days * daily) : toCents(Number(employee.rate) / 2);
  const lateC = toCents(lateMin * perMin);
  const otC = toCents((otMin / 60) * (daily / 8) * mult);
  const grossC = basicC - lateC + otC;

  const monthly = monthlyBasis(employee, business, fromCents(basicC));
  const sss = sssMonthly(monthly, tables.sss);
  const ph = philhealthMonthly(monthly, tables.philhealth);
  const pi = pagibigMonthly(monthly, tables.pagibig);
  // monthly contributions split evenly across the two cutoffs of the month
  const sssC = toCents(sss.ee / 2);
  const phC = toCents(ph.ee / 2);
  const piC = toCents(pi.ee / 2);

  const taxableC = grossC - sssC - phC - piC;
  const mweExempt = employee.is_mwe && tables.bir_wht_semimonthly.mwe_exempt;
  const whtC = mweExempt ? 0 : toCents(withholdingSemiMonthly(fromCents(taxableC), tables.bir_wht_semimonthly));
  const ewaC = toCents(ewaDue);
  const netC = grossC - sssC - phC - piC - whtC - ewaC;

  const peso = (c) => '₱' + fromCents(c).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const breakdown = {
    daily_rate: daily,
    basic: employee.pay_basis === 'daily'
      ? `${days} day(s) × ${peso(toCents(daily))} = ${peso(basicC)}`
      : `Monthly ${peso(toCents(employee.rate))} ÷ 2 = ${peso(basicC)}`,
    late: `${lateMin} min × (${peso(toCents(daily))} ÷ 480 min) = ${peso(lateC)}`,
    ot: `${otMin} approved min ÷ 60 × (${peso(toCents(daily))} ÷ 8 h) × ${mult} = ${peso(otC)}`,
    monthly_basis: `${employee.pay_basis === 'daily' ? `basic this cutoff ${peso(basicC)} × 2` : 'monthly rate'} = ${peso(toCents(monthly))}`,
    sss: `MSC ${peso(toCents(sss.msc))} × ${tables.sss.ee_rate * 100}% = ${peso(toCents(sss.ee))}/month ÷ 2 = ${peso(sssC)}`,
    philhealth: `${peso(toCents(ph.base))} × ${tables.philhealth.rate * 100}% × ${tables.philhealth.ee_share * 100}% = ${peso(toCents(ph.ee))}/month ÷ 2 = ${peso(phC)}`,
    pagibig: `${peso(toCents(pi.base))} × ${pi.rate * 100}% = ${peso(toCents(pi.ee))}/month ÷ 2 = ${peso(piC)}`,
    wht: mweExempt
      ? 'Minimum wage earner: exempt'
      : `Taxable ${peso(taxableC)} on the BIR semi-monthly table = ${peso(whtC)}`,
    ewa: `Sahod Agad withdrawals + fees this cutoff = ${peso(ewaC)}`,
    net: `${peso(grossC)} − ${peso(sssC + phC + piC + whtC)} − ${peso(ewaC)} = ${peso(netC)}`,
  };

  return {
    employee_id: employee.id,
    days_worked: days,
    basic: fromCents(basicC),
    late_min: lateMin,
    late_ded: fromCents(lateC),
    ot_min: otMin,
    ot_pay: fromCents(otC),
    gross: fromCents(grossC),
    sss: fromCents(sssC),
    philhealth: fromCents(phC),
    pagibig: fromCents(piC),
    wht: fromCents(whtC),
    ewa_recovered: fromCents(ewaC),
    net: fromCents(netC),
    breakdown,
  };
}

/** Settlement invariant, checked in the UI before locking and again on the server. */
export function checkInvariant(item) {
  const lhs = toCents(item.gross) - toCents(item.sss) - toCents(item.philhealth) - toCents(item.pagibig)
    - toCents(item.wht) - toCents(item.ewa_recovered);
  const grossOk = toCents(item.basic) - toCents(item.late_ded) + toCents(item.ot_pay) === toCents(item.gross);
  return grossOk && lhs === toCents(item.net);
}

/**
 * Build payroll lines from raw rows for a cutoff.
 * logs: attendance_logs rows in the cutoff; ots: ot_requests rows; ewas: ewa_requests rows.
 */
const dayCount = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000) + 1;

export function buildPayroll({ employees, business, tables, logs, ots, ewas, period = null }) {
  return employees.filter((e) => e.active !== false)
    // separated before this cutoff started: already given final pay, no line
    .filter((e) => !(period && e.separated_on && e.separated_on < period.start_date))
    .map((e) => {
    const worked = new Set(logs.filter((l) => l.employee_id === e.id && l.type === 'in').map((l) => l.work_date)).size;
    // daily-rate worker with no attendance this cutoff (e.g. a new hire not started yet): no payroll line
    if (e.pay_basis === 'daily' && worked === 0) return null;
    const ins = logs.filter((l) => l.employee_id === e.id && l.type === 'in');
    const days = new Set(ins.map((l) => l.work_date)).size;
    const lateMin = ins.reduce((s, l) => s + (l.late_min || 0), 0);
    const otMin = ots.filter((o) => o.employee_id === e.id && o.status === 'approved')
      .reduce((s, o) => s + o.minutes, 0);
    const ewaDue = ewas.filter((w) => w.employee_id === e.id && w.status === 'disbursed')
      .reduce((s, w) => s + Number(w.amount) + Number(w.fee), 0);
    // monthly-rate worker leaving inside this cutoff: half-month pay prorated by calendar days up to the last day
    let employee = e;
    const finalPay = !!(period && e.separated_on && e.separated_on <= period.end_date);
    if (finalPay && e.pay_basis === 'monthly') {
      const share = dayCount(period.start_date, e.separated_on) / dayCount(period.start_date, period.end_date);
      employee = { ...e, rate: Number(e.rate) * share };
    }
    const item = computeItem({ employee, business, tables, days, lateMin, otMin, ewaDue });
    if (finalPay) item.breakdown.final_pay = `Final pay: last working day ${e.separated_on}` +
      (e.pay_basis === 'monthly' ? ` (monthly rate prorated ${dayCount(period.start_date, e.separated_on)}/${dayCount(period.start_date, period.end_date)} days)` : '');
    return { ...item, full_name: finalPay ? `${e.full_name} (final pay)` : e.full_name };
  }).filter(Boolean);
}

import { sb, must, rpc } from './supabase.js';
import { APP_NAME, EWA_NAME } from './config.js';
import { requireRole, signOut } from './auth.js';
import { selfieUrl, getLocation } from './attendance.js';
import { payout } from './payout.js';
import { pickTables, buildPayroll, checkInvariant } from './payroll.js';
import { payslipCard } from './payslip.js';
import { fill, h, $, peso, row, badge, empty, busy, toast, sheet, fmtDate, fmtTime, fmtDateTime, todayPH, maskAccount, channelLabel, simulatedBanner } from './ui.js';

const app = $('#app');
const S = { profile: null, business: null, employees: [], periods: [] };
let tab = 'home';
const TABS = [['home', 'Home'], ['att', 'Attendance'], ['ot', 'Overtime'], ['payroll', 'Payroll'],
  ['ewa', EWA_NAME], ['payouts', 'Payouts'], ['flags', 'Flags'], ['team', 'Team']];
const name = (id) => S.employees.find((e) => e.id === id)?.full_name || '—';
const md = (d) => fmtDate(d, { month: 'short', day: 'numeric' });

async function load() {
  S.business = await must(sb.from('businesses').select('*').eq('owner_id', S.profile.user_id).single());
  S.employees = await must(sb.from('employees').select('*').eq('business_id', S.business.id).order('full_name'));
  S.periods = await must(sb.from('payroll_periods').select('*').eq('business_id', S.business.id).order('start_date', { ascending: false }));
}

async function boot() {
  S.profile = await requireRole('owner');
  if (!S.profile) return;
  try { await load(); } catch (e) { fill(app, empty('Could not load the business: ' + e.message)); return; }
  render();
}

function render() {
  const content = h('div', {}, h('div', { class: 'loading' }, 'Loading…'));
  fill(app, 
    h('header', { class: 'top' },
      h('div', {}, h('div', { class: 'brand' }, APP_NAME, h('span', { class: 'role' }, 'Owner')), h('small', {}, S.business.name)),
      h('button', { class: 'btn small ghost light', onclick: signOut }, 'Sign out')),
    h('nav', { class: 'tabs', role: 'tablist' }, TABS.map(([id, label]) =>
      h('button', { role: 'tab', class: tab === id ? 'on' : '', 'aria-selected': String(tab === id),
        onclick: () => { tab = id; render(); } }, label))),
    h('main', { class: 'wrap wide' }, content));
  const views = { home, att, ot, payroll, ewa, payouts: payoutsView, flags, team };
  views[tab](content).catch((e) => { console.error(e); fill(content, empty(e.message)); });
}
const go = (t) => { tab = t; render(); };
const openPeriod = () => S.periods.find((p) => p.status === 'open');

// ---------------------------------------------------------------- Home
async function home(root) {
  const today = todayPH(); const p = openPeriod();
  const [logs, pendingOt, flagsOpen, ewaRows, fees] = await Promise.all([
    must(sb.from('attendance_logs').select('*').eq('business_id', S.business.id).eq('work_date', today)),
    must(sb.from('ot_requests').select('id').eq('business_id', S.business.id).eq('status', 'pending')),
    must(sb.from('risk_flags').select('id').eq('business_id', S.business.id).eq('status', 'open')),
    p ? must(sb.from('ewa_requests').select('amount,fee,status').eq('period_id', p.id)) : [],
    must(sb.from('payouts').select('fee,kind,status').eq('business_id', S.business.id)),
  ]);
  const present = new Set(logs.filter((l) => l.type === 'in').map((l) => l.employee_id)).size;
  const late = logs.filter((l) => l.type === 'in' && l.late_min > 0).length;
  const outside = logs.filter((l) => l.within_geofence === false).length;
  const ewaOut = ewaRows.filter((r) => r.status === 'disbursed').reduce((s, r) => s + Number(r.amount) + Number(r.fee), 0);
  const feeTotal = fees.filter((f) => f.status === 'completed').reduce((s, f) => s + Number(f.fee), 0);
  const active = S.employees.filter((e) => e.active).length;
  const stat = (label, value, sub, t) => h('button', { class: 'stat', onclick: t ? () => go(t) : null },
    h('small', {}, label), h('strong', {}, value), sub ? h('span', {}, sub) : null);

  fill(root, 
    h('div', { class: 'stats' },
      stat('Present today', `${present} / ${active}`, fmtDate(today, { weekday: 'short', month: 'short', day: 'numeric' }), 'att'),
      stat('Late today', late, 'auto-flagged', 'att'),
      stat('Outside area', outside, 'review selfies', 'att'),
      stat('OT to approve', pendingOt.length, 'only approved OT is paid', 'ot'),
      stat(`${EWA_NAME} to recover`, peso(ewaOut), 'this cutoff, on payday', 'ewa'),
      stat('Open flags', flagsOpen.length, 'AML / unusual activity', 'flags')),
    h('section', { class: 'card' }, h('h3', {}, 'Current cutoff'),
      p ? [row('Dates', `${md(p.start_date)} – ${fmtDate(p.end_date)}`), row('Payday', fmtDate(p.pay_date)), row('Status', p.status),
        h('button', { class: 'btn primary', onclick: () => go('payroll') }, 'Run payroll')]
        : [empty('No open cutoff.'), h('button', { class: 'btn primary', onclick: () => go('payroll') }, 'Go to payroll')]),
    h('section', { class: 'card' }, h('h3', {}, 'Platform fees recorded (all time)'), row('Fees', peso(feeTotal)),
      h('p', { class: 'fine' }, `${peso(S.business.ewa_fee)} per ${EWA_NAME} withdrawal (paid by the worker, shown before confirm) and ${peso(S.business.payout_fee)} per payroll payout (paid by you).`)));
}

// ---------------------------------------------------------------- Attendance
const hhmm = (ts) => new Date(ts).toLocaleTimeString('en-GB', { timeZone: 'Asia/Manila', hour: '2-digit', minute: '2-digit', hour12: false });

async function att(root, date = todayPH()) {
  const logs = await must(sb.from('attendance_logs').select('*').eq('business_id', S.business.id).eq('work_date', date).order('ts'));
  const period = S.periods.find((p) => date >= p.start_date && date <= p.end_date);
  const editable = !period || period.status === 'open';
  const redo = () => att(root, date);
  const picker = h('input', { type: 'date', value: date, max: todayPH(), onchange: () => att(root, picker.value) });

  const rows = S.employees.filter((e) => e.active).map((e) => {
    const mine = logs.filter((l) => l.employee_id === e.id);
    const addBtn = editable ? h('button', { class: 'btn small ghost', onclick: () => addPunch(e, date, mine, redo) }, '+ Add punch') : null;
    if (!mine.length) return h('div', { class: 'list-row dim-name' }, h('strong', {}, e.full_name), h('div', { class: 'badges' }, badge('No punch'), addBtn));
    return h('div', { class: 'att-block' },
      h('div', { class: 'row-between att-name' }, h('span', {}, e.full_name, h('small', {}, ` ${e.position || ''}`)), addBtn),
      mine.map((l) => h('div', { class: 'list-row' },
        h('div', {}, h('strong', {}, l.type === 'in' ? 'In ' : 'Out ', fmtTime(l.ts)),
          h('small', {}, [
            l.distance_m != null ? `${Math.round(l.distance_m)} m` : null,
            l.original_ts ? `was ${fmtTime(l.original_ts)}` : null,
            l.status === 'corrected' && l.correction_reason ? `${l.manual ? 'added' : 'edited'}: ${l.correction_reason}` : null,
          ].filter(Boolean).join(' · '))),
        h('div', { class: 'badges' },
          l.manual ? badge('Manual entry', 'info')
            : l.within_geofence === false ? (l.location_verified ? badge('Outside · checked', 'info') : badge('Outside area', 'bad'))
            : badge('On site', 'ok'),
          l.late_min ? badge(`${l.late_min} min late`, 'warn') : null,
          l.ot_min ? badge(`OT ${l.ot_min}`, 'info') : null,
          l.manual ? null : h('button', { class: 'btn small ghost', onclick: () => showSelfie(l, e) }, 'Selfie'),
          editable ? h('button', { class: 'btn small ghost', onclick: () => editPunch(l, e, redo) }, 'Edit') : null))));
  });

  fill(root,
    workplaceCard(),
    h('section', { class: 'card' },
      h('div', { class: 'row-between' }, h('h3', {}, 'Attendance'), picker), ...rows,
      editable ? null : h('p', { class: 'note warn' }, 'This cutoff is locked, so punches can no longer be edited.'),
      h('p', { class: 'fine' }, `Grace period ${S.business.grace_min} min. Every edit or added punch needs a reason and is saved in the audit log with the original time. `,
        `Selfies are private and expire after ${S.business.selfie_retention_days} days. A selfie is not face recognition: you review it.`)));
}

async function showSelfie(l, e) {
  const url = await selfieUrl(l.selfie_path);
  sheet(`${e.full_name} · ${l.type === 'in' ? 'In' : 'Out'} ${fmtTime(l.ts)}`, h('div', {},
    url ? h('img', { src: url, alt: `Selfie of ${e.full_name}`, class: 'selfie' }) : empty('No selfie stored for this punch (seeded demo data).'),
    row('Location', l.lat ? `${Number(l.lat).toFixed(5)}, ${Number(l.lng).toFixed(5)}` : '—'),
    row('Distance from workplace', l.distance_m != null ? `${Math.round(l.distance_m)} m` : '—'),
    row('GPS accuracy', l.accuracy_m ? `±${Math.round(l.accuracy_m)} m` : '—'),
    l.lat ? h('a', { class: 'btn ghost block', target: '_blank', rel: 'noopener',
      href: `https://www.google.com/maps?q=${l.lat},${l.lng}` }, 'Open in Maps') : null));
}

/** Edit a clock-in OR clock-out: time, excuse lateness, mark an outside punch as checked. */
function editPunch(l, e, after) {
  const time = h('input', { type: 'time', value: hhmm(l.ts), 'aria-label': 'Time' });
  const excuse = h('input', { type: 'checkbox' });
  const verify = h('input', { type: 'checkbox' });
  const reason = h('input', { type: 'text', placeholder: 'Reason (required, saved in the audit log)', 'aria-label': 'Reason' });
  const outside = l.within_geofence === false && !l.location_verified;
  const save = h('button', { class: 'btn primary block', onclick: () => busy(save, async () => {
    const r = await rpc('correct_punch', { p_id: l.id, p_time: time.value, p_reason: reason.value,
      p_excuse_late: l.type === 'in' && excuse.checked, p_verify_location: outside && verify.checked });
    s.close();
    toast(l.type === 'in' ? `Saved. Late: ${r.late_min} min` :
      r.ot_status === 'pending' ? `Saved. ${r.ot_min} min OT sent to Overtime for approval` :
      r.ot_status === 'removed' ? 'Saved. OT request removed' : 'Saved', 'ok');
    after();
  }) }, 'Save');
  const s = sheet(`Edit ${l.type === 'in' ? 'clock-in' : 'clock-out'} · ${e.full_name}`, h('div', { class: 'stack' },
    h('label', { class: 'field' }, h('span', {}, `${l.type === 'in' ? 'Clock-in' : 'Clock-out'} time (schedule ${e.sched_start.slice(0, 5)}–${e.sched_end.slice(0, 5)})`), time),
    l.type === 'in'
      ? h('label', { class: 'consent mini' }, excuse, h('span', {}, 'Excuse lateness (late = 0) even if after the grace period'))
      : h('p', { class: 'fine' }, `OT is recalculated from the new time (${S.business.ot_min_threshold} min or more past ${e.sched_end.slice(0, 5)}). A changed OT goes back to Overtime for approval.`),
    outside ? h('label', { class: 'consent mini' }, verify, h('span', {}, `I checked the selfie and the place: mark this outside-area punch as checked. The recorded location (${Math.round(l.distance_m)} m away) is kept.`)) : null,
    reason, save));
}

/** Add a forgotten clock-in or clock-out for the selected day. */
function addPunch(e, date, mine, after) {
  const last = mine.at(-1);
  const type = h('select', { 'aria-label': 'Punch type' }, h('option', { value: 'in' }, 'Clock-in'), h('option', { value: 'out' }, 'Clock-out'));
  type.value = last?.type === 'in' ? 'out' : 'in';
  const time = h('input', { type: 'time', 'aria-label': 'Time' });
  time.value = (type.value === 'in' ? e.sched_start : e.sched_end).slice(0, 5);
  type.onchange = () => { time.value = (type.value === 'in' ? e.sched_start : e.sched_end).slice(0, 5); };
  const excuse = h('input', { type: 'checkbox' });
  const reason = h('input', { type: 'text', placeholder: 'Reason, e.g. "Forgot to clock out, confirmed by owner"', 'aria-label': 'Reason' });
  const save = h('button', { class: 'btn primary block', onclick: () => busy(save, async () => {
    const r = await rpc('add_punch', { p_employee: e.id, p_date: date, p_type: type.value, p_time: time.value,
      p_reason: reason.value, p_excuse_late: type.value === 'in' && excuse.checked });
    s.close();
    toast(r.ot_status === 'pending' ? `Added. ${r.ot_min} min OT sent for approval` : 'Added and logged', 'ok');
    after();
  }) }, 'Add punch');
  const s = sheet(`Add punch · ${e.full_name} · ${fmtDate(date, { month: 'short', day: 'numeric' })}`, h('div', { class: 'stack' },
    h('div', { class: 'grid2' }, h('label', { class: 'field' }, h('span', {}, 'Type'), type), h('label', { class: 'field' }, h('span', {}, 'Time'), time)),
    h('label', { class: 'consent mini' }, excuse, h('span', {}, 'Excuse lateness (only for a clock-in)')),
    reason, save,
    h('p', { class: 'fine' }, 'Added punches have no selfie or GPS and show as "Manual entry". Use for a forgotten or failed clock-in/out.')));
}

/** Workplace pin + geofence radius. */
function workplaceCard() {
  const b = S.business;
  const coords = h('input', { type: 'text', value: `${Number(b.site_lat).toFixed(6)}, ${Number(b.site_lng).toFixed(6)}`,
    'aria-label': 'Workplace coordinates', placeholder: '16.416400, 120.593000' });
  const radius = h('input', { type: 'number', min: 30, max: 2000, step: 10, value: b.geofence_m, 'aria-label': 'Radius in metres' });
  const status = h('p', { class: 'fine' });
  const here = h('button', { class: 'btn ghost', onclick: () => busy(here, async () => {
    const loc = await getLocation();
    coords.value = `${loc.lat.toFixed(6)}, ${loc.lng.toFixed(6)}`;
    status.textContent = `Your phone's location (±${Math.round(loc.accuracy)} m). Press Save to use it.`;
    if (loc.accuracy > 100) status.textContent += ' Accuracy is low: step outside or near a window and try again.';
  }) }, '📍 Use my current location');
  const save = h('button', { class: 'btn primary', onclick: () => busy(save, async () => {
    const m = coords.value.match(/(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)/);
    if (!m) return toast('Enter coordinates like 16.4164, 120.5930', 'error');
    await rpc('set_workplace', { p_lat: Number(m[1]), p_lng: Number(m[2]), p_radius: Number(radius.value) });
    await load(); toast('Workplace saved. New punches are checked against it.', 'ok'); render();
  }) }, 'Save workplace');
  return h('section', { class: 'card' },
    h('details', {},
      h('summary', {}, `Workplace & geofence · ${b.geofence_m} m radius`),
      h('div', { class: 'stack', style: 'margin-top:.6rem' },
        h('p', { class: 'muted' }, 'Clock-ins farther than the radius from this pin are flagged "Outside area". Stand at the workplace and tap the button, or paste coordinates from Google Maps (long-press the spot, copy the numbers).'),
        h('label', { class: 'field' }, h('span', {}, 'Coordinates (latitude, longitude)'), coords),
        h('label', { class: 'field' }, h('span', {}, 'Radius (metres)'), radius,
          h('small', {}, 'Small shop: 100–150 m. Resort or construction site: 300–500 m. Up to 50 m of reported GPS error is tolerated.')),
        h('div', { class: 'chips' }, here, save,
          h('a', { class: 'btn ghost', target: '_blank', rel: 'noopener', href: `https://www.google.com/maps?q=${b.site_lat},${b.site_lng}` }, 'View on map')),
        status,
        h('p', { class: 'fine' }, 'Changing the workplace applies to new punches. Past punches keep the result they had, so the record stays honest; use Edit → "mark as checked" for ones you have reviewed.'))));
}

// ---------------------------------------------------------------- OT
async function ot(root) {
  const rows = await must(sb.from('ot_requests').select('*').eq('business_id', S.business.id).order('work_date', { ascending: false }).limit(60));
  const pending = rows.filter((r) => r.status === 'pending');
  const decide = (r, ok, btn) => busy(btn, async () => { await rpc('decide_ot', { p_id: r.id, p_approve: ok }); toast(ok ? 'Approved' : 'Rejected', 'ok'); ot(root); });
  fill(root, 
    h('section', { class: 'card' }, h('h3', {}, `Waiting for you (${pending.length})`),
      pending.length ? pending.map((r) => {
        const a = h('button', { class: 'btn small primary', onclick: () => decide(r, true, a) }, 'Approve');
        const x = h('button', { class: 'btn small ghost', onclick: () => decide(r, false, x) }, 'Reject');
        return h('div', { class: 'list-row' }, h('div', {}, h('strong', {}, name(r.employee_id)),
          h('small', {}, `${md(r.work_date)} · ${r.minutes} min beyond schedule`)), h('div', { class: 'badges' }, a, x));
      }) : empty('Nothing to approve.'),
      h('p', { class: 'fine' }, 'OT is detected at clock-out (15 min or more past schedule). Only approved OT is paid, at ', S.business.ot_multiplier * 100, '% of the hourly rate.')),
    h('section', { class: 'card' }, h('h3', {}, 'Decided'),
      rows.filter((r) => r.status !== 'pending').map((r) => h('div', { class: 'list-row' },
        h('div', {}, h('strong', {}, name(r.employee_id)), h('small', {}, `${md(r.work_date)} · ${r.minutes} min`)),
        badge(r.status, r.status === 'approved' ? 'ok' : 'bad')))));
}

// ---------------------------------------------------------------- Payroll
async function payroll(root, periodId) {
  await load();
  const period = S.periods.find((p) => p.id === periodId) || openPeriod() || S.periods[0];
  const pick = h('select', { 'aria-label': 'Cutoff', onchange: () => payroll(root, pick.value) },
    S.periods.map((p) => h('option', { value: p.id, selected: p.id === period?.id }, `${md(p.start_date)}–${fmtDate(p.end_date)} · ${p.status}`)));
  const newBtn = h('button', { class: 'btn small ghost', onclick: () => busy(newBtn, async () => {
    const r = await rpc('create_next_period'); toast(`New cutoff ${md(r.start_date)}–${md(r.end_date)}`, 'ok'); payroll(root, r.id);
  }) }, 'Start next cutoff');
  const head = h('section', { class: 'card' }, h('div', { class: 'row-between' }, h('h3', {}, 'Payroll'),
    openPeriod() ? null : newBtn), period ? pick : empty('No cutoffs yet.'));
  if (!period) { fill(root, head, newBtn); return; }

  const body = h('div', {});
  fill(root, head, body);

  if (period.status === 'open') {
    const [tablesRows, logs, ots, ewas] = await Promise.all([
      must(sb.from('contribution_tables').select('*')),
      must(sb.from('attendance_logs').select('employee_id,type,work_date,late_min').eq('business_id', S.business.id)
        .gte('work_date', period.start_date).lte('work_date', period.end_date)),
      must(sb.from('ot_requests').select('employee_id,status,minutes').eq('business_id', S.business.id)
        .gte('work_date', period.start_date).lte('work_date', period.end_date)),
      must(sb.from('ewa_requests').select('employee_id,status,amount,fee').eq('period_id', period.id)),
    ]);
    const tables = pickTables(tablesRows, period.end_date);
    const items = buildPayroll({ employees: S.employees, business: S.business, tables, logs, ots, ewas });
    const allOk = items.every(checkInvariant);
    const pendingOt = ots.filter((o) => o.status === 'pending').length;
    const lock = h('button', { class: 'btn primary block', disabled: !allOk, onclick: () => busy(lock, async () => {
      if (!confirm(`Lock payroll for ${md(period.start_date)}–${md(period.end_date)}? Attendance, OT and ${EWA_NAME} for this cutoff will be frozen.`)) return;
      const payload = items.map(({ full_name, ewa_recovered, net, ...r }) => r);
      const r = await rpc('lock_period', { p_period: period.id, p_items: payload });
      toast(`Locked: ${r.employees} employees, net ${peso(r.total_net)}`, 'ok'); payroll(root, period.id);
    }) }, 'Lock payroll');
    fill(body, 
      pendingOt ? h('div', { class: 'note warn' }, `${pendingOt} OT request(s) still pending: they are NOT included. `,
        h('button', { class: 'linklike', onclick: () => go('ot') }, 'Review OT')) : null,
      payrollTable(items, 'Preview (not saved yet)'),
      h('section', { class: 'card' },
        row('Invariant: gross − deductions − EWA recovered = net', allOk ? '✓ holds for every line' : '✗ check failed'),
        lock,
        h('p', { class: 'fine' }, 'Rates from contribution_tables: ', Object.values(tables).map((t) => t.source.split(':')[0]).join(' · '),
          '. Check against the agencies before the pitch. Minimum wages differ by region and change by wage order: keep each worker\'s rate at or above the rate for your region.')));
  } else {
    const [items, pays] = await Promise.all([
      must(sb.from('payroll_items').select('*').eq('period_id', period.id)),
      must(sb.from('payouts').select('*').eq('period_id', period.id).eq('kind', 'payroll')),
    ]);
    items.forEach((i) => { i.full_name = name(i.employee_id); });
    items.sort((a, b) => a.full_name.localeCompare(b.full_name));
    const pay = h('button', { class: 'btn primary block', onclick: () => busy(pay, async () => {
      if (!confirm('Pay out this cutoff? EWA is recovered first, then each net pay is sent (simulated).')) return;
      const r = await payout.settlePayroll({ periodId: period.id });
      toast(r.already_paid ? 'Already paid' : `Paid ${r.payouts} workers · ${peso(r.total_paid)}${r.held ? ` · ${r.held} on hold (no account)` : ''}`, 'ok');
      payroll(root, period.id);
    }) }, 'Pay out (simulated)');
    fill(body, 
      payrollTable(items, period.status === 'paid' ? 'Paid' : 'Locked'),
      period.status === 'locked' ? h('section', { class: 'card' }, pay, simulatedBanner()) : null,
      pays.length ? h('section', { class: 'card' }, h('h3', {}, 'Payroll payouts'),
        pays.map((p) => h('div', { class: 'list-row' },
          h('div', {}, h('strong', {}, name(p.employee_id), ' · ', peso(p.amount)),
            h('small', {}, `${channelLabel(p.channel)} ${p.account_masked} · `, h('span', { class: 'mono' }, p.reference))),
          badge(p.status === 'completed' ? 'Sent' : 'On hold', p.status === 'completed' ? 'ok' : 'warn'))),
        simulatedBanner()) : null);
  }
}

function payrollTable(items, title) {
  const tot = (k) => items.reduce((s, i) => s + Number(i[k]), 0);
  const cols = [['Days', 'days_worked', false], ['Basic', 'basic'], ['Late', 'late_ded'], ['OT', 'ot_pay'], ['Gross', 'gross'],
    ['SSS', 'sss'], ['PhilHealth', 'philhealth'], ['Pag-IBIG', 'pagibig'], ['Tax', 'wht'], [EWA_NAME, 'ewa_recovered'], ['Net', 'net']];
  const fmt = (v, money = true) => (money ? peso(v).replace('₱', '') : v);
  return h('section', { class: 'card' }, h('h3', {}, title),
    h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, 'Employee'), cols.map(([l]) => h('th', {}, l)))),
      h('tbody', {}, items.map((i) => h('tr', { onclick: () => sheet(i.full_name, payslipCard(i, null)) },
        h('td', {}, i.full_name), cols.map(([, k, m]) => h('td', { class: k === 'net' ? 'b' : '' }, fmt(i[k], m !== false)))))),
      h('tfoot', {}, h('tr', {}, h('td', {}, 'Total'), cols.map(([, k, m]) => h('td', {}, m === false ? '' : fmt(tot(k)))))))),
    h('p', { class: 'fine' }, 'Amounts in ₱. Tap a row for the payslip with formulas.'));
}

// ---------------------------------------------------------------- EWA
async function ewa(root) {
  const b = S.business; const p = openPeriod();
  const rows = await must(sb.from('ewa_requests').select('*').eq('business_id', b.id).order('requested_at', { ascending: false }).limit(50));
  const f = {
    on: h('input', { type: 'checkbox', checked: b.ewa_enabled }),
    cap: h('input', { type: 'number', min: 0, max: 100, step: 5, value: Math.round(b.ewa_cap_pct * 100) }),
    fee: h('input', { type: 'number', min: 0, step: 1, value: b.ewa_fee }),
    min: h('input', { type: 'number', min: 0, step: 50, value: b.ewa_min }),
    max: h('input', { type: 'number', min: 0, step: 50, value: b.ewa_max }),
  };
  f.on.checked = b.ewa_enabled;
  const save = h('button', { class: 'btn primary', onclick: () => busy(save, async () => {
    const upd = { ewa_enabled: f.on.checked, ewa_cap_pct: Number(f.cap.value) / 100, ewa_fee: Number(f.fee.value),
      ewa_min: Number(f.min.value), ewa_max: Number(f.max.value) };
    if (upd.ewa_min > upd.ewa_max) return toast('Minimum cannot be above maximum', 'error');
    await must(sb.from('businesses').update(upd).eq('id', b.id));
    await load(); toast('Settings saved', 'ok');
  }) }, 'Save settings');
  const field = (label, input, hint) => h('label', { class: 'field' }, h('span', {}, label), input, hint ? h('small', {}, hint) : null);
  const cur = p ? rows.filter((r) => r.period_id === p.id) : [];
  fill(root, 
    h('section', { class: 'card' }, h('h3', {}, `${EWA_NAME} settings`),
      h('label', { class: 'consent mini' }, f.on, h('span', {}, `Allow workers to withdraw earned pay before payday`)),
      h('div', { class: 'grid2' },
        field('Limit (% of earned, after est. deductions)', f.cap),
        field('Fee per withdrawal (₱)', f.fee, 'Pricing hypothesis; test in interviews'),
        field('Minimum per request (₱)', f.min), field('Maximum per request (₱)', f.max)),
      save,
      h('p', { class: 'fine' }, 'Employer-funded: the advance is your own payroll money released early through the payout partner and recovered on payday. ',
        'Workers without ID verification cannot withdraw; basic verification caps at ₱2,000 per cutoff.')),
    h('section', { class: 'card' }, h('h3', {}, 'This cutoff'),
      row('Withdrawals', cur.length), row('Principal', peso(cur.reduce((s, r) => s + Number(r.amount), 0))),
      row('Fees', peso(cur.reduce((s, r) => s + Number(r.fee), 0)))),
    h('section', { class: 'card' }, h('h3', {}, 'Recent withdrawals'),
      rows.length ? rows.map((r) => h('div', { class: 'list-row' },
        h('div', {}, h('strong', {}, name(r.employee_id), ' · ', peso(r.amount)),
          h('small', {}, `${fmtDateTime(r.requested_at)} · fee ${peso(r.fee)} · earned then ${peso(r.earned_to_date)}`)),
        badge(r.status === 'disbursed' ? 'To recover' : r.status, r.status === 'settled' ? 'ok' : 'warn'))) : empty('None yet.')));
}

// ---------------------------------------------------------------- Payouts ledger
async function payoutsView(root) {
  const rows = await must(sb.from('payouts').select('*').eq('business_id', S.business.id).order('created_at', { ascending: false }).limit(200));
  const sum = (k, f) => rows.filter(f).reduce((s, r) => s + Number(r[k]), 0);
  fill(root, 
    simulatedBanner(),
    h('div', { class: 'stats' },
      h('div', { class: 'stat' }, h('small', {}, `${EWA_NAME} sent`), h('strong', {}, peso(sum('amount', (r) => r.kind === 'ewa')))),
      h('div', { class: 'stat' }, h('small', {}, 'Salaries sent'), h('strong', {}, peso(sum('amount', (r) => r.kind === 'payroll' && r.status === 'completed')))),
      h('div', { class: 'stat' }, h('small', {}, 'Fees (revenue)'), h('strong', {}, peso(sum('fee', (r) => r.status === 'completed'))))),
    h('section', { class: 'card' }, h('h3', {}, 'Ledger'),
      rows.length ? rows.map((r) => h('div', { class: 'list-row' },
        h('div', {}, h('strong', {}, r.kind === 'ewa' ? EWA_NAME : 'Salary', ' · ', name(r.employee_id), ' · ', peso(r.amount)),
          h('small', {}, `${fmtDateTime(r.created_at)} · ${channelLabel(r.channel)} ${r.account_masked} · fee ${peso(r.fee)} · `,
            h('span', { class: 'mono' }, r.reference))),
        badge(r.status === 'completed' ? 'Sent' : r.status, r.status === 'completed' ? 'ok' : 'warn'))) : empty('No payouts yet.'),
      h('p', { class: 'fine' }, 'Every payout carries an idempotency key, so a double tap or a retry cannot pay twice.')));
}

// ---------------------------------------------------------------- Flags (AML)
async function flags(root) {
  const rows = await must(sb.from('risk_flags').select('*').eq('business_id', S.business.id).order('created_at', { ascending: false }).limit(100));
  const mark = (r, status, btn) => busy(btn, async () => {
    await must(sb.from('risk_flags').update({ status, reviewed_by: S.profile.user_id, reviewed_at: new Date().toISOString() }).eq('id', r.id));
    toast(status === 'escalated' ? 'Escalated to the compliance officer' : 'Marked reviewed', 'ok'); flags(root);
  });
  fill(root, h('section', { class: 'card' }, h('h3', {}, 'Unusual activity'),
    rows.length ? rows.map((r) => {
      const ok = h('button', { class: 'btn small ghost', onclick: () => mark(r, 'reviewed', ok) }, 'Reviewed');
      const esc = h('button', { class: 'btn small ghost', onclick: () => mark(r, 'escalated', esc) }, 'Escalate');
      return h('div', { class: 'list-row' }, h('div', {}, h('strong', {}, name(r.employee_id), ' · ', r.kind.replaceAll('_', ' ')),
        h('small', {}, fmtDateTime(r.created_at), ' · ', r.detail)),
        r.status === 'open' ? h('div', { class: 'badges' }, ok, esc) : badge(r.status, r.status === 'escalated' ? 'bad' : 'ok'));
    }) : empty('No flags.'),
    h('p', { class: 'fine' }, 'Rules: repeated near-maximum withdrawals; withdrawal within 72 h of a payout-account change; account changes (24 h cooling-off). ',
      'Flags are rule-based and reviewed by a person (no AI decisions). Escalations go to the compliance officer (',
      S.business.compliance_officer || 'unassigned', '); where required, the licensed partner files an STR with the AMLC within 5 working days.')));
}

// ---------------------------------------------------------------- Team
async function team(root) {
  fill(root, h('section', { class: 'card' }, h('h3', {}, `Team (${S.employees.length})`),
    S.employees.map((e) => h('div', { class: 'list-row', onclick: () => editEmp(e, () => team(root)) },
      h('div', {}, h('strong', {}, e.full_name, e.user_id ? '' : h('small', {}, ' · no app login')),
        h('small', {}, `${e.position || ''} · ${e.pay_basis === 'daily' ? `${peso(e.rate)}/day` : `${peso(e.rate)}/mo`} · ${e.sched_start.slice(0, 5)}–${e.sched_end.slice(0, 5)} · ${e.payout_channel ? `${channelLabel(e.payout_channel)} ${maskAccount(e.payout_account)}` : 'no payout account'}`)),
      h('div', { class: 'badges' }, e.is_mwe ? badge('MWE') : null, badge(e.kyc_tier ? `ID tier ${e.kyc_tier}` : 'ID not verified', e.kyc_tier ? 'ok' : 'warn')))),
    h('p', { class: 'fine' }, 'Tap a person to edit rate or schedule. Rates must meet the minimum wage of your region (set by each Regional Wage Board). Demo business: Region I, ₱480/day for establishments with fewer than 10 workers.')));
}

function editEmp(e, after) {
  const rate = h('input', { type: 'number', step: '0.01', value: e.rate });
  const st = h('input', { type: 'time', value: e.sched_start.slice(0, 5) });
  const en = h('input', { type: 'time', value: e.sched_end.slice(0, 5) });
  const mwe = h('input', { type: 'checkbox' }); mwe.checked = e.is_mwe;
  const save = h('button', { class: 'btn primary block', onclick: () => busy(save, async () => {
    await must(sb.from('employees').update({ rate: Number(rate.value), sched_start: st.value, sched_end: en.value, is_mwe: mwe.checked }).eq('id', e.id));
    await load(); s.close(); toast('Saved', 'ok'); after();
  }) }, 'Save');
  const field = (label, input) => h('label', { class: 'field' }, h('span', {}, label), input);
  const s = sheet(e.full_name, h('div', { class: 'stack' },
    field(e.pay_basis === 'daily' ? 'Daily rate (₱)' : 'Monthly rate (₱)', rate),
    h('div', { class: 'grid2' }, field('Schedule start', st), field('Schedule end', en)),
    h('label', { class: 'consent mini' }, mwe, h('span', {}, 'Minimum wage earner (tax-exempt on minimum wage)')),
    save));
}

boot();

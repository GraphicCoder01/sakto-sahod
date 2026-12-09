import { sb, must, rpc } from './supabase.js';
import { APP_NAME, EWA_NAME } from './config.js';
import { requireRole, signOut } from './auth.js';
import { selfieUrl, getLocation } from './attendance.js';
import { payout, payoutStatus, providerLabel } from './payout.js';
import { pickTables, buildPayroll, checkInvariant } from './payroll.js';
import { payslipCard } from './payslip.js';
import { fill, h, $, peso, row, badge, empty, busy, toast, sheet, fmtDate, fmtTime, fmtDateTime, todayPH, maskAccount, channelLabel, simulatedBanner, setPayoutProvider } from './ui.js';

const app = $('#app');
const S = { profile: null, business: null, employees: [], periods: [], workplaces: [] };
let tab = 'home';
const TABS = [['home', 'Home'], ['att', 'Attendance'], ['ot', 'Overtime'], ['payroll', 'Payroll'],
  ['ewa', EWA_NAME], ['payouts', 'Payouts'], ['flags', 'Flags'], ['team', 'Team']];
const name = (id) => S.employees.find((e) => e.id === id)?.full_name || '—';
const wpName = (id) => S.workplaces.find((w) => w.id === id)?.name;
/** still working on this date (not separated before it) */
const workingOn = (e, d = todayPH()) => e.active && (!e.separated_on || d <= e.separated_on);
const REASONS = { resigned: 'Resigned', end_of_contract: 'End of contract', terminated: 'Terminated', other: 'Other' };
const md = (d) => fmtDate(d, { month: 'short', day: 'numeric' });

async function load() {
  S.business = await must(sb.from('businesses').select('*').eq('owner_id', S.profile.user_id).single());
  setPayoutProvider(S.business.payout_provider);
  S.employees = await must(sb.from('employees').select('*').eq('business_id', S.business.id).order('full_name'));
  S.workplaces = await must(sb.from('workplaces').select('*').eq('business_id', S.business.id).order('created_at'));
  S.billing = await rpc('my_billing').catch(() => null);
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
    h('main', { class: 'wrap wide' }, accountBanner(), content));
  const views = { home, att, ot, payroll, ewa, payouts: payoutsView, flags, team };
  views[tab](content).catch((e) => { console.error(e); fill(content, empty(e.message)); });
}
const go = (t) => { tab = t; render(); };
const isVerified = () => ['verified', 'simulated_verified'].includes(S.business.kyc_status);
const SUB = { trial: ['Free trial', 'info'], active: ['Subscription active', 'ok'], grace: ['Payment overdue', 'warn'], lapsed: ['Subscription lapsed', 'bad'], cancelled: ['Cancelled', 'bad'] };
function subBanner() {
  const b = S.billing; if (!b) return null;
  if (b.status === 'lapsed' || b.status === 'cancelled') return h('div', { class: 'note bad-note' }, h('strong', {}, 'Subscription ', b.status === 'cancelled' ? 'cancelled. ' : 'lapsed. '),
    'New clock-ins, new workers and Sahod Agad are paused. You can still run and pay payroll for days already worked. Contact Sahod Sakto to pay.');
  if (b.status === 'grace') return h('div', { class: 'note warn' }, h('strong', {}, 'Payment overdue. '),
    `Please pay your subscription. After ${b.grace_days} grace days, clock-in and Sahod Agad pause.`);
  if (b.status === 'trial') return h('div', { class: 'note' }, h('strong', {}, `Free trial until ${fmtDate(b.trial_ends)}. `),
    `Then ${peso(b.price_per_worker)} per active worker per month (minimum ${peso(b.min_monthly)}).`);
  return null;
}
function accountBanner() {
  const sb_ = subBanner();
  const kyc = kycBanner();
  return sb_ || kyc ? h('div', {}, sb_, kyc) : null;
}
function kycBanner() {
  if (S.business.status === 'disabled') return h('div', { class: 'note bad-note' }, 'This payroll account is disabled by Sahod Sakto. Clock-in, Sahod Agad and payouts are stopped. Contact support.');
  if (!isVerified()) return h('div', { class: 'note warn' }, h('strong', {}, 'Verification pending. '),
    'You can add workers, set workplaces and record attendance now. Sahod Agad and payouts unlock after Sahod Sakto verifies your permit and TIN.');
  return null;
}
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
  const active = S.employees.filter((e) => workingOn(e, today)).length;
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
    subscriptionCard(),
    h('section', { class: 'card' }, h('h3', {}, 'Platform fees recorded (all time)'), row('Fees', peso(feeTotal)),
      h('p', { class: 'fine' }, `${peso(S.business.ewa_fee)} per ${EWA_NAME} withdrawal (paid by the worker, shown before confirm) and ${peso(S.business.payout_fee)} per payroll payout (paid by you).`)));
}

function subscriptionCard() {
  const b = S.billing; if (!b) return null;
  const [label, kind] = SUB[b.status] || [b.status, ''];
  return h('section', { class: 'card' },
    h('div', { class: 'row-between' }, h('h3', {}, 'Subscription · Starter plan'), badge(label, kind)),
    row('Price', `${peso(b.price_per_worker)} per active worker / month (minimum ${peso(b.min_monthly)})`),
    row('Active workers this month', b.billable_this_month),
    row('Estimated this month', peso(b.estimate_this_month)),
    b.status === 'trial' ? row('Free trial ends', fmtDate(b.trial_ends)) : row('Paid until', b.paid_until ? fmtDate(b.paid_until) : '—'),
    h('details', {}, h('summary', {}, `Invoices (${b.invoices.length})`),
      b.invoices.length ? b.invoices.map((i) => h('div', { class: 'list-row' },
        h('div', {}, h('strong', {}, fmtDate(i.period_month, { month: 'long', year: 'numeric' }), ' · ', peso(i.amount)),
          h('small', {}, `${i.billable_workers} active workers`, i.status === 'paid' ? ` · paid ${fmtDate(i.paid_at)} via ${i.payment_method} (${i.payment_ref})` : ` · due ${fmtDate(i.due_date)}`)),
        badge(i.status === 'paid' ? 'Paid' : i.status === 'void' ? 'Void' : 'Due', i.status === 'paid' ? 'ok' : i.status === 'due' ? 'warn' : ''))) : empty('No invoices yet.')),
    h('p', { class: 'fine' }, 'An active worker is anyone who clocked in that month (or a monthly-rate worker still employed). Seasonal or separated workers who don\'t work cost nothing. ',
      'Pay by GCash, Maya or bank transfer; Sahod Sakto records the payment.'));
}

// ---------------------------------------------------------------- Attendance
const hhmm = (ts) => new Date(ts).toLocaleTimeString('en-GB', { timeZone: 'Asia/Manila', hour: '2-digit', minute: '2-digit', hour12: false });

async function att(root, date = todayPH()) {
  const logs = await must(sb.from('attendance_logs').select('*').eq('business_id', S.business.id).eq('work_date', date).order('ts'));
  const period = S.periods.find((p) => date >= p.start_date && date <= p.end_date);
  const editable = !period || period.status === 'open';
  const redo = () => att(root, date);
  const picker = h('input', { type: 'date', value: date, max: todayPH(), onchange: () => att(root, picker.value) });

  const rows = S.employees.filter((e) => workingOn(e, date) || logs.some((l) => l.employee_id === e.id)).map((e) => {
    const mine = logs.filter((l) => l.employee_id === e.id);
    const addBtn = editable ? h('button', { class: 'btn small ghost', onclick: () => addPunch(e, date, mine, redo) }, '+ Add punch') : null;
    if (!mine.length) return h('div', { class: 'list-row dim-name' }, h('strong', {}, e.full_name), h('div', { class: 'badges' }, badge('No punch'), addBtn));
    return h('div', { class: 'att-block' },
      h('div', { class: 'row-between att-name' }, h('span', {}, e.full_name, h('small', {}, ` ${e.position || ''}`)), addBtn),
      mine.map((l) => h('div', { class: 'list-row' },
        h('div', {}, h('strong', {}, l.type === 'in' ? 'In ' : 'Out ', fmtTime(l.ts)),
          h('small', {}, [
            l.distance_m != null ? `${Math.round(l.distance_m)} m${S.workplaces.length > 1 && wpName(l.workplace_id) ? ` from ${wpName(l.workplace_id)}` : ''}` : null,
            l.original_ts ? `was ${fmtTime(l.original_ts)}` : null,
            l.status === 'corrected' && l.correction_reason ? `${l.manual ? 'added' : 'edited'}: ${l.correction_reason}` : null,
          ].filter(Boolean).join(' · '))),
        h('div', { class: 'badges' },
          l.manual ? badge('Manual entry', 'info')
            : l.roaming ? badge('Roaming', 'info')
            : l.within_geofence === false ? (l.location_verified ? badge('Outside · checked', 'info') : badge('Outside area', 'bad'))
            : badge('On site', 'ok'),
          l.late_min ? badge(`${l.late_min} min late`, 'warn') : null,
          l.ot_min ? badge(`OT ${l.ot_min}`, 'info') : null,
          l.manual ? null : h('button', { class: 'btn small ghost', onclick: () => showSelfie(l, e) }, 'Selfie'),
          editable ? h('button', { class: 'btn small ghost', onclick: () => editPunch(l, e, redo) }, 'Edit') : null))));
  });

  fill(root,
    workplacesCard(),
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

/** Workplaces: one or more pins, each with its own radius. */
function workplacesCard() {
  const active = S.workplaces.filter((w) => w.active);
  return h('section', { class: 'card' },
    h('details', {},
      h('summary', {}, `Workplaces & geofence · ${active.length} active`),
      h('div', { style: 'margin-top:.6rem' },
        S.workplaces.map((w) => h('div', { class: 'list-row' },
          h('div', {}, h('strong', {}, w.name), h('small', {}, `${w.radius_m} m radius · ${Number(w.lat).toFixed(5)}, ${Number(w.lng).toFixed(5)}`,
            ` · ${S.employees.filter((e) => e.workplace_id === w.id).length} assigned`)),
          h('div', { class: 'badges' }, w.active ? null : badge('Archived'),
            h('a', { class: 'btn small ghost', target: '_blank', rel: 'noopener', href: `https://www.google.com/maps?q=${w.lat},${w.lng}` }, 'Map'),
            h('button', { class: 'btn small ghost', onclick: () => editWorkplace(w) }, 'Edit')))),
        h('button', { class: 'btn ghost block', onclick: () => editWorkplace(null) }, '+ Add workplace'),
        h('p', { class: 'fine' }, 'Each worker is checked against their assigned workplace (or the nearest one if none is assigned). Roaming workers such as riders have no area check; their location is still recorded. ',
          'Moving a workplace applies to new punches; past punches keep their result. Use Edit → "mark as checked" for ones you have reviewed.'))));
}

function editWorkplace(w) {
  const nm = h('input', { type: 'text', value: w?.name || '', placeholder: 'e.g. Main store, Branch 2, Site: Bantay school', 'aria-label': 'Workplace name' });
  const coords = h('input', { type: 'text', value: w ? `${Number(w.lat).toFixed(6)}, ${Number(w.lng).toFixed(6)}` : '',
    'aria-label': 'Workplace coordinates', placeholder: '16.416400, 120.593000' });
  const radius = h('input', { type: 'number', min: 30, max: 2000, step: 10, value: w?.radius_m || 150, 'aria-label': 'Radius in metres' });
  const status = h('p', { class: 'fine' });
  const here = h('button', { class: 'btn ghost block', onclick: () => busy(here, async () => {
    const loc = await getLocation();
    coords.value = `${loc.lat.toFixed(6)}, ${loc.lng.toFixed(6)}`;
    status.textContent = `Your phone's location (±${Math.round(loc.accuracy)} m).` +
      (loc.accuracy > 100 ? ' Accuracy is low: step outside or near a window and try again.' : '');
  }) }, '📍 Use my current location');
  const saveWith = (active, btn) => busy(btn, async () => {
    const m = coords.value.match(/(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)/);
    if (!m) return toast('Enter coordinates like 16.4164, 120.5930, or use your current location', 'error');
    await rpc('save_workplace', { p_id: w?.id || null, p_name: nm.value, p_lat: Number(m[1]), p_lng: Number(m[2]),
      p_radius: Number(radius.value), p_active: active });
    await load(); s.close(); toast(active ? 'Workplace saved' : 'Workplace archived', 'ok'); render();
  });
  const save = h('button', { class: 'btn primary block', onclick: () => saveWith(true, save) }, 'Save workplace');
  const archive = w && w.active ? h('button', { class: 'btn ghost block', onclick: () => saveWith(false, archive) }, 'Archive this workplace') : null;
  const field = (label, input, hint) => h('label', { class: 'field' }, h('span', {}, label), input, hint ? h('small', {}, hint) : null);
  const s = sheet(w ? `Edit · ${w.name}` : 'Add workplace', h('div', { class: 'stack' },
    field('Name', nm),
    here, status,
    field('Coordinates (latitude, longitude)', coords, 'Or paste from Google Maps: long-press the spot, copy the numbers.'),
    field('Radius (metres)', radius, 'Small shop 100–150 m · resort or construction site 300–500 m. Up to 50 m of GPS error is tolerated.'),
    save, archive));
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
    const items = buildPayroll({ employees: S.employees, business: S.business, tables, logs, ots, ewas, period });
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
    const viaPM = S.business.payout_provider === 'paymongo';
    const pay = h('button', { class: 'btn primary block', onclick: () => busy(pay, async () => {
      if (!confirm(`Pay out this cutoff? EWA is recovered first, then each net pay is sent (${viaPM ? 'PayMongo test mode' : 'simulated'}).`)) return;
      const r = await payout.settlePayroll({ periodId: period.id, viaPaymongo: viaPM });
      const failed = (r.sent || []).filter((x) => x.status === 'failed').length;
      toast(r.already_paid ? 'Already paid' : `Paid ${r.payouts} workers · ${peso(r.total_paid)}${r.held ? ` · ${r.held} on hold (no account)` : ''}${failed ? ` · ${failed} failed, see Payouts` : ''}`, failed ? 'warn' : 'ok');
      if (r.send_error) toast('PayMongo: ' + r.send_error + '. Open Payouts → Send pending to try again.', 'bad');
      payroll(root, period.id);
    }) }, viaPM ? 'Pay out via PayMongo (test)' : 'Pay out (simulated)');
    fill(body, 
      payrollTable(items, period.status === 'paid' ? 'Paid' : 'Locked'),
      period.status === 'locked' ? h('section', { class: 'card' }, pay, simulatedBanner()) : null,
      pays.length ? h('section', { class: 'card' }, h('h3', {}, 'Payroll payouts'),
        pays.map((p) => h('div', { class: 'list-row' },
          h('div', {}, h('strong', {}, name(p.employee_id), ' · ', peso(p.amount)),
            h('small', {}, `${channelLabel(p.channel)} ${p.account_masked} · `, h('span', { class: 'mono' }, p.reference))),
          badge(...payoutStatus(p)))),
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
        badge(r.status === 'disbursed' ? 'To recover' : r.status === 'rejected' ? 'Failed · not deducted' : r.status, r.status === 'settled' ? 'ok' : 'warn'))) : empty('None yet.')));
}

// ---------------------------------------------------------------- Payouts ledger
async function payoutsView(root) {
  if (S.business.payout_provider === 'paymongo') await payout.refresh().catch(() => null); // pick up PayMongo results
  const rows = await must(sb.from('payouts').select('*').eq('business_id', S.business.id).order('created_at', { ascending: false }).limit(200));
  const sum = (k, f) => rows.filter(f).reduce((s, r) => s + Number(r[k]), 0);
  const viaPM = S.business.payout_provider === 'paymongo' || rows.some((r) => r.provider === 'paymongo');
  const waiting = rows.filter((r) => r.provider === 'paymongo' && r.status === 'pending');
  const act = (label, fn) => { const b = h('button', { class: 'btn small', onclick: () => busy(b, async () => {
    const r = await fn(); const n = r.results?.length || 0;
    toast(n ? `${n} updated` : 'Nothing to update', 'ok'); payoutsView(root);
  }) }, label); return b; };
  fill(root, 
    simulatedBanner(),
    viaPM ? h('section', { class: 'card' }, h('h3', {}, 'PayMongo'),
      h('p', { class: 'fine' }, `Payouts for this account go through ${providerLabel(S.business.payout_provider)}. `,
        waiting.length ? `${waiting.length} waiting for PayMongo.` : 'Nothing waiting.'),
      h('div', { class: 'chips' }, act('Send pending', () => payout.send()), act('Refresh status', () => payout.refresh()))) : null,
    h('div', { class: 'stats' },
      h('div', { class: 'stat' }, h('small', {}, `${EWA_NAME} sent`), h('strong', {}, peso(sum('amount', (r) => r.kind === 'ewa')))),
      h('div', { class: 'stat' }, h('small', {}, 'Salaries sent'), h('strong', {}, peso(sum('amount', (r) => r.kind === 'payroll' && r.status === 'completed')))),
      h('div', { class: 'stat' }, h('small', {}, 'Fees (revenue)'), h('strong', {}, peso(sum('fee', (r) => r.status === 'completed'))))),
    h('section', { class: 'card' }, h('h3', {}, 'Ledger'),
      rows.length ? rows.map((r) => h('div', { class: 'list-row' },
        h('div', {}, h('strong', {}, r.kind === 'ewa' ? EWA_NAME : 'Salary', ' · ', name(r.employee_id), ' · ', peso(r.amount)),
          h('small', {}, `${fmtDateTime(r.created_at)} · ${channelLabel(r.channel)} ${r.account_masked} · fee ${peso(r.fee)} · `,
            h('span', { class: 'mono' }, r.reference),
            r.provider_transfer_id ? h('span', { class: 'mono' }, ` · ${r.provider_transfer_id}`) : null,
            r.failure_reason ? h('span', { class: 'bad-text' }, ` · ${r.failure_reason}`) : null)),
        h('div', { class: 'chips' }, badge(...payoutStatus(r)),
          r.status === 'failed' && r.kind === 'payroll' ? act('Send again', () => payout.retry(r.id)) : null))) : empty('No payouts yet.'),
      h('p', { class: 'fine' }, 'Every payout carries an idempotency key, so a double tap or a retry cannot pay twice.')));
}

// ---------------------------------------------------------------- Flags (AML)
const OUTCOME = { false_alarm: ['Closed: false alarm', 'ok'], hold: ['Sahod Agad on hold', 'bad'], released: ['Hold released', 'ok'], reported: ['Reported to payout partner', 'bad'] };
async function flags(root) {
  const rows = await must(sb.from('risk_flags').select('*').eq('business_id', S.business.id).order('created_at', { ascending: false }).limit(100));
  const act = (r, action, btn) => busy(btn, async () => {
    let note = null;
    if (action === 'escalated') {
      note = prompt('Why are you escalating? (sent to the Sahod Sakto compliance officer)', '');
      if (note === null) return;
    }
    await rpc('owner_flag', { p_flag: r.id, p_action: action, p_note: note });
    toast(action === 'escalated' ? 'Sent to the Sahod Sakto compliance officer' : 'Marked reviewed', 'ok'); flags(root);
  });
  const status = (r) => {
    if (r.outcome) { const [l, k] = OUTCOME[r.outcome] || [r.outcome, '']; return badge(l, k); }
    if (r.status === 'escalated') return badge('Escalated · waiting for Sahod Sakto', 'warn');
    return badge(r.status, r.status === 'reviewed' ? 'ok' : '');
  };
  fill(root, h('section', { class: 'card' }, h('h3', {}, 'Unusual activity'),
    rows.length ? rows.map((r) => {
      const ok = h('button', { class: 'btn small ghost', onclick: () => act(r, 'reviewed', ok) }, 'Reviewed');
      const esc = h('button', { class: 'btn small ghost', onclick: () => act(r, 'escalated', esc) }, 'Escalate');
      return h('div', { class: 'list-row' }, h('div', {}, h('strong', {}, name(r.employee_id), ' · ', r.kind.replaceAll('_', ' ')),
        h('small', {}, fmtDateTime(r.created_at), ' · ', r.detail),
        r.resolution_note ? h('small', {}, r.outcome ? 'Sahod Sakto: ' : 'Your note: ', r.resolution_note) : null),
        r.status === 'open' ? h('div', { class: 'badges' }, ok, esc) : status(r));
    }) : empty('No flags.'),
    h('p', { class: 'fine' }, 'Rules: repeated near-maximum withdrawals; withdrawal within 72 h of a payout-account change; account changes (24 h cooling-off). ',
      'Flags are rule-based and reviewed by a person (no AI decisions). Escalate what you cannot explain: the Sahod Sakto compliance officer reviews it, can put the worker\'s Sahod Agad on hold, and if it is suspicious our licensed payout partner (the covered institution) files a report with the AMLC within 5 working days.')));
}

// ---------------------------------------------------------------- Team
let teamView = 'active';
async function team(root) {
  const where = (e) => e.roaming ? 'Roaming' : (wpName(e.workplace_id) || 'Nearest workplace');
  const today = todayPH();
  const current = S.employees.filter((e) => !e.separated_on || e.separated_on >= today);
  const separated = S.employees.filter((e) => e.separated_on && e.separated_on < today);
  const shown = teamView === 'active' ? current : separated;
  const tabBtn = (id, label) => h('button', { class: `chip${teamView === id ? ' on' : ''}`, onclick: () => { teamView = id; team(root); } }, label);
  fill(root,
    h('section', { class: 'card' },
      h('div', { class: 'row-between' }, h('h3', {}, `Team (${current.length})`),
        h('button', { class: 'btn small primary', onclick: () => addWorker(() => team(root)) }, '+ Add worker')),
      h('div', { class: 'chips', style: 'margin:.3rem 0 .4rem' }, tabBtn('active', `Active (${current.length})`), tabBtn('separated', `Separated (${separated.length})`)),
      shown.length ? null : empty(teamView === 'active' ? 'No active workers yet.' : 'No separated workers.'),
      shown.map((e) => h('div', { class: 'list-row clickable', onclick: () => editEmp(e, () => team(root)) },
        h('div', {}, h('strong', {}, e.full_name),
          h('small', {}, `${e.position || ''} · ${e.pay_basis === 'daily' ? `${peso(e.rate)}/day` : `${peso(e.rate)}/mo`} · ${e.sched_start.slice(0, 5)}–${e.sched_end.slice(0, 5)} · ${where(e)}`),
          h('small', {}, e.payout_channel ? `${channelLabel(e.payout_channel)} ${maskAccount(e.payout_account)}` : 'no payout account yet')),
        h('div', { class: 'badges' },
          e.separated_on ? badge(e.separated_on < today ? `Separated ${fmtDate(e.separated_on, { month: 'short', day: 'numeric' })}` : `Leaving · last day ${fmtDate(e.separated_on, { month: 'short', day: 'numeric' })}`, e.separated_on < today ? '' : 'warn') : null,
          !e.user_id && e.invite_code ? badge('Invite pending', 'warn') : !e.user_id ? badge('No app login') : null,
          e.roaming ? badge('Roaming', 'info') : null,
          e.is_mwe ? badge('MWE') : null,
          e.user_id ? badge(e.kyc_tier ? `ID tier ${e.kyc_tier}` : 'ID not verified', e.kyc_tier ? 'ok' : 'warn') : null))),
      h('p', { class: 'fine' }, 'Tap a person to edit, assign a workplace, or show their invite. Rates must meet the minimum wage of your region (set by each Regional Wage Board). Demo business: Region I, ₱480/day for establishments with fewer than 10 workers.')),
    h('section', { class: 'card' }, h('h3', {}, 'How a new worker joins'),
      h('ol', { class: 'steps' },
        h('li', {}, 'Tap ', h('strong', {}, '+ Add worker'), ': name, rate, schedule, workplace.'),
        h('li', {}, 'Send the invite link and code by SMS or Messenger.'),
        h('li', {}, 'They open the link, make a password, give consent, verify their ID and add GCash, Maya or bank.'),
        h('li', {}, 'They can clock in the same day. No smartphone? Record their time with ', h('strong', {}, '+ Add punch'), ' in Attendance.'))));
}

function workerFields(e) {
  const nm = h('input', { type: 'text', value: e?.full_name || '', placeholder: 'Full name', 'aria-label': 'Full name' });
  const pos = h('input', { type: 'text', value: e?.position || '', placeholder: 'Position, e.g. Cook', 'aria-label': 'Position' });
  const basis = h('select', { 'aria-label': 'Pay basis' }, h('option', { value: 'daily' }, 'Daily rate'), h('option', { value: 'monthly' }, 'Monthly rate'));
  basis.value = e?.pay_basis || 'daily';
  const rate = h('input', { type: 'number', step: '0.01', min: 1, value: e?.rate ?? '', placeholder: '₱', 'aria-label': 'Rate' });
  const st = h('input', { type: 'time', value: (e?.sched_start || '08:00').slice(0, 5), 'aria-label': 'Schedule start' });
  const en = h('input', { type: 'time', value: (e?.sched_end || '17:00').slice(0, 5), 'aria-label': 'Schedule end' });
  const mwe = h('input', { type: 'checkbox' }); mwe.checked = e ? e.is_mwe : true;
  const place = h('select', { 'aria-label': 'Workplace' },
    h('option', { value: '' }, 'Nearest workplace (any)'),
    S.workplaces.filter((w) => w.active || w.id === e?.workplace_id).map((w) => h('option', { value: w.id }, w.name)),
    h('option', { value: 'roaming' }, 'Roaming: no area check (riders, field staff)'));
  place.value = e?.roaming ? 'roaming' : (e?.workplace_id || (e ? '' : S.workplaces.find((w) => w.active)?.id || ''));
  const field = (label, input) => h('label', { class: 'field' }, h('span', {}, label), input);
  const el = h('div', { class: 'stack' },
    e ? null : field('Full name', nm), field('Position', pos),
    h('div', { class: 'grid2' }, field('Pay basis', basis), field('Rate (₱)', rate)),
    h('div', { class: 'grid2' }, field('Schedule start', st), field('Schedule end', en)),
    field('Workplace', place),
    h('label', { class: 'consent mini' }, mwe, h('span', {}, 'Minimum wage earner (tax-exempt on minimum wage)')));
  const values = () => ({ full_name: nm.value.trim(), position: pos.value.trim(), pay_basis: basis.value, rate: Number(rate.value),
    sched_start: st.value, sched_end: en.value, is_mwe: mwe.checked,
    roaming: place.value === 'roaming', workplace_id: place.value && place.value !== 'roaming' ? place.value : null });
  return { el, values };
}

function addWorker(after) {
  const f = workerFields(null);
  const save = h('button', { class: 'btn primary block', onclick: () => busy(save, async () => {
    const v = f.values();
    const r = await rpc('add_worker', { p_full_name: v.full_name, p_position: v.position, p_pay_basis: v.pay_basis, p_rate: v.rate,
      p_sched_start: v.sched_start, p_sched_end: v.sched_end, p_is_mwe: v.is_mwe, p_workplace_id: v.workplace_id, p_roaming: v.roaming });
    await load(); s.close(); after();
    showInvite(S.employees.find((e) => e.id === r.employee_id) || { full_name: v.full_name, invite_code: r.invite_code, invite_expires_at: r.expires_at });
  }) }, 'Add and create invite');
  const s = sheet('Add worker', h('div', { class: 'stack' }, f.el, save));
}

function showInvite(e) {
  const link = `${location.origin}${location.pathname.replace(/owner\.html$/, '')}index.html?invite=${e.invite_code}`;
  const until = e.invite_expires_at ? fmtDate(e.invite_expires_at, { month: 'short', day: 'numeric' }) : '';
  const msg = `Hi ${e.full_name.split(' ')[0]}! ${S.business.name} invites you to ${APP_NAME} for attendance and pay. ` +
    `Open ${link} and use code ${e.invite_code}${until ? ` (valid until ${until})` : ''}.`;
  const copy = h('button', { class: 'btn primary block', onclick: async () => {
    try { await navigator.clipboard.writeText(msg); toast('Invite message copied', 'ok'); } catch { toast('Copy failed: select the text and copy it', 'error'); }
  } }, 'Copy invite message');
  const share = navigator.share ? h('button', { class: 'btn ghost block', onclick: () => navigator.share({ text: msg }).catch(() => {}) }, 'Share (Messenger, SMS…)') : null;
  sheet(`Invite · ${e.full_name}`, h('div', { class: 'stack center' },
    h('small', { class: 'muted' }, 'Invite code'),
    h('div', { class: 'invite-code' }, e.invite_code),
    until ? h('small', { class: 'muted' }, `Valid until ${until} · one use`) : null,
    h('p', { class: 'invite-msg' }, msg),
    copy, share,
    h('a', { class: 'btn ghost block', href: `sms:?&body=${encodeURIComponent(msg)}` }, 'Send by SMS')));
}

function separateWorker(e, after) {
  const day = h('input', { type: 'date', value: todayPH(), 'aria-label': 'Last working day' });
  const reason = h('select', { 'aria-label': 'Reason' }, Object.entries(REASONS).map(([k, v]) => h('option', { value: k }, v)));
  const note = h('input', { type: 'text', placeholder: 'Note (optional), e.g. resignation letter received Dec 2', 'aria-label': 'Note' });
  const save = h('button', { class: 'btn primary block', onclick: () => busy(save, async () => {
    if (!confirm(`Separate ${e.full_name}, last working day ${day.value}?`)) return;
    await rpc('separate_worker', { p_employee: e.id, p_last_day: day.value, p_reason: reason.value, p_note: note.value || null });
    await load(); s.close(); toast(`${e.full_name}: separation saved`, 'ok'); after();
  }) }, 'Save separation');
  const field = (label, input) => h('label', { class: 'field' }, h('span', {}, label), input);
  const s = sheet(`Separate · ${e.full_name}`, h('div', { class: 'stack' },
    field('Last working day', day), field('Reason', reason), note,
    h('ul', { class: 'steps' },
      h('li', {}, 'Sahod Agad turns off now. Clock-in works until the last day, then stops.'),
      h('li', {}, 'Final pay comes in the cutoff that holds the last day, with any Sahod Agad recovered. If final pay is smaller, you absorb the difference: the worker owes nothing.'),
      h('li', {}, 'After that cutoff they get no more payroll lines. Records and payslips are kept; they can still sign in to see them.'),
      h('li', {}, 'Release final pay and a certificate of employment on time (DOLE rules; check the current advisory).')),
    save));
}

function editEmp(e, after) {
  const f = workerFields(e);
  const save = h('button', { class: 'btn primary block', onclick: () => busy(save, async () => {
    const v = f.values();
    if (!v.rate || v.rate <= 0) return toast('Enter the rate', 'error');
    if (v.sched_end <= v.sched_start) return toast('Schedule end must be after start', 'error');
    await must(sb.from('employees').update({ position: v.position || null, pay_basis: v.pay_basis, rate: v.rate,
      sched_start: v.sched_start, sched_end: v.sched_end, is_mwe: v.is_mwe, workplace_id: v.workplace_id, roaming: v.roaming }).eq('id', e.id));
    await load(); s.close(); toast('Saved', 'ok'); after();
  }) }, 'Save');
  let inviteBtns = null;
  if (!e.user_id) {
    const again = h('button', { class: 'btn ghost block', onclick: () => busy(again, async () => {
      await rpc('new_invite', { p_employee: e.id }); await load(); s.close(); after();
      showInvite(S.employees.find((x) => x.id === e.id));
    }) }, e.invite_code ? 'New invite code (old one stops working)' : 'Create invite');
    inviteBtns = [e.invite_code ? h('button', { class: 'btn ghost block', onclick: () => { s.close(); showInvite(e); } }, 'Show invite') : null, again];
  }
  const sepBtn = e.separated_on
    ? h('button', { class: 'btn ghost block', onclick: () => busy(sepBtn, async () => {
        if (!confirm(`Rehire ${e.full_name}? Clock-in and Sahod Agad turn back on.`)) return;
        await rpc('rehire_worker', { p_employee: e.id }); await load(); s.close(); toast('Rehired', 'ok'); after();
      }) }, 'Rehire')
    : h('button', { class: 'btn ghost block danger-text', onclick: () => { s.close(); separateWorker(e, after); } }, 'Separate employee (resigned, end of contract…)');
  const sepInfo = e.separated_on ? h('div', { class: 'note warn' },
    `Last working day ${fmtDate(e.separated_on)} · ${REASONS[e.separation_reason] || e.separation_reason}`, e.separation_note ? ` · ${e.separation_note}` : '') : null;
  const s = sheet(e.full_name, h('div', { class: 'stack' }, sepInfo, inviteBtns, f.el, save, sepBtn));
}

boot();

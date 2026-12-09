import { sb, must, rpc } from './supabase.js';
import { APP_NAME, EWA_NAME, NOTICE_VERSION } from './config.js';
import { requireRole, signOut } from './auth.js';
import { loadConsents, hasRequired, consentScreen, PURPOSES, withdraw } from './consent.js';
import { doPunch } from './attendance.js';
import { renderEwa, payoutForm } from './ewa.js';
import { payslipCard } from './payslip.js';
import { fill, h, $, peso, row, badge, empty, busy, toast, fmtDate, fmtTime, fmtDateTime, todayPH, maskAccount, channelLabel, sheet, simulatedBanner, setPayoutProvider } from './ui.js';
import { payoutStatus } from './payout.js';

const app = $('#app');
const ctx = { profile: null, employee: null, business: null, consents: new Map() };
let tab = 'clock';
let clockTimer = null;

async function load() {
  ctx.employee = await must(sb.from('employees').select('*').eq('user_id', ctx.profile.user_id).single());
  ctx.business = await must(sb.from('businesses').select('*').eq('id', ctx.employee.business_id).single());
  setPayoutProvider(ctx.business.payout_provider);
  ctx.consents = await loadConsents(ctx.profile.user_id);
  ctx.subStatus = await rpc('my_subscription_status').catch(() => null);
  ctx.workplace = ctx.employee.workplace_id
    ? (await must(sb.from('workplaces').select('*').eq('id', ctx.employee.workplace_id))).at(0) || null : null;
}

async function boot() {
  ctx.profile = await requireRole('worker');
  if (!ctx.profile) return;
  try { await load(); } catch (e) { fill(app, empty('Could not load your record: ' + e.message)); return; }
  render();
}

function shell(content) {
  const tabs = [['clock', 'Orasan', '⏱'], ['ewa', EWA_NAME, '₱'], ['pay', 'Payslip', '🧾'], ['me', 'Profile', '👤']];
  return [
    h('header', { class: 'top' },
      h('div', {}, h('div', { class: 'brand' }, APP_NAME), h('small', {}, ctx.business.name)),
      h('div', { class: 'hello' }, 'Hi, ', ctx.employee.full_name.split(' ')[0])),
    h('main', { class: 'wrap' }, ['lapsed', 'cancelled'].includes(ctx.subStatus) ? h('div', { class: 'note bad-note' }, 'Clock-in and Sahod Agad are paused: your employer\'s Sahod Sakto subscription needs renewal. Your pay for days already worked is not affected.') : null, ctx.business.status === 'disabled' ? h('div', { class: 'note bad-note' }, 'Your employer\'s payroll account is disabled. Contact your employer.') : null, content),
    h('nav', { class: 'bottom' }, tabs.map(([id, label, icon]) =>
      h('button', { class: tab === id ? 'on' : '', 'aria-current': tab === id ? 'page' : null,
        onclick: () => { tab = id; render(); } }, h('span', { class: 'ico' }, icon), label))),
  ];
}

function render() {
  clearInterval(clockTimer);
  if (!hasRequired(ctx.consents)) {
    fill(app, h('main', { class: 'wrap' }, consentScreen(ctx.profile.user_id, ctx.consents, async () => {
      await load(); render();
    })));
    return;
  }
  const content = h('div', {});
  fill(app, ...shell(content));
  const refresh = async () => { await load(); render(); };
  ({ clock: renderClock, ewa: (c) => renderEwa(c, ctx, refresh), pay: renderPay, me: renderMe })[tab](content, refresh);
}

// ---------------------------------------------------------------- Clock
async function renderClock(root, refresh) {
  const e = ctx.employee;
  const today = todayPH();
  if (e.separated_on && today > e.separated_on) {
    fill(root, h('section', { class: 'card' }, h('h3', {}, `You are no longer active at ${ctx.business.name}`),
      h('p', { class: 'muted' }, `Your last working day was ${fmtDate(e.separated_on)}. Clock-in and Sahod Agad are closed.`),
      h('p', {}, 'Your payslips and payout records stay in the Payslip tab. For your final pay or a certificate of employment, contact your employer.')));
    return;
  }
  const [logs, period] = await Promise.all([
    must(sb.from('attendance_logs').select('*').eq('employee_id', e.id).eq('work_date', today).order('ts')),
    must(sb.from('payroll_periods').select('*').eq('status', 'open').lte('start_date', today).order('start_date', { ascending: false }).limit(1)).then((r) => r[0]),
  ]);
  const last = logs.at(-1);
  const next = last?.type === 'in' ? 'out' : 'in';

  const now = h('div', { class: 'clock' });
  const tick = () => { now.textContent = new Date().toLocaleTimeString('en-PH', { timeZone: 'Asia/Manila', hour: 'numeric', minute: '2-digit', second: '2-digit' }); };
  tick(); clockTimer = setInterval(tick, 1000);

  const result = h('div', {});
  const btn = h('button', { class: `btn punch ${next}`, onclick: () => busy(btn, async () => {
    const r = await doPunch(next, e);
    if (!r) return;
    toast(r.type === 'in' ? 'Clocked in' : 'Clocked out', 'ok');
    await renderClock(root, refresh);
    root.prepend(punchResult(r));
  }) }, next === 'in' ? 'Clock in' : 'Clock out');

  let summary = null;
  if (period) {
    const [ins, ots] = await Promise.all([
      must(sb.from('attendance_logs').select('work_date,late_min').eq('employee_id', e.id).eq('type', 'in')
        .gte('work_date', period.start_date).lte('work_date', period.end_date)),
      must(sb.from('ot_requests').select('minutes,status').eq('employee_id', e.id)
        .gte('work_date', period.start_date).lte('work_date', period.end_date)),
    ]);
    const days = new Set(ins.map((l) => l.work_date)).size;
    const late = ins.reduce((s, l) => s + l.late_min, 0);
    const sum = (st) => ots.filter((o) => o.status === st).reduce((s, o) => s + o.minutes, 0);
    summary = h('section', { class: 'card' },
      h('h3', {}, `This cutoff · ${fmtDate(period.start_date, { month: 'short', day: 'numeric' })}–${fmtDate(period.end_date, { month: 'short', day: 'numeric' })}`),
      row('Days worked', days), row('Late (total)', `${late} min`),
      row('Overtime approved', `${sum('approved')} min`), row('Overtime waiting for approval', `${sum('pending')} min`),
      h('p', { class: 'fine' }, 'Only overtime your employer approves is paid.'));
  }

  fill(root, 
    result,
    h('section', { class: 'card center' },
      h('div', { class: 'muted' }, fmtDate(today, { weekday: 'long', month: 'long', day: 'numeric' })),
      now,
      h('div', { class: 'muted' }, `Schedule ${fmtSched(e.sched_start)} – ${fmtSched(e.sched_end)} · grace ${ctx.business.grace_min} min`),
      e.separated_on ? h('div', { class: 'note warn' }, `Last working day: ${fmtDate(e.separated_on)}`) : null,
      btn,
      h('p', { class: 'fine' }, 'Takes one selfie and one location reading, only now. ',
        e.roaming ? 'You are set as roaming: your location is recorded but not checked against an area.'
          : ctx.workplace ? `Must be within ${ctx.workplace.radius_m} m of ${ctx.workplace.name}.`
          : 'Must be within the area of your nearest workplace.')),
    h('section', { class: 'card' }, h('h3', {}, 'Today'),
      logs.length ? logs.map((l) => h('div', { class: 'list-row' },
        h('div', {}, h('strong', {}, l.type === 'in' ? 'In' : 'Out', ' · ', fmtTime(l.ts)),
          h('small', {}, l.distance_m != null ? `${Math.round(l.distance_m)} m from site` : '')),
        h('div', { class: 'badges' },
          l.manual ? badge('Added by employer', 'info') : l.roaming ? badge('Roaming', 'info') : l.within_geofence === false ? badge(l.location_verified ? 'Outside · checked' : 'Outside area', l.location_verified ? 'info' : 'bad') : badge('On site', 'ok'),
          l.original_ts ? badge(`Edited (was ${fmtTime(l.original_ts)})`, 'info') : null,
          l.late_min ? badge(`${l.late_min} min late`, 'warn') : null,
          l.ot_min ? badge(`OT ${l.ot_min} min · for approval`, 'info') : null))) : empty('No punches yet today.')),
    summary);
}

const fmtSched = (t) => { const [hh, mm] = t.split(':').map(Number); return `${((hh + 11) % 12) + 1}:${String(mm).padStart(2, '0')} ${hh < 12 ? 'AM' : 'PM'}`; };

function punchResult(r) {
  return h('section', { class: `card result ${r.within_geofence ? 'ok' : 'bad'}` },
    h('strong', {}, r.type === 'in' ? 'Clocked in at ' : 'Clocked out at ', r.local_time),
    h('div', {}, r.roaming ? 'Roaming: location recorded.' : r.within_geofence ? `On site (${r.distance_m} m from ${r.workplace || 'the workplace'}).`
      : `Outside the ${r.geofence_m} m area (${r.distance_m} m away). Saved, and your employer will review it.`),
    r.late_min ? h('div', {}, `${r.late_min} minutes late. This is deducted pro-rata from your pay.`) : null,
    r.ot_min ? h('div', {}, `${r.ot_min} minutes overtime sent to your employer for approval.`) : null);
}

// ---------------------------------------------------------------- Payslip
async function renderPay(root) {
  fill(root, h('div', { class: 'loading' }, 'Loading…'));
  const [items, periods, payouts] = await Promise.all([
    must(sb.from('payroll_items').select('*').eq('employee_id', ctx.employee.id)),
    must(sb.from('payroll_periods').select('*').order('start_date', { ascending: false })),
    must(sb.from('payouts').select('*').eq('employee_id', ctx.employee.id).order('created_at', { ascending: false }).limit(30)),
  ]);
  const byPeriod = new Map(periods.map((p) => [p.id, p]));
  items.sort((a, b) => (byPeriod.get(b.period_id)?.start_date || '').localeCompare(byPeriod.get(a.period_id)?.start_date || ''));

  fill(root, 
    ...(items.length ? items.map((it) => payslipCard(it, byPeriod.get(it.period_id)))
      : [h('section', { class: 'card' }, empty('No payslip yet. It appears here once your employer locks the cutoff.'))]),
    h('section', { class: 'card' }, h('h3', {}, 'Money sent to you'),
      payouts.length ? payouts.map((p) => h('div', { class: 'list-row' },
        h('div', {}, h('strong', {}, peso(p.amount)), h('small', {}, p.kind === 'ewa' ? EWA_NAME : 'Salary', ' · ',
          channelLabel(p.channel), ' ', p.account_masked, ' · ', fmtDateTime(p.created_at))),
        h('div', {}, badge(...payoutStatus(p)), h('small', { class: 'mono' }, ' ', p.reference)))) : empty('Nothing yet.'),
      payouts.length ? simulatedBanner() : null));
}

// ---------------------------------------------------------------- Profile
function renderMe(root, refresh) {
  const e = ctx.employee; const b = ctx.business;
  const consentRows = PURPOSES.map((p) => {
    const c = ctx.consents.get(p.id);
    const btn = c && !p.required ? h('button', { class: 'btn small ghost', onclick: () => busy(btn, async () => {
      if (!confirm(`Withdraw consent: "${p.title}"?`)) return;
      await withdraw(c.id); toast('Consent withdrawn', 'ok'); refresh();
    }) }, 'Withdraw') : null;
    return h('div', { class: 'list-row' }, h('div', {}, h('strong', {}, p.title),
      h('small', {}, c ? `Given ${fmtDate(c.granted_at)} · v${c.notice_version}` : 'Not given')),
      btn || badge(c ? 'Given' : 'Off', c ? 'ok' : ''));
  });
  fill(root, 
    h('section', { class: 'card' }, h('h3', {}, e.full_name),
      row('Position', e.position || '—'),
      row('Rate', e.pay_basis === 'daily' ? `${peso(e.rate)} / day` : `${peso(e.rate)} / month`),
      row('ID check', e.kyc_tier ? `Verified (tier ${e.kyc_tier}, ${e.kyc_method || 'simulated'})` : 'Not yet')),
    h('section', { class: 'card' }, h('h3', {}, 'Payout account'),
      row('Current', e.payout_account ? `${channelLabel(e.payout_channel)} ${maskAccount(e.payout_account)}` : 'None'),
      h('details', {}, h('summary', {}, 'Change payout account'), payoutForm(ctx, refresh))),
    h('section', { class: 'card' }, h('h3', {}, 'Privacy and consent'), consentRows,
      h('p', { class: 'fine' }, h('a', { href: 'privacy.html', target: '_blank' }, `Privacy Notice (v${NOTICE_VERSION})`),
        '. Selfie, location and the notice are needed to use clock-in.')),
    h('section', { class: 'card' }, h('h3', {}, 'Help · talk to a person'),
      row('Your employer', b.name),
      row('Support', b.support_contact || '—'),
      row('Data Protection Officer', b.dpo_name || '—'),
      h('p', { class: 'fine' }, 'Complaints about fees, deductions or your data are answered by a person, not a bot.')),
    h('button', { class: 'btn ghost block', onclick: signOut }, 'Sign out'));
}

boot();

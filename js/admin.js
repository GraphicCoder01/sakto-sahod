// Platform super admin: issues company codes and verifies or disables payroll accounts.
// One payroll account = one company/entity; its owner then invites the workers.
import { rpc } from './supabase.js';
import { APP_NAME } from './config.js';
import { requireRole, signOut } from './auth.js';
import { fill, h, $, badge, empty, busy, toast, sheet, row, fmtDate, fmtDateTime, peso } from './ui.js';

const app = $('#app');
let tab = 'accounts';

async function boot() {
  const p = await requireRole('superadmin');
  if (!p) return;
  render();
}

function render() {
  const content = h('div', {}, h('div', { class: 'loading' }, 'Loading…'));
  fill(app,
    h('header', { class: 'top' },
      h('div', {}, h('div', { class: 'brand' }, APP_NAME, h('span', { class: 'role' }, 'Platform admin')), h('small', {}, 'Payroll accounts and company codes')),
      h('button', { class: 'btn small ghost light', onclick: signOut }, 'Sign out')),
    h('nav', { class: 'tabs', role: 'tablist' }, [['accounts', 'Payroll accounts'], ['billing', 'Billing'], ['compliance', 'Compliance'], ['codes', 'Company codes']].map(([id, label]) =>
      h('button', { role: 'tab', class: tab === id ? 'on' : '', 'aria-selected': String(tab === id), onclick: () => { tab = id; render(); } }, label))),
    h('main', { class: 'wrap wide' }, content));
  ({ accounts, codes, compliance, billing })[tab](content).catch((e) => fill(content, empty(e.message)));
}

// ---------------------------------------------------------------- Payroll accounts
async function accounts(root) {
  const list = await rpc('admin_companies');
  const providers = (await rpc('admin_payout_providers').catch(() => null)) || {};
  const pending = list.filter((c) => c.kyc_status !== 'verified');
  const set = (c, args, btn, msg) => busy(btn, async () => {
    await rpc('admin_set_company', { p_business: c.id, p_verified: args.verified ?? null, p_active: args.active ?? null });
    toast(msg, 'ok'); accounts(root);
  });
  fill(root,
    h('div', { class: 'stats' },
      h('div', { class: 'stat' }, h('small', {}, 'Payroll accounts'), h('strong', {}, list.length)),
      h('div', { class: 'stat' }, h('small', {}, 'Waiting for verification'), h('strong', {}, pending.length)),
      h('div', { class: 'stat' }, h('small', {}, 'Workers (all accounts)'), h('strong', {}, list.reduce((s, c) => s + Number(c.workers), 0))),
      h('div', { class: 'stat' }, h('small', {}, 'Open AML flags'), h('strong', {}, list.reduce((s, c) => s + Number(c.open_flags), 0)))),
    h('section', { class: 'card' }, h('h3', {}, 'Payroll accounts'),
      list.length ? list.map((c) => {
        const verified = c.kyc_status === 'verified';
        const active = c.status === 'active';
        const vBtn = h('button', { class: `btn small ${verified ? 'ghost' : 'primary'}`,
          onclick: () => set(c, { verified: !verified }, vBtn, verified ? 'Marked as pending' : `${c.name} verified: money features unlocked`) },
          verified ? 'Unverify' : 'Verify');
        const aBtn = h('button', { class: 'btn small ghost',
          onclick: () => { if (active && !confirm(`Disable ${c.name}? Its owner and workers can still sign in, but clock-in, Sahod Agad and payouts stop.`)) return;
            set(c, { active: !active }, aBtn, active ? 'Account disabled' : 'Account re-enabled'); } }, active ? 'Disable' : 'Enable');
        const pm = providers[c.id] === 'paymongo';
        const pBtn = h('button', { class: 'btn small ghost', onclick: () => busy(pBtn, async () => {
          if (!pm && !confirm(`Send ${c.name}'s payouts through PayMongo? The PayMongo key must be saved in Supabase Edge Function secrets first.`)) return;
          await rpc('admin_set_payout_provider', { p_business: c.id, p_provider: pm ? 'simulated' : 'paymongo' });
          toast(pm ? 'Payouts back to simulated' : 'Payouts now go through PayMongo', 'ok'); accounts(root);
        }) }, pm ? 'Use simulated payouts' : 'Use PayMongo');
        return h('div', { class: 'list-row' },
          h('div', {}, h('strong', {}, c.name),
            h('small', {}, `Owner ${c.owner_name || '—'} · ${c.owner_email || '—'}`),
            h('small', {}, `Permit ${c.permit_no || '—'} · TIN ${c.tin || '—'} · ${c.address || 'no address'}`),
            h('small', {}, `${c.workers} workers (${c.workers_joined} joined) · created ${fmtDate(c.created_at)}${c.company_invite ? ` · code ${c.company_invite}` : ''}`)),
          h('div', { class: 'badges' },
            badge(verified ? 'Verified' : 'Verification pending', verified ? 'ok' : 'warn'),
            active ? null : badge('Disabled', 'bad'),
            Number(c.open_flags) ? badge(`${c.open_flags} flags`, 'bad') : null,
            badge(pm ? 'PayMongo' : 'Simulated payouts', pm ? 'info' : ''),
            vBtn, aBtn, pBtn));
      }) : empty('No payroll accounts yet. Create a company code and send it to a business owner.'),
      h('p', { class: 'fine' }, 'Verify only after checking the permit (Mayor\'s permit / DTI / SEC) and TIN against the documents. ',
        'Until verified, the account can add workers and record attendance, but Sahod Agad and payouts stay locked (employer KYC). ',
        'DEMO: verification is a manual check here; production uses the licensed partner\'s KYB checks.')));
}

// ---------------------------------------------------------------- Billing (subscriptions)
const SUBST = { trial: ['Free trial', 'info'], active: ['Active', 'ok'], grace: ['Overdue (grace)', 'warn'], lapsed: ['Lapsed', 'bad'], cancelled: ['Cancelled', 'bad'] };
async function billing(root) {
  const list = await rpc('admin_billing');
  const mrr = list.filter((c) => c.status === 'active' || c.status === 'grace').reduce((s, c) => s + Number(c.estimate_this_month), 0);
  const act = (fn, args, btn, msg) => busy(btn, async () => { await rpc(fn, args); toast(msg, 'ok'); billing(root); });
  const pay = (inv, c) => {
    const method = h('select', { 'aria-label': 'Method' }, ['gcash', 'maya', 'bank', 'cash'].map((m) => h('option', { value: m }, m === 'gcash' ? 'GCash' : m === 'maya' ? 'Maya' : m === 'bank' ? 'Bank transfer' : 'Cash')));
    const ref = h('input', { type: 'text', placeholder: 'Payment reference no.', 'aria-label': 'Reference' });
    const go = h('button', { class: 'btn primary block', onclick: () => busy(go, async () => {
      await rpc('admin_record_payment', { p_invoice: inv.id, p_method: method.value, p_ref: ref.value }); s.close(); toast('Payment recorded', 'ok'); billing(root);
    }) }, `Record ${peso(inv.amount)} received`);
    const s = sheet(`Payment · ${c.name}`, h('div', { class: 'stack' },
      row('Invoice', fmtDate(inv.period_month, { month: 'long', year: 'numeric' })), row('Amount', peso(inv.amount)), method, ref, go));
  };
  const priceSheet = (c) => {
    const price = h('input', { type: 'number', min: 0, step: 1, value: c.price_per_worker, 'aria-label': 'Price per worker' });
    const min = h('input', { type: 'number', min: 0, step: 10, value: c.min_monthly, 'aria-label': 'Minimum per month' });
    const go = h('button', { class: 'btn primary block', onclick: () => busy(go, async () => {
      await rpc('admin_set_subscription', { p_business: c.id, p_action: 'set_price', p_price: Number(price.value), p_min: Number(min.value) }); s.close(); toast('Price saved', 'ok'); billing(root);
    }) }, 'Save price');
    const f = (l, i) => h('label', { class: 'field' }, h('span', {}, l), i);
    const s = sheet(`Price · ${c.name}`, h('div', { class: 'stack' }, f('₱ per active worker / month', price), f('Minimum ₱ / month', min), go));
  };
  fill(root,
    h('div', { class: 'stats' },
      h('div', { class: 'stat' }, h('small', {}, 'Paying accounts'), h('strong', {}, list.filter((c) => c.status === 'active').length)),
      h('div', { class: 'stat' }, h('small', {}, 'On free trial'), h('strong', {}, list.filter((c) => c.status === 'trial').length)),
      h('div', { class: 'stat' }, h('small', {}, 'Overdue or lapsed'), h('strong', {}, list.filter((c) => ['grace', 'lapsed'].includes(c.status)).length)),
      h('div', { class: 'stat' }, h('small', {}, 'This month (paying accounts)'), h('strong', {}, peso(mrr)))),
    h('section', { class: 'card' }, h('h3', {}, 'Subscriptions · Starter plan'),
      list.map((c) => {
        const [l, k] = SUBST[c.status] || [c.status, ''];
        const issue = h('button', { class: 'btn small primary', onclick: () => act('admin_issue_invoice', { p_business: c.id }, issue, 'Invoice issued') }, 'Invoice this month');
        const trial = h('button', { class: 'btn small ghost', onclick: () => act('admin_set_subscription', { p_business: c.id, p_action: 'extend_trial', p_days: 14 }, trial, 'Trial extended 14 days') }, '+14 days trial');
        const cancel = c.status === 'cancelled'
          ? h('button', { class: 'btn small ghost', onclick: () => act('admin_set_subscription', { p_business: c.id, p_action: 'reactivate' }, cancel, 'Reactivated') }, 'Reactivate')
          : h('button', { class: 'btn small ghost', onclick: () => { if (confirm(`Cancel ${c.name}'s subscription? Clock-in, new workers and Sahod Agad stop; payroll for days worked still runs.`)) act('admin_set_subscription', { p_business: c.id, p_action: 'cancel' }, cancel, 'Cancelled'); } }, 'Cancel');
        const priceBtn = h('button', { class: 'btn small ghost', onclick: () => priceSheet(c) }, 'Price');
        return h('div', { class: 'bill-block' },
          h('div', { class: 'list-row' },
            h('div', {}, h('strong', {}, c.name),
              h('small', {}, `${peso(c.price_per_worker)}/active worker · min ${peso(c.min_monthly)} · ${c.billable_this_month} active this month → ${peso(c.estimate_this_month)}`),
              h('small', {}, c.status === 'trial' ? `Trial ends ${fmtDate(c.trial_ends)}` : `Paid until ${c.paid_until ? fmtDate(c.paid_until) : '—'}`,
                ` · due ${peso(c.amount_due)} · paid to date ${peso(c.amount_paid)}`)),
            h('div', { class: 'badges' }, badge(l, k), issue, trial, priceBtn, cancel)),
          (c.invoices || []).map((i) => h('div', { class: 'list-row sub' },
            h('div', {}, h('small', {}, `${fmtDate(i.period_month, { month: 'short', year: 'numeric' })} · ${i.billable_workers} workers · ${peso(i.amount)}`,
              i.status === 'paid' ? ` · paid ${fmtDate(i.paid_at)} via ${i.payment_method} (${i.payment_ref})` : ` · due ${fmtDate(i.due_date)}`)),
            h('div', { class: 'badges' }, badge(i.status === 'paid' ? 'Paid' : i.status === 'void' ? 'Void' : 'Due', i.status === 'paid' ? 'ok' : i.status === 'due' ? 'warn' : ''),
              i.status === 'due' ? h('button', { class: 'btn small primary', onclick: () => pay(i, c) }, 'Record payment') : null,
              i.status === 'due' ? (() => { const v = h('button', { class: 'btn small ghost', onclick: () => act('admin_void_invoice', { p_invoice: i.id }, v, 'Invoice voided') }, 'Void'); return v; })() : null))));
      }),
      h('p', { class: 'fine' }, 'Starter plan: ₱50 per active worker per month, minimum ₱250, 30-day free trial, 7 grace days. Active = clocked in that month, or a monthly-rate worker still employed. ',
        'Lapsed accounts keep their records and can still pay payroll for days worked; new clock-ins, new workers and Sahod Agad pause. DEMO: payments are recorded by hand; production adds a payment provider (GCash / Maya / card auto-billing).')));
}

// ---------------------------------------------------------------- Compliance (escalated flags)
async function compliance(root) {
  const list = await rpc('admin_flags');
  const waiting = list.filter((f) => f.status === 'escalated');
  const OUT = { false_alarm: ['Closed: false alarm', 'ok'], hold: ['Sahod Agad on hold', 'bad'], released: ['Hold released', 'ok'], reported: ['Reported to partner', 'bad'] };
  const decide = (f, action, label) => {
    const note = h('input', { type: 'text', placeholder: 'Note (required): what you checked and why', 'aria-label': 'Decision note' });
    const go = h('button', { class: 'btn primary block', onclick: () => busy(go, async () => {
      await rpc('admin_resolve_flag', { p_flag: f.id, p_action: action, p_note: note.value });
      s.close(); toast(`${label}: saved`, 'ok'); compliance(root);
    }) }, label);
    const help = {
      close: 'Closes the flag as a false alarm. The owner sees your note.',
      hold: `Stops Sahod Agad for ${f.employee_name || 'this worker'} until you release it. Pay on payday is not affected.`,
      release: 'Turns Sahod Agad back on for this worker and closes the flag.',
      report: 'Records that the case was sent to the licensed payout partner, which as the covered institution files any suspicious transaction report with the AMLC within 5 working days. Keep the hold on if money should not move.',
    }[action];
    const s = sheet(label, h('div', { class: 'stack' }, h('p', { class: 'muted' }, help), note, go));
  };
  const card = (f) => {
    const [ol, ok] = f.outcome ? (OUT[f.outcome] || [f.outcome, '']) : ['Waiting for review', 'warn'];
    const btn = (action, label, cls = 'ghost') => h('button', { class: `btn small ${cls}`, onclick: () => decide(f, action, label) }, label);
    return h('div', { class: 'list-row' },
      h('div', {}, h('strong', {}, f.business_name, ' · ', f.employee_name || '—', ' · ', f.kind.replaceAll('_', ' ')),
        h('small', {}, fmtDateTime(f.created_at), ' · ', f.detail),
        h('small', {}, `Payout ${f.payout_channel || '—'} ${f.account_masked || ''}${f.payout_account_changed_at ? ` (changed ${fmtDateTime(f.payout_account_changed_at)})` : ''} · Sahod Agad last 7 days: ${f.ewa_7d_count} withdrawal(s), ₱${Number(f.ewa_7d_total).toLocaleString('en-PH')}`),
        f.resolution_note ? h('small', {}, 'Note: ', f.resolution_note) : null),
      h('div', { class: 'badges' }, badge(ol, ok), f.ewa_hold ? badge('On hold', 'bad') : null,
        f.status === 'escalated' ? [btn('close', 'Close: false alarm'), f.ewa_hold ? btn('release', 'Release hold') : btn('hold', 'Hold Sahod Agad'), btn('report', 'Report to partner')] : null));
  };
  fill(root,
    h('div', { class: 'stats' },
      h('div', { class: 'stat' }, h('small', {}, 'Escalated, waiting'), h('strong', {}, waiting.length)),
      h('div', { class: 'stat' }, h('small', {}, 'Workers on hold'), h('strong', {}, new Set(list.filter((f) => f.ewa_hold).map((f) => f.employee_id)).size))),
    h('section', { class: 'card' }, h('h3', {}, 'Escalated by owners'), waiting.length ? waiting.map(card) : empty('Nothing waiting.')),
    h('section', { class: 'card' }, h('h3', {}, 'Decided (last 30 days)'),
      list.filter((f) => f.status !== 'escalated').map(card),
      h('p', { class: 'fine' }, 'Every decision needs a note and is saved in the audit log. Rule-based flags, human decisions, no AI. ',
        'Sahod Sakto does not file STRs itself: the licensed payout partner is the covered institution under the AMLA; we send it the case.')));
}

// ---------------------------------------------------------------- Company codes
async function codes(root) {
  const list = await rpc('admin_codes');
  const name = h('input', { type: 'text', placeholder: 'Company name (optional, pre-fills the sign-up)', 'aria-label': 'Company name' });
  const note = h('input', { type: 'text', placeholder: 'Note, e.g. owner name or contact (optional)', 'aria-label': 'Note' });
  const days = h('input', { type: 'number', min: 1, max: 90, value: 14, 'aria-label': 'Valid for days' });
  const make = h('button', { class: 'btn primary block', onclick: () => busy(make, async () => {
    const r = await rpc('admin_create_company_code', { p_company_name: name.value || null, p_days: Number(days.value) || 14, p_note: note.value || null });
    showCode(r); codes(root);
  }) }, 'Generate company code');
  const stateBadge = { unused: ['Unused', 'info'], used: ['Used', 'ok'], expired: ['Expired', ''], revoked: ['Revoked', 'bad'] };
  fill(root,
    h('section', { class: 'card' }, h('h3', {}, 'New company code'),
      h('div', { class: 'stack' }, name, note,
        h('label', { class: 'field' }, h('span', {}, 'Valid for (days)'), days), make),
      h('p', { class: 'fine' }, 'Each code creates exactly one payroll account (one company or entity). The owner uses it on the sign-in page → "Business owner? Create a payroll account".')),
    h('section', { class: 'card' }, h('h3', {}, `Codes (${list.length})`),
      list.length ? list.map((c) => {
        const [label, kind] = stateBadge[c.state] || [c.state, ''];
        const rev = c.state === 'unused' ? h('button', { class: 'btn small ghost', onclick: () => busy(rev, async () => {
          if (!confirm(`Revoke ${c.code}?`)) return;
          await rpc('admin_revoke_company_code', { p_code: c.code }); toast('Revoked', 'ok'); codes(root);
        }) }, 'Revoke') : null;
        const show = c.state === 'unused' ? h('button', { class: 'btn small ghost', onclick: () => showCode(c) }, 'Show') : null;
        return h('div', { class: 'list-row' },
          h('div', {}, h('strong', { class: 'mono' }, c.code),
            h('small', {}, [c.company_name, c.note].filter(Boolean).join(' · ') || 'no company name'),
            h('small', {}, c.state === 'used' ? `Used ${fmtDateTime(c.used_at)} → ${c.business_name || ''}` : `Made ${fmtDate(c.created_at)} · expires ${fmtDate(c.expires_at)}`)),
          h('div', { class: 'badges' }, badge(label, kind), show, rev));
      }) : empty('No codes yet.')));
}

function showCode(c) {
  const link = `${location.origin}${location.pathname.replace(/admin\.html$/, '')}index.html?company=${c.code}`;
  const msg = `Welcome to ${APP_NAME}! Create your payroll account${c.company_name ? ` for ${c.company_name}` : ''}: open ${link} ` +
    `and use company code ${c.code} (valid until ${fmtDate(c.expires_at, { month: 'short', day: 'numeric' })}). ` +
    `Have your Mayor's permit / DTI / SEC number and TIN ready.`;
  sheet('Company code', h('div', { class: 'stack center' },
    h('div', { class: 'invite-code' }, c.code),
    c.company_name ? h('small', { class: 'muted' }, c.company_name) : null,
    h('p', { class: 'invite-msg' }, msg),
    h('button', { class: 'btn primary block', onclick: async () => {
      try { await navigator.clipboard.writeText(msg); toast('Message copied', 'ok'); } catch { toast('Copy failed: select the text and copy it', 'error'); }
    } }, 'Copy message'),
    navigator.share ? h('button', { class: 'btn ghost block', onclick: () => navigator.share({ text: msg }).catch(() => {}) }, 'Share') : null,
    row('One use', 'creates one payroll account')));
}

boot();

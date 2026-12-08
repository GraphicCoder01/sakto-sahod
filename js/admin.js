// Platform super admin: issues company codes and verifies or disables payroll accounts.
// One payroll account = one company/entity; its owner then invites the workers.
import { rpc } from './supabase.js';
import { APP_NAME } from './config.js';
import { requireRole, signOut } from './auth.js';
import { fill, h, $, badge, empty, busy, toast, sheet, row, fmtDate, fmtDateTime } from './ui.js';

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
    h('nav', { class: 'tabs', role: 'tablist' }, [['accounts', 'Payroll accounts'], ['codes', 'Company codes']].map(([id, label]) =>
      h('button', { role: 'tab', class: tab === id ? 'on' : '', 'aria-selected': String(tab === id), onclick: () => { tab = id; render(); } }, label))),
    h('main', { class: 'wrap wide' }, content));
  (tab === 'accounts' ? accounts : codes)(content).catch((e) => fill(content, empty(e.message)));
}

// ---------------------------------------------------------------- Payroll accounts
async function accounts(root) {
  const list = await rpc('admin_companies');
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
        return h('div', { class: 'list-row' },
          h('div', {}, h('strong', {}, c.name),
            h('small', {}, `Owner ${c.owner_name || '—'} · ${c.owner_email || '—'}`),
            h('small', {}, `Permit ${c.permit_no || '—'} · TIN ${c.tin || '—'} · ${c.address || 'no address'}`),
            h('small', {}, `${c.workers} workers (${c.workers_joined} joined) · created ${fmtDate(c.created_at)}${c.company_invite ? ` · code ${c.company_invite}` : ''}`)),
          h('div', { class: 'badges' },
            badge(verified ? 'Verified' : 'Verification pending', verified ? 'ok' : 'warn'),
            active ? null : badge('Disabled', 'bad'),
            Number(c.open_flags) ? badge(`${c.open_flags} flags`, 'bad') : null,
            vBtn, aBtn));
      }) : empty('No payroll accounts yet. Create a company code and send it to a business owner.'),
      h('p', { class: 'fine' }, 'Verify only after checking the permit (Mayor\'s permit / DTI / SEC) and TIN against the documents. ',
        'Until verified, the account can add workers and record attendance, but Sahod Agad and payouts stay locked (employer KYC). ',
        'DEMO: verification is a manual check here; production uses the licensed partner\'s KYB checks.')));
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

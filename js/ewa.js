// Worker side of earned-wage access ("Sahod Agad"): quote, disclosure-before-confirm, receipt.
// Limits are enforced on the server (ewa_quote / request_ewa); this screen only explains them.
import { sb, must, rpc } from './supabase.js';
import { EWA_NAME } from './config.js';
import { payout, newIdempotencyKey } from './payout.js';
import { fill, h, peso, row, sheet, busy, toast, badge, empty, fmtDate, fmtDateTime, channelLabel, simulatedBanner } from './ui.js';
import { captureSelfie, uploadSelfie } from './attendance.js';
import { grant } from './consent.js';

const ID_TYPES = { philsys: 'PhilSys National ID', drivers_license: "Driver's license", umid: 'UMID',
  passport: 'Passport', postal: 'Postal ID', voters: "Voter's ID" };

export async function renderEwa(root, ctx, refresh) {
  const { employee, consents } = ctx;
  fill(root, h('div', { class: 'loading' }, 'Loading…'));
  const parts = [];

  if (employee.kyc_tier === 0) parts.push(kycCard(ctx, refresh));
  if (!employee.payout_account) parts.push(payoutCard(ctx, refresh));
  if (!consents.has('wage_deduction')) parts.push(deductionCard(ctx, refresh));

  let q;
  try { q = await rpc('ewa_quote'); } catch (e) { fill(root, empty(e.message)); return; }
  parts.push(quoteCard(q, ctx, refresh));

  if (ctx.business?.payout_provider === 'paymongo') await payout.refresh().catch(() => null); // pick up PayMongo results
  const hist = await must(sb.from('ewa_requests').select('*, payouts(reference)')
    .eq('employee_id', employee.id).order('requested_at', { ascending: false }).limit(20));
  parts.push(h('section', { class: 'card' }, h('h3', {}, 'My withdrawals'),
    hist.length ? hist.map((r) => h('div', { class: 'list-row' },
      h('div', {}, h('strong', {}, peso(r.amount)), h('small', {}, fmtDateTime(r.requested_at), ' · fee ', peso(r.fee),
        r.payouts?.[0]?.reference ? ` · ${r.payouts[0].reference}` : '')),
      badge(r.status === 'settled' ? 'Deducted on payday' : r.status === 'disbursed' ? 'Sent · to deduct' : r.status === 'rejected' ? 'Failed · not deducted' : r.status,
        r.status === 'settled' ? 'ok' : 'warn'))) : empty('No withdrawals yet.')));

  fill(root, ...parts);
}

function quoteCard(q, ctx, refresh) {
  const blocked = q.blocked || [];
  const avail = Number(q.available || 0);
  const amount = h('input', { type: 'number', inputmode: 'decimal', min: q.min, max: avail, step: '50',
    placeholder: `₱${q.min} to ₱${avail}`, class: 'amount-input', 'aria-label': 'Amount to withdraw' });
  const chips = [500, 1000].filter((v) => v <= avail).map((v) =>
    h('button', { class: 'chip', onclick: () => { amount.value = v; } }, peso(v).replace('.00', '')));
  if (avail >= q.min) chips.push(h('button', { class: 'chip', onclick: () => { amount.value = avail; } }, 'Max'));

  const review = h('button', { class: 'btn primary block', disabled: blocked.length > 0, onclick: () => {
    const v = Math.round(Number(amount.value) * 100) / 100;
    if (!v || v < Number(q.min)) return toast(`Minimum is ${peso(q.min)}`, 'error');
    if (v > avail) return toast(`You can withdraw up to ${peso(avail)} right now`, 'error');
    confirmSheet(v, q, refresh);
  } }, 'Review withdrawal');

  return h('section', { class: 'card hero' },
    h('div', { class: 'eyebrow' }, `${EWA_NAME} · get pay you have already earned`),
    h('div', { class: 'big' }, peso(avail)),
    h('div', { class: 'muted' }, 'available now', q.period_end ? ` · cutoff ${fmtDate(q.period_start, { month: 'short', day: 'numeric' })}–${fmtDate(q.period_end, { month: 'short', day: 'numeric' })}` : ''),
    h('details', { class: 'how' }, h('summary', {}, 'How is this computed?'),
      row(`Earned so far (${q.days_worked} day${q.days_worked === 1 ? '' : 's'}${q.late_min ? `, ${q.late_min} min late` : ''})`, peso(q.earned_to_date)),
      row(`Less estimated deductions (${Math.round(q.est_deduction_pct * 100)}%)`, '− ' + peso(q.est_deductions)),
      row(`Employer limit (${Math.round(q.cap_pct * 100)}%)`, peso(q.cap_amount)),
      row('Already withdrawn this cutoff', '− ' + peso(q.prior_ewa)),
      q.tier_cap != null ? row(`ID-verification limit per cutoff`, peso(q.tier_cap)) : null,
      row('Per-request maximum', peso(q.max))),
    blocked.length ? h('ul', { class: 'blocked' }, blocked.map((b) => h('li', {}, b))) : null,
    blocked.length ? null : h('div', { class: 'stack' }, amount, h('div', { class: 'chips' }, chips), review),
    h('p', { class: 'fine' }, `Flat fee ${peso(q.fee)} per withdrawal. No interest. Funded by your employer, not a loan from us.`));
}

function confirmSheet(amount, q, refresh) {
  const key = newIdempotencyKey(); // one key per confirmation screen: double-tap cannot pay twice
  const total = amount + Number(q.fee);
  const go = h('button', { class: 'btn primary block', onclick: () => busy(go, async () => {
    const r = await payout.disburseEwa({ amount, idempotencyKey: key });
    s.close();
    receiptSheet(r);
    refresh();
  }) }, `Confirm and send ${peso(amount)}`);
  const s = sheet('Check before you confirm', h('div', {},
    row('You receive now', peso(amount), 'lg'),
    row('Sent to', `${channelLabel(q.channel)} ${q.account_masked}`),
    row('Fee', peso(q.fee)),
    row(`Deducted on payday (${fmtDate(q.pay_date, { month: 'short', day: 'numeric' })})`, peso(total), 'total'),
    row('Interest', '₱0.00'),
    h('p', { class: 'fine' }, 'This is part of the pay you have already earned this cutoff. ',
      'Your employer funds it and deducts the total above on payday, as you authorized. ',
      'Problem? Profile → Help reaches a person.'),
    simulatedBanner(), go));
}

function receiptSheet(r) {
  const failed = r.status === 'failed' || (r.error && r.status !== 'completed' && r.status !== 'pending');
  const title = r.replayed ? 'Already sent' : failed ? 'Not sent' : r.status === 'pending' ? 'Sending' : 'Sent';
  sheet(title, h('div', { class: 'receipt' },
    h('div', { class: 'check' }, failed ? '!' : r.status === 'pending' ? '…' : '✓'),
    failed ? h('p', { class: 'bad-text' }, 'The transfer did not go through', r.error ? `: ${r.error}` : '', '. Nothing will be deducted on payday.') : null,
    !failed && r.status === 'pending' ? h('p', { class: 'fine' }, 'PayMongo is processing it. InstaPay usually lands within minutes.') : null,
    h('div', { class: 'big' }, peso(r.amount)),
    row('To', `${channelLabel(r.channel)} ${r.account_masked}`),
    row('Reference', r.reference),
    row('Fee', peso(r.fee)),
    r.payday_deduction ? row('Payday deduction', peso(r.payday_deduction)) : null,
    row('Time', fmtDateTime(r.created_at)),
    r.replayed ? h('p', { class: 'fine' }, 'This request was already processed. You were not charged twice.') : null,
    simulatedBanner()));
}

function kycCard(ctx, refresh) {
  const type = h('select', { 'aria-label': 'ID type' }, h('option', { value: '' }, 'Choose ID'),
    Object.entries(ID_TYPES).map(([k, v]) => h('option', { value: k }, v)));
  const num = h('input', { type: 'text', placeholder: 'ID number', autocomplete: 'off', 'aria-label': 'ID number' });
  let selfie = null;
  const selfieBtn = h('button', { class: 'btn ghost block', onclick: async () => {
    selfie = await captureSelfie('Selfie for ID check');
    if (selfie) { selfieBtn.textContent = 'Selfie taken ✓ (tap to retake)'; }
  } }, 'Take a selfie');
  const go = h('button', { class: 'btn primary block', onclick: () => busy(go, async () => {
    if (!type.value || num.value.trim().length < 6) return toast('Choose an ID type and enter the number', 'error');
    if (!selfie) return toast('Take a selfie first', 'error');
    const path = await uploadSelfie(selfie, ctx.employee.business_id, ctx.employee.id, 'kyc');
    await rpc('complete_kyc', { p_id_type: type.value, p_id_number: num.value, p_selfie_path: path });
    toast('ID verified (simulated)', 'ok');
    refresh();
  }) }, 'Verify my ID');
  return h('section', { class: 'card onboard' },
    h('div', { class: 'step-tag' }, 'Step 2 of 2 · Verify your ID'),
    h('p', { class: 'muted' }, `Needed before ${EWA_NAME}. We keep only the ID type and last 4 digits.`),
    type, num, selfieBtn, go,
    h('p', { class: 'fine' }, 'DEMO: verification is simulated. Production uses a licensed e-KYC partner (BSP Circular 1170, PhilSys).'));
}

function payoutCard(ctx, refresh) {
  return h('section', { class: 'card' }, h('h3', {}, 'Where should we send your pay?'),
    payoutForm(ctx, refresh));
}

export function payoutForm(ctx, refresh) {
  const ch = h('select', { 'aria-label': 'Payout channel' },
    h('option', { value: 'gcash' }, 'GCash'), h('option', { value: 'maya' }, 'Maya'), h('option', { value: 'bank' }, 'Bank account'));
  if (ctx.employee.payout_channel) ch.value = ctx.employee.payout_channel;
  const acct = h('input', { type: 'tel', inputmode: 'numeric', placeholder: '09XX XXX XXXX', 'aria-label': 'Account number' });
  const bank = h('input', { type: 'text', placeholder: 'Bank name (e.g. Landbank)', class: 'hidden', 'aria-label': 'Bank name' });
  ch.onchange = () => { bank.classList.toggle('hidden', ch.value !== 'bank'); acct.placeholder = ch.value === 'bank' ? 'Account number' : '09XX XXX XXXX'; };
  const needConsent = !ctx.consents.has('payout_details');
  const agree = needConsent ? h('label', { class: 'consent mini' }, h('input', { type: 'checkbox' }),
    h('span', {}, 'I allow this number to be used for my pay (shown masked).')) : null;
  const save = h('button', { class: 'btn primary block', onclick: () => busy(save, async () => {
    if (needConsent) {
      if (!agree.querySelector('input').checked) return toast('Tick the consent box first', 'error');
      await grant(ctx.profile.user_id, ['payout_details']);
    }
    await rpc('update_payout_account', { p_channel: ch.value, p_account: acct.value, p_bank: bank.value || null });
    toast('Payout account saved. For your safety, withdrawals pause for 24 hours after a change.', 'ok');
    refresh();
  }) }, 'Save payout account');
  return h('div', { class: 'stack' }, ch, acct, bank, agree, save,
    ctx.employee.payout_account ? h('p', { class: 'fine' }, 'Changing your account pauses withdrawals for 24 hours (anti-fraud).') : null);
}

function deductionCard(ctx, refresh) {
  const go = h('button', { class: 'btn ghost block', onclick: () => busy(go, async () => {
    await grant(ctx.profile.user_id, ['wage_deduction']); refresh();
  }) }, 'I authorize payday deduction');
  return h('section', { class: 'card' }, h('h3', {}, 'Payday deduction authorization'),
    h('p', { class: 'muted' }, 'If you withdraw early, your employer deducts the amount plus the fee (shown before you confirm) on your next payday. No interest.'),
    go);
}

// Granular, versioned consent (RA 10173; NPC Circular 2023-04). Stored in public.consents.
import { sb, must } from './supabase.js';
import { NOTICE_VERSION, APP_NAME, EWA_NAME } from './config.js';
import { h, busy, toast } from './ui.js';

export const PURPOSES = [
  { id: 'privacy_notice', title: 'I have read the Privacy Notice',
    why: `What ${APP_NAME} collects, why, who sees it, how long it is kept, and your rights.`, required: true },
  { id: 'selfie', title: 'Selfie at clock-in and clock-out',
    why: 'Shows your employer it was you who clocked in. Stored privately, deleted after 90 days. No face recognition.', required: true },
  { id: 'location', title: 'Location at clock-in and clock-out only',
    why: 'Checks you are at the workplace. Taken only when you tap the button. No tracking in between.', required: true },
  { id: 'payout_details', title: 'Use my GCash, Maya or bank number for pay',
    why: 'Needed to send your salary and withdrawals. Shown masked (•••• 1234) everywhere.', required: false },
  { id: 'wage_deduction', title: `Payday deduction for ${EWA_NAME}`,
    why: `If I withdraw early, I authorize my employer to deduct the amount plus the fee shown before I confirm, on my next payday. No interest. I can withdraw this authorization any time (only if I have no unpaid withdrawal).`, required: false },
];

export async function loadConsents(userId) {
  const rows = await must(sb.from('consents').select('*').eq('user_id', userId).is('withdrawn_at', null));
  return new Map(rows.map((r) => [r.purpose, r]));
}

export function hasRequired(consents) {
  return PURPOSES.filter((p) => p.required).every((p) => consents.get(p.id)?.notice_version === NOTICE_VERSION);
}

export async function grant(userId, purposes) {
  const rows = purposes.map((purpose) => ({ user_id: userId, purpose, notice_version: NOTICE_VERSION }));
  await must(sb.from('consents').insert(rows));
}

export async function withdraw(consentId) {
  await must(sb.from('consents').update({ withdrawn_at: new Date().toISOString() }).eq('id', consentId));
}

/** Full-screen onboarding consent. Calls onDone() after saving. */
export function consentScreen(userId, existing, onDone) {
  const boxes = PURPOSES.map((p) => {
    const already = existing.get(p.id)?.notice_version === NOTICE_VERSION;
    const input = h('input', { type: 'checkbox', id: `c-${p.id}` });
    input.checked = already;
    return { p, input, already };
  });
  const btn = h('button', { class: 'btn primary block', onclick: () => busy(btn, async () => {
    const missing = boxes.filter((b) => b.p.required && !b.input.checked);
    if (missing.length) { toast('Please tick the required items (marked Required).', 'error'); return; }
    const toGrant = boxes.filter((b) => b.input.checked && !b.already).map((b) => b.p.id);
    if (toGrant.length) await grant(userId, toGrant);
    onDone();
  }) }, 'Agree and continue');

  return h('section', { class: 'onboard' },
    h('div', { class: 'step-tag' }, 'Step 1 of 2 · Privacy'),
    h('h2', {}, 'Before you start'),
    h('p', { class: 'muted' }, 'Choose what you allow. Clock-in needs the first three. ',
      h('a', { href: 'privacy.html', target: '_blank' }, 'Read the full Privacy Notice'), '.'),
    ...boxes.map(({ p, input }) => h('label', { class: 'consent', for: input.id }, input,
      h('div', {}, h('strong', {}, p.title, p.required ? h('span', { class: 'req' }, ' Required') : h('span', { class: 'opt' }, ' Optional')),
        h('p', {}, p.why)))),
    h('p', { class: 'fine' }, `Notice version ${NOTICE_VERSION}. You can withdraw any optional consent in Profile. Questions or complaints: see Profile → Help.`),
    btn);
}

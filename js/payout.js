// Payout adapter (plan.md §4). The app only talks to this interface.
//
// The server decides the provider per payroll account (businesses.payout_provider,
// switched by the super admin):
//   simulated → money does not move; SIM- reference.
//   paymongo  → the RPC saves the payout as PENDING (PM- reference), then the Supabase
//               Edge Function 'paymongo-payout' sends it through PayMongo Disbursements.
//               The PayMongo secret key lives only in Edge Function secrets, never here.
// We never hold balances: PayMongo (BSP-licensed EMI) moves the employer's funds.
import { sb, rpc } from './supabase.js';

/** Call the PayMongo Edge Function. Returns { ok, results } or throws a readable error. */
export async function paymongo(action, extra = {}) {
  const { data, error } = await sb.functions.invoke('paymongo-payout', { body: { action, ...extra } });
  if (error) {
    let msg = error.message;
    try { const b = await error.context?.json?.(); if (b?.error) msg = b.error; } catch { /* keep message */ }
    throw new Error(msg);
  }
  if (data?.error) throw new Error(data.error);
  return data;
}

export const payout = {
  /** Worker withdraws earned wages. Same idempotency key twice → same payout, never two. */
  async disburseEwa({ amount, idempotencyKey }) {
    const r = await rpc('request_ewa', { p_amount: amount, p_idem: idempotencyKey });
    if (r.provider === 'paymongo' && r.status === 'pending') {
      try {
        const s = await paymongo('send');
        const mine = s.results?.find((x) => x.id === r.id);
        if (mine) { r.status = mine.status; r.error = mine.error; }
      } catch (e) { r.error = e.message; }
    }
    return r;
  },
  /** Owner pays a locked cutoff: EWA recovered, remainder paid out. Safe to retry. */
  async settlePayroll({ periodId, viaPaymongo = false }) {
    const r = await rpc('settle_period', { p_period: periodId });
    if (!viaPaymongo) return r;
    try {
      const s = await paymongo('send');
      r.sent = s.results || [];
    } catch (e) {
      // settlement stands; the owner can press "Send pending" again from Payouts
      r.send_error = e.message;
    }
    return r;
  },
  send: () => paymongo('send'),
  refresh: () => paymongo('refresh'),
  retry: (payoutId) => paymongo('retry', { payout_id: payoutId }),
};

export const providerLabel = (p) => (p === 'paymongo' ? 'PayMongo' : 'Simulated');

/** Status shown to people. */
export function payoutStatus(p) {
  if (p.status === 'completed') return [p.provider === 'paymongo' ? 'Sent via PayMongo' : 'Sent', 'ok'];
  if (p.status === 'failed') return ['Failed', 'bad'];
  if (p.channel === 'none') return ['On hold', 'warn'];
  return [p.provider_transfer_id ? 'Processing' : 'Sending', 'warn'];
}

export const newIdempotencyKey = () =>
  (crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`);

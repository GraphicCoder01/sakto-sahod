// Payout adapter (plan.md §4). The app only talks to this interface.
//
// MVP: provider "simulated". Money does not move; the server records a payout with a
// SIM- reference so the ledger, idempotency and settlement can be shown end to end.
//
// Production: a BSP-licensed partner (EMI or bank) disburses from the EMPLOYER's funds
// to the worker's own GCash/Maya/bank. The partner call must run server-side (Supabase
// Edge Function holding the partner secret), never in this file. We never hold balances.
import { rpc } from './supabase.js';
import { PAYOUT_PROVIDER } from './config.js';

const providers = {
  simulated: {
    label: 'Simulated',
    /** Worker withdraws earned wages. Same idempotency key twice → same payout, never two. */
    disburseEwa: ({ amount, idempotencyKey }) => rpc('request_ewa', { p_amount: amount, p_idem: idempotencyKey }),
    /** Owner pays a locked cutoff: EWA recovered, remainder paid out. Safe to retry. */
    settlePayroll: ({ periodId }) => rpc('settle_period', { p_period: periodId }),
  },
  // partner: { label: 'Partner name', disburseEwa: (...) => callEdgeFunction('payout-ewa', ...), ... }
};

export const payout = providers[PAYOUT_PROVIDER];
export const providerLabel = payout.label;

export const newIdempotencyKey = () =>
  (crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`);

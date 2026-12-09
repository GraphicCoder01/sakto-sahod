// Sahod Sakto · Edge Function "paymongo-payout"
//
// Sends pending payouts through PayMongo Disbursements (POST /v2/batch_transfers) and
// records the result. PayMongo is the BSP-licensed EMI that moves the money; this app
// only computes the amount and instructs the transfer.
//
// Secrets (Supabase → Edge Functions → Secrets). Never in the browser or in GitHub:
//   PAYMONGO_SECRET_KEY      required. sk_test_... for the demo.
//   PAYMONGO_ALLOW_LIVE      optional. Must be "true" before an sk_live_ key is used.
//   PAYMONGO_SOURCE_NUMBER   optional. Source wallet account number (else read from GET /v2/wallets)
//   PAYMONGO_SOURCE_NAME     optional. Source wallet account name
//   PAYMONGO_SOURCE_BIC      optional. Source BIC (default PAEYPHM2XXX)
// SUPABASE_URL and the server key (SUPABASE_SERVICE_ROLE_KEY or SUPABASE_SECRET_KEYS) are provided
// by Supabase automatically. The function checks the caller's sign-in itself, so it can be deployed
// with "Verify JWT" off.
//
// Body: { action: "send" }               send this caller's pending PayMongo payouts
//       { action: "refresh" }            re-check pending transfers with PayMongo
//       { action: "retry", payout_id }   owner: send a failed salary payout again
//       { action: "check" }              owner/admin: is PayMongo set up? (mode, wallet)
//
// Test mode: PayMongo's sandbox decides the outcome by destination account number
// (999999990001 succeeds; 999999990002-6 fail; anything else stays pending). So in test
// mode a worker's real-looking number is replaced by 999999990001, unless the worker's
// saved number is itself one of the 99999999000x test numbers (to demo a failure).

import { createClient } from 'npm:@supabase/supabase-js@2';

const API = 'https://api.paymongo.com';
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

const KEY = Deno.env.get('PAYMONGO_SECRET_KEY') ?? '';
const TEST = KEY.startsWith('sk_test_');
const LIVE_OK = Deno.env.get('PAYMONGO_ALLOW_LIVE') === 'true';
// Server-side Supabase key: legacy service_role, or the new default secret key.
const SERVER_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ||
  (() => { try { return JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}').default; } catch { return ''; } })();
const db = createClient(Deno.env.get('SUPABASE_URL')!, SERVER_KEY, { auth: { persistSession: false } });

async function pm(path: string, init: RequestInit = {}) {
  const r = await fetch(API + path, {
    ...init,
    headers: { Authorization: 'Basic ' + btoa(KEY + ':'), 'Content-Type': 'application/json', Accept: 'application/json' },
  });
  const text = await r.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = { raw: text }; }
  if (!r.ok) {
    const detail = body?.errors?.map((e: any) => e.detail || e.code).join('; ') || `HTTP ${r.status}`;
    const err = new Error(`PayMongo: ${detail}`) as Error & { status?: number };
    err.status = r.status;
    throw err;
  }
  return body;
}

// ---------------------------------------------------------------- source wallet
let source: { number: string; name: string; bic: string } | null = null;
async function sourceAccount() {
  if (source) return source;
  const bic = Deno.env.get('PAYMONGO_SOURCE_BIC') || 'PAEYPHM2XXX';
  const number = Deno.env.get('PAYMONGO_SOURCE_NUMBER');
  const name = Deno.env.get('PAYMONGO_SOURCE_NAME');
  if (number && name) return (source = { number, name, bic });
  const w = await pm('/v2/wallets?fields=account&fields=balance');
  const list = w?.data ?? [];
  const wallet = list.find((x: any) => x.is_default) ?? list[0];
  const acct = wallet?.account ?? wallet?.source_account ?? {};
  const n = acct.account_number ?? acct.number;
  const nm = acct.account_name ?? acct.name;
  if (!n || !nm) throw new Error('No activated PayMongo wallet found. Activate a wallet in the PayMongo dashboard, or set PAYMONGO_SOURCE_NUMBER and PAYMONGO_SOURCE_NAME.');
  return (source = { number: String(n), name: String(nm), bic: acct.bic ?? bic });
}

// ---------------------------------------------------------------- destination BIC
const FALLBACK_BIC: Record<string, string> = { gcash: 'GXCHPHM2XXX', maya: 'PAPHPHM1XXX' };
const NAME_MATCH: Record<string, RegExp> = { gcash: /gcash|g-?xchange/i, maya: /maya|paymaya/i };
const institutions: Record<string, { name: string; code: string }[]> = {};
async function listInstitutions(provider: string) {
  if (institutions[provider]) return institutions[provider];
  try {
    const r = await pm(`/v1/wallets/receiving_institutions?provider=${provider}`);
    institutions[provider] = (r?.data ?? []).map((d: any) => ({
      name: String(d.attributes?.name ?? d.name ?? ''), code: String(d.attributes?.provider_code ?? d.bic ?? ''),
    })).filter((d: any) => d.code);
  } catch { institutions[provider] = []; }
  return institutions[provider];
}
async function destinationBic(channel: string, bankName: string | null, provider: string) {
  const list = await listInstitutions(provider);
  const re = NAME_MATCH[channel] ?? (bankName ? new RegExp(bankName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') : null);
  const hit = re ? list.find((i) => re.test(i.name)) : null;
  if (hit) return hit.code;
  if (FALLBACK_BIC[channel]) return FALLBACK_BIC[channel];
  throw new Error(`Bank "${bankName ?? '?'}" was not found in PayMongo's ${provider} list. Ask the worker to check the bank name.`);
}

const mapStatus = (s: string) => (s === 'succeeded' ? 'completed' : s === 'failed' ? 'failed' : 'pending');

// When a Sahod Agad transfer fails, the worker must not be deducted on payday.
async function onFailed(p: any, reason: string) {
  await db.from('payouts').update({ status: 'failed', failure_reason: reason.slice(0, 500) }).eq('id', p.id);
  if (p.kind === 'ewa' && p.ewa_request_id) {
    await db.from('ewa_requests').update({ status: 'rejected' }).eq('id', p.ewa_request_id).eq('status', 'disbursed');
  }
  await db.from('audit_log').insert({ business_id: p.business_id, action: 'payout_failed', entity: 'payouts',
    entity_id: p.id, after: { reason, reference: p.reference } }).then(() => {}, () => {});
}

// ---------------------------------------------------------------- send
async function send(payouts: any[]) {
  const out: any[] = [];
  if (!payouts.length) return out;
  const src = await sourceAccount();
  const { data: emps } = await db.from('employees').select('id, full_name, payout_channel, payout_account, payout_bank')
    .in('id', [...new Set(payouts.map((p) => p.employee_id))]);
  const byId = new Map((emps ?? []).map((e: any) => [e.id, e]));

  for (const p of payouts) {
    const e: any = byId.get(p.employee_id);
    const attempt = (p.attempts ?? 0) + 1;
    try {
      if (!e?.payout_account) throw new Error('The worker has no payout account');
      const amountCents = Math.round(Number(p.amount) * 100);
      const rail = Number(p.amount) > 50000 ? 'pesonet' : 'instapay';
      let number = String(e.payout_account).replace(/\D/g, '');
      if (TEST && !/^99999999000[1-6]$/.test(number)) number = '999999990001';
      const bic = await destinationBic(e.payout_channel, e.payout_bank, rail);
      const body = { transfers: [{
        provider: rail, amount: amountCents, currency: 'PHP', purpose: 'Disbursement',
        description: (p.kind === 'ewa' ? 'Sahod Agad ' : 'Salary ') + p.reference,
        reference_number: attempt === 1 ? p.reference : `${p.reference}-R${attempt}`,
        source_account: src,
        destination_account: { number, name: e.full_name, bic },
        metadata: { payout_id: p.id, kind: p.kind, business_id: p.business_id },
      }] };
      await db.from('payouts').update({ attempts: attempt }).eq('id', p.id);
      const r = await pm('/v2/batch_transfers', { method: 'POST', body: JSON.stringify(body) });
      const t = r?.data?.transfers?.[0] ?? {};
      const status = mapStatus(t.status);
      await db.from('payouts').update({
        provider_transfer_id: t.id ?? null, provider_batch_id: r?.data?.id ?? null,
        provider_reference_number: t.provider_reference_number ?? null, provider_status: t.status ?? null,
        status: status === 'failed' ? 'pending' : status, sent_at: new Date().toISOString(), test_mode: TEST, failure_reason: null,
      }).eq('id', p.id);
      if (status === 'failed') await onFailed(p, t.provider_error || 'Transfer failed at PayMongo');
      out.push({ id: p.id, reference: p.reference, status: status, transfer_id: t.id });
    } catch (err) {
      const e2 = err as Error & { status?: number };
      // 4xx or our own validation error → definite failure. 5xx / network → leave pending, can be sent again.
      if (!e2.status || (e2.status >= 400 && e2.status < 500)) {
        await onFailed(p, e2.message);
        out.push({ id: p.id, reference: p.reference, status: 'failed', error: e2.message });
      } else {
        await db.from('payouts').update({ failure_reason: e2.message }).eq('id', p.id);
        out.push({ id: p.id, reference: p.reference, status: 'pending', error: e2.message });
      }
    }
  }
  return out;
}

async function refresh(payouts: any[]) {
  const out: any[] = [];
  for (const p of payouts) {
    if (!p.provider_transfer_id) continue;
    try {
      const r = await pm(`/v2/transfers/${p.provider_transfer_id}`);
      const t = r?.data ?? {};
      const status = mapStatus(t.status);
      await db.from('payouts').update({ provider_status: t.status ?? null,
        provider_reference_number: t.provider_reference_number || p.provider_reference_number,
        status: status === 'failed' ? p.status : status }).eq('id', p.id);
      if (status === 'failed') await onFailed(p, t.provider_error || 'Transfer failed at PayMongo');
      out.push({ id: p.id, reference: p.reference, status });
    } catch (err) {
      out.push({ id: p.id, reference: p.reference, status: p.status, error: (err as Error).message });
    }
  }
  return out;
}

// ---------------------------------------------------------------- handler
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    if (!KEY) return json({ error: 'PayMongo is not set up yet: add PAYMONGO_SECRET_KEY in Supabase → Edge Functions → Secrets.' }, 503);
    if (!TEST && !LIVE_OK) return json({ error: 'A live PayMongo key is set but live payouts are not enabled. Use an sk_test_ key for the demo.' }, 403);

    const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    const { data: u } = await db.auth.getUser(jwt);
    if (!u?.user) return json({ error: 'Sign in again' }, 401);
    const { data: prof } = await db.from('profiles').select('user_id, role, business_id').eq('user_id', u.user.id).single();
    if (!prof) return json({ error: 'No profile' }, 403);

    const { action = 'send', payout_id } = await req.json().catch(() => ({}));

    if (action === 'check') {
      if (!['owner', 'superadmin'].includes(prof.role)) return json({ error: 'Not allowed' }, 403);
      const w = await pm('/v2/wallets?fields=account&fields=balance');
      const wallet = (w?.data ?? []).find((x: any) => x.is_default) ?? w?.data?.[0];
      return json({ ok: true, mode: TEST ? 'test' : 'live', wallet_status: wallet?.status ?? null,
        balance_available: wallet?.balance?.available != null ? wallet.balance.available / 100 : null });
    }

    // Which payouts may this caller act on?
    let q = db.from('payouts').select('*').eq('provider', 'paymongo');
    if (prof.role === 'worker') {
      const { data: emp } = await db.from('employees').select('id').eq('user_id', prof.user_id).single();
      if (!emp) return json({ error: 'No employee record' }, 403);
      q = q.eq('employee_id', emp.id).eq('kind', 'ewa');
    } else if (prof.role === 'owner') {
      q = q.eq('business_id', prof.business_id);
    } else if (prof.role !== 'superadmin') {
      return json({ error: 'Not allowed' }, 403);
    }

    if (action === 'send') {
      const { data } = await q.eq('status', 'pending').is('provider_transfer_id', null).order('created_at').limit(100);
      return json({ ok: true, results: await send(data ?? []) });
    }
    if (action === 'refresh') {
      const { data } = await q.eq('status', 'pending').not('provider_transfer_id', 'is', null).limit(100);
      return json({ ok: true, results: await refresh(data ?? []) });
    }
    if (action === 'retry') {
      if (prof.role !== 'owner' && prof.role !== 'superadmin') return json({ error: 'Not allowed' }, 403);
      const { data: p } = await q.eq('id', payout_id).single();
      if (!p) return json({ error: 'Payout not found' }, 404);
      if (p.status !== 'failed' || p.kind !== 'payroll') return json({ error: 'Only a failed salary payout can be sent again' }, 400);
      await db.from('payouts').update({ status: 'pending', provider_transfer_id: null, failure_reason: null }).eq('id', p.id);
      return json({ ok: true, results: await send([{ ...p, status: 'pending' }]) });
    }
    return json({ error: 'Unknown action' }, 400);
  } catch (err) {
    return json({ error: (err as Error).message }, 500);
  }
});

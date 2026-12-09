-- =====================================================================
-- Sahod Sakto · migration 008: PAYMONGO PAYOUTS (test mode first).
--   PayMongo (BSP-licensed EMI) sends the money; the app only computes and instructs.
--   Per payroll account, the super admin switches payouts between:
--     'simulated'  → as before: SIM- reference, nothing moves
--     'paymongo'   → payouts are created as PENDING (PM- reference); the Edge Function
--                    'paymongo-payout' sends them through PayMongo and records the result.
--   The PayMongo secret key lives ONLY in Supabase Edge Function secrets, never here,
--   never in js/config.js, never in GitHub.
--   If a Sahod Agad transfer fails, the request is marked 'rejected': the worker gets the
--   amount back as available and nothing is deducted on payday.
-- Run once AFTER 007 (Ctrl+A → Run). Safe to run again.
-- =====================================================================

alter table public.businesses add column if not exists payout_provider text not null default 'simulated';
alter table public.businesses drop constraint if exists businesses_payout_provider_check;
alter table public.businesses add constraint businesses_payout_provider_check
  check (payout_provider in ('simulated','paymongo'));

alter table public.payouts add column if not exists provider_transfer_id text;
alter table public.payouts add column if not exists provider_batch_id text;
alter table public.payouts add column if not exists provider_reference_number text;
alter table public.payouts add column if not exists provider_status text;
alter table public.payouts add column if not exists failure_reason text;
alter table public.payouts add column if not exists attempts int not null default 0;
alter table public.payouts add column if not exists sent_at timestamptz;
alter table public.payouts add column if not exists test_mode boolean;

-- Route new payouts to PayMongo when the account is switched on.
-- request_ewa() and settle_period() stay as they are: this trigger turns their
-- 'completed' simulated row into a 'pending' PayMongo row before it is saved.
create or replace function public._route_payout() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_provider text;
begin
  select payout_provider into v_provider from businesses where id = new.business_id;
  if v_provider = 'paymongo' and new.status = 'completed' and new.channel <> 'none' then
    new.provider  := 'paymongo';
    new.status    := 'pending';
    new.reference := regexp_replace(new.reference, '^SIM-', 'PM-');
  end if;
  return new;
end $$;
drop trigger if exists route_payout on public.payouts;
create trigger route_payout before insert on public.payouts
  for each row execute function public._route_payout();

-- request_ewa: same rules as before; now returns the saved reference and provider.
create or replace function public.request_ewa(p_amount numeric, p_idem text) returns json
language plpgsql security definer set search_path = public as $$
declare
  e employees; b businesses; q json; v_pay payouts; v_req uuid; v_ref text; v_pid uuid; v_avail numeric;
begin
  select * into e from employees where user_id = auth.uid() and active;
  if not found then raise exception 'No active employee record for this account'; end if;
  select * into b from businesses where id = e.business_id;
  if p_idem is null or length(p_idem) < 8 then raise exception 'Missing idempotency key'; end if;

  select * into v_pay from payouts where idempotency_key = p_idem;
  if found then
    if v_pay.employee_id <> e.id then raise exception 'Not allowed'; end if;
    return json_build_object('replayed', true, 'id', v_pay.id, 'reference', v_pay.reference, 'amount', v_pay.amount,
      'fee', v_pay.fee, 'channel', v_pay.channel, 'account_masked', v_pay.account_masked,
      'provider', v_pay.provider, 'status', v_pay.status, 'created_at', v_pay.created_at);
  end if;

  q := ewa_quote();
  if json_array_length(q -> 'blocked') > 0 then raise exception '%', q -> 'blocked' ->> 0; end if;
  v_avail := (q ->> 'available')::numeric;
  v_pid   := (q ->> 'period_id')::uuid;
  p_amount := round(p_amount, 2);
  if p_amount < b.ewa_min then raise exception 'Minimum withdrawal is ₱%', b.ewa_min; end if;
  if p_amount > v_avail then raise exception 'You can withdraw up to ₱% right now', v_avail; end if;

  v_ref := 'SIM-EWA-' || to_char(ph_now(), 'YYMMDD') || '-' || upper(substr(md5(gen_random_uuid()::text), 1, 6));
  begin
    insert into ewa_requests (employee_id, business_id, period_id, amount, fee, earned_to_date, available_before)
    values (e.id, e.business_id, v_pid, p_amount, b.ewa_fee, (q ->> 'earned_to_date')::numeric, v_avail)
    returning id into v_req;
    insert into payouts (business_id, employee_id, kind, amount, fee, channel, account_masked, provider,
                         reference, idempotency_key, status, period_id, ewa_request_id)
    values (e.business_id, e.id, 'ewa', p_amount, b.ewa_fee, e.payout_channel, mask_account(e.payout_account),
            'simulated', v_ref, p_idem, 'completed', v_pid, v_req)
    returning * into v_pay;
  exception when unique_violation then
    select * into v_pay from payouts where idempotency_key = p_idem;
    return json_build_object('replayed', true, 'id', v_pay.id, 'reference', v_pay.reference, 'amount', v_pay.amount,
      'fee', v_pay.fee, 'channel', v_pay.channel, 'account_masked', v_pay.account_masked,
      'provider', v_pay.provider, 'status', v_pay.status, 'created_at', v_pay.created_at);
  end;
  update ewa_requests set payout_id = v_pay.id where id = v_req;
  perform write_audit(e.business_id, 'ewa_disbursed', 'ewa_requests', v_req::text, null,
    jsonb_build_object('amount', p_amount, 'fee', b.ewa_fee, 'reference', v_pay.reference, 'provider', v_pay.provider));

  if p_amount >= 0.9 * v_avail and (q ->> 'prior_count')::int >= 2 then
    insert into risk_flags (business_id, employee_id, kind, detail)
    values (e.business_id, e.id, 'repeated_max_ewa',
      'Third or later near-maximum withdrawal this cutoff (₱' || p_amount || ').');
  end if;
  if e.payout_account_changed_at > now() - interval '72 hours' then
    insert into risk_flags (business_id, employee_id, kind, detail)
    values (e.business_id, e.id, 'withdrawal_after_account_change',
      'Withdrawal within 72 hours of a payout-account change (₱' || p_amount || ').');
  end if;

  return json_build_object('replayed', false, 'id', v_pay.id, 'reference', v_pay.reference, 'amount', p_amount,
    'fee', b.ewa_fee, 'payday_deduction', p_amount + b.ewa_fee, 'pay_date', q ->> 'pay_date',
    'channel', v_pay.channel, 'account_masked', v_pay.account_masked,
    'provider', v_pay.provider, 'status', v_pay.status, 'created_at', v_pay.created_at);
end $$;

-- Super admin switches an account between simulated and PayMongo payouts.
create or replace function public.admin_set_payout_provider(p_business uuid, p_provider text) returns void
language plpgsql security definer set search_path = public as $$
declare v_old text;
begin
  if not is_superadmin() then raise exception 'Not allowed'; end if;
  if p_provider not in ('simulated','paymongo') then raise exception 'Unknown payout provider'; end if;
  select payout_provider into v_old from businesses where id = p_business;
  if not found then raise exception 'Payroll account not found'; end if;
  update businesses set payout_provider = p_provider where id = p_business;
  perform write_audit(p_business, 'payout_provider_changed', 'businesses', p_business::text,
    jsonb_build_object('payout_provider', v_old), jsonb_build_object('payout_provider', p_provider));
end $$;

-- the admin list shows the provider
create or replace function public.admin_payout_providers() returns json
language sql stable security definer set search_path = public as $$
  select case when is_superadmin() then
    coalesce((select json_object_agg(id, payout_provider) from businesses), '{}'::json) else null end
$$;

revoke execute on all functions in schema public from anon, public;
grant execute on all functions in schema public to authenticated;
revoke execute on function public._sync_ot(uuid, int) from authenticated;
revoke execute on function public._assert_open(uuid, date) from authenticated;
revoke execute on function public.write_audit(uuid, text, text, text, jsonb, jsonb, text) from authenticated;
revoke execute on function public._new_invite_code() from authenticated;
revoke execute on function public.handle_new_user() from authenticated;
revoke execute on function public._enforce_subscription() from authenticated;
revoke execute on function public.subscription_status(uuid) from authenticated;
revoke execute on function public.billable_workers(uuid, date) from authenticated;
revoke execute on function public._route_payout() from authenticated;
grant execute on function public.check_invite(text) to anon;
grant execute on function public.check_company_code(text) to anon;

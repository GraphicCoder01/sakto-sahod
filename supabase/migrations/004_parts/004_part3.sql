-- Sahod Sakto · migration 004, PART 3 of 5. Run parts 1 → 5 in order, each in its own query (Ctrl+A → Run).
-- Each part should say "Success. No rows returned." before you run the next one.

create or replace function public.settle_period(p_period uuid) returns json
language plpgsql security definer set search_path = public as $$
declare
  p payroll_periods; b businesses; i record; v_n int := 0; v_held int := 0; v_total numeric := 0;
begin
  select * into p from payroll_periods where id = p_period;
  if not found or not is_owner_of(p.business_id) then raise exception 'Not allowed'; end if;
  if p.status = 'paid' then
    return json_build_object('already_paid', true);
  end if;
  if p.status <> 'locked' then raise exception 'Lock the payroll before paying out'; end if;
  select * into b from businesses where id = p.business_id;
  if b.status <> 'active' then raise exception 'This payroll account is disabled'; end if;
  if b.kyc_status not in ('verified','simulated_verified') then
    raise exception 'Payouts are locked until the platform verifies this payroll account (permit and TIN)';
  end if;

  for i in select pi.*, e.full_name, e.payout_channel, e.payout_account
             from payroll_items pi join employees e on e.id = pi.employee_id
            where pi.period_id = p.id
  loop
    -- settlement invariant: gross − deductions − EWA recovered = net paid out
    if round(i.gross - i.sss - i.philhealth - i.pagibig - i.wht - i.ewa_recovered, 2) <> round(i.net, 2) then
      raise exception 'Invariant failed for %', i.full_name;
    end if;
    if i.payout_channel is null or i.payout_account is null then
      -- no payout account yet: hold the pay (owner pays cash or the worker adds an account)
      insert into payouts (business_id, employee_id, kind, amount, fee, channel, account_masked, provider,
                           reference, idempotency_key, status, period_id)
      values (p.business_id, i.employee_id, 'payroll', i.net, 0, 'none', 'No payout account', 'simulated',
              'HOLD-' || to_char(ph_now(), 'YYMMDD') || '-' || upper(substr(md5(gen_random_uuid()::text), 1, 6)),
              'payroll-' || p.id || '-' || i.employee_id, 'pending', p.id)
      on conflict (idempotency_key) do nothing;
      v_held := v_held + 1;
      continue;
    end if;
    insert into payouts (business_id, employee_id, kind, amount, fee, channel, account_masked, provider,
                         reference, idempotency_key, status, period_id)
    values (p.business_id, i.employee_id, 'payroll', i.net, b.payout_fee, i.payout_channel,
            mask_account(i.payout_account), 'simulated',
            'SIM-PAY-' || to_char(ph_now(), 'YYMMDD') || '-' || upper(substr(md5(gen_random_uuid()::text), 1, 6)),
            'payroll-' || p.id || '-' || i.employee_id, 'completed', p.id)
    on conflict (idempotency_key) do nothing;
    v_n := v_n + 1; v_total := v_total + i.net;
  end loop;

  update ewa_requests set status = 'settled', settled_in_period = p.id
   where period_id = p.id and status = 'disbursed';
  update payroll_periods set status = 'paid', paid_at = now() where id = p.id;
  perform write_audit(p.business_id, 'payroll_paid', 'payroll_periods', p.id::text, null,
    jsonb_build_object('payouts', v_n, 'held', v_held, 'total_net', v_total));
  return json_build_object('payouts', v_n, 'held', v_held, 'total_paid', v_total);
end $$;

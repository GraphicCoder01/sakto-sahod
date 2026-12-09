-- Sahod Sakto · migration 004, PART 2 of 5. Run parts 1 → 5 in order, each in its own query (Ctrl+A → Run).
-- Each part should say "Success. No rows returned." before you run the next one.

-- ---------- money locked until verified; disabled accounts stop ----------
create or replace function public.ewa_quote() returns json
language plpgsql stable security definer set search_path = public as $$
declare
  e employees; b businesses; p payroll_periods;
  v_today date := ph_now()::date;
  v_daily numeric; v_days int := 0; v_late int := 0;
  v_earned numeric := 0; v_est numeric := 0; v_prior numeric := 0; v_prior_n int := 0;
  v_cap_amt numeric := 0; v_tier_cap numeric; v_avail numeric := 0;
  v_blocked text[] := '{}'; v_cool timestamptz;
begin
  select * into e from employees where user_id = auth.uid() and active;
  if not found then raise exception 'No active employee record for this account'; end if;
  select * into b from businesses where id = e.business_id;
  select * into p from payroll_periods
   where business_id = b.id and status = 'open' and start_date <= v_today
   order by start_date desc limit 1;

  if p.id is null then
    v_blocked := array_append(v_blocked, 'No open payroll cutoff right now'::text);
  else
    v_daily := daily_rate(e, b);
    select count(distinct work_date), coalesce(sum(late_min), 0) into v_days, v_late
      from attendance_logs
     where employee_id = e.id and type = 'in'
       and work_date between p.start_date and least(p.end_date, v_today);
    v_earned := round(v_days * v_daily - v_late * v_daily / 480, 2);
    v_est    := round(v_earned * b.ewa_est_deduction_pct, 2);
    select coalesce(sum(amount), 0), count(*) into v_prior, v_prior_n from ewa_requests
     where employee_id = e.id and period_id = p.id and status in ('disbursed','settled');
    v_cap_amt  := greatest(0, floor((v_earned - v_est) * b.ewa_cap_pct));
    v_avail    := greatest(0, v_cap_amt - v_prior);
    v_tier_cap := case e.kyc_tier when 0 then 0 when 1 then 2000 else null end;
    if v_tier_cap is not null then v_avail := least(v_avail, greatest(0, v_tier_cap - v_prior)); end if;
    v_avail := least(v_avail, b.ewa_max);
  end if;

  if b.status <> 'active' then v_blocked := array_append(v_blocked, 'This payroll account is disabled'::text); end if;
  if b.kyc_status not in ('verified','simulated_verified') then
    v_blocked := array_append(v_blocked, 'Your employer''s account is waiting for verification'::text);
  end if;
  if not b.ewa_enabled then v_blocked := array_append(v_blocked, 'Your employer has turned off Sahod Agad'::text); end if;
  if e.kyc_tier = 0 then v_blocked := array_append(v_blocked, 'Verify your ID first'::text); end if;
  if not has_consent('wage_deduction') then v_blocked := array_append(v_blocked, 'Payday deduction authorization is needed'::text); end if;
  if e.payout_channel is null or e.payout_account is null then v_blocked := array_append(v_blocked, 'Add a payout account first'::text); end if;
  if e.payout_account_changed_at > now() - interval '24 hours' then
    v_cool := e.payout_account_changed_at + interval '24 hours';
    v_blocked := array_append(v_blocked, ('New payout account: withdrawals open after ' ||
                               to_char(v_cool at time zone 'Asia/Manila', 'Mon DD, HH12:MI AM'))::text);
  end if;
  if p.id is not null and v_avail < b.ewa_min and cardinality(v_blocked) = 0 then
    v_blocked := array_append(v_blocked, ('Available amount is below the ₱' || b.ewa_min || ' minimum')::text);
  end if;

  return json_build_object(
    'period_id', p.id, 'period_start', p.start_date, 'period_end', p.end_date, 'pay_date', p.pay_date,
    'daily_rate', v_daily, 'days_worked', v_days, 'late_min', v_late,
    'earned_to_date', v_earned, 'est_deductions', v_est, 'est_deduction_pct', b.ewa_est_deduction_pct,
    'cap_pct', b.ewa_cap_pct, 'cap_amount', v_cap_amt, 'prior_ewa', v_prior, 'prior_count', v_prior_n,
    'kyc_tier', e.kyc_tier, 'tier_cap', v_tier_cap, 'available', v_avail,
    'fee', b.ewa_fee, 'min', b.ewa_min, 'max', b.ewa_max,
    'channel', e.payout_channel, 'account_masked', mask_account(e.payout_account),
    'blocked', to_json(v_blocked));
end $$;

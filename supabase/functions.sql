-- =====================================================================
-- Sahod Sakto · functions.sql  (run 2 of 4)
-- Every money-moving or rule-enforcing step runs here, on the server,
-- so the browser cannot fake a geofence, a late minute or an EWA limit.
-- =====================================================================

-- ---------- helpers ----------
create or replace function public.ph_now() returns timestamp
language sql stable as $$ select now() at time zone 'Asia/Manila' $$;

create or replace function public.my_business_id() returns uuid
language sql stable security definer set search_path = public as $$
  select business_id from profiles where user_id = auth.uid()
$$;

create or replace function public.my_role() returns text
language sql stable security definer set search_path = public as $$
  select role from profiles where user_id = auth.uid()
$$;

create or replace function public.my_employee_id() returns uuid
language sql stable security definer set search_path = public as $$
  select id from employees where user_id = auth.uid()
$$;

create or replace function public.is_owner_of(b uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from businesses where id = b and owner_id = auth.uid())
$$;

create or replace function public.has_consent(p_purpose text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from consents
                 where user_id = auth.uid() and purpose = p_purpose and withdrawn_at is null)
$$;

create or replace function public.mask_account(t text) returns text
language sql immutable as $$
  select case when t is null then null else '•••• ' || right(regexp_replace(t, '\D', '', 'g'), 4) end
$$;

-- great-circle distance in metres (haversine)
create or replace function public.distance_m(lat1 float8, lng1 float8, lat2 float8, lng2 float8)
returns float8 language sql immutable as $$
  select 2 * 6371000 * asin(sqrt(
      power(sin(radians(lat2 - lat1) / 2), 2)
    + cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lng2 - lng1) / 2), 2)))
$$;

create or replace function public.daily_rate(e public.employees, b public.businesses) returns numeric
language sql immutable as $$
  select case when e.pay_basis = 'daily' then e.rate
              else round(e.rate * 12 / b.days_per_year, 2) end
$$;

create or replace function public.write_audit(p_business uuid, p_action text, p_entity text,
  p_entity_id text, p_before jsonb, p_after jsonb, p_reason text default null) returns void
language sql security definer set search_path = public as $$
  insert into audit_log (business_id, actor, action, entity, entity_id, before, after, reason)
  values (p_business, auth.uid(), p_action, p_entity, p_entity_id, p_before, p_after, p_reason)
$$;

-- =====================================================================
-- ATTENDANCE: selfie + GPS punch. Server time, server geofence, server late/OT.
-- =====================================================================
create or replace function public.punch(p_type text, p_lat float8, p_lng float8,
  p_accuracy float8, p_selfie_path text) returns json
language plpgsql security definer set search_path = public as $$
declare
  e employees; b businesses;
  v_now timestamp := ph_now(); v_date date := v_now::date;
  v_last text; v_dist float8; v_within boolean;
  v_late int := 0; v_ot int := 0; v_mins int; v_id uuid; v_ot_id uuid;
begin
  select * into e from employees where user_id = auth.uid() and active;
  if not found then raise exception 'No active employee record for this account'; end if;
  select * into b from businesses where id = e.business_id;

  if p_type not in ('in','out') then raise exception 'Invalid punch type'; end if;
  if not has_consent('selfie') or not has_consent('location') then
    raise exception 'Please give consent for selfie and location first (Profile → Privacy)';
  end if;
  if p_selfie_path is null or p_selfie_path not like (e.business_id::text || '/' || e.id::text || '/%') then
    raise exception 'Selfie upload is missing';
  end if;
  if p_lat is null or p_lng is null then raise exception 'Location is missing'; end if;

  select type into v_last from attendance_logs
   where employee_id = e.id and work_date = v_date order by ts desc limit 1;
  if p_type = 'in'  and v_last = 'in' then raise exception 'You are already clocked in'; end if;
  if p_type = 'out' and coalesce(v_last, 'out') = 'out' then raise exception 'Clock in first'; end if;

  v_dist   := distance_m(b.site_lat, b.site_lng, p_lat, p_lng);
  -- phones indoors often report 20 to 50 m error; tolerate up to 50 m of it
  v_within := v_dist - least(greatest(coalesce(p_accuracy, 0), 0), 50) <= b.geofence_m;

  if p_type = 'in' and v_last is null then
    v_mins := floor(extract(epoch from (v_now::time - e.sched_start)) / 60);
    if v_mins > b.grace_min then v_late := v_mins; end if;
  end if;
  if p_type = 'out' then
    v_mins := floor(extract(epoch from (v_now::time - e.sched_end)) / 60);
    if v_mins >= b.ot_min_threshold then v_ot := v_mins; end if;
  end if;

  insert into attendance_logs (employee_id, business_id, type, ts, work_date, lat, lng, accuracy_m,
         distance_m, within_geofence, selfie_path, late_min, ot_min, status)
  values (e.id, e.business_id, p_type, now(), v_date, p_lat, p_lng, p_accuracy,
         round(v_dist::numeric, 1), v_within, p_selfie_path, v_late, v_ot,
         case when v_within then 'ok' else 'flagged' end)
  returning id into v_id;

  if v_ot > 0 then
    insert into ot_requests (attendance_id, employee_id, business_id, work_date, minutes)
    values (v_id, e.id, e.business_id, v_date, v_ot) returning id into v_ot_id;
  end if;

  return json_build_object('id', v_id, 'type', p_type, 'local_time', to_char(v_now, 'HH12:MI AM'),
    'distance_m', round(v_dist), 'within_geofence', v_within, 'geofence_m', b.geofence_m,
    'late_min', v_late, 'ot_min', v_ot, 'ot_request_id', v_ot_id);
end $$;

-- Owner: approve/reject OT (human in the loop: only approved OT is payable)
create or replace function public.decide_ot(p_id uuid, p_approve boolean) returns void
language plpgsql security definer set search_path = public as $$
declare r ot_requests;
begin
  select * into r from ot_requests where id = p_id;
  if not found or not is_owner_of(r.business_id) then raise exception 'Not allowed'; end if;
  if exists (select 1 from payroll_periods where business_id = r.business_id
             and r.work_date between start_date and end_date and status <> 'open') then
    raise exception 'That cutoff is already locked';
  end if;
  update ot_requests set status = case when p_approve then 'approved' else 'rejected' end,
         decided_by = auth.uid(), decided_at = now() where id = p_id;
  perform write_audit(r.business_id, case when p_approve then 'ot_approved' else 'ot_rejected' end,
    'ot_requests', p_id::text, to_jsonb(r), null);
end $$;

-- Owner: correct a late entry, reason required, audited
create or replace function public.correct_attendance(p_id uuid, p_late_min int, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare r attendance_logs;
begin
  select * into r from attendance_logs where id = p_id;
  if not found or not is_owner_of(r.business_id) then raise exception 'Not allowed'; end if;
  if coalesce(length(trim(p_reason)), 0) < 5 then raise exception 'A reason is required'; end if;
  if p_late_min < 0 then raise exception 'Late minutes cannot be negative'; end if;
  if exists (select 1 from payroll_periods where business_id = r.business_id
             and r.work_date between start_date and end_date and status <> 'open') then
    raise exception 'That cutoff is already locked';
  end if;
  update attendance_logs set late_min = p_late_min, status = 'corrected',
         corrected_by = auth.uid(), correction_reason = p_reason where id = p_id;
  perform write_audit(r.business_id, 'attendance_corrected', 'attendance_logs', p_id::text,
    jsonb_build_object('late_min', r.late_min, 'status', r.status),
    jsonb_build_object('late_min', p_late_min, 'status', 'corrected'), p_reason);
end $$;

-- =====================================================================
-- EWA
-- available = floor((earned − est. deductions) × cap%) − already withdrawn,
-- then limited by KYC tier and the per-request max.
-- =====================================================================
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

create or replace function public.request_ewa(p_amount numeric, p_idem text) returns json
language plpgsql security definer set search_path = public as $$
declare
  e employees; b businesses; q json; v_pay payouts; v_req uuid; v_ref text; v_pid uuid; v_avail numeric;
begin
  select * into e from employees where user_id = auth.uid() and active;
  if not found then raise exception 'No active employee record for this account'; end if;
  select * into b from businesses where id = e.business_id;
  if p_idem is null or length(p_idem) < 8 then raise exception 'Missing idempotency key'; end if;

  -- double-tap / retry: same key returns the same payout, never a second one
  select * into v_pay from payouts where idempotency_key = p_idem;
  if found then
    if v_pay.employee_id <> e.id then raise exception 'Not allowed'; end if;
    return json_build_object('replayed', true, 'reference', v_pay.reference, 'amount', v_pay.amount,
      'fee', v_pay.fee, 'channel', v_pay.channel, 'account_masked', v_pay.account_masked,
      'provider', v_pay.provider, 'created_at', v_pay.created_at);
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
    return json_build_object('replayed', true, 'reference', v_pay.reference, 'amount', v_pay.amount,
      'fee', v_pay.fee, 'channel', v_pay.channel, 'account_masked', v_pay.account_masked,
      'provider', v_pay.provider, 'created_at', v_pay.created_at);
  end;
  update ewa_requests set payout_id = v_pay.id where id = v_req;
  perform write_audit(e.business_id, 'ewa_disbursed', 'ewa_requests', v_req::text, null,
    jsonb_build_object('amount', p_amount, 'fee', b.ewa_fee, 'reference', v_ref));

  -- AML / unusual-activity rules (rule-based, explainable, reviewed by a human)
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

  return json_build_object('replayed', false, 'reference', v_ref, 'amount', p_amount, 'fee', b.ewa_fee,
    'payday_deduction', p_amount + b.ewa_fee, 'pay_date', q ->> 'pay_date',
    'channel', v_pay.channel, 'account_masked', v_pay.account_masked,
    'provider', 'simulated', 'created_at', v_pay.created_at);
end $$;

-- =====================================================================
-- PAYROLL: owner computes in js/payroll.js, server re-checks and locks,
-- then settles (EWA recovered, remainder paid out).
-- =====================================================================
create or replace function public.create_next_period() returns json
language plpgsql security definer set search_path = public as $$
declare v_biz uuid := my_business_id(); v_last payroll_periods; v_start date; v_end date; v_id uuid;
begin
  if not is_owner_of(v_biz) then raise exception 'Not allowed'; end if;
  select * into v_last from payroll_periods where business_id = v_biz order by start_date desc limit 1;
  v_start := coalesce(v_last.end_date + 1,
             case when extract(day from ph_now()) <= 15 then date_trunc('month', ph_now())::date
                  else date_trunc('month', ph_now())::date + 15 end);
  v_end := case when extract(day from v_start) = 1 then v_start + 14
                else (date_trunc('month', v_start) + interval '1 month - 1 day')::date end;
  insert into payroll_periods (business_id, start_date, end_date, pay_date)
  values (v_biz, v_start, v_end, v_end) returning id into v_id;
  return json_build_object('id', v_id, 'start_date', v_start, 'end_date', v_end);
end $$;

create or replace function public.lock_period(p_period uuid, p_items jsonb) returns json
language plpgsql security definer set search_path = public as $$
declare
  p payroll_periods; r record; v_ewa numeric; v_net numeric; v_name text;
  v_n int := 0; v_total_net numeric := 0; v_total_ewa numeric := 0;
begin
  select * into p from payroll_periods where id = p_period;
  if not found or not is_owner_of(p.business_id) then raise exception 'Not allowed'; end if;
  if p.status <> 'open' then raise exception 'This cutoff is already %', p.status; end if;

  delete from payroll_items where period_id = p.id;
  for r in select * from jsonb_to_recordset(p_items) as x(employee_id uuid, days_worked int, basic numeric,
             late_min int, late_ded numeric, ot_min int, ot_pay numeric, gross numeric, sss numeric,
             philhealth numeric, pagibig numeric, wht numeric, breakdown jsonb)
  loop
    select full_name into v_name from employees where id = r.employee_id and business_id = p.business_id;
    if not found then raise exception 'Employee not in this business'; end if;
    if round(r.basic - r.late_ded + r.ot_pay, 2) <> round(r.gross, 2) then
      raise exception 'Gross does not add up for %', v_name;
    end if;
    -- EWA to recover comes from the ledger, never from the client
    select coalesce(sum(amount + fee), 0) into v_ewa from ewa_requests
     where employee_id = r.employee_id and period_id = p.id and status = 'disbursed';
    v_net := round(r.gross - r.sss - r.philhealth - r.pagibig - r.wht - v_ewa, 2);
    if v_net < 0 then raise exception 'Net pay for % would be negative', v_name; end if;
    insert into payroll_items (period_id, employee_id, business_id, days_worked, basic, late_min, late_ded,
       ot_min, ot_pay, gross, sss, philhealth, pagibig, wht, ewa_recovered, net, breakdown)
    values (p.id, r.employee_id, p.business_id, r.days_worked, r.basic, r.late_min, r.late_ded,
       r.ot_min, r.ot_pay, r.gross, r.sss, r.philhealth, r.pagibig, r.wht, v_ewa, v_net, r.breakdown);
    v_n := v_n + 1; v_total_net := v_total_net + v_net; v_total_ewa := v_total_ewa + v_ewa;
  end loop;
  if v_n = 0 then raise exception 'No payroll items to lock'; end if;

  update payroll_periods set status = 'locked', locked_at = now() where id = p.id;
  perform write_audit(p.business_id, 'payroll_locked', 'payroll_periods', p.id::text, null,
    jsonb_build_object('employees', v_n, 'total_net', v_total_net, 'total_ewa_recovered', v_total_ewa));
  return json_build_object('employees', v_n, 'total_net', v_total_net, 'total_ewa_recovered', v_total_ewa);
end $$;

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

-- =====================================================================
-- WORKER PROFILE: payout account (with cooling-off) and simulated KYC
-- =====================================================================
create or replace function public.update_payout_account(p_channel text, p_account text, p_bank text default null)
returns void language plpgsql security definer set search_path = public as $$
declare e employees; v_digits text := regexp_replace(coalesce(p_account, ''), '\D', '', 'g');
begin
  select * into e from employees where user_id = auth.uid() and active;
  if not found then raise exception 'No active employee record for this account'; end if;
  if not has_consent('payout_details') then raise exception 'Consent for payout details is needed'; end if;
  if p_channel not in ('gcash','maya','bank') then raise exception 'Choose GCash, Maya or bank'; end if;
  if p_channel in ('gcash','maya') and v_digits !~ '^09\d{9}$' then
    raise exception 'Enter an 11-digit mobile number starting with 09';
  end if;
  if p_channel = 'bank' and v_digits !~ '^\d{10,16}$' then raise exception 'Enter a 10 to 16 digit account number'; end if;
  if e.payout_account is not distinct from v_digits and e.payout_channel is not distinct from p_channel then return; end if;

  update employees set payout_channel = p_channel, payout_account = v_digits,
         payout_bank = case when p_channel = 'bank' then p_bank end,
         payout_account_changed_at = now() where id = e.id;
  perform write_audit(e.business_id, 'payout_account_changed', 'employees', e.id::text,
    jsonb_build_object('channel', e.payout_channel, 'account', mask_account(e.payout_account)),
    jsonb_build_object('channel', p_channel, 'account', mask_account(v_digits)));
  insert into risk_flags (business_id, employee_id, kind, detail)
  values (e.business_id, e.id, 'payout_account_changed',
          'Payout account changed to ' || p_channel || ' ' || mask_account(v_digits) ||
          '. Withdrawals paused for 24 hours.');
end $$;

create or replace function public.complete_kyc(p_id_type text, p_id_number text, p_selfie_path text)
returns json language plpgsql security definer set search_path = public as $$
declare e employees; v_digits text := regexp_replace(coalesce(p_id_number, ''), '[^0-9A-Za-z]', '', 'g');
begin
  select * into e from employees where user_id = auth.uid() and active;
  if not found then raise exception 'No active employee record for this account'; end if;
  if p_id_type not in ('philsys','drivers_license','umid','passport','postal','voters') then
    raise exception 'Choose an ID type';
  end if;
  if length(v_digits) < 6 then raise exception 'ID number looks too short'; end if;
  if p_selfie_path is null or p_selfie_path not like (e.business_id::text || '/' || e.id::text || '/%') then
    raise exception 'ID selfie is missing';
  end if;
  -- SIMULATED verification. Production: licensed e-KYC partner (BSP Circular 1170) returns the result.
  update employees set kyc_tier = greatest(kyc_tier, 1), kyc_id_type = p_id_type,
         kyc_id_last4 = right(v_digits, 4), kyc_selfie_path = p_selfie_path,
         kyc_method = 'simulated', kyc_verified_at = now() where id = e.id;
  perform write_audit(e.business_id, 'kyc_completed', 'employees', e.id::text, null,
    jsonb_build_object('id_type', p_id_type, 'id_last4', right(v_digits, 4), 'method', 'simulated', 'tier', 1));
  return json_build_object('kyc_tier', greatest(e.kyc_tier, 1), 'method', 'simulated');
end $$;

-- ---------------------------------------------------------------------
-- shared: late / OT for a given time, and OT-request sync for a clock-out
-- ---------------------------------------------------------------------
create or replace function public._late_for(e public.employees, b public.businesses, t time) returns int
language sql immutable as $$
  select case when floor(extract(epoch from (t - e.sched_start)) / 60) > b.grace_min
              then floor(extract(epoch from (t - e.sched_start)) / 60)::int else 0 end
$$;

create or replace function public._ot_for(e public.employees, b public.businesses, t time) returns int
language sql immutable as $$
  select case when floor(extract(epoch from (t - e.sched_end)) / 60) >= b.ot_min_threshold
              then floor(extract(epoch from (t - e.sched_end)) / 60)::int else 0 end
$$;

create or replace function public._sync_ot(p_att uuid, p_minutes int) returns text
language plpgsql security definer set search_path = public as $$
declare a attendance_logs; o ot_requests;
begin
  select * into a from attendance_logs where id = p_att;
  select * into o from ot_requests where attendance_id = p_att;
  if p_minutes = 0 then
    delete from ot_requests where attendance_id = p_att;
    return case when o.id is null then 'none' else 'removed' end;
  elsif o.id is null then
    insert into ot_requests (attendance_id, employee_id, business_id, work_date, minutes)
    values (p_att, a.employee_id, a.business_id, a.work_date, p_minutes);
    return 'pending';
  elsif o.minutes <> p_minutes then
    -- changed OT goes back to the owner for a fresh decision
    update ot_requests set minutes = p_minutes, status = 'pending', decided_by = null, decided_at = null
     where id = o.id;
    return 'pending';
  end if;
  return o.status;
end $$;

create or replace function public._assert_open(p_business uuid, p_date date) returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if exists (select 1 from payroll_periods where business_id = p_business
             and p_date between start_date and end_date and status <> 'open') then
    raise exception 'That cutoff is already locked';
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Owner: edit a clock-in OR clock-out (time, excuse lateness, verify location)
-- ---------------------------------------------------------------------
create or replace function public.correct_punch(p_id uuid, p_time time, p_reason text,
  p_excuse_late boolean default false, p_verify_location boolean default false) returns json
language plpgsql security definer set search_path = public as $$
declare
  r attendance_logs; e employees; b businesses;
  v_time time; v_new timestamptz; v_prev timestamptz; v_next timestamptz;
  v_late int := 0; v_ot int := 0; v_ot_status text := null;
begin
  select * into r from attendance_logs where id = p_id;
  if not found or not is_owner_of(r.business_id) then raise exception 'Not allowed'; end if;
  if coalesce(length(trim(p_reason)), 0) < 5 then raise exception 'A reason is required (at least 5 characters)'; end if;
  perform _assert_open(r.business_id, r.work_date);
  select * into e from employees where id = r.employee_id;
  select * into b from businesses where id = r.business_id;

  v_time := coalesce(p_time, (r.ts at time zone 'Asia/Manila')::time);
  v_new  := (r.work_date + v_time) at time zone 'Asia/Manila';

  select max(ts) into v_prev from attendance_logs
   where employee_id = r.employee_id and work_date = r.work_date and id <> r.id and ts < r.ts;
  select min(ts) into v_next from attendance_logs
   where employee_id = r.employee_id and work_date = r.work_date and id <> r.id and ts > r.ts;
  if v_prev is not null and v_new <= v_prev then
    raise exception 'Time must be after the previous punch (%)', to_char(v_prev at time zone 'Asia/Manila', 'HH12:MI AM');
  end if;
  if v_next is not null and v_new >= v_next then
    raise exception 'Time must be before the next punch (%)', to_char(v_next at time zone 'Asia/Manila', 'HH12:MI AM');
  end if;

  if r.type = 'in' then
    if v_prev is null and not p_excuse_late then v_late := _late_for(e, b, v_time); end if;
  else
    v_ot := _ot_for(e, b, v_time);
    v_ot_status := _sync_ot(r.id, v_ot);
  end if;

  update attendance_logs set
    ts = v_new, original_ts = case when v_new <> r.ts then coalesce(original_ts, r.ts) else original_ts end,
    late_min = v_late, ot_min = v_ot,
    location_verified = location_verified or p_verify_location,
    status = 'corrected', corrected_by = auth.uid(), correction_reason = p_reason
  where id = r.id;

  perform write_audit(r.business_id, 'attendance_corrected', 'attendance_logs', r.id::text,
    jsonb_build_object('type', r.type, 'time', to_char(r.ts at time zone 'Asia/Manila', 'HH24:MI'),
                       'late_min', r.late_min, 'ot_min', r.ot_min, 'location_verified', r.location_verified),
    jsonb_build_object('type', r.type, 'time', to_char(v_time, 'HH24:MI'), 'late_min', v_late, 'ot_min', v_ot,
                       'location_verified', r.location_verified or p_verify_location, 'excused_late', p_excuse_late),
    p_reason);
  return json_build_object('late_min', v_late, 'ot_min', v_ot, 'ot_status', v_ot_status);
end $$;

-- ---------------------------------------------------------------------
-- Owner: add a missed clock-in or clock-out (no selfie/GPS; marked Manual)
-- ---------------------------------------------------------------------
create or replace function public.add_punch(p_employee uuid, p_date date, p_type text, p_time time,
  p_reason text, p_excuse_late boolean default false) returns json
language plpgsql security definer set search_path = public as $$
declare
  e employees; b businesses; v_ts timestamptz; v_prev attendance_logs; v_next attendance_logs;
  v_late int := 0; v_ot int := 0; v_id uuid; v_ot_status text := null;
begin
  select * into e from employees where id = p_employee;
  if not found or not is_owner_of(e.business_id) then raise exception 'Not allowed'; end if;
  select * into b from businesses where id = e.business_id;
  if p_type not in ('in','out') then raise exception 'Choose clock-in or clock-out'; end if;
  if p_time is null then raise exception 'Enter a time'; end if;
  if p_date > ph_now()::date then raise exception 'Date cannot be in the future'; end if;
  if coalesce(length(trim(p_reason)), 0) < 5 then raise exception 'A reason is required (at least 5 characters)'; end if;
  perform _assert_open(e.business_id, p_date);
  v_ts := (p_date + p_time) at time zone 'Asia/Manila';
  if v_ts > now() then raise exception 'Time cannot be in the future'; end if;

  select * into v_prev from attendance_logs where employee_id = e.id and work_date = p_date and ts < v_ts order by ts desc limit 1;
  select * into v_next from attendance_logs where employee_id = e.id and work_date = p_date and ts > v_ts order by ts limit 1;
  if exists (select 1 from attendance_logs where employee_id = e.id and ts = v_ts) then
    raise exception 'There is already a punch at that time';
  end if;
  -- keep the day as in, out, in, out...
  if p_type = 'in'  and (v_prev.type = 'in'  or v_next.type = 'in') then
    raise exception 'That would put two clock-ins in a row. Edit the existing punch instead.';
  end if;
  if p_type = 'out' and (coalesce(v_prev.type, 'out') = 'out' or v_next.type = 'out') then
    raise exception 'A clock-out needs a clock-in before it, and no other clock-out in between';
  end if;

  if p_type = 'in' and v_prev.id is null and not p_excuse_late then v_late := _late_for(e, b, p_time); end if;
  if p_type = 'out' then v_ot := _ot_for(e, b, p_time); end if;

  insert into attendance_logs (employee_id, business_id, type, ts, work_date, late_min, ot_min,
                               status, manual, corrected_by, correction_reason)
  values (e.id, e.business_id, p_type, v_ts, p_date, v_late, v_ot, 'corrected', true, auth.uid(), p_reason)
  returning id into v_id;
  if v_ot > 0 then v_ot_status := _sync_ot(v_id, v_ot); end if;

  perform write_audit(e.business_id, 'attendance_added', 'attendance_logs', v_id::text, null,
    jsonb_build_object('employee', e.full_name, 'date', p_date, 'type', p_type, 'time', to_char(p_time, 'HH24:MI'),
                       'late_min', v_late, 'ot_min', v_ot), p_reason);
  return json_build_object('id', v_id, 'late_min', v_late, 'ot_min', v_ot, 'ot_status', v_ot_status);
end $$;

-- ---------------------------------------------------------------------
-- Owner: set the workplace pin and geofence radius (audited)
-- ---------------------------------------------------------------------
create or replace function public.set_workplace(p_lat float8, p_lng float8, p_radius int) returns void
language plpgsql security definer set search_path = public as $$
declare b businesses; v_biz uuid := my_business_id();
begin
  select * into b from businesses where id = v_biz;
  if not found or not is_owner_of(v_biz) then raise exception 'Not allowed'; end if;
  if p_lat not between 4.0 and 21.5 or p_lng not between 116.0 and 127.5 then
    raise exception 'That location is outside the Philippines. Check the coordinates.';
  end if;
  if p_radius not between 30 and 2000 then raise exception 'Radius must be 30 to 2,000 metres'; end if;
  update businesses set site_lat = p_lat, site_lng = p_lng, geofence_m = p_radius where id = v_biz;
  perform write_audit(v_biz, 'workplace_changed', 'businesses', v_biz::text,
    jsonb_build_object('lat', b.site_lat, 'lng', b.site_lng, 'radius_m', b.geofence_m),
    jsonb_build_object('lat', p_lat, 'lng', p_lng, 'radius_m', p_radius));
end $$;

-- Lock down: only signed-in users may call the RPCs
revoke execute on all functions in schema public from anon, public;
grant execute on all functions in schema public to authenticated;

-- helpers are only callable from inside the functions above, never directly by a user
revoke execute on function public._sync_ot(uuid, int) from authenticated;
revoke execute on function public._assert_open(uuid, date) from authenticated;
revoke execute on function public.write_audit(uuid, text, text, text, jsonb, jsonb, text) from authenticated;

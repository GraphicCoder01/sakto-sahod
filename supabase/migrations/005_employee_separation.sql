-- =====================================================================
-- Sahod Sakto · migration 005: employee separation (resigned, end of contract, terminated).
-- Owner: Team → worker → Separate employee (last working day + reason).
--   · Sahod Agad switches off at once; clock-in works up to the last day, then stops.
--   · The worker is paid in the cutoff that holds the last day (final pay), with any
--     Sahod Agad recovered; if final pay is smaller, the employer absorbs the rest
--     (no debt collection from the worker). Then no more payroll lines.
--   · Records are kept; the worker can still sign in to see payslips. Rehire undoes it.
-- Run once AFTER 004 (Ctrl+A → Run). Safe to run again.
-- =====================================================================

alter table public.employees add column if not exists separated_on date;
alter table public.employees add column if not exists separation_reason text;
alter table public.employees add column if not exists separation_note text;
alter table public.employees add column if not exists separated_by uuid;
alter table public.employees drop constraint if exists employees_separation_reason_check;
alter table public.employees add constraint employees_separation_reason_check
  check (separation_reason is null or separation_reason in ('resigned','end_of_contract','terminated','other'));
alter table public.payroll_items add column if not exists ewa_written_off numeric not null default 0;

create or replace function public.separate_worker(p_employee uuid, p_last_day date, p_reason text, p_note text default null)
returns json language plpgsql security definer set search_path = public as $$
declare e employees; v_today date := ph_now()::date;
begin
  select * into e from employees where id = p_employee;
  if not found or not is_owner_of(e.business_id) then raise exception 'Not allowed'; end if;
  if p_reason not in ('resigned','end_of_contract','terminated','other') then raise exception 'Choose a reason'; end if;
  if p_last_day is null then raise exception 'Enter the last working day'; end if;
  if p_last_day > v_today + 60 then raise exception 'Last working day must be within the next 60 days'; end if;
  if exists (select 1 from payroll_periods where business_id = e.business_id
             and p_last_day between start_date and end_date and status <> 'open') then
    raise exception 'That date is in a locked cutoff. Pick a date in the current cutoff.';
  end if;
  update employees set separated_on = p_last_day, separation_reason = p_reason,
         separation_note = nullif(trim(coalesce(p_note, '')), ''), separated_by = auth.uid(),
         invite_code = null where id = e.id;
  perform write_audit(e.business_id, 'worker_separated', 'employees', e.id::text, null,
    jsonb_build_object('name', e.full_name, 'last_day', p_last_day, 'reason', p_reason, 'note', p_note));
  return json_build_object('employee_id', e.id, 'last_day', p_last_day);
end $$;

create or replace function public.rehire_worker(p_employee uuid) returns void
language plpgsql security definer set search_path = public as $$
declare e employees;
begin
  select * into e from employees where id = p_employee;
  if not found or not is_owner_of(e.business_id) then raise exception 'Not allowed'; end if;
  if e.separated_on is null then raise exception '% is not separated', e.full_name; end if;
  update employees set separated_on = null, separation_reason = null, separation_note = null,
         separated_by = null, active = true where id = e.id;
  perform write_audit(e.business_id, 'worker_rehired', 'employees', e.id::text,
    jsonb_build_object('last_day', e.separated_on, 'reason', e.separation_reason), null);
end $$;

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
  if e.separated_on is not null then
    v_blocked := array_append(v_blocked, ('Sahod Agad is off: your last working day is ' || to_char(e.separated_on, 'Mon DD, YYYY'))::text);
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

create or replace function public.punch(p_type text, p_lat float8, p_lng float8,
  p_accuracy float8, p_selfie_path text) returns json
language plpgsql security definer set search_path = public as $$
declare
  e employees; b businesses; wp workplaces;
  v_now timestamp := ph_now(); v_date date := v_now::date;
  v_last text; v_dist float8; v_within boolean; v_radius int;
  v_late int := 0; v_ot int := 0; v_mins int; v_id uuid; v_ot_id uuid;
begin
  select * into e from employees where user_id = auth.uid() and active;
  if not found then raise exception 'No active employee record for this account'; end if;
  select * into b from businesses where id = e.business_id;
  if b.status <> 'active' then raise exception 'This payroll account is disabled. Contact your employer.'; end if;
  if e.separated_on is not null and v_date > e.separated_on then
    raise exception 'Your last working day was %. Clock-in is closed. Your payslips are still in the app.', to_char(e.separated_on, 'Mon DD, YYYY');
  end if;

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

  -- which workplace: the assigned one, otherwise the nearest active one
  if not e.roaming and e.workplace_id is not null then
    select * into wp from workplaces where id = e.workplace_id and business_id = e.business_id and active;
  end if;
  if wp.id is null then
    select * into wp from workplaces where business_id = e.business_id and active
     order by distance_m(lat, lng, p_lat, p_lng) limit 1;
  end if;

  if wp.id is not null then
    v_dist := distance_m(wp.lat, wp.lng, p_lat, p_lng); v_radius := wp.radius_m;
  else
    v_dist := distance_m(b.site_lat, b.site_lng, p_lat, p_lng); v_radius := b.geofence_m;
  end if;
  -- roaming workers (riders, field staff): location recorded, no area check
  v_within := e.roaming or (v_dist - least(greatest(coalesce(p_accuracy, 0), 0), 50) <= v_radius);

  if p_type = 'in' and v_last is null then
    v_mins := floor(extract(epoch from (v_now::time - e.sched_start)) / 60);
    if v_mins > b.grace_min then v_late := v_mins; end if;
  end if;
  if p_type = 'out' then
    v_mins := floor(extract(epoch from (v_now::time - e.sched_end)) / 60);
    if v_mins >= b.ot_min_threshold then v_ot := v_mins; end if;
  end if;

  insert into attendance_logs (employee_id, business_id, type, ts, work_date, lat, lng, accuracy_m,
         distance_m, within_geofence, selfie_path, late_min, ot_min, status, workplace_id, roaming)
  values (e.id, e.business_id, p_type, now(), v_date, p_lat, p_lng, p_accuracy,
         round(v_dist::numeric, 1), v_within, p_selfie_path, v_late, v_ot,
         case when v_within then 'ok' else 'flagged' end, wp.id, e.roaming)
  returning id into v_id;

  if v_ot > 0 then
    insert into ot_requests (attendance_id, employee_id, business_id, work_date, minutes)
    values (v_id, e.id, e.business_id, v_date, v_ot) returning id into v_ot_id;
  end if;

  return json_build_object('id', v_id, 'type', p_type, 'local_time', to_char(v_now, 'HH12:MI AM'),
    'distance_m', round(v_dist), 'within_geofence', v_within, 'geofence_m', v_radius,
    'workplace', coalesce(wp.name, b.name), 'roaming', e.roaming,
    'late_min', v_late, 'ot_min', v_ot, 'ot_request_id', v_ot_id);
end $$;

create or replace function public.lock_period(p_period uuid, p_items jsonb) returns json
language plpgsql security definer set search_path = public as $$
declare
  p payroll_periods; r record; v_ewa numeric; v_net numeric; v_name text; v_off numeric := 0;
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
    v_off := 0;
    if v_net < 0 then
      if exists (select 1 from employees where id = r.employee_id and separated_on is not null) then
        -- final pay smaller than the Sahod Agad taken: the employer absorbs it, no debt collection from the worker
        v_off := -v_net; v_ewa := v_ewa - v_off; v_net := 0;
        perform write_audit(p.business_id, 'ewa_written_off', 'employees', r.employee_id::text, null,
          jsonb_build_object('amount', v_off, 'period', p.id, 'reason', 'final pay below Sahod Agad recovery'));
      else
        raise exception 'Net pay for % would be negative', v_name;
      end if;
    end if;
    insert into payroll_items (period_id, employee_id, business_id, days_worked, basic, late_min, late_ded,
       ot_min, ot_pay, gross, sss, philhealth, pagibig, wht, ewa_recovered, net, breakdown, ewa_written_off)
    values (p.id, r.employee_id, p.business_id, r.days_worked, r.basic, r.late_min, r.late_ded,
       r.ot_min, r.ot_pay, r.gross, r.sss, r.philhealth, r.pagibig, r.wht, v_ewa, v_net, r.breakdown, v_off);
    v_n := v_n + 1; v_total_net := v_total_net + v_net; v_total_ewa := v_total_ewa + v_ewa;
  end loop;
  if v_n = 0 then raise exception 'No payroll items to lock'; end if;

  update payroll_periods set status = 'locked', locked_at = now() where id = p.id;
  perform write_audit(p.business_id, 'payroll_locked', 'payroll_periods', p.id::text, null,
    jsonb_build_object('employees', v_n, 'total_net', v_total_net, 'total_ewa_recovered', v_total_ewa));
  return json_build_object('employees', v_n, 'total_net', v_total_net, 'total_ewa_recovered', v_total_ewa);
end $$;

revoke execute on all functions in schema public from anon, public;
grant execute on all functions in schema public to authenticated;
revoke execute on function public._sync_ot(uuid, int) from authenticated;
revoke execute on function public._assert_open(uuid, date) from authenticated;
revoke execute on function public.write_audit(uuid, text, text, text, jsonb, jsonb, text) from authenticated;
revoke execute on function public._new_invite_code() from authenticated;
revoke execute on function public.handle_new_user() from authenticated;
grant execute on function public.check_invite(text) to anon;
grant execute on function public.check_company_code(text) to anon;

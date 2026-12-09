-- =====================================================================
-- Sahod Sakto · migration 006: compliance review of escalated flags.
-- Owner escalates a flag → it appears on the super admin's Compliance tab →
-- the platform compliance officer decides: close (false alarm), hold Sahod Agad
-- for that worker, release the hold, or mark reported to the licensed payout
-- partner (the covered institution files any STR with the AMLC).
-- Every decision needs a note and is audit-logged; the owner sees the outcome.
-- Run once AFTER 005 (Ctrl+A → Run). Safe to run again.
-- =====================================================================

alter table public.employees add column if not exists ewa_hold boolean not null default false;
alter table public.employees add column if not exists ewa_hold_reason text;

alter table public.risk_flags drop constraint if exists risk_flags_status_check;
alter table public.risk_flags add constraint risk_flags_status_check
  check (status in ('open','reviewed','escalated','closed'));
alter table public.risk_flags add column if not exists escalated_at timestamptz;
alter table public.risk_flags add column if not exists outcome text;
alter table public.risk_flags drop constraint if exists risk_flags_outcome_check;
alter table public.risk_flags add constraint risk_flags_outcome_check
  check (outcome is null or outcome in ('false_alarm','hold','released','reported'));
alter table public.risk_flags add column if not exists resolution_note text;
alter table public.risk_flags add column if not exists resolved_by uuid;
alter table public.risk_flags add column if not exists resolved_at timestamptz;
alter table public.risk_flags add column if not exists reported_at timestamptz;

-- owners change flags only through owner_flag() (so they cannot edit outcomes)
drop policy if exists flag_update on public.risk_flags;

-- owner: mark reviewed or escalate (with an optional note); keeps a timestamp
create or replace function public.owner_flag(p_flag uuid, p_action text, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare f risk_flags;
begin
  select * into f from risk_flags where id = p_flag;
  if not found or not is_owner_of(f.business_id) then raise exception 'Not allowed'; end if;
  if f.status not in ('open') then raise exception 'This flag was already handled'; end if;
  if p_action not in ('reviewed','escalated') then raise exception 'Unknown action'; end if;
  update risk_flags set status = p_action, reviewed_by = auth.uid(), reviewed_at = now(),
         escalated_at = case when p_action = 'escalated' then now() end,
         resolution_note = nullif(trim(coalesce(p_note, '')), '') where id = p_flag;
  perform write_audit(f.business_id, 'flag_' || p_action, 'risk_flags', p_flag::text, null,
    jsonb_build_object('kind', f.kind, 'note', p_note));
end $$;

-- super admin: escalated flags first, then recently decided ones, with context
create or replace function public.admin_flags() returns json
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_superadmin() then raise exception 'Not allowed'; end if;
  return coalesce((select json_agg(x order by x.sort_key, x.created_at desc) from (
    select f.id, f.kind, f.detail, f.status, f.outcome, f.resolution_note, f.created_at, f.escalated_at,
           f.resolved_at, f.reported_at, b.name as business_name, b.id as business_id,
           e.id as employee_id, e.full_name as employee_name, e.ewa_hold, e.payout_channel,
           mask_account(e.payout_account) as account_masked, e.payout_account_changed_at,
           (select count(*) from ewa_requests r where r.employee_id = e.id and r.requested_at > now() - interval '7 days') as ewa_7d_count,
           (select coalesce(sum(r.amount), 0) from ewa_requests r where r.employee_id = e.id and r.requested_at > now() - interval '7 days') as ewa_7d_total,
           case when f.status = 'escalated' then 0 else 1 end as sort_key
      from risk_flags f
      join businesses b on b.id = f.business_id
      left join employees e on e.id = f.employee_id
     where f.status = 'escalated' or f.resolved_at > now() - interval '30 days') x), '[]'::json);
end $$;

-- super admin decision: close | hold | release | report
create or replace function public.admin_resolve_flag(p_flag uuid, p_action text, p_note text) returns void
language plpgsql security definer set search_path = public as $$
declare f risk_flags;
begin
  if not is_superadmin() then raise exception 'Not allowed'; end if;
  select * into f from risk_flags where id = p_flag;
  if not found then raise exception 'Flag not found'; end if;
  if coalesce(length(trim(p_note)), 0) < 5 then raise exception 'Write a note (at least 5 characters) explaining the decision'; end if;
  if p_action not in ('close','hold','release','report') then raise exception 'Unknown action'; end if;
  if p_action in ('hold','release') and f.employee_id is null then raise exception 'This flag has no worker to hold'; end if;

  if p_action = 'hold' then
    update employees set ewa_hold = true, ewa_hold_reason = p_note where id = f.employee_id;
  elsif p_action = 'release' then
    update employees set ewa_hold = false, ewa_hold_reason = null where id = f.employee_id;
  end if;

  update risk_flags set
    outcome = case p_action when 'close' then 'false_alarm' when 'hold' then 'hold'
                            when 'release' then 'released' else 'reported' end,
    status = case when p_action in ('close','report','release') then 'closed' else 'escalated' end,
    resolution_note = p_note, resolved_by = auth.uid(), resolved_at = now(),
    reported_at = case when p_action = 'report' then now() else reported_at end
  where id = p_flag;

  perform write_audit(f.business_id, 'compliance_' || p_action, 'risk_flags', p_flag::text,
    jsonb_build_object('status', f.status, 'outcome', f.outcome),
    jsonb_build_object('action', p_action, 'note', p_note, 'employee', f.employee_id));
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
  if e.ewa_hold then
    v_blocked := array_append(v_blocked, 'Sahod Agad is on hold while a security check is done. Contact your employer.'::text);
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

create or replace function public.admin_companies() returns json
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_superadmin() then raise exception 'Not allowed'; end if;
  return coalesce((select json_agg(x order by x.created_at desc) from (
    select b.id, b.name, b.address, b.permit_no, b.tin, b.kyc_status, b.status, b.created_at, b.verified_at,
           b.company_invite, p.full_name as owner_name, u.email as owner_email,
           (select count(*) from employees e where e.business_id = b.id and e.active) as workers,
           (select count(*) from employees e where e.business_id = b.id and e.user_id is not null) as workers_joined,
           (select count(*) from risk_flags f where f.business_id = b.id and f.status in ('open','escalated')) as open_flags
      from businesses b
      left join profiles p on p.user_id = b.owner_id
      left join auth.users u on u.id = b.owner_id) x), '[]'::json);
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

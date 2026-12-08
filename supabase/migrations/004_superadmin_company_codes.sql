-- =====================================================================
-- Sahod Sakto · migration 004: SUPER ADMIN (platform) + company codes +
-- owner sign-up that creates a PAYROLL ACCOUNT (one company/entity).
--
-- Flow: super admin generates a company code → owner signs up with it →
-- a payroll account (business) is created with its first workplace and cutoff
-- → owner invites workers (worker codes, migration 003) → everyone in that
-- payroll account sees only that account.
-- Money stays locked (Sahod Agad, payouts) until the super admin marks the
-- payroll account Verified (employer KYC: permit, TIN).
--
-- Existing database: run once AFTER 003 (Ctrl+A → Run). Safe to run again.
-- Then create the admin login (see bottom of this file).
-- =====================================================================

-- ---------- roles ----------
alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles add constraint profiles_role_check check (role in ('owner','worker','superadmin'));
alter table public.profiles alter column business_id drop not null;

-- ---------- payroll account status ----------
alter table public.businesses add column if not exists status text not null default 'active';
alter table public.businesses drop constraint if exists businesses_status_check;
alter table public.businesses add constraint businesses_status_check check (status in ('active','disabled'));
alter table public.businesses add column if not exists verified_at timestamptz;
alter table public.businesses add column if not exists verified_by uuid;
alter table public.businesses add column if not exists company_invite text;
update public.businesses set kyc_status = 'verified' where kyc_status = 'simulated_verified';
alter table public.businesses alter column kyc_status set default 'pending';

-- ---------- company codes (made by the super admin) ----------
create table if not exists public.company_invites (
  code          text primary key,
  company_name  text,
  note          text,
  created_by    uuid,
  created_at    timestamptz not null default now(),
  expires_at    timestamptz not null,
  revoked       boolean not null default false,
  used_at       timestamptz,
  used_by       uuid,
  business_id   uuid references public.businesses(id) on delete set null
);
alter table public.company_invites enable row level security;
-- no table policies: only the security-definer functions below read or write it

-- ---------- helpers ----------
create or replace function public.is_superadmin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where user_id = auth.uid() and role = 'superadmin')
$$;

-- super admin can read every payroll account (for the admin screen)
drop policy if exists biz_admin_read on public.businesses;
create policy biz_admin_read on public.businesses for select to authenticated using (public.is_superadmin());

-- ---------- super admin functions ----------
create or replace function public.admin_create_company_code(p_company_name text default null, p_days int default 14,
  p_note text default null) returns json
language plpgsql security definer set search_path = public as $$
declare v_code text;
begin
  if not is_superadmin() then raise exception 'Not allowed'; end if;
  if coalesce(p_days, 14) not between 1 and 90 then raise exception 'Validity must be 1 to 90 days'; end if;
  loop
    v_code := 'CO-' || _new_invite_code();
    exit when not exists (select 1 from company_invites where code = v_code);
  end loop;
  insert into company_invites (code, company_name, note, created_by, expires_at)
  values (v_code, nullif(trim(coalesce(p_company_name, '')), ''), nullif(trim(coalesce(p_note, '')), ''), auth.uid(),
          now() + make_interval(days => coalesce(p_days, 14)));
  return json_build_object('code', v_code, 'company_name', p_company_name, 'expires_at', now() + make_interval(days => coalesce(p_days, 14)));
end $$;

create or replace function public.admin_revoke_company_code(p_code text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_superadmin() then raise exception 'Not allowed'; end if;
  update company_invites set revoked = true where code = upper(trim(p_code)) and used_at is null;
  if not found then raise exception 'Code not found or already used'; end if;
end $$;

create or replace function public.admin_codes() returns json
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_superadmin() then raise exception 'Not allowed'; end if;
  return coalesce((select json_agg(x order by x.created_at desc) from (
    select c.code, c.company_name, c.note, c.created_at, c.expires_at, c.revoked, c.used_at, b.name as business_name,
           case when c.used_at is not null then 'used' when c.revoked then 'revoked'
                when c.expires_at <= now() then 'expired' else 'unused' end as state
      from company_invites c left join businesses b on b.id = c.business_id) x), '[]'::json);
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
           (select count(*) from risk_flags f where f.business_id = b.id and f.status = 'open') as open_flags
      from businesses b
      left join profiles p on p.user_id = b.owner_id
      left join auth.users u on u.id = b.owner_id) x), '[]'::json);
end $$;

create or replace function public.admin_set_company(p_business uuid, p_verified boolean default null,
  p_active boolean default null) returns void
language plpgsql security definer set search_path = public as $$
declare b businesses;
begin
  if not is_superadmin() then raise exception 'Not allowed'; end if;
  select * into b from businesses where id = p_business;
  if not found then raise exception 'Payroll account not found'; end if;
  update businesses set
    kyc_status  = case when p_verified is null then kyc_status when p_verified then 'verified' else 'pending' end,
    verified_at = case when p_verified then now() when p_verified = false then null else verified_at end,
    verified_by = case when p_verified then auth.uid() when p_verified = false then null else verified_by end,
    status      = case when p_active is null then status when p_active then 'active' else 'disabled' end
  where id = p_business;
  insert into audit_log (business_id, actor, action, entity, entity_id, before, after)
  values (p_business, auth.uid(), 'admin_changed_account', 'businesses', p_business::text,
          jsonb_build_object('kyc_status', b.kyc_status, 'status', b.status),
          jsonb_build_object('verified', p_verified, 'active', p_active));
end $$;

-- anyone (before sign-in) may check a company code; reveals only the pre-filled company name
create or replace function public.check_company_code(p_code text) returns json
language plpgsql stable security definer set search_path = public as $$
declare c company_invites;
begin
  select * into c from company_invites
   where code = upper(trim(p_code)) and used_at is null and not revoked and expires_at > now();
  if not found then return json_build_object('valid', false); end if;
  return json_build_object('valid', true, 'company_name', c.company_name, 'expires_at', c.expires_at);
end $$;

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

-- ---------- sign-up: company code → new payroll account; invite code → join one ----------
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  m jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  v_code text := upper(trim(coalesce(m ->> 'invite_code', '')));
  v_ccode text := upper(trim(coalesce(m ->> 'company_code', '')));
  e employees; ci company_invites; v_biz uuid; v_lat float8; v_lng float8; v_rad int; v_today date := ph_now()::date;
  v_start date; v_end date;
begin
  -- ---- owner creating a payroll account with a company code from the platform ----
  if v_ccode <> '' then
    select * into ci from company_invites
     where code = v_ccode and used_at is null and not revoked and expires_at > now() for update;
    if not found then raise exception 'Company code is invalid, expired or already used'; end if;
    v_lat := (m ->> 'site_lat')::float8; v_lng := (m ->> 'site_lng')::float8;
    v_rad := coalesce(nullif(m ->> 'radius_m', '')::int, 150);
    if coalesce(length(trim(m ->> 'company_name')), 0) < 2 then raise exception 'Company name is required'; end if;
    if coalesce(length(trim(m ->> 'owner_name')), 0) < 3 then raise exception 'Owner name is required'; end if;
    if v_lat is null or v_lng is null or v_lat not between 4.0 and 21.5 or v_lng not between 116.0 and 127.5 then
      raise exception 'Workplace location must be in the Philippines';
    end if;
    if v_rad not between 30 and 2000 then raise exception 'Radius must be 30 to 2,000 metres'; end if;

    insert into businesses (name, owner_id, address, permit_no, tin, kyc_status, status, site_lat, site_lng, geofence_m,
                            support_contact, company_invite)
    values (trim(m ->> 'company_name'), new.id, nullif(trim(m ->> 'address'), ''), nullif(trim(m ->> 'permit_no'), ''),
            nullif(trim(m ->> 'tin'), ''), 'pending', 'active', v_lat, v_lng, v_rad, new.email, ci.code)
    returning id into v_biz;
    insert into profiles (user_id, role, business_id, full_name) values (new.id, 'owner', v_biz, trim(m ->> 'owner_name'));
    insert into workplaces (business_id, name, lat, lng, radius_m)
    values (v_biz, coalesce(nullif(trim(m ->> 'workplace_name'), ''), 'Main workplace'), v_lat, v_lng, v_rad);
    v_start := case when extract(day from v_today) <= 15 then date_trunc('month', v_today)::date else date_trunc('month', v_today)::date + 15 end;
    v_end   := case when extract(day from v_start) = 1 then v_start + 14 else (date_trunc('month', v_start) + interval '1 month - 1 day')::date end;
    insert into payroll_periods (business_id, start_date, end_date, pay_date) values (v_biz, v_start, v_end, v_end);
    update company_invites set used_at = now(), used_by = new.id, business_id = v_biz where code = ci.code;
    insert into audit_log (business_id, actor, action, entity, entity_id, after)
    values (v_biz, new.id, 'payroll_account_created', 'businesses', v_biz::text,
            jsonb_build_object('company', m ->> 'company_name', 'code', ci.code));
    return new;
  end if;

  -- ---- worker joining with an invite code from their employer ----
  if v_code = '' then return new; end if;
  select * into e from employees
   where invite_code = v_code and user_id is null and active
     and (invite_expires_at is null or invite_expires_at > now())
   for update;
  if not found then raise exception 'Invite code is invalid, expired or already used'; end if;
  update employees set user_id = new.id, invite_code = null, invite_used_at = now() where id = e.id;
  insert into profiles (user_id, role, business_id, full_name) values (new.id, 'worker', e.business_id, e.full_name)
  on conflict (user_id) do nothing;
  insert into audit_log (business_id, actor, action, entity, entity_id, after)
  values (e.business_id, new.id, 'invite_accepted', 'employees', e.id::text, jsonb_build_object('name', e.full_name));
  return new;
end $$;

drop trigger if exists on_auth_user_created_link_invite on auth.users;
create trigger on_auth_user_created_link_invite after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------- permissions ----------
revoke execute on all functions in schema public from anon, public;
grant execute on all functions in schema public to authenticated;
revoke execute on function public._sync_ot(uuid, int) from authenticated;
revoke execute on function public._assert_open(uuid, date) from authenticated;
revoke execute on function public.write_audit(uuid, text, text, text, jsonb, jsonb, text) from authenticated;
revoke execute on function public._new_invite_code() from authenticated;
revoke execute on function public.handle_new_user() from authenticated;
grant execute on function public.check_invite(text) to anon;
grant execute on function public.check_company_code(text) to anon;

-- =====================================================================
-- CREATE THE SUPER ADMIN LOGIN (once):
--   1. Authentication → Users → Add user: admin@example.com, Auto Confirm.
--   2. Run this line (change the email if you used another):
--
--   insert into public.profiles (user_id, role, business_id, full_name)
--   select id, 'superadmin', null, 'Platform admin' from auth.users where email = 'admin@example.com'
--   on conflict (user_id) do update set role = 'superadmin', business_id = null;
-- =====================================================================

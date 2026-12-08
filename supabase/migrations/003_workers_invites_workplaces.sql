-- =====================================================================
-- Sahod Sakto · migration 003: owner adds workers + invite codes,
-- several workplaces per business, per-worker workplace, roaming workers.
--
-- Existing database: run once AFTER 002 (Ctrl+A → Run). Safe to run again.
-- Fresh installs get the same from schema.sql + functions.sql + rls.sql.
-- =====================================================================

-- ---------- tables / columns ----------
create table if not exists public.workplaces (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  name        text not null,
  lat         double precision not null,
  lng         double precision not null,
  radius_m    int not null default 150 check (radius_m between 30 and 2000),
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);
create index if not exists workplaces_business_idx on public.workplaces (business_id);

alter table public.employees add column if not exists workplace_id uuid references public.workplaces(id) on delete set null;
alter table public.employees add column if not exists roaming boolean not null default false;
alter table public.employees add column if not exists invite_code text unique;
alter table public.employees add column if not exists invite_expires_at timestamptz;
alter table public.employees add column if not exists invite_used_at timestamptz;
alter table public.attendance_logs add column if not exists workplace_id uuid references public.workplaces(id) on delete set null;
alter table public.attendance_logs add column if not exists roaming boolean not null default false;

-- every existing business gets its current pin as its first workplace
insert into public.workplaces (business_id, name, lat, lng, radius_m)
select b.id, 'Main workplace', b.site_lat, b.site_lng, b.geofence_m
  from public.businesses b
 where not exists (select 1 from public.workplaces w where w.business_id = b.id);

-- ---------- RLS: everyone in the business can read its workplaces; changes via save_workplace() ----------
alter table public.workplaces enable row level security;
drop policy if exists wp_read on public.workplaces;
create policy wp_read on public.workplaces for select to authenticated
  using (business_id = public.my_business_id());
grant select on public.workplaces to authenticated;

-- ---------- helpers ----------
create or replace function public._new_invite_code() returns text
language plpgsql volatile as $$
declare
  alphabet text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';   -- no 0/O, 1/I/L
  bytes bytea := decode(replace(gen_random_uuid()::text, '-', ''), 'hex');  -- 122 random bits, no extension needed
  code text := ''; i int;
begin
  for i in 0..7 loop
    code := code || substr(alphabet, (get_byte(bytes, i) % length(alphabet)) + 1, 1);
  end loop;
  return code;
end $$;

-- ---------- workplaces ----------
create or replace function public.save_workplace(p_id uuid, p_name text, p_lat float8, p_lng float8,
  p_radius int, p_active boolean default true) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_biz uuid := my_business_id(); w workplaces; v_id uuid;
begin
  if v_biz is null or not is_owner_of(v_biz) then raise exception 'Not allowed'; end if;
  if coalesce(length(trim(p_name)), 0) < 2 then raise exception 'Give the workplace a name'; end if;
  if p_lat not between 4.0 and 21.5 or p_lng not between 116.0 and 127.5 then
    raise exception 'That location is outside the Philippines. Check the coordinates.';
  end if;
  if p_radius not between 30 and 2000 then raise exception 'Radius must be 30 to 2,000 metres'; end if;

  if p_id is null then
    insert into workplaces (business_id, name, lat, lng, radius_m, active)
    values (v_biz, trim(p_name), p_lat, p_lng, p_radius, coalesce(p_active, true)) returning id into v_id;
    perform write_audit(v_biz, 'workplace_added', 'workplaces', v_id::text, null,
      jsonb_build_object('name', p_name, 'lat', p_lat, 'lng', p_lng, 'radius_m', p_radius));
  else
    select * into w from workplaces where id = p_id and business_id = v_biz;
    if not found then raise exception 'Not allowed'; end if;
    if not coalesce(p_active, true) and (select count(*) from workplaces where business_id = v_biz and active) <= 1 and w.active then
      raise exception 'Keep at least one active workplace';
    end if;
    update workplaces set name = trim(p_name), lat = p_lat, lng = p_lng, radius_m = p_radius,
           active = coalesce(p_active, true) where id = p_id;
    v_id := p_id;
    perform write_audit(v_biz, 'workplace_changed', 'workplaces', v_id::text,
      jsonb_build_object('name', w.name, 'lat', w.lat, 'lng', w.lng, 'radius_m', w.radius_m, 'active', w.active),
      jsonb_build_object('name', p_name, 'lat', p_lat, 'lng', p_lng, 'radius_m', p_radius, 'active', coalesce(p_active, true)));
  end if;
  -- keep the business's main pin in step with its first active workplace (fallback for old code)
  update businesses b set site_lat = x.lat, site_lng = x.lng, geofence_m = x.radius_m
    from (select lat, lng, radius_m from workplaces where business_id = v_biz and active order by created_at limit 1) x
   where b.id = v_biz;
  return v_id;
end $$;

-- ---------- workers + invites ----------
create or replace function public.add_worker(p_full_name text, p_position text, p_pay_basis text, p_rate numeric,
  p_sched_start time, p_sched_end time, p_is_mwe boolean, p_workplace_id uuid, p_roaming boolean) returns json
language plpgsql security definer set search_path = public as $$
declare v_biz uuid := my_business_id(); v_id uuid; v_code text;
begin
  if v_biz is null or not is_owner_of(v_biz) then raise exception 'Not allowed'; end if;
  if coalesce(length(trim(p_full_name)), 0) < 3 then raise exception 'Enter the worker''s full name'; end if;
  if p_pay_basis not in ('daily','monthly') then raise exception 'Choose daily or monthly rate'; end if;
  if coalesce(p_rate, 0) <= 0 then raise exception 'Enter the rate'; end if;
  if p_sched_start is null or p_sched_end is null or p_sched_end <= p_sched_start then
    raise exception 'Schedule end must be after schedule start';
  end if;
  if p_workplace_id is not null and not exists (select 1 from workplaces where id = p_workplace_id and business_id = v_biz) then
    raise exception 'Unknown workplace';
  end if;
  loop
    v_code := _new_invite_code();
    exit when not exists (select 1 from employees where invite_code = v_code);
  end loop;
  insert into employees (business_id, full_name, position, pay_basis, rate, sched_start, sched_end, is_mwe,
                         workplace_id, roaming, invite_code, invite_expires_at)
  values (v_biz, trim(p_full_name), nullif(trim(coalesce(p_position, '')), ''), p_pay_basis, p_rate, p_sched_start,
          p_sched_end, coalesce(p_is_mwe, false), case when coalesce(p_roaming, false) then null else p_workplace_id end,
          coalesce(p_roaming, false), v_code, now() + interval '7 days')
  returning id into v_id;
  perform write_audit(v_biz, 'worker_added', 'employees', v_id::text, null,
    jsonb_build_object('name', p_full_name, 'rate', p_rate, 'pay_basis', p_pay_basis, 'roaming', coalesce(p_roaming, false)));
  return json_build_object('employee_id', v_id, 'invite_code', v_code, 'expires_at', now() + interval '7 days');
end $$;

create or replace function public.new_invite(p_employee uuid) returns json
language plpgsql security definer set search_path = public as $$
declare e employees; v_code text;
begin
  select * into e from employees where id = p_employee;
  if not found or not is_owner_of(e.business_id) then raise exception 'Not allowed'; end if;
  if e.user_id is not null then raise exception '% already has an account', e.full_name; end if;
  loop
    v_code := _new_invite_code();
    exit when not exists (select 1 from employees where invite_code = v_code);
  end loop;
  update employees set invite_code = v_code, invite_expires_at = now() + interval '7 days' where id = e.id;
  perform write_audit(e.business_id, 'invite_issued', 'employees', e.id::text, null, jsonb_build_object('name', e.full_name));
  return json_build_object('employee_id', e.id, 'invite_code', v_code, 'expires_at', now() + interval '7 days');
end $$;

-- Callable before sign-in (anon): only says whether a code is good, the business, and the first name.
create or replace function public.check_invite(p_code text) returns json
language plpgsql stable security definer set search_path = public as $$
declare e employees; b businesses;
begin
  select * into e from employees
   where invite_code = upper(trim(p_code)) and user_id is null and active
     and (invite_expires_at is null or invite_expires_at > now());
  if not found then return json_build_object('valid', false); end if;
  select * into b from businesses where id = e.business_id;
  return json_build_object('valid', true, 'business', b.name, 'first_name', split_part(e.full_name, ' ', 1));
end $$;

-- New auth user with an invite code in their sign-up data → link to the employee + worker profile.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_code text := upper(trim(coalesce(new.raw_user_meta_data ->> 'invite_code', ''))); e employees;
begin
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

-- ---------- clock-in/out: assigned workplace, nearest workplace, or roaming ----------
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

-- ---------- permissions ----------
revoke execute on all functions in schema public from anon, public;
grant execute on all functions in schema public to authenticated;
revoke execute on function public._sync_ot(uuid, int) from authenticated;
revoke execute on function public._assert_open(uuid, date) from authenticated;
revoke execute on function public.write_audit(uuid, text, text, text, jsonb, jsonb, text) from authenticated;
revoke execute on function public._new_invite_code() from authenticated;
revoke execute on function public.handle_new_user() from authenticated;
grant execute on function public.check_invite(text) to anon;

-- =====================================================================
-- Sahod Sakto · migration 002: edit clock-in AND clock-out, add a missed
-- punch, set the workplace location from the app, GPS-accuracy tolerance.
--
-- For a database that already ran schema/functions/rls/seed: run THIS file
-- once in the SQL editor (Ctrl+A → Run). Safe to run again.
-- Fresh installs get the same thing from schema.sql + functions.sql.
-- =====================================================================

alter table public.attendance_logs add column if not exists location_verified boolean not null default false;
alter table public.attendance_logs add column if not exists original_ts timestamptz;   -- first recorded time, kept after edits
alter table public.attendance_logs add column if not exists manual boolean not null default false; -- added by owner, no selfie/GPS

-- ---------------------------------------------------------------------
-- Clock-in/out: allow up to 50 m of reported GPS error before flagging
-- ---------------------------------------------------------------------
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

revoke execute on all functions in schema public from anon, public;
grant execute on all functions in schema public to authenticated;

-- helpers are only callable from inside the functions above, never directly by a user
revoke execute on function public._sync_ot(uuid, int) from authenticated;
revoke execute on function public._assert_open(uuid, date) from authenticated;
revoke execute on function public.write_audit(uuid, text, text, text, jsonb, jsonb, text) from authenticated;

-- Sahod Sakto · migration 004, PART 4 of 5. Run parts 1 → 5 in order, each in its own query (Ctrl+A → Run).
-- Each part should say "Success. No rows returned." before you run the next one.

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

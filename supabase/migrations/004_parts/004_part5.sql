-- Sahod Sakto · migration 004, PART 5 of 5. Run parts 1 → 5 in order, each in its own query (Ctrl+A → Run).
-- Each part should say "Success. No rows returned." before you run the next one.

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

-- =====================================================================
-- Sahod Sakto · rls.sql  (run 3 of 4)
-- The anon key is public by design; these policies are the security.
-- Rule: a worker sees only their own rows; an owner sees only their business.
-- Writes that move money or change attendance go through functions.sql.
-- =====================================================================

-- Stop early with a clear message if functions.sql has not been run yet
do $$ begin
  if to_regprocedure('public.my_business_id()') is null then
    raise exception 'Run supabase/functions.sql first (order: schema.sql, functions.sql, rls.sql, seed.sql)';
  end if;
end $$;

-- Re-runnable: remove policies from an earlier or partial run
drop policy if exists biz_read on public.businesses;
drop policy if exists biz_owner_update on public.businesses;
drop policy if exists prof_read on public.profiles;
drop policy if exists emp_read on public.employees;
drop policy if exists emp_owner_update on public.employees;
drop policy if exists emp_owner_insert on public.employees;
drop policy if exists att_read on public.attendance_logs;
drop policy if exists ot_read on public.ot_requests;
drop policy if exists per_read on public.payroll_periods;
drop policy if exists item_read on public.payroll_items;
drop policy if exists ewa_read on public.ewa_requests;
drop policy if exists pay_read on public.payouts;
drop policy if exists ct_read on public.contribution_tables;
drop policy if exists con_read on public.consents;
drop policy if exists con_insert on public.consents;
drop policy if exists con_withdraw on public.consents;
drop policy if exists audit_read on public.audit_log;
drop policy if exists flag_read on public.risk_flags;
drop policy if exists flag_update on public.risk_flags;

alter table public.businesses          enable row level security;
alter table public.profiles            enable row level security;
alter table public.employees           enable row level security;
alter table public.attendance_logs     enable row level security;
alter table public.ot_requests         enable row level security;
alter table public.payroll_periods     enable row level security;
alter table public.payroll_items       enable row level security;
alter table public.ewa_requests        enable row level security;
alter table public.payouts             enable row level security;
alter table public.contribution_tables enable row level security;
alter table public.consents            enable row level security;
alter table public.audit_log           enable row level security;
alter table public.risk_flags          enable row level security;

-- businesses
create policy biz_read on public.businesses for select to authenticated
  using (id = public.my_business_id());
create policy biz_owner_update on public.businesses for update to authenticated
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());

-- profiles
create policy prof_read on public.profiles for select to authenticated
  using (user_id = auth.uid() or (public.my_role() = 'owner' and business_id = public.my_business_id()));

-- employees: owner edits rate/schedule; workers change payout details only via update_payout_account()
create policy emp_read on public.employees for select to authenticated
  using (user_id = auth.uid() or public.is_owner_of(business_id));
create policy emp_owner_update on public.employees for update to authenticated
  using (public.is_owner_of(business_id)) with check (public.is_owner_of(business_id));
create policy emp_owner_insert on public.employees for insert to authenticated
  with check (public.is_owner_of(business_id));

-- attendance + OT: read only; writes via punch(), correct_attendance(), decide_ot()
create policy att_read on public.attendance_logs for select to authenticated
  using (employee_id = public.my_employee_id() or public.is_owner_of(business_id));
create policy ot_read on public.ot_requests for select to authenticated
  using (employee_id = public.my_employee_id() or public.is_owner_of(business_id));

-- payroll periods: everyone in the business reads; changes via functions
create policy per_read on public.payroll_periods for select to authenticated
  using (business_id = public.my_business_id());

-- payroll items: worker sees own items only after the owner locks the cutoff
create policy item_read on public.payroll_items for select to authenticated
  using (public.is_owner_of(business_id)
     or (employee_id = public.my_employee_id()
         and exists (select 1 from public.payroll_periods p where p.id = period_id and p.status in ('locked','paid'))));

-- EWA + payouts: read only; writes via request_ewa(), settle_period()
create policy ewa_read on public.ewa_requests for select to authenticated
  using (employee_id = public.my_employee_id() or public.is_owner_of(business_id));
create policy pay_read on public.payouts for select to authenticated
  using (employee_id = public.my_employee_id() or public.is_owner_of(business_id));

-- statutory tables: readable config
create policy ct_read on public.contribution_tables for select to authenticated using (true);

-- consents: a person manages their own
create policy con_read on public.consents for select to authenticated
  using (user_id = auth.uid());
create policy con_insert on public.consents for insert to authenticated
  with check (user_id = auth.uid());
create policy con_withdraw on public.consents for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- audit log: owner reads; nobody updates or deletes (insert happens inside functions only)
create policy audit_read on public.audit_log for select to authenticated
  using (public.is_owner_of(business_id));

-- risk flags: owner (compliance officer) reads and marks reviewed
create policy flag_read on public.risk_flags for select to authenticated
  using (public.is_owner_of(business_id));
create policy flag_update on public.risk_flags for update to authenticated
  using (public.is_owner_of(business_id)) with check (public.is_owner_of(business_id));

-- anon gets nothing
revoke all on all tables in schema public from anon;

-- =====================================================================
-- Storage: private bucket for selfies. Path = <business_id>/<employee_id>/<file>.jpg
-- =====================================================================
insert into storage.buckets (id, name, public)
values ('selfies', 'selfies', false)
on conflict (id) do update set public = false;

drop policy if exists selfie_upload_own on storage.objects;
drop policy if exists selfie_read on storage.objects;

create policy selfie_upload_own on storage.objects for insert to authenticated
  with check (bucket_id = 'selfies'
    and (storage.foldername(name))[1] = public.my_business_id()::text
    and (storage.foldername(name))[2] = public.my_employee_id()::text);

create policy selfie_read on storage.objects for select to authenticated
  using (bucket_id = 'selfies'
    and ((storage.foldername(name))[2] = public.my_employee_id()::text
      or ((storage.foldername(name))[1] = public.my_business_id()::text and public.my_role() = 'owner')));

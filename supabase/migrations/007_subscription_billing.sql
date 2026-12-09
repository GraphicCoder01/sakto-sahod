-- =====================================================================
-- Sahod Sakto · migration 007: SUBSCRIPTION BILLING (Starter plan).
--   Price: ₱50 per ACTIVE worker per month, minimum ₱250 (per business, adjustable).
--   Active worker = clocked in at least once that month, or a monthly-rate worker
--   still employed that month. Separated / seasonal workers who don't work cost nothing.
--   New payroll accounts get a 30-day free trial; after the paid-until (or trial) date
--   there are 7 grace days; then the account is LAPSED:
--     · blocked: new clock-ins, adding workers, Sahod Agad withdrawals
--     · still allowed: viewing records, running and paying payroll for days already worked
--       (workers must not lose pay because the employer missed a subscription payment)
--   Super admin issues monthly invoices and records payments (GCash / Maya / bank / cash).
--   Real auto-billing through a payment provider is a later step.
-- Run once AFTER 006 (Ctrl+A → Run). Safe to run again.
-- =====================================================================

alter table public.businesses add column if not exists plan text not null default 'starter';
alter table public.businesses add column if not exists sub_status text not null default 'trial';
alter table public.businesses drop constraint if exists businesses_sub_status_check;
alter table public.businesses add constraint businesses_sub_status_check
  check (sub_status in ('trial','active','cancelled'));
alter table public.businesses add column if not exists trial_ends date;
alter table public.businesses add column if not exists paid_until date;
alter table public.businesses add column if not exists price_per_worker numeric not null default 50;
alter table public.businesses add column if not exists min_monthly numeric not null default 250;
alter table public.businesses add column if not exists grace_days int not null default 7;
alter table public.businesses alter column trial_ends set default ((now() at time zone 'Asia/Manila')::date + 30);
update public.businesses set trial_ends = (now() at time zone 'Asia/Manila')::date + 30
 where trial_ends is null and paid_until is null;

create table if not exists public.subscription_invoices (
  id               uuid primary key default gen_random_uuid(),
  business_id      uuid not null references public.businesses(id) on delete cascade,
  period_month     date not null,                 -- first day of the billed month
  billable_workers int not null,
  price_per_worker numeric not null,
  min_monthly      numeric not null,
  amount           numeric not null,
  status           text not null default 'due' check (status in ('due','paid','void')),
  due_date         date not null,
  paid_at          timestamptz,
  payment_method   text,
  payment_ref      text,
  recorded_by      uuid,
  created_at       timestamptz not null default now(),
  unique (business_id, period_month)
);
alter table public.subscription_invoices enable row level security;
drop policy if exists inv_owner_read on public.subscription_invoices;
create policy inv_owner_read on public.subscription_invoices for select to authenticated
  using (public.is_owner_of(business_id));
grant select on public.subscription_invoices to authenticated;

-- ---------- status ----------
-- trial | active | grace | lapsed | cancelled
create or replace function public.subscription_status(p_business uuid) returns text
language plpgsql stable security definer set search_path = public as $$
declare b businesses; d date := ph_now()::date; v_end date;
begin
  select * into b from businesses where id = p_business;
  if not found then return null; end if;
  if b.sub_status = 'cancelled' then return 'cancelled'; end if;
  if b.paid_until is not null and b.paid_until >= d then return 'active'; end if;
  if b.trial_ends is not null and b.trial_ends >= d and b.paid_until is null then return 'trial'; end if;
  v_end := greatest(coalesce(b.paid_until, date '1900-01-01'), coalesce(b.trial_ends, date '1900-01-01'));
  if v_end + b.grace_days >= d then return 'grace'; end if;
  return 'lapsed';
end $$;

-- active workers in a month
create or replace function public.billable_workers(p_business uuid, p_month date) returns int
language sql stable security definer set search_path = public as $$
  with m as (select date_trunc('month', p_month)::date as s,
                    (date_trunc('month', p_month) + interval '1 month - 1 day')::date as e)
  select count(*)::int from employees x, m
   where x.business_id = p_business
     and ( exists (select 1 from attendance_logs a where a.employee_id = x.id and a.type = 'in'
                    and a.work_date between m.s and m.e)
        or (x.pay_basis = 'monthly' and x.active and x.created_at::date <= m.e
            and (x.separated_on is null or x.separated_on >= m.s)) )
$$;

-- ---------- enforcement: one trigger, no app function rewrites ----------
create or replace function public._enforce_subscription() returns trigger
language plpgsql security definer set search_path = public as $$
declare st text := subscription_status(new.business_id);
begin
  if st in ('lapsed','cancelled') then
    raise exception 'This payroll account''s subscription %. New clock-ins, new workers and Sahod Agad are paused until it is paid. Payroll for days already worked can still be run.',
      case when st = 'cancelled' then 'has been cancelled' else 'has lapsed' end;
  end if;
  return new;
end $$;

drop trigger if exists sub_guard_attendance on public.attendance_logs;
create trigger sub_guard_attendance before insert on public.attendance_logs
  for each row execute function public._enforce_subscription();
drop trigger if exists sub_guard_employees on public.employees;
create trigger sub_guard_employees before insert on public.employees
  for each row execute function public._enforce_subscription();
drop trigger if exists sub_guard_ewa on public.ewa_requests;
create trigger sub_guard_ewa before insert on public.ewa_requests
  for each row execute function public._enforce_subscription();

-- anyone in a business can see their own business's status (for banners)
create or replace function public.my_subscription_status() returns text
language sql stable security definer set search_path = public as $$
  select subscription_status(my_business_id())
$$;

-- ---------- owner view ----------
create or replace function public.my_billing() returns json
language plpgsql stable security definer set search_path = public as $$
declare v_biz uuid := my_business_id(); b businesses; d date := ph_now()::date; n int;
begin
  if v_biz is null or not is_owner_of(v_biz) then raise exception 'Not allowed'; end if;
  select * into b from businesses where id = v_biz;
  n := billable_workers(v_biz, d);
  return json_build_object(
    'status', subscription_status(v_biz), 'plan', b.plan, 'trial_ends', b.trial_ends, 'paid_until', b.paid_until,
    'grace_days', b.grace_days, 'price_per_worker', b.price_per_worker, 'min_monthly', b.min_monthly,
    'billable_this_month', n, 'estimate_this_month', greatest(b.min_monthly, n * b.price_per_worker),
    'invoices', coalesce((select json_agg(i order by i.period_month desc) from
       (select period_month, billable_workers, amount, status, due_date, paid_at, payment_method, payment_ref
          from subscription_invoices where business_id = v_biz order by period_month desc limit 12) i), '[]'::json));
end $$;

-- ---------- super admin ----------
create or replace function public.admin_billing() returns json
language plpgsql stable security definer set search_path = public as $$
declare d date := ph_now()::date;
begin
  if not is_superadmin() then raise exception 'Not allowed'; end if;
  return coalesce((select json_agg(x order by x.name) from (
    select b.id, b.name, b.plan, b.sub_status, subscription_status(b.id) as status, b.trial_ends, b.paid_until,
           b.price_per_worker, b.min_monthly, b.grace_days,
           billable_workers(b.id, d) as billable_this_month,
           greatest(b.min_monthly, billable_workers(b.id, d) * b.price_per_worker) as estimate_this_month,
           (select coalesce(sum(amount), 0) from subscription_invoices i where i.business_id = b.id and i.status = 'due') as amount_due,
           (select coalesce(sum(amount), 0) from subscription_invoices i where i.business_id = b.id and i.status = 'paid') as amount_paid,
           (select json_agg(i order by i.period_month desc) from
              (select id, period_month, billable_workers, amount, status, due_date, paid_at, payment_method, payment_ref
                 from subscription_invoices where business_id = b.id order by period_month desc limit 6) i) as invoices
      from businesses b) x), '[]'::json);
end $$;

create or replace function public.admin_issue_invoice(p_business uuid, p_month date default null) returns json
language plpgsql security definer set search_path = public as $$
declare b businesses; v_m date := date_trunc('month', coalesce(p_month, ph_now()::date))::date; n int; v_amt numeric; v_id uuid;
begin
  if not is_superadmin() then raise exception 'Not allowed'; end if;
  select * into b from businesses where id = p_business;
  if not found then raise exception 'Payroll account not found'; end if;
  if exists (select 1 from subscription_invoices where business_id = p_business and period_month = v_m and status <> 'void') then
    raise exception 'An invoice for % already exists', to_char(v_m, 'Mon YYYY');
  end if;
  n := billable_workers(p_business, v_m);
  v_amt := greatest(b.min_monthly, n * b.price_per_worker);
  delete from subscription_invoices where business_id = p_business and period_month = v_m and status = 'void';
  insert into subscription_invoices (business_id, period_month, billable_workers, price_per_worker, min_monthly, amount, due_date)
  values (p_business, v_m, n, b.price_per_worker, b.min_monthly, v_amt, ph_now()::date + 7) returning id into v_id;
  perform write_audit(p_business, 'invoice_issued', 'subscription_invoices', v_id::text, null,
    jsonb_build_object('month', v_m, 'workers', n, 'amount', v_amt));
  return json_build_object('id', v_id, 'month', v_m, 'workers', n, 'amount', v_amt);
end $$;

create or replace function public.admin_record_payment(p_invoice uuid, p_method text, p_ref text) returns void
language plpgsql security definer set search_path = public as $$
declare i subscription_invoices; v_end date;
begin
  if not is_superadmin() then raise exception 'Not allowed'; end if;
  select * into i from subscription_invoices where id = p_invoice;
  if not found then raise exception 'Invoice not found'; end if;
  if i.status <> 'due' then raise exception 'This invoice is already %', i.status; end if;
  if p_method not in ('gcash','maya','bank','cash') then raise exception 'Choose GCash, Maya, bank or cash'; end if;
  if coalesce(length(trim(p_ref)), 0) < 3 then raise exception 'Enter the payment reference'; end if;
  v_end := (i.period_month + interval '1 month - 1 day')::date;
  update subscription_invoices set status = 'paid', paid_at = now(), payment_method = p_method,
         payment_ref = trim(p_ref), recorded_by = auth.uid() where id = p_invoice;
  update businesses set sub_status = 'active', paid_until = greatest(coalesce(paid_until, v_end), v_end)
   where id = i.business_id;
  perform write_audit(i.business_id, 'subscription_paid', 'subscription_invoices', p_invoice::text, null,
    jsonb_build_object('amount', i.amount, 'method', p_method, 'ref', p_ref, 'paid_until', v_end));
end $$;

create or replace function public.admin_void_invoice(p_invoice uuid) returns void
language plpgsql security definer set search_path = public as $$
declare i subscription_invoices;
begin
  if not is_superadmin() then raise exception 'Not allowed'; end if;
  select * into i from subscription_invoices where id = p_invoice;
  if not found or i.status <> 'due' then raise exception 'Only an unpaid invoice can be voided'; end if;
  update subscription_invoices set status = 'void' where id = p_invoice;
  perform write_audit(i.business_id, 'invoice_voided', 'subscription_invoices', p_invoice::text, null, null);
end $$;

-- extend_trial (p_days) | cancel | reactivate | set_price (p_price, p_min)
create or replace function public.admin_set_subscription(p_business uuid, p_action text, p_days int default 14,
  p_price numeric default null, p_min numeric default null) returns void
language plpgsql security definer set search_path = public as $$
declare b businesses;
begin
  if not is_superadmin() then raise exception 'Not allowed'; end if;
  select * into b from businesses where id = p_business;
  if not found then raise exception 'Payroll account not found'; end if;
  if p_action = 'extend_trial' then
    if coalesce(p_days, 0) not between 1 and 90 then raise exception 'Days must be 1 to 90'; end if;
    update businesses set trial_ends = greatest(coalesce(trial_ends, ph_now()::date), ph_now()::date) + p_days,
           sub_status = case when sub_status = 'cancelled' then sub_status else 'trial' end where id = p_business;
  elsif p_action = 'cancel' then
    update businesses set sub_status = 'cancelled' where id = p_business;
  elsif p_action = 'reactivate' then
    update businesses set sub_status = case when paid_until >= ph_now()::date then 'active' else 'trial' end where id = p_business;
  elsif p_action = 'set_price' then
    if coalesce(p_price, -1) < 0 or coalesce(p_min, -1) < 0 then raise exception 'Enter a price and a minimum'; end if;
    update businesses set price_per_worker = p_price, min_monthly = p_min where id = p_business;
  else
    raise exception 'Unknown action';
  end if;
  perform write_audit(p_business, 'subscription_' || p_action, 'businesses', p_business::text,
    jsonb_build_object('sub_status', b.sub_status, 'trial_ends', b.trial_ends, 'price', b.price_per_worker, 'min', b.min_monthly),
    jsonb_build_object('days', p_days, 'price', p_price, 'min', p_min));
end $$;

revoke execute on all functions in schema public from anon, public;
grant execute on all functions in schema public to authenticated;
revoke execute on function public._sync_ot(uuid, int) from authenticated;
revoke execute on function public._assert_open(uuid, date) from authenticated;
revoke execute on function public.write_audit(uuid, text, text, text, jsonb, jsonb, text) from authenticated;
revoke execute on function public._new_invite_code() from authenticated;
revoke execute on function public.handle_new_user() from authenticated;
revoke execute on function public._enforce_subscription() from authenticated;
revoke execute on function public.subscription_status(uuid) from authenticated;
revoke execute on function public.billable_workers(uuid, date) from authenticated;
grant execute on function public.check_invite(text) to anon;
grant execute on function public.check_company_code(text) to anon;

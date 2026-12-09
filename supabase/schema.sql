-- =====================================================================
-- Sahod Sakto (working name) · schema.sql
-- Fresh install order: schema.sql → functions.sql → rls.sql → migrations/002 → migrations/003 → migrations/004 → migrations/005 → migrations/006 → migrations/007 → seed.sql
-- Re-runnable: drops and recreates the app tables (NOT auth users).
-- =====================================================================

create extension if not exists pgcrypto;

drop table if exists public.subscription_invoices, public.company_invites, public.workplaces, public.risk_flags, public.audit_log, public.consents,
  public.contribution_tables, public.payouts, public.ewa_requests,
  public.payroll_items, public.payroll_periods, public.ot_requests,
  public.attendance_logs, public.employees, public.profiles, public.businesses cascade;

-- ---------------------------------------------------------------------
-- Businesses (one owner each). All EWA settings are employer-controlled.
-- ---------------------------------------------------------------------
create table public.businesses (
  id                      uuid primary key default gen_random_uuid(),
  name                    text not null,
  owner_id                uuid not null references auth.users(id),
  address                 text,
  permit_no               text,                 -- Mayor's permit / DTI no. (employer KYC)
  tin                     text,
  kyc_status              text not null default 'simulated_verified',
  site_lat                double precision not null,
  site_lng                double precision not null,
  geofence_m              int not null default 150,
  payroll_cycle           text not null default 'semi-monthly',
  grace_min               int not null default 10,
  ot_multiplier           numeric not null default 1.25,   -- VERIFY vs current DOLE rules (V5)
  ot_min_threshold        int not null default 15,
  days_per_year           int not null default 313,        -- monthly-rate → daily equivalent
  est_days_per_month      int not null default 26,         -- daily-rate → monthly basis for contributions
  funding_mode            text not null default 'employer' check (funding_mode in ('employer')),
  ewa_enabled             boolean not null default true,
  ewa_cap_pct             numeric not null default 0.50 check (ewa_cap_pct between 0 and 1),
  ewa_fee                 numeric not null default 25,      -- flat fee per withdrawal (pricing hypothesis)
  ewa_min                 numeric not null default 200,
  ewa_max                 numeric not null default 3000,    -- per request
  ewa_est_deduction_pct   numeric not null default 0.10,    -- buffer for statutory deductions
  payout_fee              numeric not null default 10,      -- per payroll payout, paid by employer
  selfie_retention_days   int not null default 90,
  compliance_officer      text,
  dpo_name                text,
  support_contact         text,
  created_at              timestamptz not null default now()
);

create table public.profiles (
  user_id      uuid primary key references auth.users(id) on delete cascade,
  role         text not null check (role in ('owner','worker')),
  business_id  uuid not null references public.businesses(id) on delete cascade,
  full_name    text not null,
  created_at   timestamptz not null default now()
);

create table public.employees (
  id                         uuid primary key default gen_random_uuid(),
  business_id                uuid not null references public.businesses(id) on delete cascade,
  user_id                    uuid unique references auth.users(id) on delete set null,
  full_name                  text not null,
  position                   text,
  pay_basis                  text not null check (pay_basis in ('daily','monthly')),
  rate                       numeric not null check (rate > 0),
  sched_start                time not null default '08:00',
  sched_end                  time not null default '17:00',
  is_mwe                     boolean not null default false, -- minimum wage earner (tax-exempt on SMW)
  payout_channel             text check (payout_channel in ('gcash','maya','bank')),
  payout_account             text,                           -- shown masked in UI
  payout_bank                text,
  payout_account_changed_at  timestamptz,
  kyc_tier                   int not null default 0 check (kyc_tier between 0 and 2),
  kyc_id_type                text,
  kyc_id_last4               text,                           -- minimization: never the full ID number
  kyc_selfie_path            text,
  kyc_method                 text,
  kyc_verified_at            timestamptz,
  active                     boolean not null default true,
  created_at                 timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- Attendance and OT
-- ---------------------------------------------------------------------
create table public.attendance_logs (
  id                 uuid primary key default gen_random_uuid(),
  employee_id        uuid not null references public.employees(id) on delete cascade,
  business_id        uuid not null references public.businesses(id) on delete cascade,
  type               text not null check (type in ('in','out')),
  ts                 timestamptz not null default now(),
  work_date          date not null,
  lat                double precision,
  lng                double precision,
  accuracy_m         double precision,
  distance_m         numeric,
  within_geofence    boolean,
  selfie_path        text,
  late_min           int not null default 0,
  ot_min             int not null default 0,
  status             text not null default 'ok' check (status in ('ok','flagged','corrected')),
  corrected_by       uuid references auth.users(id),
  correction_reason  text,
  location_verified  boolean not null default false,
  original_ts        timestamptz,
  manual             boolean not null default false
);
create index on public.attendance_logs (employee_id, work_date);
create index on public.attendance_logs (business_id, work_date);

create table public.ot_requests (
  id             uuid primary key default gen_random_uuid(),
  attendance_id  uuid references public.attendance_logs(id) on delete cascade,
  employee_id    uuid not null references public.employees(id) on delete cascade,
  business_id    uuid not null references public.businesses(id) on delete cascade,
  work_date      date not null,
  minutes        int not null check (minutes > 0),
  status         text not null default 'pending' check (status in ('pending','approved','rejected')),
  decided_by     uuid references auth.users(id),
  decided_at     timestamptz,
  created_at     timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- Payroll
-- ---------------------------------------------------------------------
create table public.payroll_periods (
  id           uuid primary key default gen_random_uuid(),
  business_id  uuid not null references public.businesses(id) on delete cascade,
  start_date   date not null,
  end_date     date not null,
  pay_date     date not null,
  status       text not null default 'open' check (status in ('open','locked','paid')),
  locked_at    timestamptz,
  paid_at      timestamptz,
  unique (business_id, start_date),
  check (end_date >= start_date)
);

create table public.payroll_items (
  id             uuid primary key default gen_random_uuid(),
  period_id      uuid not null references public.payroll_periods(id) on delete cascade,
  employee_id    uuid not null references public.employees(id) on delete cascade,
  business_id    uuid not null references public.businesses(id) on delete cascade,
  days_worked    int not null default 0,
  basic          numeric not null,
  late_min       int not null default 0,
  late_ded       numeric not null default 0,
  ot_min         int not null default 0,
  ot_pay         numeric not null default 0,
  gross          numeric not null,
  sss            numeric not null default 0,
  philhealth     numeric not null default 0,
  pagibig        numeric not null default 0,
  wht            numeric not null default 0,
  ewa_recovered  numeric not null default 0,   -- EWA principal + fees, recovered on payday
  net            numeric not null,
  breakdown      jsonb,                         -- formulas shown on the payslip
  unique (period_id, employee_id)
);

-- ---------------------------------------------------------------------
-- EWA and payouts
-- ---------------------------------------------------------------------
create table public.ewa_requests (
  id                 uuid primary key default gen_random_uuid(),
  employee_id        uuid not null references public.employees(id) on delete cascade,
  business_id        uuid not null references public.businesses(id) on delete cascade,
  period_id          uuid not null references public.payroll_periods(id) on delete cascade,
  amount             numeric not null check (amount > 0),
  fee                numeric not null default 0,
  earned_to_date     numeric not null,
  available_before   numeric not null,
  status             text not null default 'disbursed' check (status in ('disbursed','settled','rejected')),
  requested_at       timestamptz not null default now(),
  settled_in_period  uuid references public.payroll_periods(id),
  payout_id          uuid
);

create table public.payouts (
  id               uuid primary key default gen_random_uuid(),
  business_id      uuid not null references public.businesses(id) on delete cascade,
  employee_id      uuid not null references public.employees(id) on delete cascade,
  kind             text not null check (kind in ('ewa','payroll')),
  amount           numeric not null check (amount >= 0),
  fee              numeric not null default 0,
  channel          text not null,
  account_masked   text not null,
  provider         text not null default 'simulated',
  reference        text not null unique,
  idempotency_key  text not null unique,
  status           text not null default 'completed' check (status in ('pending','completed','failed')),
  period_id        uuid references public.payroll_periods(id) on delete cascade,
  ewa_request_id   uuid references public.ewa_requests(id) on delete cascade,
  created_at       timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- Config: statutory tables live in data, not code (decision D5)
-- ---------------------------------------------------------------------
create table public.contribution_tables (
  id              uuid primary key default gen_random_uuid(),
  agency          text not null check (agency in ('sss','philhealth','pagibig','bir_wht_semimonthly')),
  effective_from  date not null,
  params          jsonb not null,
  source          text not null,
  unique (agency, effective_from)
);

-- ---------------------------------------------------------------------
-- Privacy, audit, AML
-- ---------------------------------------------------------------------
create table public.consents (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references auth.users(id) on delete cascade,
  purpose         text not null check (purpose in ('privacy_notice','selfie','location','payout_details','wage_deduction')),
  notice_version  text not null,
  granted_at      timestamptz not null default now(),
  withdrawn_at    timestamptz
);
create index on public.consents (user_id, purpose);

create table public.audit_log (
  id           bigserial primary key,
  business_id  uuid references public.businesses(id) on delete cascade,
  actor        uuid,
  action       text not null,
  entity       text not null,
  entity_id    text,
  before       jsonb,
  after        jsonb,
  reason       text,
  ts           timestamptz not null default now()
);

create table public.risk_flags (
  id           uuid primary key default gen_random_uuid(),
  business_id  uuid not null references public.businesses(id) on delete cascade,
  employee_id  uuid references public.employees(id) on delete cascade,
  kind         text not null,
  detail       text not null,
  status       text not null default 'open' check (status in ('open','reviewed','escalated')),
  reviewed_by  uuid references auth.users(id),
  reviewed_at  timestamptz,
  created_at   timestamptz not null default now()
);

-- Sahod Sakto · migration 004, PART 1 of 5. Run parts 1 → 5 in order, each in its own query (Ctrl+A → Run).
-- Each part should say "Success. No rows returned." before you run the next one.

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

-- =====================================================================
-- Sahod Sakto · seed.sql  (run LAST, after migrations/007; re-run any time to RESET the demo)
--
-- BEFORE running: create these 4 users in Supabase → Authentication → Users
-- → "Add user" → "Create new user", tick "Auto Confirm User":
--     nena@example.com     (owner: Nena Quilala, Kusina ni Manang Nena)
--     ramon@example.com    (worker: consented + ID verified, ready for EWA)
--     analyn@example.com   (worker: consented + ID verified)
--     liza@example.com     (worker: brand new, shows consent + KYC onboarding)
--
-- The cutoff and attendance are built relative to today (Asia/Manila), so the
-- demo works on any date. All people and accounts are fictional.
-- =====================================================================

-- ---------- Statutory tables (config, not code). Re-check before the pitch. ----------
insert into public.contribution_tables (agency, effective_from, params, source) values
('sss', '2025-01-01',
 '{"ee_rate":0.05,"er_rate":0.10,"msc_min":5000,"msc_max":35000,"msc_step":500}',
 'SSS Circular 2024-006 / RA 11199: 15% of MSC (5% employee, 10% employer), MSC ₱5,000 to ₱35,000 in ₱500 steps. Unchanged for 2026.'),
('philhealth', '2025-01-01',
 '{"rate":0.05,"ee_share":0.5,"floor":10000,"ceiling":100000}',
 'PhilHealth Advisory 2025-0002 / RA 11223: 5% of monthly basic salary, floor ₱10,000, ceiling ₱100,000, split 50/50. Held at 5% for 2026.'),
('pagibig', '2024-02-01',
 '{"ee_rate":0.02,"ee_rate_low":0.01,"low_threshold":1500,"max_comp":10000}',
 'HDMF Circular 460: employee 2% (1% if ₱1,500 or less), monthly fund salary capped at ₱10,000 (max ₱200).'),
('bir_wht_semimonthly', '2023-01-01',
 '{"brackets":[{"over":0,"base":0,"rate":0},{"over":10417,"base":0,"rate":0.15},{"over":16667,"base":937.50,"rate":0.20},{"over":33333,"base":4270.70,"rate":0.25},{"over":83333,"base":16770.70,"rate":0.30},{"over":333333,"base":91770.70,"rate":0.35}],"mwe_exempt":true}',
 'BIR RR 11-2018 Annex E (TRAIN rates from 1 Jan 2023), semi-monthly table. Minimum wage earners exempt on statutory minimum wage.')
on conflict (agency, effective_from) do update set params = excluded.params, source = excluded.source;

do $$
declare
  v_biz    uuid := '0e1a0000-0000-4000-8000-000000000001';
  v_owner  uuid; v_ramon uuid; v_analyn uuid; v_liza uuid;
  v_today  date := (now() at time zone 'Asia/Manila')::date;
  v_ref    date := v_today - 4;      -- the cutoff we demo always has a few days of history
  v_start  date; v_end date; v_period uuid;
  v_lat    float8 := 17.57472;  v_lng float8 := 120.38694;   -- Plaza Burgos area, Vigan City
  emp      record; d date; i int := 0; v_wp uuid;
  v_in     time; v_out time; v_late int; v_ot int; v_in_id uuid; v_out_id uuid; v_off int; v_far boolean;
begin
  select id into v_owner  from auth.users where email = 'nena@example.com';
  select id into v_ramon  from auth.users where email = 'ramon@example.com';
  select id into v_analyn from auth.users where email = 'analyn@example.com';
  select id into v_liza   from auth.users where email = 'liza@example.com';
  if v_owner is null or v_ramon is null or v_analyn is null or v_liza is null then
    raise exception 'Create the 4 demo users first (see the top of seed.sql)';
  end if;

  -- reset: everything hangs off the business with ON DELETE CASCADE
  delete from public.businesses where id = v_biz;
  delete from public.profiles where user_id in (v_owner, v_ramon, v_analyn, v_liza);
  delete from public.consents where user_id in (v_owner, v_ramon, v_analyn, v_liza);

  insert into public.businesses (id, name, owner_id, address, permit_no, tin, site_lat, site_lng, geofence_m,
      grace_min, compliance_officer, dpo_name, support_contact, kyc_status, verified_at)
  values (v_biz, 'Kusina ni Manang Nena', v_owner, 'Calle Florentino, near Plaza Burgos, Vigan City, Ilocos Sur',
      'BP-2026-01873 (sample)', '000-000-000-000 (sample)', v_lat, v_lng, 150, 10,
      'Compliance officer (team member, TBD)', 'Data Protection Officer (team member, TBD)',
      'support@sahodsakto.example · 0917 555 0100', 'verified', now() - interval '30 days');

  insert into public.workplaces (business_id, name, lat, lng, radius_m)
  values (v_biz, 'Kusina (Plaza Burgos, Vigan)', v_lat, v_lng, 150) returning id into v_wp;

  insert into public.profiles (user_id, role, business_id, full_name) values
    (v_owner,  'owner',  v_biz, 'Nena Quilala'),
    (v_ramon,  'worker', v_biz, 'Ramon Bareng'),
    (v_analyn, 'worker', v_biz, 'Analyn Cabanos'),
    (v_liza,   'worker', v_biz, 'Liza Rabago');

  -- Region I minimum wage, non-agri establishments with fewer than 10 workers: ₱480/day
  -- (Wage Order RB 1-24, effective 19 Nov 2025). A new Region I wage order takes effect
  -- 14 Dec 2026: update rates for cutoffs that include that date (VERIFY the new figure).
  insert into public.employees (business_id, user_id, full_name, position, pay_basis, rate, sched_start, sched_end,
      is_mwe, payout_channel, payout_account, payout_bank, kyc_tier, kyc_id_type, kyc_id_last4, kyc_method, kyc_verified_at)
  values
    (v_biz, v_ramon,  'Ramon Bareng',     'Cook',                 'daily',   480, '06:00', '15:00', true,  'gcash', '09175550142', null, 1, 'philsys', '4417', 'simulated', now() - interval '20 days'),
    (v_biz, v_analyn, 'Analyn Cabanos',   'Cashier',              'daily',   520, '08:00', '17:00', false, 'maya',  '09185550277', null, 1, 'umid',    '0932', 'simulated', now() - interval '20 days'),
    (v_biz, v_liza,   'Liza Rabago',      'Server',               'daily',   480, '07:00', '16:00', true,  null,    null,          null, 0, null, null, null, null),
    (v_biz, null,     'Jomar Tabios',     'Kitchen helper',       'daily',   480, '06:00', '15:00', true,  'gcash', '09265550391', null, 1, 'drivers_license', '7720', 'simulated', now() - interval '20 days'),
    (v_biz, null,     'Elmer Ventura',    'Assistant cook',       'daily',   500, '06:00', '15:00', false, 'gcash', '09955550418', null, 1, 'philsys', '1186', 'simulated', now() - interval '20 days'),
    (v_biz, null,     'Grace Ponce',      'Dishwasher',           'daily',   480, '09:00', '18:00', true,  'maya',  '09475550563', null, 1, 'postal',  '3308', 'simulated', now() - interval '20 days'),
    (v_biz, null,     'Noel Ragasa',      'Delivery rider',       'daily',   480, '10:00', '19:00', true,  'gcash', '09155550694', null, 1, 'drivers_license', '5561', 'simulated', now() - interval '20 days'),
    (v_biz, null,     'Rowena Agbayani',  'Operations supervisor','monthly', 24000,'08:00', '17:00', false, 'bank',  '0001234567891', 'Landbank', 2, 'passport', '8821', 'simulated', now() - interval '20 days');

  update public.employees set workplace_id = v_wp where business_id = v_biz;
  update public.employees set workplace_id = null, roaming = true where business_id = v_biz and full_name = 'Noel Ragasa';

  -- consents for the two "ready" workers (Liza onboards live)
  insert into public.consents (user_id, purpose, notice_version, granted_at)
  select u, p, '2026-12-v1', now() - interval '20 days'
    from unnest(array[v_ramon, v_analyn]) u,
         unnest(array['privacy_notice','selfie','location','payout_details','wage_deduction']) p;

  -- current semi-monthly cutoff (open)
  v_start := case when extract(day from v_ref) <= 15 then date_trunc('month', v_ref)::date
                  else date_trunc('month', v_ref)::date + 15 end;
  v_end   := case when extract(day from v_start) = 1 then v_start + 14
                  else (date_trunc('month', v_start) + interval '1 month - 1 day')::date end;
  insert into public.payroll_periods (business_id, start_date, end_date, pay_date)
  values (v_biz, v_start, v_end, v_end) returning id into v_period;

  -- attendance: Mon to Sat, from cutoff start to yesterday. Deterministic lates, OT and one far punch.
  for emp in select * from public.employees where business_id = v_biz order by created_at, full_name loop
    i := i + 1;
    d := v_start;
    while d < v_today and d <= v_end loop
      if extract(isodow from d) <> 7 then
        v_off := (i * 7 + extract(day from d)::int) % 9;
        v_late := case v_off when 0 then 22 when 4 then 14 else 0 end;
        v_in   := emp.sched_start + make_interval(mins => case when v_late > 0 then v_late else -(5 + v_off) end);
        v_ot   := case when (i + extract(day from d)::int) % 6 = 0 then 60 + (i % 3) * 15 else 0 end;
        v_out  := emp.sched_end + make_interval(mins => case when v_ot > 0 then v_ot else 3 + v_off end);
        v_far  := (emp.full_name = 'Jomar Tabios' and d = v_start + 1);

        insert into public.attendance_logs (employee_id, business_id, type, ts, work_date, lat, lng, accuracy_m,
            distance_m, within_geofence, late_min, status, workplace_id, roaming)
        values (emp.id, v_biz, 'in', (d + v_in) at time zone 'Asia/Manila', d,
            v_lat + case when v_far then 0.0102 else 0.0002 * (v_off - 4) end, v_lng + 0.0001 * v_off, 12,
            round(public.distance_m(v_lat, v_lng, v_lat + case when v_far then 0.0102 else 0.0002 * (v_off - 4) end,
                                    v_lng + 0.0001 * v_off)::numeric, 1),
            not v_far, v_late, case when v_far then 'flagged' else 'ok' end, v_wp, emp.roaming)
        returning id into v_in_id;

        insert into public.attendance_logs (employee_id, business_id, type, ts, work_date, lat, lng, accuracy_m,
            distance_m, within_geofence, ot_min, status, workplace_id, roaming)
        values (emp.id, v_biz, 'out', (d + v_out) at time zone 'Asia/Manila', d,
            v_lat + 0.0001, v_lng - 0.0001, 10, 15.6, true, v_ot, 'ok', v_wp, emp.roaming)
        returning id into v_out_id;

        if v_ot > 0 then
          insert into public.ot_requests (attendance_id, employee_id, business_id, work_date, minutes, status,
              decided_by, decided_at)
          values (v_out_id, emp.id, v_biz, d, v_ot,
              case when d >= v_today - 2 then 'pending' when i % 4 = 0 then 'rejected' else 'approved' end,
              case when d >= v_today - 2 then null else v_owner end,
              case when d >= v_today - 2 then null else (d + interval '1 day 8 hours') end);
        end if;
      end if;
      d := d + 1;
    end loop;
  end loop;

  -- a new hire with a pending invite (owner sees the code in Team → Joy → Show invite)
  insert into public.employees (business_id, full_name, position, pay_basis, rate, sched_start, sched_end, is_mwe,
      workplace_id, invite_code, invite_expires_at)
  values (v_biz, 'Joy Ancheta', 'Server (new hire)', 'daily', 480, '10:00', '19:00', true, v_wp,
      public._new_invite_code(), now() + interval '7 days');

  -- subscription: demo business is a paying customer, this month already paid
  update public.businesses set sub_status = 'active',
         paid_until = (date_trunc('month', v_today) + interval '1 month - 1 day')::date,
         trial_ends = v_today - 30
   where id = v_biz;
  insert into public.subscription_invoices (business_id, period_month, billable_workers, price_per_worker, min_monthly,
         amount, status, due_date, paid_at, payment_method, payment_ref)
  select v_biz, date_trunc('month', v_today)::date, public.billable_workers(v_biz, v_today), 50, 250,
         greatest(250, public.billable_workers(v_biz, v_today) * 50), 'paid', date_trunc('month', v_today)::date + 7,
         now(), 'gcash', 'SAMPLE-GC-' || to_char(v_today, 'YYMMDD');

  -- platform super admin, if that login exists (Authentication → Users: admin@example.com)
  insert into public.profiles (user_id, role, business_id, full_name)
  select id, 'superadmin', null, 'Platform admin' from auth.users where email = 'admin@example.com'
  on conflict (user_id) do update set role = 'superadmin', business_id = null;

  raise notice 'Seeded Kusina ni Manang Nena: cutoff % to %', v_start, v_end;
end $$;

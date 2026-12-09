# Sahod Sakto (working name)

Selfie + GPS attendance → payroll (SSS, PhilHealth, Pag-IBIG, withholding) → payout to GCash / Maya / bank, plus **Sahod Agad** (earned-wage access) for micro and small employers anywhere in the Philippines. Launch market: Baguio City and Pangasinan (where the interviews were done). The demo business data is set in Vigan. SLU Module 6 final project.

**Stack:** plain HTML/CSS/JS (no build) on Vercel · Supabase (Auth, Postgres, Storage, Row Level Security).
**Payouts are simulated** and labelled as such everywhere. No real money moves.

---

## Setup (about 20 minutes)

### 1. Supabase
1. Create a project at supabase.com (region: Singapore). Save the database password somewhere private.
2. **Authentication → Users → Add user → Create new user**, tick **Auto Confirm User**, and create these four with the same demo password:
   - `nena@example.com` (owner)
   - `ramon@example.com` (worker, ready for Sahod Agad)
   - `analyn@example.com` (worker, ready)
   - `liza@example.com` (new worker: shows consent + ID onboarding)
3. **SQL Editor**: paste and run each file in this order:
   1. `supabase/schema.sql`
   2. `supabase/functions.sql`
   3. `supabase/rls.sql`
   4. `supabase/seed.sql`
4. **Project Settings → API**: copy the Project URL and the `anon` `public` key into `js/config.js`.

> Never put the `service_role` key or the database password in the code, the repo or a chat.

**Fresh install order:** `schema.sql` → `functions.sql` → `rls.sql` → `migrations/002…` → `migrations/003…` → `migrations/004…` → `migrations/005…` → `migrations/006…` → `migrations/007…` → `migrations/008…` → `seed.sql`.

**Three kinds of accounts:**
| Role | Who | Page | How they get in |
|---|---|---|---|
| **Super admin** | Sahod Sakto team (platform) | `admin.html` | Created in Supabase (Authentication → Users: `admin@example.com`); `seed.sql` (or the line at the bottom of migration 004) makes it super admin |
| **Owner** | Business that buys the app | `owner.html` | Signs up with a **company code** from the super admin → creates one **payroll account** (one company/entity) with its first workplace and cutoff |
| **Worker** | Staff of that company | `worker.html` | Joins with a **worker invite code** from their owner |

A new payroll account starts **verification pending**: workers, workplaces and attendance work immediately; **Sahod Agad and payouts unlock** when the super admin taps **Verify** (after checking the permit and TIN).

**Let workers sign up with an invite code:** Authentication → Sign In / Providers → Email: keep **Allow new users to sign up** on, and for the demo turn **Confirm email** off (otherwise each worker must click a link in their email first, and Supabase's built-in mailer only sends a few emails per hour).

**Upgrading an existing database:** run the files in `supabase/migrations/` in number order (each is safe to re-run). `008` adds **PayMongo payouts** (see section 1b). `002` adds editing of clock-outs, adding a missed punch, and the in-app workplace setting. `007` adds **subscription billing** (Starter plan: ₱50 per active worker per month, minimum ₱250, 30-day trial, 7 grace days; super admin issues invoices and records payments). `006` adds the **compliance review** (owner escalates a flag → super admin closes, holds Sahod Agad, releases, or marks reported to the payout partner). `005` adds **employee separation** (resigned, end of contract, terminated) with final pay and rehire. `004` adds the **super admin**, **company codes** and **owner sign-up (payroll account)**, and locks money until verified. `003` adds **+ Add worker with invite codes**, **several workplaces**, per-worker workplace and **roaming** workers. After running a new migration, run the new `seed.sql` once.

**Reset the demo any time:** run `supabase/seed.sql` again. It rebuilds the business, the current cutoff and attendance relative to today's date.

### 1b. PayMongo payouts (test mode, free)

PayMongo is a BSP-licensed e-money issuer. It moves the money; the app only computes and instructs. Test mode moves no real money and costs nothing.

1. Sign up at paymongo.com and open **Developers → API keys**. Copy the **secret test key** (`sk_test_…`). Never paste it in `config.js`, GitHub or a chat.
2. Supabase → **Edge Functions** → deploy `supabase/functions/paymongo-payout/index.ts` as a function named **paymongo-payout** (Dashboard: *Deploy a new function → Via editor*, or CLI: `supabase functions deploy paymongo-payout`).
3. Supabase → **Edge Functions → Secrets** → add `PAYMONGO_SECRET_KEY` = your `sk_test_…` key. Optional: `PAYMONGO_SOURCE_NUMBER`, `PAYMONGO_SOURCE_NAME` if the function cannot read your wallet.
4. In PayMongo, activate your **Wallet** (Money Movement). Payouts are sent from it.
5. Sign in as super admin → **Payroll accounts** → **Use PayMongo** on the account.

Now Sahod Agad and payroll payouts are saved as *pending*, sent through PayMongo (InstaPay; PESONet above ₱50,000) and updated to *Sent* or *Failed*. In test mode the sandbox decides the result by account number: a worker's normal number is sent as `999999990001` (succeeds); save `999999990002` as a worker's account to demo a failure. A failed Sahod Agad is marked *Failed · not deducted*, so the worker is not charged on payday; a failed salary has **Send again** in Payouts. An `sk_live_` key is refused unless `PAYMONGO_ALLOW_LIVE=true` is set.

### 2. GitHub + Vercel
1. Push this folder to a new GitHub repo.
2. vercel.com → Add New Project → import the repo. Framework preset: **Other**. No build command, output directory: root. Deploy.
3. Open the `https://….vercel.app` link **on a phone**. Camera and GPS only work over HTTPS (Vercel gives you that).

### 3. Run the tests
```
node tests/payroll.test.mjs
```
Hand-checked payroll cases plus 2,000 random cases for the settlement invariant.

---

## Demo script (fits in about 4 minutes of the 12)

| # | Who | Do | What it proves |
|---|---|---|---|
| 1 | Liza (new worker) | Sign in → consent screen → tick the three required items → Clock in (selfie + location) | Privacy by design (RA 10173), selfie + GPS, geofence |
| 2 | Ramon | Sahod Agad tab → shows ₱ available and "How is this computed?" → enter ₱1,000 → Review | Earned-to-date, employer cap, fee and payday deduction shown **before** confirm (RA 11765 / Circ. 1160) |
| 3 | Ramon | Confirm (tap twice fast) → receipt with SIM-EWA reference | Idempotency: one payout only; labelled simulated |
| 4 | Nena (owner) | Home → Overtime → approve the pending request | Human in the loop; only approved OT is paid |
| 5 | Nena | Attendance → Jomar's "Outside area" punch → Selfie | Geofence flag, owner review |
| 6 | Nena | Payroll → preview table → tap Ramon's row (formulas) → Lock payroll → Pay out (simulated) | Statutory deductions, EWA recovered, invariant ✓, settlement |
| 7 | Ramon | Payslip tab → tap any line for its formula | Explainability (BSP STARS) |

Tips:
- **Workplace location:** owner → Attendance → *Workplace & geofence* → stand at the venue → **Use my current location** → Save. New clock-ins are then checked against that spot. (Re-running `seed.sql` puts it back in Vigan.)
- To show a **late** clock-in live, open Team as the owner and set the worker's schedule start to ~15 minutes before your slot.
- After step 6 the cutoff is paid. Press **Start next cutoff** before another rehearsal, or just re-run `seed.sql`.
- Liza's payout account change triggers a **24-hour cooling-off** (anti-mule rule) and a Flag. Use Ramon for the withdrawal demo.
- Seeded punches have no selfie image ("seeded demo data"); live punches do.

---

## What enforces what

| Rule | Where |
|---|---|
| Geofence (with up to 50 m GPS-error tolerance), late minutes, OT detection (server time, Asia/Manila) | `punch()` in `functions.sql` |
| Owner edits a clock-in or clock-out, adds a missed punch, marks an outside punch as checked: reason required, original time kept, blocked once the cutoff is locked, changed OT goes back for approval | `correct_punch()`, `add_punch()` |
| Workplaces (several per business), Philippines-only bounds, audited; clock-ins checked against the assigned workplace, else the nearest; roaming workers not area-checked | `save_workplace()`, `punch()` |
| Super admin issues one-use company codes (14 days), sees all payroll accounts, verifies (employer KYC) or disables them; Sahod Agad and payouts refuse to run until verified | `admin_*()`, `check_company_code()`, `ewa_quote()`, `settle_period()` |
| Owner sign-up with a company code creates the payroll account, owner profile, first workplace and open cutoff in one step | `handle_new_user()` trigger |
| Owner adds a worker → one-use 8-character invite code (7 days); worker signs up with it and is linked by a database trigger; codes can be checked before sign-in but reveal only the business and first name | `add_worker()`, `new_invite()`, `check_invite()`, `handle_new_user()` |
| EWA limit: `floor((earned − est. deductions) × cap%) − already withdrawn`, KYC tier cap (tier 1: ₱2,000/cutoff), per-request max, cooling-off, consent | `ewa_quote()` / `request_ewa()` |
| One payout per idempotency key | unique index + `request_ewa()` / `settle_period()` |
| EWA recovered amount taken from the ledger, not the browser; `gross − deductions − EWA = net` | `lock_period()` / `settle_period()` |
| Each person sees only their rows; owner sees only their business; selfies private | `rls.sql` |
| Statutory rates as data, with sources | `contribution_tables` (seeded in `seed.sql`) |
| Corrections, approvals, KYC, payouts logged; no update/delete on the log | `audit_log` |
| Subscription: per-business price, trial / active / grace / lapsed / cancelled; lapsed or cancelled blocks new clock-ins, new workers and Sahod Agad (one trigger), but payroll for days worked still runs and pays; invoices + payments recorded by the super admin | `subscription_status()`, `_enforce_subscription()` trigger, `admin_billing()`, `admin_issue_invoice()`, `admin_record_payment()`, `my_billing()` |
| Rule-based AML flags reviewed by a person; owner escalates; platform compliance officer decides (close / hold Sahod Agad / release / report to partner), note required, audit-logged, owner sees the outcome | `risk_flags`, `owner_flag()`, `admin_flags()`, `admin_resolve_flag()`, admin Compliance tab |

## Rates loaded (check before the pitch)
- SSS: 15% of MSC (5% employee), MSC ₱5,000 to ₱35,000, unchanged for 2026.
- PhilHealth: 5% of basic, floor ₱10,000, ceiling ₱100,000, split 50/50.
- Pag-IBIG: 2% employee, fund salary capped at ₱10,000.
- BIR: TRAIN semi-monthly table from 2023; minimum wage earners exempt.
- Minimum wage is per region (one Regional Wage Board per region); rates are set per worker, so any region works. Demo business uses Region I minimum wage, non-agri with fewer than 10 workers: ₱480/day (WO RB 1-24, from 19 Nov 2025). **A new Region I wage order takes effect 14 Dec 2026**: update rates for cutoffs that include it.
- OT at 125% of the hourly rate (ordinary day). Holiday and rest-day rules are not built (P2).

## Known simplifications (say these honestly in Q&A)
- Payout, KYC verification and selfie checks are **simulated**. Production: licensed payout partner (EMI/bank) and e-KYC partner, called from a server-side function.
- Contributions for daily-rate staff use this cutoff's basic pay × 2 as the monthly basis (so a new hire is not charged a full month), split across the two cutoffs; monthly-rate staff get half the monthly rate per cutoff (absences not deducted yet).
- Selfie retention (90 days) is a stated policy; the automatic delete job is not built.
- No face recognition or liveness (buddy-punching risk is handled by owner review + geofence).

## Tools used (for the slide and proposal)
Supabase (database, auth, storage, security rules) · Vercel (hosting) · HTML/CSS/JavaScript · Claude (AI assistant, used to help write code and docs; all figures checked by the team).

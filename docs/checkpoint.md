# CHECKPOINT.md: Living status and handoff

> Update this file at the end of every work session. Paste it (with `plan.md`) at the start of a new chat so work resumes without re-explaining.

**Project:** Earned-Wage Payroll App for Micro-Employers (nationwide; launch market Baguio City and Pangasinan) · Module 6 Final Project, SLU
**Stack:** Vercel + Supabase + HTML/CSS/JS (no build step)
**Last updated:** 8 Dec 2026, 3 PM · **Checkpoint:** CP-009 (compliance review built and tested locally; to deploy: migrations 005 + 006 + app files. CP-006 is live)
**Due:** 9 Dec 2026 (see risk R1)

---

## 1. Where we are

| Item | State |
|---|---|
| Concept | **Locked**: nationwide, **launch market Baguio City and Pangasinan** (D20). Reframed §1 in plan.md |
| Name | **Not locked.** App uses "Sahod Sakto" (EWA: "Sahod Agad") |
| App | **Live at https://sakto-sahod.vercel.app** (repo GraphicCoder01/sakto-sahod, private) |
| Supabase | Project PayrollApp: schema, functions, rls, seed **and migration 002** run; 4 demo users |
| Tested live | Owner (OT approve, geofence flag, payroll lock + pay out), Ramon EWA ₱1,000 (SIM-EWA ref), Liza clock-in on Android phone (camera + GPS). Migration 002 UI confirmed on phone (Edit on clock-outs, + Add punch, Workplace card) |
| Not yet tested live | Saving a clock-out edit, adding a punch, setting the workplace from the phone |
| Self-service onboarding | **Complete.** Super admin issues a company code → owner signs up and creates a **payroll account** (one company/entity) → owner adds workers with worker codes → workers join. Money locked until the super admin verifies (migration 004, to deploy). Worker invites + workplaces (003) are live |
| Security clean-up | **Open (T120, T122):** Supabase password, `sb_secret_` key, legacy JWT secret and a GitHub token were pasted in chat → rotate/revoke all |
| Interviews | **5 real owner interviews (Baguio City + Pangasinan)** in `docs/interviews.md`. Towns corrected to Baguio City / Pangasinan (exact town per record not recorded); add date + interviewer if available. No worker interviews yet |
| Business model, proposal, deck, backup recording | **Not started** |

### 1a. Owner onboarding: what exists vs. the intended flow

| Step | In app now? |
|---|---|
| Set workplace pin + radius (Attendance → Workplace & geofence) | Yes |
| Edit worker rate, schedule, MWE flag (Team) | Yes |
| Owner creates own account + business | **Yes (004):** sign-in page → "Business owner? Create a payroll account" with a company code from the super admin |
| Platform super admin | **Yes (004):** `admin.html`: generate/revoke company codes, list payroll accounts, Verify / Disable |
| Owner adds a worker and invites them | **Yes (003):** Team → + Add worker → code + message to copy/share/SMS; worker joins on the sign-in page |
| Several workplaces; assign workers to sites | **Yes (003):** Attendance → Workplaces; Team → worker → Workplace |
| "Roaming" workers with no geofence (riders, field staff) | **Yes (003):** Workplace = Roaming (Noel in the seed) |

**Intended flow (use in proposal + Q&A):** (1) owner signs up: business name, address, permit/DTI/SEC no., TIN (employer KYC via partner); (2) adds each workplace by standing there → "Use my current location" or dropping a pin; radius by type (shop 100–150 m, resort 300–500 m, construction per project); (3) adds workers: name, position, rate (checked against the region's minimum wage), schedule, assigned workplace(s), or "roaming"; (4) app issues an invite link/QR + 6-digit code by SMS/Messenger; worker sets a password, consents, verifies ID, adds GCash/Maya/bank (the existing Liza flow); (5) owner sets cutoff, grace period, Sahod Agad rules; first cutoff opens. No smartphone: shared tablet at the site or owner "+ Add punch".

**Build options (A, B done in CP-005; C done in CP-006 as super-admin company codes):** A. Team → "+ Add worker" with invite code (~1–1.5 h) · B. Multiple workplaces + per-worker assignment + roaming (~1 h) · C. Owner self-sign-up wizard (~1 h). Recommended: A (+B if time), C as a roadmap slide.

### 1b. What the interviews suggest (5 owners, Baguio City + Pangasinan)
- Pain is **encoding and checking attendance**, not the math; leakage from **unapproved OT** (~₱3,200/quarter) and **false presence** (~₱1,500/month).
- **Bale is constant** (daily to weekly, ₱100–₱2,000), tracked in notebooks; one double deduction.
- **Price:** ₱50/active worker/month → 2 yes (14, 22 workers), 2 maybe (6, 9), 1 no (5). Stated budgets matched (₱300, ₱700). Seasonal owner wants to pay only for active workers.
- **Gaps found:** weekly payroll (construction), weak-signal/offline clock-in, workers without smartphones, small ₱100–200 bale vs ₱200 minimum + flat ₱25 fee.
- **Pricing decision pending (T093):** subscription ₱50/active worker/month (employer) vs per-withdrawal fee (worker), or both.

**Current phase:** app done; now 8 (interviews), 9 (numbers), 10 (proposal), 11/12 (deck, recording, Q&A).

---

## 2. Decisions made

| ID | Decision | Why |
|---|---|---|
| D1 | Employer-funded EWA through a licensed payout partner; we never lend our own capital or hold balances | Keeps us out of lending and e-money licensing. Needs verification (V1, V2). |
| D2 | Payout is a simulated provider behind an adapter (`js/payout.js`), labelled in the UI | Honest in Q&A |
| D3 | No blockchain, no AI decisions about pay or credit | Module 04; STARS |
| D4 | Anon key in the client, safety through RLS; service-role key never in client | Standard pattern |
| D5 | Contribution and tax tables live in `contribution_tables` with sources | Rates change |
| D6 | Follow the Task Guide's 25% weight for the working app | Grading document |
| D7 (new) | **All rule enforcement runs server-side** in SQL functions: geofence, late, OT detection, EWA limits, idempotency, EWA recovery, settlement invariant | The browser cannot fake a location check or an EWA limit |
| D8 (new) | EWA formula: `available = floor((earned − 10% est. deductions) × cap%) − already withdrawn`, then KYC tier cap (tier 0: none; tier 1: ₱2,000 per cutoff) and per-request max (₱3,000) | Plan §8's formula let total advances exceed the cap; this one keeps the cap meaningful |
| D9 (new) | EWA fee (₱25 placeholder) is **added to the payday deduction**, not taken from the amount sent: matches the ₱1,000 + ₱15 = ₱1,015 disclosure pattern. Payroll payout fee (₱10) is charged to the employer | Transparent pricing; **VERIFY V3** (fee deducted from wages) |
| D10 (new) | Workers without a payout account get a "held" payroll payout (status pending) instead of blocking the whole payroll run | Demo robustness; real-world fallback is cash |
| D12 (new) | **Scope is nationwide**; Ilocos Sur was the launch market (superseded by D20). Rates, schedules, geofence and location are per business/worker, so no code is region-specific | Bigger market for the pitch; one focused channel still satisfies the GTM rubric |
| D13 (new) | Owner can **edit clock-in and clock-out**, **add a missed punch** ("Manual entry", no selfie/GPS), mark an outside punch as **checked** (distance kept), and **set the workplace** pin + radius from the phone. Reason required, original time kept, audit-logged, blocked after lock; a changed OT returns to pending | Real owners need to fix forgotten or wrong punches without erasing evidence |
| D14 (new) | Geofence tolerates up to **50 m** of reported GPS error | Indoor phone GPS is often 20 to 50 m off; avoids false "Outside area" |
| D15 (new) | Updates must be pushed to the branch Vercel deploys (Production Branch setting) | Earlier updates went to another branch and never reached the live site |
| D16 (new) | Statutory contributions for **daily-rate** staff use **this cutoff's basic × 2** as the monthly basis (was daily rate × 26). Daily-rate staff with **zero days** get no payroll line | A new hire or part-cutoff worker was charged a full month and could go negative; full-cutoff results are unchanged (13 days × ₱480 → ₱12,480 basis) |
| D17 (new) | Invites: one-use 8-character code, 7 days, linked by a trigger on sign-up; `check_invite` callable before sign-in but only returns business name + first name | Lets workers self-onboard without the owner handling passwords |
| D18 (new) | **Three roles:** super admin (platform) → owner → worker. Super admin generates **company codes**; an owner's sign-up with one creates a **payroll account** = one company/entity (business row + owner profile + first workplace + open cutoff); everyone in it sees only that account | Team decision (9 Dec): the platform controls who can open a payroll account |
| D19 (new) | New payroll accounts start **verification pending**: attendance and workers work; **Sahod Agad and payouts are refused server-side** until the super admin verifies (permit, TIN). Super admin can **disable** an account (clock-in, EWA, payouts stop) | Employer KYC / anti-fake-business; answers "what stops a fake company?" |
| D20 (new) | **Launch market changed from Ilocos Sur to Baguio City and Pangasinan**, where the interviews were done; expand across Northern Luzon after. Demo data stays a Vigan business (Region I wage ₱480 also applies in Pangasinan) | The evidence and first customers are there |
| D21 (new) | **Employee separation:** owner records last working day + reason (resigned / end of contract / terminated / other). Sahod Agad off immediately; clock-in closed after the last day; final pay in the cutoff holding the last day (monthly rate prorated by calendar days); if final pay < Sahod Agad taken, the **employer absorbs the shortfall** (logged as `ewa_written_off`, no debt collection from the worker); no payroll lines afterwards; records and payslips kept; Rehire undoes it | Resigned workers kept their login, Sahod Agad and (monthly) pay; answers Q&A "what if the worker quits before payday?" |
| D22 (new) | **Compliance review:** owner can only mark a flag Reviewed or Escalate it (with a note) through `owner_flag()` (direct edits removed). Escalated flags go to the super admin's **Compliance** tab with context (payout changes, last 7 days of Sahod Agad). Decisions: **Close (false alarm)**, **Hold Sahod Agad** for that worker (payday pay unaffected), **Release hold**, **Report to partner** (the licensed payout partner, as covered institution, files any STR with the AMLC). Note required, audit-logged, owner sees the outcome | "Escalated" went nowhere; answers "escalated to whom?" |
| D11 (new) | Payout-account change → 24 h cooling-off + flag; withdrawal within 72 h of a change → flag | AMLC mule pattern; AFASA |

---

## 3. Risks and open flags

| ID | Risk | Mitigation |
|---|---|---|
| R1 | **Time.** Due 9 Dec. App code exists; the remaining app work is ~1 h of account setup + phone test. Everything non-app (interviews, numbers, proposal, deck, recording) is still open | Split the team now: 1 person deploys + rehearses the demo; others on proposal/deck/numbers. Ask about an extension if the slot is truly 9 Dec |
| R2 | EWA classification unknown | Memo 7.4; do not assert in the pitch until checked |
| R3 | Face + GPS data scrutiny | Consent, minimization, 90-day retention policy, DPO, breach plan are in the app and `privacy.html`. Retention delete job **not built** (state as policy) |
| R4 | Rates | Loaded 2026 values (SSS 5%/MSC ₱5k–35k; PhilHealth 5% ₱10k–100k; Pag-IBIG 2% cap ₱10k; BIR TRAIN 2023 table). Re-check on agency sites before the pitch |
| R5 | Competitor facts unverified | Re-verify before the deck |
| R6 | Camera/GPS on real phones | HTTPS via Vercel; denied-permission messages and a "use phone camera app" fallback are built. **Test on a real phone before the slot** |
| R7 | Interviews | Not started |
| R8 | Buddy punching | Selfie + geofence + owner review; production uses partner liveness |
| R9 (new) | **Region I wage order effective 14 Dec 2026** (reported ₱545 for ≥10 workers; figure for <10 workers to verify) | Seed uses ₱480 (current, <10 workers). If the demo cutoff spans 14 Dec, mention it; update rates via Team tab |
| R11 (new) | **Leaked credentials** (Supabase password, sb_secret key, JWT secret, GitHub token) | Rotate/revoke today (T120, T122). App only needs the publishable key |
| R12 (new) | Re-running `seed.sql` moves the workplace back to Vigan | On demo day: seed → set workplace from the phone at the venue → test punch → seed + set workplace again (T121) |
| R13 (new) | Panel asks "how does a new owner set this up?" | A + B built; show the 5-step flow (§1a) with owner sign-up as roadmap |
| R14 (new) | Supabase **Confirm email** on → workers can't sign in until they click the email link; built-in mailer sends only a few per hour | Turn Confirm email off for the demo (README) |
| R15 (new) | Super admin login must exist for the admin screen | Create `admin@example.com` in Supabase, then run `seed.sql` (or the SQL line at the bottom of migration 004) |
| R16 (new) | Demo business is in Vigan while interviews and launch are Baguio/Pangasinan | Say so in the demo ("sample business"), or move the demo business to Pangasinan later. Baguio (CAR) has a different minimum wage from Region I |
| R17 (new) | Flat ₱25 fee on small withdrawals (₱100–200) is a high effective cost | Keep the ₱200 minimum, or tier the fee by amount; disclose before confirm (RA 11765) |
| R18 (new) | Final-pay timing and certificate of employment rules quoted in the app (DOLE Labor Advisory No. 06, s. 2020: final pay within 30 days; COE within 3 days) are **not verified** | VERIFY in the regulatory memo before quoting |
| R10 (new) | Demo state | After paying a cutoff, EWA is closed until "Start next cutoff". Re-run `seed.sql` before each rehearsal and before the slot |

### VERIFY list
- **V1** EWA as loan/financing? Flat fee as finance charge?
- **V2** OPS registration for orchestrating disbursements?
- **V3** DOLE rule on deducting EWA (and its fee) from wages; written authorization (captured in consent as `wage_deduction`)
- **V4** Controller/processor roles; NPC registration
- **V5** OT/holiday multipliers; new Region I wage order amount for <10 workers
- **V6** Licensed payout partners and fees

---

## 4. Next actions (in order)

1. **Security (10 min):** revoke the GitHub token; change the Supabase password; delete the `sb_secret_` key; rotate the legacy JWT secret.
2. **Deploy CP-006:** Supabase → create user `admin@example.com` (Auto Confirm) → run `migrations/004_superadmin_company_codes.sql` → run the new `seed.sql`. Push the changed files: `index.html`, **`admin.html` (new)**, **`js/admin.js` (new)**, `js/auth.js`, `js/owner.js`, `js/worker.js`, `css/app.css` (plus `supabase/` and `README.md`).
3. **Test live:** admin → Company codes → Generate → open the link on a phone → create a payroll account (banner: verification pending) → owner adds a worker → worker joins → admin → Verify → banner gone.
4. **Confirm the slot**; lock the name; **backup recording**; re-run `seed.sql`.
5. **Interviews:** add date + interviewer if available; if time allows, 1–2 worker interviews.
6. **Business model:** decide pricing (T093) using §1b, then CAC, LTV, break-even, BMC.
7. **Proposal + deck** (today): include the 3-role onboarding slide (T129) and the employer-verification answer.

---

## 5. What I need from the team

1. Slot and real deadline.
2. Team roles; names for compliance officer and DPO (update in `seed.sql`, business row).
3. App name decision.
4. Confirmation that a hand-coded stack is acceptable (guide says no-code is "allowed and encouraged").

---

## 6. Resume prompt (paste into a new chat)

> I'm building the EWA payroll app for micro and small employers across the Philippines (launch market Baguio City and Pangasinan) (see attached `plan.md`, `progress.xlsx`, `checkpoint.md`). Stack: Vercel + Supabase + HTML/CSS/JS. We are at checkpoint CP-006: the app is live at sakto-sahod.vercel.app (repo zip attached if needed); remaining work is interviews, numbers, proposal, deck. Continue with section 4. Keep it aligned to plan.md section 6 and mark anything unverified as VERIFY.

---

## 7. Repo map

```
index.html  worker.html  owner.html  privacy.html  vercel.json  README.md
css/app.css
js/config.js supabase.js auth.js ui.js consent.js attendance.js ewa.js payout.js payroll.js payslip.js worker.js owner.js
supabase/schema.sql functions.sql rls.sql seed.sql
supabase/migrations/002_edit_punches_and_workplace.sql
supabase/migrations/003_workers_invites_workplaces.sql
supabase/migrations/004_superadmin_company_codes.sql
admin.html  js/admin.js   (platform super admin)
tests/payroll.test.mjs
docs/plan.md checkpoint.md progress.xlsx interviews.md
```

## 8. Change log

| Checkpoint | Date | Change |
|---|---|---|
| CP-000 | 8 Dec 2026 | Created plan.md, progress.xlsx, checkpoint.md. No code. |
| CP-001 | 8 Dec 2026 | Wrote the full P0 app plus several P1 items (payslip formulas, attendance correction with audit, EWA settings, fee ledger, AML flags + cooling-off, KYC tiers, owner dashboard). Verified: SQL on local Postgres 16, payroll tests (10 groups incl. 2,000-case invariant), headless-Chrome walkthrough of every screen. Loaded 2026 statutory rates with sources. Added decisions D7 to D11, risks R9 and R10. |
| CP-002 | 8 Dec 2026 | Deployed to sakto-sahod.vercel.app; full demo passed on the live site and on an Android phone. Scope nationwide (D12). Migration 002: owner can edit clock-in **and** clock-out, add a missed punch ("Manual entry"), mark an outside punch as checked (location kept), set the workplace from their phone's GPS with a radius; 50 m GPS-error tolerance; helper functions and `write_audit` no longer callable directly by users (closed a hole where any signed-in user could write audit entries). |
| CP-003 | 8 Dec 2026 | Migration 002 run on Supabase; new owner.js/worker.js/app.css live after fixing the deploy (updates now reach the branch Vercel deploys). Phone shows Edit on clock-outs, + Add punch and the Workplace card. Added D13 to D15, R11, R12. Open: credential rotation, all non-app deliverables. |
| CP-004 | 8 Dec 2026 | Logged the owner-onboarding gap (§1a): no owner sign-up, no add-worker/invite, single workplace, no roaming workers. Wrote the intended 5-step flow for the proposal/Q&A and three build options (A/B/C). Added R13 and tracker tasks T126 to T129. |
| CP-005 | 8 Dec 2026 | Built options A + B (migration 003): Team → + Add worker with one-use invite code (copy/share/SMS), worker joins from the sign-in page and lands in consent + KYC; several workplaces per business with per-worker assignment and roaming workers; seed adds a workplace, roaming rider Noel and a pending invite for Joy Ancheta. Contributions for daily-rate staff now use actual cutoff pay × 2 (D16); zero-day staff get no payroll line. Tested: fresh install + upgrade path on local Postgres, anon/worker permission checks, sign-up trigger, headless-browser run of add worker → invite → join → consent → clock-in, regression of EWA and payroll flows; 12 payroll test groups pass. Added D16, D17, R14. |
| CP-006 | 9 Dec 2026 | Team decision: super admin generates company codes; an owner signs up with one to create a payroll account (one company/entity), then invites workers. Built migration 004 + `admin.html`/`js/admin.js` + owner sign-up form on the sign-in page; new accounts start verification pending with Sahod Agad/payouts locked server-side until the admin verifies; admin can disable an account. Tested locally: fresh install, code reuse blocked, non-admins blocked, account isolation, money lock before/after verify, disabled account stops clock-in; headless run of admin → code → owner sign-up → verify; regression of earlier flows. Added D18, D19, R15; tracker T128 done, T130 added. |
| CP-007 | 9 Dec 2026 | Added `docs/interviews.md`: interview template, 5 records (all marked SAMPLE by the team), synthesis table, patterns, product gaps (weekly payroll, offline clock-in, shared device, small-bale fee) and the pricing question (₱50/active worker/month vs ₱25 per withdrawal). Added R16 (samples are not evidence), R17 (small-withdrawal fee). Tracker: T088 done; T089, T090, T093 in progress; T131 to T133 added. |
| CP-007b | 9 Dec 2026 | Team confirmed the 5 interviews are **real**, done in **Baguio City and Pangasinan**; relabelled R1 to R5, removed SAMPLE flags, marked towns to correct, noted no worker interviews yet. R16 now covers the town/launch-market mismatch. Tracker T089, T090 done. |
| CP-007c | 9 Dec 2026 | Launch market changed to **Baguio City and Pangasinan** (D20); interview towns set to Baguio City / Pangasinan (none in Ilocos). |
| CP-008 | 9 Dec 2026 | Built employee separation (migration 005, Team → Separate employee / Rehire, Active/Separated filter, worker "no longer active" screen, final-pay handling in payroll and lock). Tested: separation blocks Sahod Agad and post-last-day clock-in, worker cannot separate others, write-off when final pay < EWA, settle with ₱0 net, rehire; headless UI run; regression; 13 payroll test groups pass. Added D21, R18. Still open from the team's requests: required permit/TIN/address at company sign-up (T135), fuller worker record (T136). |
| CP-009 | 9 Dec 2026 | Built the compliance review (migration 006, admin Compliance tab, owner flag actions via RPC, worker Sahod Agad hold). Tested: owner can't edit outcomes, note required, non-admin blocked, hold blocks Sahod Agad, release reopens it, admin counts escalated flags; headless run owner escalate → admin hold → worker sees hold → owner sees outcome; regression. Added D22. |

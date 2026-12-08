# PLAN.md: Earned-Wage Payroll App for Micro-Employers (Philippines; launch market Baguio City and Pangasinan)

**Working name:** *TBD* (candidates: **Sahod Sakto**, **Bayad Ko**, **Sweldo Link**; check for clashes before locking)
**Course:** Module 6, PH Fintech Regulations · Final Project (SLU)
**Stack:** Vercel (hosting) · Supabase (Auth, Postgres, Storage, RLS) · plain HTML/CSS/JS (no build step)
**Companion files:** `progress.xlsx` (task tracker) · `checkpoint.md` (living status and handoff)

---

## 0. Read this first: flags before we build

1. **Timeline.** The task guide says the final is due **9 Dec 2026**, and today is **8 Dec**. It also says the proposal and deck are due **24 hours** before the slot in one place and **48 hours** in the rubric. Confirm the real slot and deadline immediately. Everything below is ordered so the **P0 demo path** exists first and the rest is cut from the bottom if time runs out.
2. **"Is EWA a loan?" is the biggest regulatory question.** The uploaded modules cover EMIs, OPS, consumer protection, SEC lending rules, KYC/AML, data privacy, VASPs and crowdfunding, but none of them says how EWA is classified. I have **not** verified how BSP, SEC or DOLE currently treat it. See §6 and the VERIFY list. Do not state a classification in the pitch until it is checked.
3. **Where does the advance money come from?** This decides our licence burden. Recommended MVP stance: **employer-funded EWA**. The employer's own money is paid out early through a **licensed partner**. We never lend our own capital and never hold customer balances. That keeps us out of lending-company and e-money territory (§6).
4. **Face and GPS data are the Q&A trap.** Selfie plus location is personal and arguably sensitive data. The privacy design in §7 has to be in the app, not only on a slide.
5. **Payout is simulated in the demo.** The panel needs a working app, not a live licensed rail. The payout module is an adapter with a clearly labelled "Simulated" provider, and the pitch says so.

---

## 1. What we are building

**Who:** micro and small employers with roughly 5 to 30 workers anywhere in the Philippines, such as carinderias, hardware stores, resorts and small construction crews. **Launch market: Baguio City and Pangasinan** (where the 5 owner interviews were done; first 1,000-user push), then the rest of Northern Luzon; nothing in the product is tied to one region. They have no HR person, encode DTRs by hand, pay in cash, and give informal *bale*.

**Pain on both sides:** owners overpay OT and miss lates. Workers who run short mid-cutoff borrow at high interest. The *bale* habit puts an administrative burden on the owner (who is the HR department in a micro business) and a psychological one on workers. *(Source: Inquirer.)*

**The app:** selfie + GPS clock-in feeds straight into payroll. OT is paid only if approved, lates are auto-deducted, and SSS, PhilHealth, Pag-IBIG and withholding tax are computed. Net pay goes to the worker's GCash, Maya or bank. Workers can also withdraw part of what they've already earned before payday, and it's auto-deducted on payday. This is earned wage access (**EWA**).

**Why it's fintech:** moving the money is the product. Wage access and digital payout run on real-time attendance data, instead of a paper process with an app layered on top.

**Revenue:** a small fee per wage-access withdrawal and per payout. As a benchmark, Paywatch charges a flat ₱38 per transfer. *(Source: Rappler.)* Our prices are hypotheses to test in interviews.

**Competitors to name honestly (the panel will ask):** KAMI, Sprout's ReadyWage EWA, BPI Salary On-Demand, and Paywatch. Demand is proven: BPI disbursed ₱1.81 billion through its EWA programs by end-2025. KAMI's pricing is ₱180 per person per month on top of a monthly base fee, built for companies with an HR team. **Our angle:** the micro-employer who has none, priced per transaction instead. *(Re-verify all competitor figures against their sources before the deck: risk R5.)*

### The road from here
1. ~~Lock the concept~~ (done) and an original name ← **name still open**
2. Build the working app (25% of the grade, the critical path) ← **code done (CP-001); deploying**
3. Gather evidence: 3 to 5 quick interviews with local owners and workers (rubric requires your own research; script to follow)
4. Business model: CAC, LTV, break-even, and the Business Model Canvas
5. Proposal: 5 to 8 pages covering all 7 components
6. Deck, 12-minute script, demo flow, and backup recording
7. Q&A prep: BSP vs. SEC, KYC, and RA 10173. Face and biometric data will definitely come up.

---

## 2. Rubric alignment (what we are graded on)

| Criterion | Weight | Where it is built |
|---|---|---|
| Working application | 25% (Module 04 slides say 20%; the Task Guide says 25%, so we follow the Task Guide) | Phases 1 to 6; tools named on a slide and in the proposal |
| Problem & solution | 20% | Phase 8 evidence; Phase 3 to 5 app |
| Business model & numbers | 20% | Phase 9: revenue, CAC, LTV ≥ 3× CAC, break-even, BMC, ask |
| Regulation & compliance | 10% | Phase 7 (in-app) + §6 of this plan |
| Market, funding & team | 10% | Phase 9 (GTM to 1,000 users, ask, team roles, missing capability) |
| Presentation & delivery | 15% | Phases 11 and 12: 12 min + 8 min Q&A, live demo, backup recording |

**Deliverables:** working app link · proposal PDF (5 to 8 pages, all 7 components) · deck PDF · backup recording · individual confidential peer and self evaluation.

---

## 3. Scope (cut lines)

### P0: must exist for the live demo (one end-to-end story)
1. Worker logs in, **clocks in** with selfie + GPS, geofence checked.
2. Owner sees attendance, lates auto-flagged, **approves or rejects OT**.
3. **Payroll run** for a semi-monthly cutoff: gross, late deduction, approved OT, SSS/PhilHealth/Pag-IBIG/withholding, net pay.
4. Worker requests **EWA** mid-cutoff, sees fee and the payday deduction, confirms.
5. **Simulated payout** to GCash/Maya/bank number with reference number.
6. **Payday settlement**: EWA deducted, net remainder paid out, ledger balances.
7. Realistic Philippine data (demo business set in Vigan): real-sounding names, ₱ amounts, no lorem ipsum, no dollars.
8. Consent screen + privacy notice + KYC step (simulated verification, labelled).

### P1: strong if time allows
**Three roles (built, CP-006): platform super admin issues company codes → owner creates a payroll account (one company) → owner invites workers; money locked until the admin verifies the employer.** **Owner self-service onboarding: "+ Add worker" with invite code, multiple workplaces with per-worker assignment and roaming workers, owner sign-up wizard (see checkpoint §1a).** Payslip view, manual attendance correction with audit reason, owner EWA controls (cap, on/off), fee/revenue report, unusual-activity flags, owner dashboard.

### P2: only if everything else is done
Holiday pay rules, PDF payslips, Ilocano/Filipino toggle, offline punch queue, SMS notices.

### Non-goals
Holding customer balances, lending our own capital, real money movement, real facial recognition or liveness, crypto of any kind, deposits or savings products.

---

## 4. Architecture

```
Browser (phone)
  HTML/CSS/JS (ES modules, no build) ── hosted on Vercel (HTTPS required for camera + GPS)
     │ supabase-js (anon key, RLS enforced)
     ▼
Supabase
  Auth (email + password; roles: owner, worker)
  Postgres (tables + RLS + SQL helper functions)
  Storage (private bucket: attendance selfies; signed URLs only)
```

- The **anon key is public by design**; safety comes from correct **RLS**. The service-role key never goes in client code.
- Payroll math lives in one shared module (`js/payroll.js`) with unit-test cases, and results are persisted so the owner can lock a payroll run. Moving it to an Edge Function is a later hardening step.
- **Payout adapter** (`js/payout.js`): interface `createPayout({employee, amount, channel, idempotencyKey})`. The MVP implements `provider = "simulated"`. A real licensed partner plugs in later (research candidates in Phase 7).

### Folder structure
```
/index.html              landing + login
/owner.html              owner app
/worker.html             worker app
/css/app.css             mobile-first styles
/js/config.js            Supabase URL + anon key
/js/supabase.js          client
/js/auth.js  attendance.js  payroll.js  ewa.js  payout.js  consent.js  ui.js
/supabase/schema.sql  rls.sql  seed.sql
/docs/                   plan.md, checkpoint.md, regulatory memo, interview notes
vercel.json
```

---

## 5. Data model (Supabase / Postgres)

| Table | Purpose / key columns |
|---|---|
| `businesses` | name, owner_id, site lat/lng, geofence_m, payroll_cycle, ewa_enabled, ewa_cap_pct, funding_mode (`employer`), kyc_status |
| `profiles` | user_id, role (`owner`/`worker`), business_id, full_name |
| `employees` | business_id, user_id, pay_basis, rate, schedule, payout_channel (`gcash`/`maya`/`bank`), payout_account (masked in UI), kyc_tier |
| `attendance_logs` | employee_id, type (`in`/`out`), ts, lat, lng, within_geofence, selfie_path, late_min, ot_min, status, corrected_by, correction_reason |
| `ot_requests` | attendance_id, minutes, status (`pending`/`approved`/`rejected`), decided_by |
| `payroll_periods` | business_id, start, end, status (`open`/`locked`/`paid`) |
| `payroll_items` | period_id, employee_id, gross, late_ded, ot_pay, sss, philhealth, pagibig, wht, ewa_recovered, net |
| `ewa_requests` | employee_id, amount, fee, earned_to_date, status, requested_at, settled_in_period |
| `payouts` | employee_id, kind (`ewa`/`payroll`), amount, fee, provider, reference, idempotency_key, status |
| `contribution_tables` | agency, effective_from, bracket data (**config, not hardcoded**) |
| `consents` | user_id, purpose, notice_version, granted_at, withdrawn_at |
| `audit_log` | actor, action, entity, before/after, reason, ts |

**RLS rules:** a worker reads and writes only their own rows; an owner only rows in their business; selfie bucket is private and owner-readable by business; `audit_log` is insert-only.

---

## 6. Regulatory map (aligned to the uploaded modules)

Source tags: **[M-x]** = uploaded module. **VERIFY** = not covered by the modules; confirm before the pitch.

| Area | Rule | What it means for us |
|---|---|---|
| **Which BSP regime** | BSP Circular 1166 (2023) EMI rules; Circular 1105 (2020) digital banks; RA 11127 and Circular 1049 (OPS registration); M-2024-046 reopened new non-bank EMI applications from 16 Dec 2024, approval not automatic **[Digital banks & EMI; Regulators & the map]** | We are **not** a bank (no deposits). We avoid being an EMI by **not holding wallet balances**; funds move employer to licensed partner to worker's own GCash/Maya/bank. If we ever hold balances, EMI capital (₱100M small) applies. **VERIFY** whether orchestrating disbursements needs OPS registration. |
| **EWA classification** | Not in any module | Design so EWA is an **advance of already-earned wages**, employer-funded, no interest, no recourse to the worker beyond payroll deduction, flat transparent fee. **VERIFY** with BSP/SEC/DOLE materials whether a flat fee is treated as a finance charge. Reference points from the modules: SEC lending (RA 8556 financing, RA 9474 lending) needs a Certificate of Authority, and lending apps must show corporate info and the full fee schedule, with no borrower harassment (SEC MC 18, 19, 20 (2026)). We follow those disclosure habits anyway and **never access contacts**. NPC's 2021 takedown of four lending apps shows the privacy enforcement risk. The SEC PhiliFintech Innovation Office is the place to ask early. |
| **Consumer protection** | RA 11765 (2022) + BSP Circular 1160 (2022); SEC MC No. 5 (2023) **[Regulators & the map]** | Show fee and total deduction **before** confirm (the module's ₱1,000 + ₱15 = ₱1,015 pattern), fair non-misleading wording, fraud protection, accessible complaints. Built into the EWA confirm screen. |
| **BSP sandbox** | Circular 1153 (2022), apply, evaluate, test 3 to 12 months, exit **[VASP & Sandbox module]** | Fallback if BSP says no rule clearly fits EWA. Not a loophole; AML, privacy and consumer protection still apply. Mention as the contingency, not the plan. |
| **Crypto / VASP** | Circulars 1108, 1153 **[VASP module]** | **Not applicable.** State it in one line so the panel knows we checked. |
| **AML / KYC** | RA 9160 as amended; BSP Circular 1170 (2023) allows e-KYC; BSP Circular 950 (2017); RA 12010 Anti-Financial Account Scamming Act (2024); tiered limits; STR to AMLC within 5 working days **[AML module; Regulators & the map]** | Onboarding KYC for employers (business ID/permit) and workers (government ID + selfie via partner; simulated in demo). **Tier limits** on EWA by KYC level. Compliance officer named. Written STR/escalation procedure. Mule-account pattern (funds in, rapidly out to unrelated accounts) flagged per the AMLC module and AFASA; a **payout-account change cooling-off** before the next withdrawal. The licensed partner is the covered institution for wallet KYC; we own onboarding data quality and unusual-activity flags. |
| **Data privacy** | RA 10173; NPC Circular 16-03 (breach, 72 hours); Circular 2023-04 (consent); Sec. 20 security **[Data Privacy module]** | Privacy notice, granular consent, minimization (GPS only at punch, no continuous tracking), retention limit on selfies, encryption, access control, **DPO**, breach plan. **VERIFY** controller vs processor roles (employer is likely controller; we are processor) and any NPC registration obligations. |
| **Labor / payroll** | SSS, PhilHealth, Pag-IBIG, BIR withholding; DOLE wage-deduction rules | **VERIFY** that deducting EWA recoveries needs written employee authorization; capture it in the consent flow. Contribution rates must come from `contribution_tables` and be checked against current agency schedules. |
| **Corporate form** | RA 11232 (2019): stock corporation with an explicit financial purpose in the Articles **[Regulators & the map]** | Incorporate (or plan to) with the exact activity stated. SEC is the corporate gatekeeper. |
| **AI governance** | BSP M-2026-031 (24 Jun 2026) STARS: Sustainability, Transparency, Accountability, Responsibility, Security **[Module 04]** | MVP makes **no AI decisions** about pay or credit. Any anomaly flags are rule-based, explainable, and reviewed by a human (human **in** the loop for OT and EWA exceptions). We used AI to help build the app and will disclose that honestly. |
| **Technology fit** | Module 04: start with the business problem; blockchain only if trust is the problem | **No blockchain.** One trusted operator can run a database (Postgres); say so in the proposal's Technology component. The technology justification is: no-code/low-code speed, real-time attendance data, RLS security. |
| **Fundraising** | SEC MC No. 14, s. 2019: registered intermediary, ₱10M (any investor) / ₱50M (qualified only), retail caps 5% / 10% of income **[Crowdfunding module]** | If the ask is ₱2M-ish, one legal route is equity crowdfunding through an SEC-registered portal. No unregistered "invest, earn 20%" posts. Present as an option, not a certainty. |

**Pitch line:** *"We never hold your money and never lend our own. The employer's funds move through a licensed partner, and the worker only gets what they have already earned."* (Valid only if the VERIFY items hold.)

---

## 7. Compliance by design (features that must exist in the app)

- **Onboarding:** privacy notice shown and versioned; per-purpose consent (selfie, location, payout details, wage-deduction authorization); consent stored in `consents`.
- **KYC:** employer business details; worker ID number + selfie step; `kyc_tier` gates EWA caps. Demo verification is simulated and labelled as such.
- **Minimization:** location captured only at clock-in and clock-out; selfie stored in a private bucket with a retention window (proposed 90 days, adjustable); payout account masked in UI.
- **Security:** RLS everywhere, HTTPS only, signed URLs for selfies, no secrets in client, audit log on corrections, approvals and payouts.
- **Accountability:** named DPO and compliance officer (team members, student-level is acceptable per the module); one-page breach response (NPC and affected people within 72 hours for serious breaches); simple Privacy Impact Assessment.
- **Consumer protection (RA 11765 / Circular 1160):** fee, amount and total payday deduction shown **before** the worker confirms; fair wording; complaint contact; no hidden charges; no access to contacts or media beyond camera and location at punch.
- **Explainability:** every late deduction, OT amount and statutory deduction shows its formula on the payslip, with a visible path to a human (the owner or support contact).
- **AML:** simple rules flag unusual patterns (e.g. repeated max EWA, new payout account right before withdrawal) and route to the compliance officer.

---

## 8. Payroll and EWA rules (MVP definitions)

- **Cutoff:** semi-monthly (configurable). Pay basis: daily or monthly rate.
- **Late:** minutes after schedule start plus grace, deducted pro-rata from the rate.
- **OT:** minutes beyond schedule end, paid only when **approved**, at a configurable multiplier (default 125% as a placeholder; **VERIFY** against current DOLE rules).
- **Statutory deductions:** SSS, PhilHealth, Pag-IBIG, withholding tax computed from `contribution_tables`. **The rates in my notes may be stale. Load current official schedules into the table and cite them.**
- **EWA available** = (earned to date in the open cutoff − estimated deductions − prior EWA) × cap % (employer-set, default 50% as a placeholder). Minimum and maximum per request set by the employer.
- **Fee:** flat per withdrawal (hypothesis, to be tested; benchmark ₱38). Shown up front. No interest.
- **Settlement:** on payday, EWA principal is recovered from net pay and the remainder is paid out. Invariant to test: `gross − deductions − EWA recovered = net paid out`.
- **Idempotency:** every payout carries a key so a double-tap cannot pay twice.

---

## 9. Build phases (tracked in `progress.xlsx`)

| # | Phase | Output |
|---|---|---|
| 0 | Concept & setup docs | Locked concept, name, roles, deadline confirmed |
| 1 | Project foundation | Supabase + Vercel + repo, scaffold, auth with roles |
| 2 | Database & security | Schema, RLS, seed data (demo business) |
| 3 | Attendance | Selfie + GPS clock-in, geofence, owner review, OT approval |
| 4 | Payroll engine | Rules, computation + tests, payroll run, payslip |
| 5 | EWA & payout | EWA flow, employer controls, simulated payout, settlement, fee ledger |
| 6 | Owner dashboard, QA & deploy | Dashboard, mobile polish, production deploy, RLS tests, phone smoke test |
| 7 | Compliance by design | KYC, consent, privacy artifacts, AML flags, regulatory memo |
| 8 | Evidence & research | 3 to 5 interviews, synthesis, market size, competitor matrix |
| 9 | Business model & funding | Revenue, CAC/LTV/break-even, BMC, first-1,000-users plan, ask, team |
| 10 | Written proposal | 5 to 8 page PDF, all 7 components |
| 11 | Deck, demo & pitch | Deck PDF, 12-minute script, demo flow |
| 12 | Q&A prep & backup | Backup recording, Q&A bank, rehearsals, peer evaluations, final submission |

**Critical path:** 1 → 2 → 3 → 4 → 5 → 6 (the app is 25% and everything else demos it). Phases 8 and 9 can run in parallel with the build because they are different people's work.

---

## 10. Q&A bank (seed questions; expand in Phase 12)

1. Is EWA a loan? Who funds it? Are you a lending company?
2. BSP or SEC: which regulator and which licence? Do you need to be an EMI?
3. Where is the money held while in transit? Who is the covered institution for AML?
4. How do you do KYC for a worker with no smartphone ID? PhilSys, e-KYC under Circular 1170?
5. What do you do with face and GPS data? Consent, retention, DPO, breach in 72 hours?
6. Why not KAMI, Sprout, BPI or Paywatch?
7. What stops a worker from clocking in for a friend (buddy punching)?
8. What if the employer does not fund the advance, or the worker quits before payday?
9. Show one customer making money (CAC, LTV, break-even).
10. What is the one capability the team is missing?

---

## 11. Sources used for this plan

Uploaded modules: *The Regulators and the Map* (BSP, SEC, NPC, AMLC), *Module 04: Emerging Technologies*, *Virtual Assets & the BSP Sandbox*, *AML / KYC*, *Data Privacy*, *Digital Banks vs. E-Money Issuers*, *SEC Crowdfunding*, *Final Project Task Guide*. Known inconsistencies in the modules: GCash's EMI entity is spelled "G-Xchange" in one deck and "G-Exchange" in another (BSP listing uses G-Xchange); use the BSP spelling. Competitor and benchmark figures come from the project brief and need re-verification.

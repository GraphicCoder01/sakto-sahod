# CHECKPOINT.md: Living status and handoff

> Update this file at the end of every work session. Paste it (with `plan.md`) at the start of a new chat so work resumes without re-explaining.

**Project:** Earned-Wage Payroll App for Micro-Employers (nationwide; launch market Ilocos Sur) · Module 6 Final Project, SLU
**Stack:** Vercel + Supabase + HTML/CSS/JS (no build step)
**Last updated:** 8 Dec 2026 · **Checkpoint:** CP-001 (P0 app code written and tested locally; not yet deployed)
**Due:** 9 Dec 2026 (see risk R1)

---

## 1. Where we are

| Item | State |
|---|---|
| Concept | Locked |
| Name | **Not locked.** Code uses "Sahod Sakto" (EWA feature: "Sahod Agad"); change `APP_NAME` / `EWA_NAME` in `js/config.js` and the `<title>` tags |
| `plan.md` | Done |
| `progress.xlsx` | Updated to CP-001 (code tasks marked Done or In progress) |
| App code (Phases 1 to 5, most of 6 and the in-app part of 7) | **Written.** SQL tested against a local Postgres 16 with Supabase stubs; UI driven end to end in headless Chrome with zero console errors; payroll unit tests pass |
| Supabase project / Vercel project / GitHub repo | **Not created** (needs the team's accounts; steps in `README.md`, ~20 min) |
| Real-phone test (camera + GPS over HTTPS) | Not done |
| Interviews, business model, proposal, deck | Not started |

**Current phase:** 6 (deploy + phone test). In parallel: 7.4 memo, 8, 9, 10, 11.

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
| D12 (new) | **Scope is nationwide**; Ilocos Sur is the launch market and demo data. Rates, schedules, geofence and location are per business/worker, so no code is region-specific | Bigger market for the pitch; one focused channel still satisfies the GTM rubric |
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

1. Confirm slot, deadline, team roles; pick the name (or keep "Sahod Sakto").
2. Follow `README.md`: Supabase project → 4 demo users → run 4 SQL files → paste URL + anon key in `js/config.js` → GitHub → Vercel.
3. Real-phone test: Liza onboarding + clock-in; Ramon withdrawal; owner payroll lock + pay out.
4. Record the backup screen capture of the README demo script.
5. In parallel: interviews (Phase 8), numbers + BMC (Phase 9), regulatory memo (7.4), proposal (10), deck (11).

---

## 5. What I need from the team

1. Slot and real deadline.
2. Team roles; names for compliance officer and DPO (update in `seed.sql`, business row).
3. App name decision.
4. Confirmation that a hand-coded stack is acceptable (guide says no-code is "allowed and encouraged").

---

## 6. Resume prompt (paste into a new chat)

> I'm building the EWA payroll app for micro and small employers across the Philippines (launch market Ilocos Sur) (see attached `plan.md`, `progress.xlsx`, `checkpoint.md`). Stack: Vercel + Supabase + HTML/CSS/JS. We are at checkpoint CP-001: app code is written (repo zip attached if needed). Continue with section 4. Keep it aligned to plan.md section 6 and mark anything unverified as VERIFY.

---

## 7. Repo map

```
index.html  worker.html  owner.html  privacy.html  vercel.json  README.md
css/app.css
js/config.js supabase.js auth.js ui.js consent.js attendance.js ewa.js payout.js payroll.js payslip.js worker.js owner.js
supabase/schema.sql functions.sql rls.sql seed.sql
tests/payroll.test.mjs
docs/plan.md checkpoint.md
```

## 8. Change log

| Checkpoint | Date | Change |
|---|---|---|
| CP-000 | 8 Dec 2026 | Created plan.md, progress.xlsx, checkpoint.md. No code. |
| CP-001 | 8 Dec 2026 | Wrote the full P0 app plus several P1 items (payslip formulas, attendance correction with audit, EWA settings, fee ledger, AML flags + cooling-off, KYC tiers, owner dashboard). Verified: SQL on local Postgres 16, payroll tests (10 groups incl. 2,000-case invariant), headless-Chrome walkthrough of every screen. Loaded 2026 statutory rates with sources. Added decisions D7 to D11, risks R9 and R10. |
| CP-002 | 8 Dec 2026 | Deployed to sakto-sahod.vercel.app; full demo passed on the live site and on an Android phone. Scope nationwide (D12). Migration 002: owner can edit clock-in **and** clock-out, add a missed punch ("Manual entry"), mark an outside punch as checked (location kept), set the workplace from their phone's GPS with a radius; 50 m GPS-error tolerance; helper functions and `write_audit` no longer callable directly by users (closed a hole where any signed-in user could write audit entries). |

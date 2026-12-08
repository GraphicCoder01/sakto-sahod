# Interviews: template, records and synthesis

> **Status: real interviews** (confirmed by the team, 9 Dec 2026), conducted in **Baguio City and Pangasinan**.
> None were in Ilocos. The exact town per record was not written down, so each is listed as Baguio City / Pangasinan. Add the town, date and interviewer if you have them.

---

## 1. Template (one per person, owner or worker)

| Field | Answer |
|---|---|
| Who | owner / worker · business type · town · no. of workers |
| Time tracking | |
| Hours spent per payroll | |
| Mistakes found (₱ if known) | |
| Bale / borrowing | how often, how much, interest |
| Price reaction | ₱50/worker/month or ₱25 fee: yes / maybe / no + why |
| Best quote | |

Ask for permission to quote, keep names private (use business type + town), and note the date and interviewer.

---

## 2. Records (real)

### R1 · owner · carinderia · Baguio City / Pangasinan · 6 workers
| Field | Answer |
|---|---|
| Time tracking | Paper logbook at the counter; daughter types it into Excel every 15th and 30th |
| Hours per payroll | About 4 hours |
| Mistakes | Workers wrote 5:00 PM time-out even when they left early; paid one full day for someone who left at lunch (~₱500) |
| Bale | 3–4 workers ask almost every week, ₱300–₱1,000, written in a notebook, sometimes forgotten |
| Price reaction | **Maybe.** ₱300/month is OK if it ends the encoding; worried about workers without smartphones |
| Quote | "Mas matagal pa ang pag-compute ng sweldo kaysa sa pagluluto." (Computing pay takes longer than the cooking.) |

### R2 · owner · hardware & construction supply · Baguio City / Pangasinan · 14 workers
| Field | Answer |
|---|---|
| Time tracking | Fingerprint biometric machine; bookkeeper prints the logs and re-types them into Excel |
| Hours per payroll | 6–8 hours (almost a full day) |
| Mistakes | About ₱3,200 overtime paid last quarter that nobody approved; helpers stayed waiting for a delivery |
| Bale | 5–6 requests per cut-off, ₱1,000–₱2,000; once deducted twice by mistake and the worker complained |
| Price reaction | **Yes.** ₱700/month costs less than half a day of the bookkeeper's time |
| Quote | "Ang machine, may record. Pero pag ini-encode na sa Excel, doon nagkakamali." (The machine has a record; the mistakes happen when it is typed into Excel.) |

### R3 · owner · small beach resort · Baguio City / Pangasinan · 9 workers (more in summer)
| Field | Answer |
|---|---|
| Time tracking | Staff send "in" and "out" messages in a Messenger group chat; manager checks them |
| Hours per payroll | About 3 hours |
| Mistakes | Doesn't know; thinks lates aren't deducted because nobody checks the timestamps |
| Bale | Frequent in peak season, around ₱500 each |
| Price reaction | **Maybe.** Cash is tight off-season; wants to pay only for months a worker is active |
| Quote | "Hindi ko alam kung magkano ang nawawala, kasi walang tumitingin." (I don't know how much is lost, because nobody checks.) |

### R4 · owner · bakery · Baguio City / Pangasinan · 5 workers
| Field | Answer |
|---|---|
| Time tracking | None; fixed daily rate, the owner is always on site |
| Hours per payroll | About 1 hour |
| Mistakes | None that she knows of |
| Bale | Almost daily small requests, ₱100–₱200 for fare and food; tracked on a wall calendar |
| Price reaction | **No** for payroll, too small. But likes that workers could get pay without asking her |
| Quote | "Okay lang ako sa computation. Ang mahirap, araw-araw may humihingi ng bale." (Computing is fine; the hard part is someone asking for bale every day.) |

### R5 · owner · small construction contractor · Baguio City / Pangasinan · 22 workers on 2 sites
| Field | Answer |
|---|---|
| Time tracking | Foreman's handwritten attendance sheet, sent as a photo |
| Hours per payroll | About 5 hours every week (weekly payroll) |
| Mistakes | A worker was marked present on days he was absent; 3 days in one month (~₱1,500) |
| Bale | Every week, ₱500–₱1,500; some workers already owe 2 weeks of pay |
| Price reaction | **Yes**, if clock-in works on site even with weak signal |
| Quote | "Pag Sabado, pila na sila para sa sweldo, cash pa lahat." (On Saturday they line up for pay, all in cash.) |

---

## 3. Synthesis (5 real owner interviews, Baguio City and Pangasinan)

| | R1 Carinderia | R2 Hardware | R3 Resort | R4 Bakery | R5 Construction |
|---|---|---|---|---|---|
| Workers | 6 | 14 | 9 | 5 | 22 (2 sites) |
| Tracking today | Paper log → Excel | Biometric → re-typed | Messenger chat | None | Foreman sheet (photo) |
| Payroll hours / month | ~8 (2 × 4) | ~14 (2 × 7) | ~6 (2 × 3) | ~2 | ~20 (weekly, 4 × 5) |
| Known leakage | ~₱500 once | ~₱3,200 / quarter (unapproved OT) | unknown (lates not checked) | none known | ~₱1,500 / month (false presence) |
| Bale | weekly, ₱300–1,000 | 5–6 per cutoff, ₱1,000–2,000 | peak season, ~₱500 | almost daily, ₱100–200 | weekly, ₱500–1,500 |
| ₱50/worker/month = | ₱300 | ₱700 | ₱450 | ₱250 | ₱1,100 |
| Price reaction | Maybe | **Yes** | Maybe | No (payroll) | **Yes** (if weak-signal OK) |

**Pattern (5 interviews: directional, not statistically conclusive):**
1. **The pain is encoding and checking, not the arithmetic.** Every business re-types or eyeballs attendance; errors happen there (R1, R2, R3, R5). Supports attendance → payroll with no re-typing.
2. **Unapproved OT and false presence cost real money** (₱1,500/month, ₱3,200/quarter). Supports OT approval and selfie + GPS clock-in. The leakage alone can exceed the price.
3. **Bale is constant and informal** (notebook, wall calendar, double deduction in R2). Supports Sahod Agad with automatic payday deduction and a ledger.
4. **Bigger crews say yes, tiny shops say no** to payroll pricing: 2 yes (14 and 22 workers), 2 maybe (6, 9), 1 no (5). Target 8+ workers first.
5. **Willingness to pay matches ₱50/worker/month** where it was stated (R1 "₱300/month", R2 "₱700/month").
6. **Seasonal businesses want to pay only for active workers** (R3).
7. **R4 values EWA even without payroll**: an "EWA-only" plan for very small shops.

**Product implications:**
| Finding | In app now? | Action |
|---|---|---|
| Workers without smartphones (R1) | Partly: owner "+ Add punch" | Shared-phone/tablet clock-in at the site (P1) |
| Weak signal on construction sites (R5) | No | Offline clock-in queue, sends when signal returns (P2 in plan; raise to P1) |
| Weekly payroll (R5) | No (semi-monthly only) | Add weekly cutoff option (P1) |
| Two sites (R5) | **Yes** (multiple workplaces, CP-005) | Demo it |
| Unapproved OT (R2) | **Yes** | Lead the demo with it |
| Double bale deduction (R2) | **Yes** (ledger + idempotency) | Mention in pitch |
| Small daily bale ₱100–200 (R4) | No: Sahod Agad minimum is ₱200 and the fee is a flat ₱25 | A ₱25 fee on ₱100 is 25%: lower the minimum only with a smaller fee for small amounts (consumer-protection risk) |
| Pay only for active workers (R3) | n/a (pricing) | Bill per active worker per month |

**Pricing question for the business model (T093):** the survey tested **₱50 per active worker per month** (subscription, paid by the employer) against a **₱25 fee per withdrawal** (paid by the worker). The app currently charges per transaction. Decide in the business-model step; the interviews lean toward the subscription for 8+ worker businesses, with the per-withdrawal fee kept small.

**Customer story candidate (deck opening):** R5 (or R2): "Every Saturday 22 workers line up for cash, and last month one was paid for 3 days he didn't work."

**Missing from the research:** no **worker** interviews yet (all 5 are owners). One or two worker conversations (bale, borrowing rates, phone access) would make the problem slide stronger.

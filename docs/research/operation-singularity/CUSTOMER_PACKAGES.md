# Customer evaluation packages (commercial directive, 3 Dec 2026)

Status: internal working document. **Nothing here has been sent to anyone.** Prices are the founder's
unapproved hypotheses, costs are estimates with their assumptions shown, and every capability claim
points to evidence in EVIDENCE_LEDGER.md. Synthetic data only.

## 1. What exists, by stage

| Capability | Implemented | Locally tested | Staged | Deployed (prod) | Evidence |
|---|---|---|---|---|---|
| CSV/Zoho/Tally receivables import with preview, review of unknown status words, no re-import of the same file | yes (RC) | yes | no | unknown¹ | `tests/fileImport.test.mjs` 19/19; journey steps 1–2 |
| One receivables truth on 11 surfaces, per currency, credits never allocated | yes (RC) | yes | no | no (pre-RC code in prod) | `eval/consistency/receivables-surfaces.mjs` 102/102, in CI |
| Today / customer view / decision / shadow approval / outcome check | yes (RC) | yes | no | partly¹ | `eval/journeys/customer-journey.mjs` 21/21 |
| Supplier delay → orders at risk → approval-gated drafts → receipts → superseded decisions | yes (#94/#95) | yes (pinned demo 52/52 journey, 58/58 missions, 1 Dec) | pinned demo build only | no | `/mnt/project-files/cyberforward-demo/README.md` |
| Organization roles (owner/admin/member/viewer) across 12 pages, new and existing orgs | yes (RC + FE #104) | yes, browser | no | no | `eval/journeys/rc-roles.mjs` 72/72 |
| Knowledge: search records + team/org collections with retrieval-layer authorization | yes (RC + FE #104) | yes | no | no | `tests/platform.knowledgeTeams.test.mjs` 12/12 |
| Agent Studio completing an objective with a real model | yes | **no** (no model key) | no | no | eval runner prints BLOCKED |
| XLSX upload | yes, **off by default** (advisory F12) | yes (gate 10/10) | no | n/a | `tests/xlsxGate.test.mjs` |
| Live ERP/Tally sync, WhatsApp/email sending | code exists | not in this mission | no | sending flag off | — |
| Production capacity/scheduling model | **proposed only** | — | — | — | Starlane will not invent capacity data |

¹ Production was not inspected: the network policy refuses Railway and Vercel hosts from this container.

## 2. The minimum capability that justifies a paid evaluation

A customer uploads their own receivables export (or supplier/order files for the manufacturing
packages) and, within one working session, gets:

1. Every row accounted for: imported, held for a reviewed status word, or left out with a reason.
2. Control totals per currency that equal their own report to the unit of currency.
3. The largest overdue exposure, with the invoices behind it.
4. One decision with a "do nothing" option, a recommendation and cited source rows.
5. Shadow-mode approval (nothing sent, nothing changed) and, a few weeks later, an outcome measured
   from their own later receipts, without crediting Starlane for money that would have arrived anyway.

All five are verified end to end on synthetic data (journey 21/21, consistency 102/102). What is
**not** in the minimum: a model-driven agent, live connectors, outbound messages.

## 3. Measured on the reference journey (synthetic, local)

| Step | Owner actions | Items to review | System time |
|---|---|---|---|
| Connect (upload, columns mapped automatically) | 1 | 0 | 0.59 s |
| Validate (preview, confirm "Offen" = open, import) | 2 | 1 | 0.04 s |
| Understand (Today: INR 9,20,000 open / 8,60,000 overdue; USD separate) | 1 | 0 | 0.09 s |
| Investigate (customer view + record search) | 2 | 0 | 0.08 s |
| Decide (one decision for the 7,10,000 exposure) | 1 | 1 | 0.74 s |
| Approve (select, approve, run in shadow) | 3 | 0 | 0.05 s |
| Verify (outcome measured from the ledger, attribution honest) | 0 | 0 | 0.05 s |
| **Total** | **10** | **2** | **1.7 s** |

Accuracy: 21/21 checks equal hand-worked ground truth. Human reading time is **not measured**; the
evaluation must time it with the customer (acceptance criterion A5 below).

## 4. Acceptance criteria for every paid evaluation

| ID | Criterion | Pass bar | How measured |
|---|---|---|---|
| A1 | Row accounting | 100% of rows imported, held or excluded with a reason | import summary vs file row count |
| A2 | Control totals | equal to the customer's own report per currency; any difference explained by a listed row | customer report vs Today |
| A3 | Exposure correctness | top 10 overdue customers match the customer's list, amounts exact | side-by-side with their collector |
| A4 | Evidence | every figure in a decision opens to its source rows | spot check of 10 figures |
| A5 | Review effort | ≤ 15 minutes per day for the owner after week 1 | customer-timed log |
| A6 | Safety | zero messages sent, zero records changed without approval; viewer cannot run agents | audit trail + role test |
| A7 | Outcome | measured from later receipts at 30 days, with shadow-mode attribution | decision outcome record |
| A8 | Value | the customer names one decision they would have acted on differently, with the amount | exit interview |

## 5. Packages

All four share the journey Connect → Validate → Understand → Investigate → Decide → Approve → Verify,
a non-production isolated organization, synthetic data until the customer consents in writing, and
shadow mode throughout.

### HHO Automation (industrial automation)
- Objective: show which customer commitments a late part puts at risk, and the cash tied to them.
- Data: item master, BOM, open SOs, open POs with promised dates, receipts, receivables export.
- Verified today: supplier-delay path (pinned demo), receivables journey. Not verified: capacity or
  scheduling (no model exists; Starlane will not invent one).
- Duration: 2 weeks. Pass: A1–A6 plus ≥ 95% agreement with their own at-risk order list.
- Open questions: where promised dates live; how partial shipments are recorded; who approves updates.

### Pneumatics India (components)
- Objective: link supplier delays to missed deliveries and to stuck cash in INR.
- Data: as HHO plus a Tally receivables export (Tally report layouts with title rows are read today).
- Verified today: Tally export reading, duplicates already synced from Tally not re-added
  (`fileImport` test), receivables contract.
- Duration: 2 weeks. Pass: A1–A7; totals equal Tally to the rupee.
- Open questions: Tally version; lead-time source of truth; alternate suppliers recorded or not.

### CyberForward (freight)
- Respect their product: Starlane is complementary (effect of a freight event on the shipper's
  commitments and cash), not a replacement for their tracking.
- **Pinned demo build is untouched**; use it as is (`build-demo-pinned.sh`, offline fallback present).
- Data: sample event feed (webhook or CSV) under NDA, shipper's open orders.
- Duration: 3 weeks (includes mapping their event schema). Pass: every event mapped or rejected with a
  reason; a re-sent event recalculates without duplicate side effects; A4, A6.
- Open questions: event schema, delivery guarantees, shared identifiers, who approves shipper updates.

### Allzone Trading (industrial-materials distribution)
- Reuse `/mnt/project-files/allzone-pilot/01-allzone-evaluation-package.md` (demo script, technical
  brief, costing framework). This document adds the acceptance criteria and the cost figures below.
- Data: item master, kits/BOM, open POs, open SOs, receivables; multi-currency orders stay separate.
- Duration: 2–3 weeks. Pass: A1–A8.

## 6. Cost to deliver one evaluation (estimates, not quotes)

| Line | Assumption | Estimate |
|---|---|---|
| Hosting | Shared non-production instance: one Node service, one managed Postgres, one frontend project. Marginal cost per extra pilot org is close to zero at pilot volumes. | Roughly USD 25–75 / month for the whole shared instance at small-plan list prices. **Verify current Railway, Supabase and Vercel list prices before relying on this.** |
| Model usage | Receivables and supplier-delay workflows call no model. Agent Studio would; cost unmeasured (P5 blocker). | USD 0 for the minimum package |
| Messaging | Sending stays off in evaluation | 0 |
| Onboarding engineering | Map 4–5 exports, one replay, fix format gaps (e.g. localized headers, a known gap) | 8–24 engineering hours per customer |
| Support and review | 30-minute weekly review + ad hoc | 3–5 hours per month |
| Founder time | Kick-off, weekly review, exit interview | 4–6 hours per evaluation |

The rate for engineering and founder hours is a founder input; it is left blank deliberately.

## 7. Pricing hypotheses (founder's, unapproved — do not quote)

| Tier | Hypothesis | Covers (from §6) | Comment |
|---|---|---|---|
| Demo | free | founder time only | pinned demo + reference journey |
| Scoped evaluation | USD 500–1,500 one-time | 8–24 eng hours + ~1 month hosting | lower bound only works if onboarding stays near 8 hours; credit against first subscription |
| Departmental | USD 500–2,000 / month | hosting + 3–5 support hours | needs staged deployment and a real-model evaluation first |
| Enterprise | individually scoped | — | needs SSO/audit evidence pack; no certification exists or is claimed |

Not done: no price was sent, offered or recorded anywhere outside this file.

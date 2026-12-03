# Customer evaluation readiness

> Superseded in part on 3 Dec 2026 by CUSTOMER_PACKAGES.md (capability stages, minimum paid-evaluation
> capability, acceptance criteria, measured journey, costs, pricing hypotheses). The per-customer notes
> below still apply.

These are prospective customers or collaborators, not deployments or paying accounts. Nothing here
was sent to anyone. Figures about Starlane are limited to what EVIDENCE_LEDGER.md supports.

## What can be shown today (synthetic data, local build)
| Workflow | Status | Evidence |
|---|---|---|
| Import products/BOM/POs/sales orders from CSV → supplier delay → affected orders → approval-gated drafts → receipts → reconciliation → outcome | Demonstrable on the pinned CyberForward build | `/mnt/project-files/cyberforward-demo/README.md`: journey 52/52, missions 58/58 (prior run, 1 Dec) |
| Receivables per currency with duplicates/credits/cancelled handled | Demonstrable on this mission's RC | E1/E2 |
| Agent Studio completing an open objective with a real model | **Not demonstrable** | real-model eval BLOCKED |
| Live ERP connector, real WhatsApp/email sending | **Not demonstrable** | not verified / flag off |

Pinned CyberForward demo: untouched. Its script checks out fixed SHAs (#94 `696587c`, #95 `995682e`,
FE #101/#102) that this mission did not modify, and its offline fallback is in the same folder.

## Common evaluation journey (2 weeks, shadow mode)
1. Scope (1 workflow, 1 site). 2. Isolated organization on a non-production instance. 3. Customer
exports (CSV/XLSX; Tally/Zoho/QBO where they use them). 4. Confirm mappings in the import preview.
5. Reconcile control totals against the customer's own report (count, per-currency sums) — pass bar:
exact match or every difference explained by a listed row. 6. Define one objective. 7–9. Run, inspect
sources, review recommendation. 10. Confirm a viewer cannot run agents and every external action waits
for approval. 11. Re-import changed data; check the decision is recalculated and old drafts withdrawn.
12. Verify outcome against later receipts. 13. Record minutes of setup, review time, model tokens.
14. Compare with how the same question is answered today (time, who, error found).

## HHO Automation
- Problem hypothesis: production/order exceptions are found late; nobody sees which customer
  commitments a late part puts at risk.
- Proposed workflow: open sales orders + BOM + open POs → a late PO line → orders at risk with
  quantities and dates → approval-gated customer updates.
- Verified today: the supplier-delay path on synthetic data (prior journey). Not verified: production
  scheduling/capacity data (Starlane has no capacity model; it will not invent one).
- Data needed: item master, BOM, open SOs, open POs with promised dates, receipts.
- Limits: no MES/ERP live connection verified; capacity, penalties and contract terms are unknown
  unless supplied.
- Duration: 2 weeks shadow. Success: ≥95% of their own "at-risk orders" list matched, every Starlane
  flag traceable to source rows, review effort < 15 min/day.
- Questions: Which system holds promised dates? How are partial shipments recorded? Who approves
  customer communication?
- Next step: request one month of anonymised exports.

## Pneumatics India
- Problem hypothesis: supplier delays on components cascade into missed customer deliveries and
  stuck cash.
- Workflow: as HHO, plus receivables per customer (INR) to show cash at risk alongside delivery risk.
- Verified today: supplier delay + receivables contract (INR, partials, credits, duplicates).
- Data: item master, BOM, POs, SOs, receipts, Tally receivables export.
- Limits: Tally live sync not exercised here; inventory reservations not modelled beyond stock ledger.
- Duration: 2 weeks. Success: control totals match Tally to the rupee; at-risk orders agree with
  their planner's list; zero unapproved outbound messages.
- Questions: Tally version and export format? Lead-time source of truth? Alternate suppliers recorded?
- Next step: Tally receivables export + one supplier-delay incident from the last quarter to replay.

## CyberForward (freight)
- Respect: they already track freight events; Starlane would be complementary, not a replacement.
- Problem hypothesis: freight exceptions are visible, but their effect on the shipper's customer
  commitments and cash is not.
- Workflow: their shipment event (delay) → our supplier-delay decision on the shipper's orders →
  evidence → governed resolution (approval-gated drafts) → outcome verification.
- Verified today: the pinned demo journey on synthetic Nirmal Pumps / Kestrel Fasteners data.
- Data: a sample of their event feed (webhook or CSV), shipper's open orders.
- Limits: no live integration with their platform; webhook ingestion is implemented but unverified
  against their payloads.
- Duration: 3 weeks (includes mapping their event schema). Success: every event mapped or rejected
  with a reason; recalculation correct on a re-sent event; no duplicate side effects.
- Questions: event schema and delivery guarantees (at-least-once?), identifiers shared with shippers,
  who at the shipper approves updates.
- Next step: their sample payloads under NDA; run the replay offline.

## Allzone Trading (industrial-materials distribution)
- Existing package: `/mnt/project-files/allzone-pilot/01-allzone-evaluation-package.md` (demo script,
  technical brief, pilot proposal, costing framework for founder approval). Reuse it.
- Supported formats today: CSV/XLSX upload with preview; Tally/Zoho/QBO connectors (code merged
  earlier on main via #77; live vendor verification not done in this mission).
- Setup: isolated org, 4 files (item master, BOM/kits, open POs, open SOs), mapping review.
- Commercial: indicative scoping only after founder approval of the costing framework; no price
  quoted here.
- Data handling: synthetic until they consent; then non-production instance, deletion on request
  (privacy erasure exists in #88, flag-gated, not verified here).
- Next step: founder decides pricing frame; then request real exports.

## Eight-minute demonstration
Use the pinned CyberForward build (rebuild with `build-demo-pinned.sh`, rehearse with
`npm run demo:real-pilot:journey`, fallback `offline-fallback.html` + mp4). Optional 1-minute addition
from this mission, local only: run `node eval/ai-agents/mission-intl.mjs --probe` on the RC to show five
currencies kept apart and the before/after numbers from E1. Do not show Agent Studio answering with a
model until the real-model evaluation has run.

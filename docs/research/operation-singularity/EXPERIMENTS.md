# Experiments

All data synthetic. Ground truth is computed by hand or by independent plain code from fixture
arrays, never by the code under test. "Before" = integrated build before mission commits
(`lib/finance/receivables.js` and `lib/platform/tools.js` as on #98 / #86).

## E1 — Can Agent Studio's receivables tool answer an unfamiliar multi-currency mission?
- Hypothesis: the deterministic tool layer, not the model, is the first failure point for a
  multi-currency treasury question.
- Fixture: `eval/ai-agents/mission-intl.mjs` (Lumen Components Pte Ltd, Singapore; AED/EUR/INR/SGD/USD;
  a duplicate import, a cancelled bill, a credit note, a fully paid bill, two partial payments).
- Measure: of the 19 facts the mission needs (per-currency overdue ×5, per-customer overdue and
  outstanding ×10, cancelled excluded, no mixed total, plus two System C checks: overdue in SGD at the
  memo rates and the largest exposure), how many are correct **in the tool output itself**.
- Command: `PGSSLMODE=disable DATABASE_URL=postgres://…local… node eval/ai-agents/mission-intl.mjs --probe --label=<x>`

| | Facts correct | Notes |
|---|---|---|
| Before | **0 / 19** | one `outstanding` 6,534,900 adding AED+EUR+INR+SGD+USD; Cascade overdue 136,500 (duplicate) vs truth 73,250; Harbourfront 27,600 (credit ignored) vs 23,000; Kestrel (cancelled) listed; customer rows had no currency |
| After | **19 / 19** | System C (same tool output × memo FX by plain code, no model) reproduces overdue SGD 378,070 and largest exposure Cascade Robotics |

Raw: `evidence/mission-intl-probe-baseline.json`, `evidence/mission-intl-probe-after-fix.json`.
Limitation: this measures whether the facts are available and correct, not whether a model uses them.
System A/B comparison with a model: BLOCKED (no key).

## E2 — Unseen businesses through the shared receivables contract
- Hypothesis: the #98 contract is correct for Indian INR ledgers but not for unfamiliar businesses.
- Probe: 8 edge cases (`/tmp` probe, now encoded as `lib/finance/receivables.intl.test.mjs` + the
  existing suite): CJK names, Arabic names, customer_id vs name, KWD 3 decimals, JPY 0 decimals,
  DD/MM date, missing amount, missing currency.

| | Before | After |
|---|---|---|
| Edge-case probe | **1 / 8** (only JPY) | **8 / 8** |
| Unseen-business tests (European manufacturer EUR; North American distributor USD+CAD; Asian manufacturer CNY/JPY/KWD) | 0 / 4 test groups | 4 / 4 |
| Existing contract tests | 17 / 17 | 18 / 18 (kept backward-compatible `rowBalance` units) |

Specific before-failures: two Chinese customers sharing invoice number INV-001 were merged into one
and counted once; two Arabic customers likewise; two different "Summit Supply Co." with different
`customer_id` were merged; KWD 1,234.567 − 0.001 lost the fils; "03/11/2026" was parsed US-style
by `Date.parse` (or, for 15/10/2026, became "not overdue"); a blank amount became 0; a blank currency
was silently INR.

## E3 — Do the financial surfaces agree?
- Command: `node eval/consistency/receivables-surfaces.mjs` (local DB).
- Same 5-row ledger (duplicate, credit note, ambiguous date across USD/SGD/INR).

| Surface | USD outstanding | SGD overdue | INR overdue |
|---|---|---|---|
| Hand truth | 1,000 | 1,700 | unknown |
| Shared contract (Ask Starlane, Agent Studio after fix) | 1,000 | 1,700 | 0 + 5,000 "overdue unknown" |
| #93 read model (`rm_receivables_*`) | **2,000** | **2,000** | 0 (reported as current, with `undatedInvoices: 1`) |

Result: material inconsistency confirmed; not fixed in this mission (flag-gated surface; see NEXT_ACTIONS).

## E4 — Collections Mission targeting with non-Latin names
- `lib/features/missions.js` `planDraft({ customer: '上海精密机械' })` before: key "" matched every
  CJK-named customer's overdue invoices. After: only that customer's; a name with no letters matches
  nobody and returns an error. Encoded in `lib/features/features.test.mjs` (64/64).

## E5 — Eval harness plumbing (no model)
- `node eval/ai-agents/run.mjs --mock`: 29/29 cases executed end to end through the real server with
  a canned model; graders passed 7/29 (adversarial refusals and recovery cases a canned answer can
  satisfy) and failed the rest. This proves the graders can fail; it is **not** an intelligence score.

## Not run (and why)
| Planned | Status |
|---|---|
| Real-model 29 cases, ×3 critical repeats | BLOCKED: no `GEMINI_API_KEY` |
| System A (raw data to model) vs B (Starlane tools) | BLOCKED: same |
| Phase 5 concurrent-change / duplicate-execution tests on the integrated build | covered by existing suites in RC (decisions.*, platform.engine); no new experiment |
| Import-mapping accuracy on the three unseen datasets via the CSV importer | NOT TESTED (contract-level only) |

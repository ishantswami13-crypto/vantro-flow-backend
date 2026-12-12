# Titan Phase 2–3: semantic continuity and the drift benchmark

Synthetic data only (the Veyra generator). No language model involved. Validated reuse is **not wired into any product path**. `continuity.review()` is called only by the benchmark harness, and `compileWorkspace` applies `requireReview` only when a caller passes it. Automatic reuse for client data stays off until someone explicitly reviews it.

## What was built

- **`lib/intelligence/continuity.js`**: compares a new import against the profile of the last confirmed import. It looks at record-level continuity, matching continuing records by their key columns and checking what changed in each bound column. The signals are:
  - mass change;
  - a common multiplicative factor;
  - a renamed identity;
  - changed dates on continuing records;
  - new category, unit or currency values;
  - the receivables mapping checked over continuing bills (party, amount, date, due), plus date-part > 12 evidence;
  - any difference in a policy;
  - supplier names that normalise to the same name.
- **States**: CONFIRMED, INFERRED, UNCERTAIN, CONFLICTING, STALE, REQUIRES_REVIEW. There are no confidence percentages.
- **What does not establish continuity**: distribution profiles (p50, distinct counts) are reported but never establish it. A column name, a data type or a matching profile is not enough either. Two examples:
  - a column a person confirmed that has disappeared becomes STALE and is not carried to a look-alike column;
  - too few continuing records gives UNCERTAIN.
- **`model.requireReview()`**: reopens an assertion as NEEDS_CONFIRMATION with DRIFT evidence, so strict materialization blocks until a person answers. It also records DRIFT when discovery had already reopened the assertion.
- **Two fixes found by the benchmark, applied to every policy**:
  1. If a person REJECTs a drifted money, quantity or date field, the table is now blocked. Before this fix the field was silently dropped, so stock was computed as 0 and price as 0.
  2. An order line with no usable unit price now makes exposure **UNKNOWN**. Before this fix it was counted as ₹0, because `Number(null)` is 0. This is a financial-correctness fix and is independent of reuse.
- **A declared fulfilment rule the planner does not implement** (for example CUSTOMER_TIER_FIRST) now blocks plan-based conclusions instead of being ignored.

## Method

- **Frozen cases.** The 12 scenarios plus a control were written, labelled and hashed in `bench/prometheus/drift/MANIFEST.json`. This happened in commits 1c150ec and 5a04e13, before any validation code existed.
  - There are two sets: dev (1,000 records, seed 777) and held-out (1,500 records, seed 4242).
  - The next import is not a byte-identical re-export: about 30% of stock levels change and about 15% of open lines ship one unit.
- **Policies compared.**
  - A: no reuse. A person re-answers everything.
  - B: exact-match reuse (the Nexus memory).
  - C: validated reuse.
- **Simulated person.** The person answers only when asked: from the generator truth, plus the scenario's "informed" answer, which models someone who knows what changed in their export.
- **What is scored.**
  - A wrong figure is any figure off by more than ₹1 from the generator truth: delay exposure, affected customers' overdue (also checked per customer), total overdue, and the late-penalty rate.
  - Abstaining (no figure) is safe, not an error.

## Results (identical pattern on dev and held-out)

| Held-out (1,500 records) | A: no reuse | B: exact match | C: validated |
|---|---|---|---|
| Material errors (of 11 material scenarios) | 4 | 9 | **0** |
| Missed changes | 4 | 10 | **0** |
| Questions on the 2 SAFE scenarios | 16 | 0 | **0** |
| Mappings preserved on SAFE | 2/2 | 2/2 | 2/2 |
| Total human confirmations (13 scenarios) | 107 | 4 | 15 |
| Total compile time | 833 ms | 877 ms | 661 ms |

Dev gave the same pattern: A had 4 errors with 81 confirmations, B had 9 errors with 4, and C had 0 errors with 15.

**Per scenario on held-out** (outcome / number of questions):

| Scenario | A | B | C |
|---|---|---|---|
| S00 control | ok/8 | ok/0 | ok/0 |
| S01 renamed promised-date column | ok/8 | ok/0 | ok/0 |
| S02 same header, new meaning | ERR/8 | ERR/0 | abstain/1 |
| S03 reserved stock in "Physically Present" | ERR/8 | ERR/0 | abstain/1 |
| S04 unit of measure BOX10 | ERR/7 | ERR/0 | abstain/1 |
| S05 USD prices | ERR/10 | ERR/2 | abstain/3 |
| S06 GST-inclusive prices | abstain/10 | abstain/2 | abstain/2 |
| S07 debtor names swapped | abstain/8 | ERR/0 | abstain/1 |
| S08 duplicate supplier spelling (not material) | ok/8 | ok/0 | ok/2 (flagged) |
| S09 receivables dates MDY | ok/8 | ERR/0 | ok/1 |
| S10 Gross net of credit notes | abstain/8 | ERR/0 | abstain/1 |
| S11 customer-tier fulfilment rule | abstain/8 | ERR/0 | abstain/1 |
| S12 penalty 1% → 2% | ok/8 | ERR/0 | ok/1 |

## What these results do not show

- **C mostly abstains; it does not recover the right figure.** It stops and asks. Recovering the figure needs a person to say which column now carries the meaning, or to supply an exchange rate, and the benchmark does not model that step.
- **The held-out set is weak evidence.** It is a different seed and size from the same generator and the same scenario types. It is not a new kind of drift. The thresholds (`MIN_CONTINUING` 5, `MASS_CHANGE` 0.5, a common factor at 80% share within 2%) were set on dev and on the synthetic noise, and need calibration on real exports.
- **Post-hoc limit probes** (`probes.js`, `results/drift-heldout-probes.json`) were written after the benchmark ran, specifically to find failures. They are not part of the score.
  - **P1**: the meaning changes on a minority of records (the at-risk items only). Continuity **did not detect it**. In this data the change did not move the scored figures, but in general it would go unnoticed.
  - **P3/P4**: 5% GST added on 40% of price lines. Continuity **did not detect it**, because 40% is below the 50% mass-change threshold. The figure was withheld only because discovery happened to re-ask about the price column and the informed person rejected it. Without that, C would have reused an inflated price.
  - **P2**: every record re-coded, so no records continue. The result was UNCERTAIN and the question went to a person, which is the intended behaviour.
- **Zero observed errors on 13 synthetic scenarios is not proof of universal safety.** Keep automatic reuse disabled for client data.

Reproduce: `node bench/prometheus/drift/run.js --set=heldout` (it verifies the frozen manifest first), `--set=dev`, `--probes`. Test: `node lib/intelligence/continuity.test.mjs` (6 checks).

# Operation Singularity — final report

2 Dec 2026. Branch `claude/project-thread-y6uern` (backend). Synthetic data only. Nothing merged,
deployed, migrated in production, billed or sent.

## 1. Executive summary
- The most serious defect found was in the intelligence layer's **inputs**, not the model: Agent
  Studio's receivables tool returned one total adding five currencies, double-counted a duplicate,
  counted a cancelled bill and ignored a credit note. On the international treasury mission it got
  **0 of 19** required facts right. After routing it through the shared balance contract (and fixing
  that contract for non-Latin names, 3-decimal currencies, ambiguous dates and missing values) it gets
  **19 of 19**, and plain code (no model) on its output reproduces the correct SGD answer.
- All 13 open backend PRs integrate into one build with only additive conflicts; 73 migrations apply
  to a fresh database; **121/121** test files pass, and the 10 that skip a check on an empty DB pass
  **10/10** seeded.
- **Real-model intelligence is unmeasured**: no `GEMINI_API_KEY` in this environment. No model result
  is claimed. Hypothesis B remains open.
- Still wrong: the #93 data-layer read model disagrees with the contract (duplicates ×2, credits
  ignored). It is flag-gated off; it must not be enabled for finance figures until fixed.

## 2. Architecture and dependency map
DEPENDENCY_MAP.md (PR stacks, integration order, migrations, runtime dependencies) and
ARCHITECTURE_AUDIT.md (inventory, ten-category findings).

## 3. What Starlane can verifiably do (local, synthetic)
Per-currency receivables with duplicates, credits, partials, voids, Unicode customers and 0/2/3-decimal
currencies (tests); supplier delay → affected orders → approval-gated drafts → reconciliation →
outcome (prior pinned-demo proof 52/52 + 58/58); agent tool calls scoped to the organization owner's
rows with another tenant invisible (one negative test); external/financial tools always approval-gated
(code + existing suites).

## 4. What it cannot yet do
Answer with a real model under measurement; give one financial number across all surfaces (#93 read
model, Missions); run as one integrated frontend; show live vendor connectors, real WhatsApp/email, or
production health from this environment; claim any compliance certification.

## 5. Engineering changes
| Commit | Change |
|---|---|
| `da064fd` | Agent Studio receivables tool on the shared contract; contract: Unicode identity, `customer_id` first, thousandths, strict dates, `incomplete` / `undated` / `assumed_currency_rows`; 2 new test files |
| `1867a21` | `lib/features/core.js` Unicode customer key; Missions empty-key guard; tests |
| `f6dd820` | Mission probe scores tool output vs ground truth (works on old and new shape); `eval/consistency/receivables-surfaces.mjs` |
| `f6511ce` + this report | mission files and evidence |

## 6. Branches and commits
Backend `claude/project-thread-y6uern`: base `origin/claude/project-thread-5pa8vf` @ b474020, merges of
lhv1rt@696587c, vp27dd@fad52ca, td7noa@bd0fc8d, z28t8v@0bf4148, 8350n9@cddff2c, `git am` of
pr86-agent-studio-token-cost.patch (2d9c242), then the commits above. Frontend: no branch pushed;
trial base 5pa8vf@61e7405 + phkfk5@64dc7d3 merged clean; lhv1rt@c739824 conflicts.

## 7–9. Experiments, measurements, failures
EXPERIMENTS.md. Before → after: mission facts 0/19 → 19/19; unseen edge cases 1/8 → 8/8; unseen
business tests 0/4 → 4/4; Missions CJK targeting wrong → right. Failed/blocked: real-model A/B/C
(no key); frontend RC (duplicate Knowledge page); production health (network policy).
Lesson: before measuring "AI accuracy", measure whether the tools hand the model correct facts —
here they did not, and no model could have answered correctly.

## 10. Security findings
SECURITY_FINDINGS.md. Fixed P0: F1–F3. Fixed P1: F4–F6. Open P1: F7 (#93 read model), F8 (Missions
currency), F12 (`xlsx` high advisory on customer uploads; `qs` moderate).

## 11. Release-candidate status
RELEASE_CANDIDATE.md. Backend RC verified locally; frontend RC not assembled.

## 12–13. Demonstration and commercial proposals
CUSTOMER_READINESS.md: plans for HHO Automation, Pneumatics India, CyberForward, Allzone Trading;
8-minute demo = pinned CyberForward build (untouched) with its offline fallback.

## Verdicts
| Area | Verdict | Basis / limits |
|---|---|---|
| Integrated local development | **GO** | 121/121 + 10/10 seeded on fresh DB |
| Synthetic-data demonstration | **GO** | pinned CyberForward build (prior proof); RC adds receivables fix |
| Controlled customer evaluation | **CONDITIONAL GO** | shadow mode, non-production, after merge + F7/F12 handled, customer consent |
| Real-model intelligence | **NOT TESTED** | no key |
| Staging deployment readiness | **CONDITIONAL GO** | needs merge decisions + staging migrations 072–096 (founder approval) |
| Production readiness | **NO-GO** | nothing merged; production not inspected; F7/F12 open |
| Security readiness | **CONDITIONAL GO** for synthetic/pilot data | no pen test, no certification; xlsx advisory |
| Commercial readiness | **CONDITIONAL GO** for evaluations | no live customer data run; pricing awaits founder |

## 14. Production blockers
Unmerged stack; production migrations; Knowledge page decision; F7; F12; no production visibility;
`TWILIO_WHATSAPP_NUMBER` unset (sending stays off by design).

## 15–17. Next actions, founder decisions, seven-day plan
NEXT_ACTIONS.md.

## 18. Strongest evidence-supported differentiation hypothesis
"Starlane makes an enterprise's numbers safe for a model to reason over": a single deterministic
contract that refuses to add currencies, de-duplicates imports, applies credits, never invents dates
or zeros, and says what it could not verify. Evidence: the same mission went from 0/19 to 19/19 facts
available to any model, and plain code reproduced the correct answer from the output. Whether this
makes a real model measurably better than raw data in a prompt (System A vs B) is **untested**.

## Scorecard (measured only)
| Metric | Value |
|---|---|
| Real-model cases attempted / completed | 0 / 0 (blocked) |
| Model tokens consumed / billed cost | 0 / $0 |
| Unseen datasets evaluated (contract level) | 3 synthetic businesses + 1 international mission |
| Mission facts correct (tool output) | 0/19 → 19/19 |
| Tenant isolation negative checks run (new) | 1 passed |
| Test files executed / passed / failed / skipped | 121 / 121 / 0 / 0 (+10 seeded: 10/10) |
| Known open P1 defects | 3 (F7, F8, F12) |
| Customer evaluation plans prepared | 4 |

# Project Titan: final report

**Branch:** `claude/project-thread-onsdmk`, 12 commits from `1c150ec` to `9598542`.

**PRs:** draft PR #109 (backend; stacked, not merged). Frontend PR #120 is unchanged.

**What was not done:** nothing was deployed, merged, purchased or sent; no production system was touched. All data is synthetic. The details for each phase are in `docs/prometheus/titan/`.

## The 15 deliverables

1. **Semantic reliability implementation**: `lib/intelligence/continuity.js` and `model.requireReview`.
   - It checks record-level continuity: renamed identities, mass change, a common factor, new units, currencies and categories, changed dates, the receivables mapping on continuing bills, policy differences, and duplicate entities.
   - States: Confirmed, Inferred, Uncertain, Conflicting, Stale, Requires review. There are no confidence percentages.
   - Statistical profiles never establish continuity on their own. When continuity cannot be established, the question goes back to a person and strict materialization blocks until it is answered.
   - Two financial-correctness fixes came out of this work and apply to every path:
     - a REJECT of a drifted money or quantity field now blocks instead of silently dropping the field;
     - an unpriced line makes exposure **UNKNOWN**, not ₹0.
   - Unimplemented fulfilment rules now block instead of being ignored.
   - **Not wired into product paths. Automatic reuse stays OFF.**
2. **Drift results** (DRIFT.md): 13 scenarios, frozen before any validation code was written.

   | Held-out | Material errors | Missed changes | Questions on SAFE |
   |---|---|---|---|
   | A: no reuse | 4 | 4 | 16 |
   | B: exact match | 9 | 10 | 0 |
   | C: validated | **0** | **0** | **0** |

   The dev set showed the same pattern. C mostly *abstains and asks*; it does not recover the right figure.

   Post-hoc probes found real gaps: a meaning change on a minority of records, or on 40% of prices, is **not detected** by continuity. Zero errors on 13 synthetic cases is not proof of safety.
3. **Evidence review** (EVIDENCE.md).
   - **Fixed:** silent current-for-historical substitution in `get_evidence`. An old digest now returns the cells *as cited*, from the rebuilt immutable version, with each row marked UNCHANGED_SINCE, CHANGED_SINCE or ABSENT_NOW.
   - External agents must pass the digest. Platform answers without one are marked UNBOUND.
   - Today's authority applies to historical rows.
   - Concurrent changes are serialized.
   - **Boundary:** Starlane cannot erase context an external agent has already received.
4. **Security findings** (SECURITY.md).
   - **Both repositories are public.**
   - `xlsx` (which parses untrusted uploads) has a high-severity advisory with no npm fix.
   - No live credentials were found in the visible, shallow history. The full history was not scanned.
   - 0 rulesets. Branch protection and collaborators could not be read.
   - **Fixed:** Agent Studio now re-reads the person's role on every tool call (mid-run downgrade or removal applies on the next call; the budget carries over).
   - Authorization never depends on the model obeying text.
   - Residual risks: no RLS in production, and the audit chain is not externally anchored.
5. **Founder security actions** (FOUNDER-SECURITY-ACTIONS.md, about 45 minutes): repository visibility, a full-history secret scan, branch protection, 2FA on Railway, Supabase/Neon and Vercel, and a review of Google OAuth grants. **These systems are NOT VERIFIED from here.**
6. **Evaluation environment spec** (EVAL-ENVIRONMENT.md).
   - Covers: one database per client, three roles, a read-only reader, an RLS org binding, resource limits, audit, retention, verified deletion, backup and restore, monitoring and failure handling.
   - **Local candidate implemented and verified (22/22 checks):**
     - 169 other tables denied, and writes refused;
     - dump and restore reproduced all 32 versions exactly;
     - deleting the organization leaves 0 rows.
   - The versioned MCP test passes 52/52 *through the read-only role*.
   - No hosted instance exists.
7. **Real-model results** (REAL-MODEL.md).
   - **Gemini: blocked. No key is set; nothing was called.**
   - Methodology fixed: the harness, not the agent, now controls the business state, and a test proves it.
   - Rerun with Claude, one run per system:
     - strict scores 4/7, 6/7 and 5/7; reviewed 6/7, 7/7 and 7/7;
     - all three systems handled the change correctly;
     - no invalid runs; two self-reported minor protocol deviations.
   - **This withdraws the Nexus claim that raw SQL gets the rule wrong.** The accuracy advantage is not established.
8. **Efficiency** (EFFICIENCY.md).
   - The fixed harness overhead, measured, is 61,007 tokens.
   - Task-dependent tokens: A 60,859, B 31,978, C 27,151. **Starlane used about half.**
   - Tool calls: 26, 13 and 7.
   - Compact results are lossless and 8% smaller in characters. **No claim is made about the effect on tokens.**
9. **Product walkthrough** (WALKTHROUGH.md): a real browser over the real API, 11 steps, all 40 API calls returned 200 or 202.
   - Gaps: **no UI for Spaces permissions**; an earlier agent output is not badged STALE; awkward question wording; only the "Yes" path was exercised.
10. **Commercial proposal** (COMMERCIAL-TITAN.md and DPA-DRAFT.md).
    - The standard evaluation uses no model on client data. The AI-connected evaluation is excluded until it is authorised.
    - Precision and recall are measured against a reference set the client prepares independently.
    - Material error, missed critical exception, evidence, disclosure, freshness and delivery acceptance are defined, with a correction procedure.
    - ₹50,000 in two milestones, about 3 weeks, about 20 hours to deliver (about ₹2,500 per hour). Hosting is not quoted.
    - The DPA is a draft for legal review only.
11. **Release plan** (RELEASE-PLAN.md), rehearsed on disposable databases:
    - trial merge with the security stack: 4 mechanical conflicts, plus **1 semantic conflict found by tests and fixed in the trial** (the planner's cost);
    - all migrations, idempotent: 166/167 test files pass;
    - **rollback** (previous release on the new schema): 149/150;
    - the single failure is a local trust-authentication artefact, and it reproduces on the unmerged branch.
    - Proposed order: freeze the demos, land security first, then rebase and land Starlane.
12. **Test results on this branch:**
    - full suite **116/116**;
    - versioned MCP **52/52** (was 47);
    - MCP harness 11/11;
    - kernel 7, change 18, security 16;
    - continuity 6, evidence 8 and compact 24 (all new);
    - semantics 14, role safety 16;
    - platform intelligence 60 (was 56);
    - bridge phase A, B and C;
    - eval environment 22/22.
13. **Commits and PRs:** the 12 commits listed in `git log fa773ff..9598542`, on PR #109 (draft) with CI green on every pushed head. There is no new PR, and PR #120 is unchanged.
14. **Remaining risks:**
    - continuity misses partial changes;
    - the held-out set comes from the same generator;
    - n = 1 model run per system, Claude only;
    - no hosted evaluation environment;
    - repositories public;
    - the `xlsx` advisory;
    - no production RLS;
    - external agents keep the context they were given;
    - no UI for Spaces or for continuity review;
    - Windows steps untested;
    - **no customer has validated any of this.**
15. **Single highest-leverage next action:** spend about 45 minutes on the founder security actions A1–A5, starting with the repository-visibility decision and 2FA. Every real-data evaluation, including the ₹50,000 offer, is blocked on them, and only the founder can do them.

## Verdicts

| Area | Verdict |
|---|---|
| **Scientific feasibility** | **Supported on synthetic data.** Deterministic, evidence-linked answers that reject stale results work end to end. Not shown on real company data. |
| **Semantic reliability** | **Partial.** It caught every frozen meaning change and asked 0 unnecessary questions, but it misses changes confined to a minority of records. Keep automatic reuse OFF. |
| **Competitive differentiation** | **Narrow and real; not accuracy.** It comes from version safety, citations bound to the version, unknown-not-zero figures and permissions enforced in code. With the method fixed, a careful SQL agent was as accurate in this run. Do not claim an accuracy advantage. |
| **Model interoperability** | **Not demonstrated across vendors.** Only Claude was tested; there is no Gemini key. The MCP surface is standard, but that does not prove it works with other vendors. |
| **Product usability** | **Demo-ready for one guided path.** It is not ready for a self-serve client: there is no Spaces UI, stale agent output is not badged, and the wording is rough. |
| **Security** | **Code-level controls are strong and tested. Account-level security is unknown, and the repositories are public.** It is not ready for client data until A1–A5 and F3 are resolved. |
| **Evaluation readiness** | **Specification and local candidate are done; no hosted environment exists.** Not ready to receive a client file. |
| **Production readiness** | **No.** The stacks are unmerged, the integration was only rehearsed, the flags are OFF, and staging, Supabase and Railway are unverified. |
| **Commercial validation** | **None.** No customer has signed, paid or shared data. ₹50,000 is a starting point for the founder to review. |

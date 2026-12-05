# Project Deep Core: final report

Prepared 5 Dec 2026. Synthetic data only. No production system, database, customer record, model API or message channel was used. Nothing was merged or deployed.

## 1. Summary

The deepest commercially relevant problem under Ether, Palantir and the agent builders is not "build an app from a sentence". It is **turning a business's own messy exports into trusted meaning fast enough that a decision can be made the same day**, and then proving what the decision did. Starlane already has a deterministic supplier-delay engine. What it lacked was the step in front of it (reading an unfamiliar company's files without a person mapping every column) and the steps after it (comparing interventions in money, a two-person approval, and a tamper-evident record of what was decided and what happened).

This work adds those steps as pure modules on top of the existing importer and planner, with no new infrastructure, and measures them on held-out synthetic businesses.

Headline results on 9 held-out synthetic enterprises (3 unseen industries, unseen header vocabulary or ERP-style column codes):

| Measure | Existing importer | Proposed (discovery + model) |
|---|---|---|
| Columns understood before any person helps | 3 of 207 (1.4%) | 195 of 207 (94.2%) |
| Person actions to get to usable data | 240 | 34 questions (11 of them corrections) |
| Columns accepted with the wrong meaning (silent errors) | 0 | 0 |
| Table types identified | given by a person | 33 of 33 |
| File-to-file references | assumed | 30 of 30 found, 0 spurious |
| Orders put at risk by the supplier delay found | n/a (needs mapping first) | 25 of 25, 0 false positives |
| Value at risk equal to the independent oracle | n/a | 9 of 9 enterprises, to the paisa |
| Sales below cost found | not a feature | 15 of 15, leakage exact in 9 of 9 |
| Findings with a file and row behind every claim | n/a | 9 of 9 |
| Access checks (tenant, role, maker-checker, tamper) | n/a | 90 of 90 |
| Median time, model calls, cost | n/a | 9 ms, 0, $0 |

On familiar Tally/Zoho-style headers (dev set) the existing importer is already at 100%; the gain is specific to vocabulary it has not seen. That is the onboarding case for a new enterprise customer.

## 2. Competitive comparison (bounded)

Sources were reached through web search; direct page fetches were blocked by this session's network policy, so each finding below rests on a search summary of the vendor's own page unless marked otherwise. Labels: **V** publicly verified in vendor documentation, **C** company-reported (press, marketing), **I** inferred, **U** unknown. Nothing was experimentally verified (no accounts, no spend). Absence of a feature in this table means "not found", not "absent".

| Capability | Ether (Eternal) | Palantir Foundry/AIP | ServiceNow | MS Copilot Studio | Salesforce Agentforce | Databricks | Starlane after this work |
|---|---|---|---|---|---|---|---|
| Build apps/agents from natural language | C (5,000+ internal apps, 1,100+ integrations) | V (AIP; details not retrieved) | I | V | C (agents from a brief) | I (Genie / Agent Bricks) | partial (Agent Studio, #86) |
| Typed model of the business (objects, links, actions) | U | V (object, link and action types) | V (Data Catalog, lineage) | I (Dataverse) | C (Data Cloud) | V (metric views, UC semantics) | built here, evidence-backed, versioned |
| Infers meaning of an unfamiliar company's files | U | U (modelled by engineers per I) | U | U | U | V partial (synonyms, display names are authored) | built here (structure + constraints, 94% before help) |
| Says what it is unsure of and asks | U | U | U | U | U | U | built here (questions, rival readings) |
| Decision options compared in money with break-evens | U | I (via custom functions) | U | U | U | I (custom) | built here for supplier delay |
| Maker-checker approval of agent actions | C (permissions, spend limits) | V (action types; approvals I) | I | V (DLP on connectors) | C (Trust Layer) | U | built here (pure; production approval exists) |
| Tamper-evident decision record with outcome | U | U | U | U | U | U | built here (hash chain) |
| Deterministic financial calculation, no LLM | U | V possible | U | U | U | V possible | yes |
| Priced for Indian MSMEs, WhatsApp-first | I (enterprise) | no (I) | no (I) | partial (I) | no (I) | no (I) | yes (existing) |

What customers actually care about (inferred from the Allzone pilot materials and the HighRadius benchmark in CLAUDE.md, not from interviews): time to first correct answer on their own data, whether the number is right, who approved what, and price. The big platforms answer the first with services projects. That gap is where Starlane can win.

Sources: [Ether launch, Inc42](https://inc42.com/buzz/eternal-launches-enterprise-ai-platform-ether/), [Analytics India Mag](https://analyticsindiamag.com/ai-news/deepinder-goyal-opens-ether-enterprise-ai-platform-built-by-rogue-zomato-engineers), [Palantir Ontology core concepts](https://www.palantir.com/docs/foundry/ontology/core-concepts), [Palantir types reference](https://palantir.com/docs/foundry/object-link-types/type-reference/), [ServiceNow Workflow Data Fabric](https://www.servicenow.com/platform/workflow-data-fabric/pricing.html), [Copilot Studio knowledge sources](https://learn.microsoft.com/en-us/power-virtual-agents/nlu-boost-conversations), [Agentforce overview (third party)](https://atlan.com/know/ai-agent/ai-agent-applications/what-is-salesforce-agentforce/), [Databricks metric views](https://docs.databricks.com/aws/en/business-semantics/metric-views).

## 3. Proof of concept (section 10), on the Allzone demo files

Run: `node scripts/deep-core/poc.js meridian`. Input: the four Meridian CSVs from the Allzone package, unchanged, plus a later PO export where PO-A1 moves from 27 Nov to 2 Dec.

1. **Import**: 4 files, 17 rows, no file type chosen by a person.
2. **Understand and validate**: all four file types and all four references found from the data. Two questions asked: "which column is the PO quantity?" (answer: Ordered; the column holds a deliberately negative row) and "is Due the promised date?". Then the production importer's own validators ran: the duplicate SKU row and the negative PO row were refused, as they are in the existing flow.
3. **Exception**: the ETA change was found by comparing the two exports. Rank 1: "Lumen Imports moved PO-A1 by 5 days: 2 customer order lines that were on time are now late", **₹2,62,575**, the same figure the pilot report worked out by hand.
4. **Relationships**: Lumen Imports → PO-A1 → LED Panel 40W → SO-102 → Pioneer Builders; Lumen Imports → PO-A1 → Office Lighting Kit (built from the panel) → SO-103 → Sai Contractors. SO-106 is already late and not blamed on the delay.
5. **Evidence**: both PO rows (before/after) and each order row, plus four stated uncertainties (allocation order, stock date, further slips, unlinked lines).
6. **Interventions** (illustrative quotes in the manifest): do nothing ₹743 expected cost at a 0.5%/week penalty; notify ₹743; expedite ₹12,000; reallocate ₹1,656 and moves the delay onto Kiran Electricals; alternative supplier ₹28,500. Break-evens: expediting is only worth up to ₹743; notify stays cheapest for any penalty up to 10%/week. The honest conclusion is that on contract penalties alone the delay is cheap, and the real cost is the one we cannot price (cancellation, lost repeat business). That is customer question 1 below.
7. **Authorised action**: the operations user prepared two customer updates (fixed templates); the owner approved. The maker approving their own action was refused, and a change in stock withdrew the action as stale before approval.
8. **Simulated outcome**: MATCHED. Seven ledger entries, hash chain verified. Nothing was sent.

Manual comparison (inferred, not timed with a person): reaching the same answer by hand takes about 23 row-level checks across two PO exports, the order book, the BOM and two allocation passes. The PoC does it in about 50 ms after two answers.

On the benchmark, one held-out enterprise recommended EXPEDITE and one REALLOCATE; all nine simulated outcomes matched the prediction. A unit test shows a supplier missing the expedite date gives DIVERGED with the late order named.

## 4. What was built (all pure; one 4-line change to existing code)

| Area | File |
|---|---|
| Column profiles | `lib/domain/semantics/profile.js` |
| Discovery (roles, keys, references, field meanings, evidence kinds, rivals) | `lib/domain/semantics/discover.js` |
| Fixed lexicon = the importer's own aliases + 12 generic terms | `lib/domain/semantics/lexicon.js` |
| Living Enterprise Model (assertions, questions, answers, history, permissions) | `lib/domain/semantics/model.js` |
| Into the importer's validators, entity graph, snapshot events | `lib/domain/semantics/materialize.js` |
| Enterprise discovery: supplier delay, below cost, overdue | `lib/domain/discovery/exceptions.js` |
| Interventions, money, break-evens, stress | `lib/domain/decisions/interventions.js` |
| Prepared action, maker-checker, stale withdrawal, outcome check | `lib/domain/decisions/preparedAction.js` |
| Hash-chained decision ledger | `lib/domain/decisions/decisionLedger.js` |
| End-to-end pipeline | `lib/domain/semantics/pipeline.js` |
| Optional `priority` on the planner (default unchanged) | `lib/domain/decisions/commitments.js` |
| Benchmark (generator, independent oracle, steward, runner) | `bench/deep-core/` |
| PoC runner | `scripts/deep-core/poc.js` |

Two real defects were found and fixed during development on the Meridian files, both of which would have been silent errors: a line-number column of all 1s was read as the ordered quantity (because Qty = Ln x Pending holds trivially), and a kit column with one value was missed as a reference.

## 5. Benchmark method and honesty notes

- Held-out = 9 enterprises in 3 industries never generated for dev, with header words that are proven absent from the lexicon (test), or ERP-style codes (MATNR, VBELN, EINDT...). Column order shuffled, noise columns (salesperson, GST %, remarks, warehouse, line amount), date and money formats varied.
- The discovery code was committed (a000ebc) before the first held-out run; results are as produced (`bench/deep-core/results/heldout-run-1.txt`).
- Ground truth for exceptions comes from `oracle.js`, a separate implementation of the fulfilment rules, not Starlane's planner.
- Limits: the same person wrote the generator and the discovery, so the held-out set tests vocabulary and industry generalisation, not the full variety of real exports. Real data will be worse. The steward is simulated from ground truth; a person can answer wrongly. Generic LLM and RAG baselines were **not run** (needs model spend); protocol in `bench/deep-core/LLM_BASELINE.md`. Decision quality against real outcomes is **unknown**; only simulated outcomes were checked.
- Full backend suite on this branch with a local Postgres 16: 94 of 94 files pass. New tests: 14 checks in `lib/domain/semantics/semantics.test.mjs`.

## 6. Highest-value unvalidated opportunities

1. **Onboarding in one sitting** (P1/P2): a buyer uploads 4 exports and gets their first exception in under 10 minutes, with 3-5 questions. Value: removes the services project the big platforms need. Unvalidated: real exports from Allzone.
2. **Cost of late delivery** (P1): the PoC shows penalties alone make most delays cheap; the decision hinges on cancellation and churn risk, which no one prices. If buyers can tell us their late-delivery terms, Starlane becomes the place those terms live.
3. **Margin leakage** (P1): below-cost sales found as a side effect; ₹62,292 across the held-out set. Unvalidated whether real distributors see this often.
4. **Decision record for auditors and lenders** (P3): a hash-chained log of who approved what on which evidence. Unvalidated whether buyers value it enough to pay.

## 7. Defensibility

| Asset | Cost to build | Hard to copy? | Compounds with adoption? |
|---|---|---|---|
| Discovery code itself | low | no (weeks for a good team) | no |
| Per-tenant confirmed meanings + header signatures | free per customer | yes, it is the customer's own history | yes, re-imports need zero questions |
| Indian-trade evaluation suite (generator + oracle + real exports with consent) | medium | moderately | yes, each pilot adds held-out cases |
| Verified decision outcomes per workflow | needs live customers | yes | yes, the only real moat in decision quality |
| Deterministic money calculations with evidence | done | no | no, but it is table stakes for trust |

Code volume, feature count or a custom model are not the moat. The compounding assets are confirmed meanings and verified outcomes, and both need paying customers first.

## 8. Implementation gaps

- Not wired to an API route or UI yet; the importer still asks the person for the file kind and mapping.
- Model assertions are in memory; the Postgres table is designed (`docs/deep-core/LIVING_ENTERPRISE_MODEL.md`) but not migrated.
- The role map is local; it should use organization roles from #86 when that merges.
- Only one decision type (supplier delay) has interventions. Processes, objectives beyond one decision, and cross-decision dependencies are not modelled.
- Aegis controls (credential-blind broker, sealed secrets) are in #103/#105 and are not exercised by this pure code; nothing here holds credentials or calls out.
- Production security, staging and RLS (P0) are still unverified; this work does not change them.

## 9. Customer validation questions (for Allzone)

1. When a supplier is late and you deliver late, what does it cost you: a penalty clause, a discount, a cancelled order, or a customer you lose? Roughly how much?
2. Which system do your open sales orders and open POs come from, and can you export them the same way twice a week?
3. Who decides to expedite or reallocate stock today, and who has to approve spending on it?
4. How many minutes a week does someone spend comparing PO dates against promised dates?
5. Would you pay for an alert that names the at-risk orders the day a PO date moves, and at what monthly price?
6. Do you ever sell below the latest purchase cost on purpose (contract prices)? Should Starlane flag it?
7. Would an auditable record of who approved each customer update matter to you, your auditor or your lender?

## 10. Branches and commits

Backend `claude/project-thread-dzwcia`, stacked on #97 (`claude/project-thread-vp27dd`, the supplier-delay stack tip). Draft PR [#106](https://github.com/ishantswami13-crypto/vantro-flow-backend/pull/106). Commits: a000ebc (code, frozen before held-out), 1da2d24 (tests, held-out results), then this report. Frontend unchanged. Website PR #116 untouched.

## 11. Next highest-value execution prompt

"Wire Deep Core discovery into the existing import preview behind a feature flag (FEATURE_SEMANTIC_DISCOVERY_ENABLED, default off): one upload of up to four files returns the discovered roles, mapping and questions; answers are stored per tenant in an append-only semantic_assertions table; a second upload with the same headers asks nothing. Then run preview only, under a signed data agreement, on one real export of each kind from Allzone, and report columns understood before help, questions asked, silent errors and whether the first exception matches what their planner knows. Draft PRs only, no production access."

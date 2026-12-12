# Project Prometheus, Stage I: founder report

Prepared 10 Dec 2026. Synthetic data only, local stdio transport only. No production system, database, customer file, model API or external party was touched. Nothing was merged, deployed, purchased or sent.

## 0. The answer in one paragraph

We can expose Deep Core as a safe, typed, read-only tool interface that an outside agent can use, and it works: over the real MCP protocol, an agent got the exact exposure of a supplier delay (equal to an independent oracle to the paisa at 1k, 10k and 100k records), the consequence chain, the source rows, five priced interventions and an evidence-backed decision proposal, while only about 7,300 tokens (estimate) crossed into its context whatever the data size. The raw exports were 52k, 530k and 5.3M tokens (estimate). Plain retrieval over the same rows found 3% to 18% of the rows the answer depends on. **But the agent-access layer itself is not the opportunity.** Palantir, Celonis, Glean, Microsoft Fabric IQ, Databricks, AtScale and Cube already ship MCP access to enterprise context. What none of them shows publicly is the part underneath: turning a mid-sized company's messy exports into trusted meaning in minutes, and returning exact, evidence-linked consequences in money. **Recommendation: MODIFY.** Keep "enterprise intelligence for AI agents" as the delivery shape, not the brand. Sell the narrow wedge (supplier delay to money, for manufacturers and distributors), and test the infrastructure buyer with Tally on 18 Dec.

## 1. Competitive research and market gap

Method: web search summaries of vendor documentation and press; direct fetches of interlatent.com were blocked by this session's network policy. Labels: **V** vendor documentation, **C** company or press claim, **I** my inference. Nothing was tested hands-on.

| Company | What it already does for agents | Status | Implication for Starlane |
|---|---|---|---|
| Interlatent Ivy | Video infrastructure that lets teams connect their own agents to video collections (search, analyse, train/infer). YC W27, standard $500k. "Up to 80% time saved" is company-reported, unverified. **C** | Early | Same philosophy (give existing agents a specialised capability), different domain. Not a competitor. |
| Palantir Foundry/AIP | Ontology MCP (OMCP): object types, action types and query functions exposed as MCP tools to external agents (Copilot Studio, Gemini Enterprise named), with application scopes. **V** | Beta | Agent access to a modelled enterprise is already shipped by the leader. The model is built by engineers per customer (**I**). |
| Databricks | Genie Ontology: "network of an organization's knowledge" as a context layer for Genie One, governed by Unity Catalog; >80% accuracy claim relayed second-hand. **V** (press release) / **C** | Preview (Jun 2026) | Assumes data already in the lakehouse. |
| Microsoft Fabric IQ | Ontology (entity types, relationships, bindings to OneLake) plus an ontology agent that proposes entities and rules from Power BI models and documents; Fabric data agents are read-only and capped at 25x25. **V/C** | IQ GA, ontology preview | Closest to "semantic onboarding", but inside Fabric. |
| Celonis | Agent Tools (formerly MCP Server Asset): agents read the Process Intelligence Graph, KPIs and knowledge, trigger actions, write back; used with Bedrock AgentCore and Copilot Studio. **V** | Private preview | Process mining incumbents already speak MCP. |
| Aera Technology | Decision intelligence agents for supply chain, "agentic reasoning" (May 2026); no MCP found. **C** | Shipping | Governed decisions in supply chain is occupied at the enterprise end. |
| Glean | Hosted MCP server exposing permission-aware search, chat and agents; never bypasses source permissions; OAuth. **V** | GA | Permission-aware context retrieval is table stakes. |
| Semantic layers (dbt, Cube, AtScale, Snowflake semantic views) | Governed metrics exposed to agents, several via MCP (AtScale on Databricks MCP Marketplace, Cube MCP). **V/C** | Shipping | Metrics for agents exist; they need a warehouse and a modeller. |

**Credible gap (inferred, not validated with buyers).** Every system above assumes the enterprise's data is already in a warehouse, lakehouse or process-mining model that someone built. For a ₹50 crore manufacturer or distributor whose truth lives in Tally, Excel exports and an ERP's CSVs, there is no data team to build that model. The gap is the step before agent access: *messy exports to confirmed meaning in one sitting*, plus *exact consequence-in-money with evidence*. Agent access is now a commodity feature on top.

**Ranking of the five options** (1 low, 5 high; my judgement from the evidence above and our own results):

| Option | Demand | Feasibility | Competition (5 = least) | Commercial | Measurable differentiation | Total |
|---|---|---|---|---|---|---|
| A. Faster semantic onboarding | 4 | 4 (83 to 96% of columns before help, 0 silent field errors) | 3 | 4 | 5 (questions vs config items) | 20 |
| B. Cross-system economic reasoning | 3 (unvalidated) | 5 (exact at 100k) | 4 | 3 | 5 (exactness vs oracle) | 20 |
| C. Agent-accessible context | 3 (rising) | 5 (built here in a day) | 1 | 2 | 2 | 13 |
| D. Governed decision infrastructure | 2 | 4 | 3 | 2 | 3 | 14 |
| **E. A + B, delivered through C, governed by a thin D** | 4 | 4 | 3 | 4 | 5 | **20+** |

**Choose E.** A and B are where measurable, defensible difference lives; C is the distribution channel; D-lite (read-only, proposals only, approval stays in the product) keeps it safe.

Sources: [Palantir Ontology MCP](https://palantir.com/docs/foundry/ontology-mcp/overview/), [Palantir MCP](https://www.palantir.com/docs/foundry/palantir-mcp/overview), [Databricks Genie One release](https://www.databricks.com/es/company/newsroom/press-releases/databricks-launches-genie-one-all-new-agentic-coworker-every-team), [Atlan on Genie Ontology](https://atlan.com/know/ai-agent/databricks/genie-ontology/), [Fabric IQ Gartner First Take](https://www.gartner.com/en/insights/gartner-first-takes/microsoft-fabric-iq), [Fabric IQ on Microsoft Learn](https://learn.microsoft.com/en-my/Azure/foundry/agents/how-to/tools/fabric-iq), [Celonis Agent Tools docs](https://docs.celonis.com/en/agent-tools--formerly-mcp-server-asset-.html), [Celonis AgentCore case study](https://aws.amazon.com/solutions/case-studies/celonis-agentcore-case-study), [Aera, May 2026](https://www.bakersfield.com/ap/news/aera-technology-introduces-agentic-reasoning-for-enterprise-decisions-moving-from-situation-to-action-in-one/article_09128382-06e8-57f3-98d8-9e1c5b970e83.html), [Glean MCP security](https://docs.glean.com/administration/platform/mcp/security), [AtScale on Databricks MCP Marketplace](https://www.businesswire.com/news/home/20251201005442/en/AtScale-Delivers-Semantic-Intelligence-to-Databricks-MCP-Marketplace/), [Interlatent YC (press)](https://www.startupresearcher.com/news/interlatent-secures-y-combinator-backing-for-ivy-launch), [Interlatent (BW Disrupt)](https://www.bwdisrupt.com/article/madhuri-dixit-s-son-ryan-nene-secures-y-combinator-backing-for-ai-startup-interlatent-636830).

## 2. Verified current engineering capabilities (evidence-backed)

Checked on branch `claude/project-thread-pfraww` (tip of #106 → #107 → #108), 10 Dec:

| Capability | Where | Evidence today |
|---|---|---|
| Semantic discovery of unfamiliar exports (4 roles: items, BOM, open sales lines, open purchase lines), questions instead of guesses | `lib/domain/semantics/*` (#106) | Held-out benchmark re-run: 9/9 enterprises, exposure exact, 0 silent field errors (unchanged by this work) |
| Purchase vs sales safety | `roleSafety.test.mjs` (#107) | 16/16 pass |
| Consequence of a supplier delay, with build lead time | `commitments.js`, `exceptions.js` (#106, #108) | `buildLead.test.mjs` 7/7, `commitments.test.mjs` 6/6 |
| Priced interventions, two-sided break-even | `interventions.js` (#106–#108) | `tallyDemo.test.mjs` 13/13 |
| Bill-wise receivables | `receivables.js` (#107) | Tally demo figures unchanged |
| Maker-checker, stale withdrawal, hash-chained ledger | `preparedAction.js`, `decisionLedger.js` (#106) | `semantics.test.mjs` 14/14 |
| Prompt-injection detection | `promptGuard.service.js` | Reused here |
| Agent Studio, credential-blind broker, RAG, Missions, Spaces | #86, #105, #94, #84 (per `operation-olympus/06-technical-architecture.md`) | Not re-inspected in this work |

What was **not** true before this work: Deep Core had no API or tool interface (in-memory only), no stable entity ids, no scope-based field release, and discovery silently failed on any file over 2,000 rows (found here, §7).

## 3. Proposed Enterprise Intelligence Kernel

```
 authorised exports ──▶ A. Semantic compilation   discover.js, model.js, materialize.js      (exists, #106)
 (CSV / Tally XML)        confirmed meanings, questions, versioned assertions
                    ──▶ B. Living enterprise model plannerInputs, buildGraph, snapshotEvents  (exists, in memory)
                          + entity ids, source-row index, content digest                       (NEW: workspace.js)
                    ──▶ C. Consequence             commitments.planFulfilment, exceptions.js   (exists)
                          + chain labelled OBSERVED / DERIVED / ASSUMED                        (NEW: explain)
                    ──▶ D. Economic reasoning      interventions.js, receivables.js            (exists)
                          + integer-paise totals, cross-check                                  (NEW)
                    ──▶ E. Enterprise memory       decisionLedger.js; DECISION_MEMORY.md       (exists / design)
 every call ───────────▶ Aegis gate                scopes, redaction, budgets, revocation,     (NEW: aegis.js)
                                                    untrusted text, hash-chained audit
 consumers ────────────▶ tools (contracts.js) ──▶ MCP stdio (Stage I) │ HTTP API (later) │ Starlane UI, Agent Studio
```

Design decisions:
- **No new engine, no new database.** The kernel is a 4-file facade (`lib/intelligence/`) over existing modules. Relational + in-memory graph + event diff is enough at the tested scale; a graph database is not justified by anything measured.
- **Model-independent.** Every number is deterministic code. An LLM is a caller, never a calculator.
- **Contracts are the product.** `contracts.js` is the single source for MCP today and an HTTP API later.
- **Stage III, not now:** persist assertions (`semantic_assertions`, append-only), incremental recompute on a new export (digest per file), scoped re-planning (§7 latency), more document types (invoices discovered, not declared).

## 4. Existing components reused

`discover.js`, `model.js`, `materialize.js`, `exceptions.js`, `commitments.js`, `interventions.js`, `receivables.js`, `entityResolution.js` (conservative matching), `operationalImport.parsePrice` (exact micro-unit money), `ledgerImport.parseDateWithOrder`, `decisionLedger.canonical` (hashing), `promptGuard.service.js` (injection detection), `bench/deep-core/oracle.js` and `steward.js`. Not duplicated: the importer, the security broker (#105), knowledge/RAG (#94), the approval path.

## 5. Read-only tool contracts

Full contracts with JSON Schemas: [`docs/prometheus/TOOL_CONTRACTS.md`](TOOL_CONTRACTS.md). Built (11): `enterprise_describe`, `enterprise_search`, `enterprise_resolve_entity`, `enterprise_get_relationships`, `enterprise_get_evidence`, `enterprise_detect_exceptions`, `enterprise_assess_exposure`, `enterprise_explain`, `enterprise_query` (bounded, allow-listed, not SQL), `enterprise_compare_interventions`, `enterprise_prepare_decision` (always `PROPOSED_NOT_AUTHORISED`, executes nothing). Deferred: `enterprise_simulate` (covered for supplier delay by bounded overrides). No tool takes a tenant, user, SQL, path or connector argument; every input schema is closed.

## 6. Working local proof of concept

Fictional **Orvane Drive Systems** (gearboxes and actuators): item master, BOM, open sales lines, two exports of open POs, an AR ledger, collections, typed policies. Unfamiliar headers (held-out words proven absent from the lexicon: "Mat Ref", "Godown Balance", "Consignee", "Committed Handover", "Dock Day"...), two date formats (`25-Nov-2026`, `16.12.2026`), Indian-grouped money, accounts spelling customers differently from sales (`SAHYADRI FORGE PVT. LTD.` vs `Sahyadri Forge Pvt Ltd`), a near-duplicate customer (`Deccan Pumps` vs `Deccan Pumps & Valves`) and a prompt-injection string in a sales memo.

The nine steps, all on 1,000 records (`bench/prometheus/results/agent-session-orvane-1k.txt`):
1. **Ingest**: 6 files, 961 rows. 2. **Discover meaning**: 2 of 4 file kinds and 21 of 24 columns understood with no help; 5 questions; 0 silent errors. 3. **Relationships**: 4 of 4 file links. 4. **Ambiguity**: "Deccan Pumps Unit" → AMBIGUOUS with candidates; unconfirmed meanings → ABSTAINED. 5. **Event**: Kalinga Castings moves PR/26-27/7310 from 16 Dec to 28 Dec (observed between exports). 6. **Affected commitments**: 5 order lines, 4 customers, via 2 assemblies built from the casting. 7. **Exposure**: ₹5,05,532.00, equal to the oracle; all 4 customers also have bills over 90 days overdue. 8. **Interventions**: NOTIFY ₹3,047 modelled cost; expedite ₹16,632 and becomes cheaper above a 4.06%/week penalty; alternative foundry ₹21,840. 9. **Proposal**: NOTIFY, `PROPOSED_NOT_AUTHORISED`, 7 evidence references, policies triggered (credit hold, no message without approval), executes nothing.

The same tools serve the HHO dataset unchanged: Kestrel, NT$10,210,000 exposure, EXPEDITE (`agent-session-kestrel.txt`).

## 7. Benchmark results and limitations

`node bench/prometheus/run.js` (results: `bench/prometheus/results/latest.json`). Same four tasks for every approach: T1 which order lines become late, T2 value at risk, T3 overdue receivables of the affected customers, T4 total overdue receivables. Truth: independent oracle (`bench/deep-core/oracle.js`) and integer-paise receivables from the generator.

| Size (runs) | Records | C: tasks exact | C tokens to agent (est.) | B: raw context (est.) | B: needed rows found @20 / @100 | A: config items | Discovery before / after help | Questions | Silent field / role errors | Compile | Slowest call |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1k (3 seeds) | 958–961 | 12/12 | 7,277–7,382 | ~52,000 | 5.7–9.7% / 12.9–17.9% | 42 | 79–88% / 100% | 5–7 | 0 / 0 | 65–145 ms | 30 ms |
| 10k (3) | 9,587–9,599 | 12/12 | 7,286–7,411 | ~529,000 | 2.8–4.2% / 3.0–6.3% | 42 | 83% / 100% | 7 | 0 / 0 | 0.76–0.87 s | 0.53 s |
| 100k (1) | 95,961 | 4/4 | 7,431 | ~5,330,000 | 3.1% / 3.1% | 42 | 83% / 100% | 7 | 0 / 0 | 24.3 s | 31.4 s |

How to read it:
- **C (Starlane)**: every answer exact in 7 of 7 runs; the agent's context stays flat (~7.4k tokens including tool definitions) because it asks for calculations, not rows. Relationships 4/4 in every run.
- **B (ordinary retrieval)**: a correct answer needs 62 to 321 specific rows (the delayed PO in both exports, the BOM of affected assemblies, stock, and every competing open order, because allocation is global). BM25 top-20 or top-100 retrieves a few percent of them; T4 needs every invoice and receipt. Reading the whole export is 52k to 5.3M tokens. **The LLM's answer accuracy for B was NOT measured**: no approved model access (the Claude CLI in this container is not signed in). The retrieval numbers bound what any agent could see, not what it would say.
- **A (manual configuration)**: 42 mapping decisions (columns, date formats, joins, receivables columns) regardless of size; answers are exact *if* the mapping is right (upper bound, same engine). C needed 5–7 yes/no answers plus the receivables mapping declared by hand. Neither was timed with a person.
- **Token counts are estimates** (UTF-8 bytes / 4); no tokenizer. Cost per task in money is not given: it depends on the customer's model.

Failures and limits, reported plainly:
1. **Defect found and fixed: discovery recognised nothing above 2,000 rows.** Column fill and distinct keys came from a 2,000-value sample, so a 4,200-row item master had "no key", and all four files went UNRESOLVED (the system abstained, it did not answer wrongly). Fixed in `profile.js` (shapes still sampled, counts and keys use every row). Files of ≤2,000 rows are profiled exactly as before; Meridian, Kestrel and Apex outputs are identical before and after.
2. **Spurious relationship accepted silently** in 2 of 7 runs: "Agreed Tariff" (sales price) → "List Tariff" (item price), 42/43 values equal. Not used for joins, answers unaffected, but it breaks "no silent errors" for relationships. Not fixed.
3. **Latency at 100k**: comparing interventions re-plans the whole order book per option (31 s). Fine for a batch brief, not for an interactive agent. Fix: plan only the sub-network of the affected item (Stage III). A per-workspace cache already makes the second call (prepare_decision) instant.
4. Synthetic data written by the same team that wrote discovery; the held-out word list limits but does not remove that bias. Generator makes many old invoices overdue, so "all affected customers are over 90 days" is partly an artefact.
5. Receivables mapping is declared by a person; discovery covers 4 roles only.
6. Not tested: 1M records, real exports, real users, concurrent callers, any LLM using the tools.

## 8. Security assessment (Aegis integration)

Tests: `mcp/enterprise-intelligence/harness.test.js` (11, over real MCP stdio) and `lib/intelligence/kernel.test.mjs` (7, in CI via `npm test`). All pass.

| Threat | Control | Result |
|---|---|---|
| Cross-tenant read | Tenant bound to the credential at start; ids hashed with tenant; no tenant argument | Foreign id and random id give identical NOT_FOUND; names from tenant A return 0 matches in B |
| Over-broad access | Scopes per tool; money released per scope (`sales:values`, `purchasing:costs`, `receivables:read`) | Read-only agent: values redacted, exposure/compare/proposal FORBIDDEN, price cells in evidence redacted |
| Inference through aggregates | A sum needs the same scope as the field; PO value sums need `purchasing:costs` | Counts allowed, sums FORBIDDEN without scope; sales agent cannot sum PO values |
| Prompt injection in source data | promptGuard detection; neutralised text returned inside `{untrusted_source_text, flags}`; remarks not searchable; no action tools exist | Injected memo flagged and neutralised |
| Arbitrary query / file access | Closed schemas; allow-listed fields; evidence only from files in the workspace | SQL, extra args, `../../.env`, `/etc/passwd` all refused |
| Error leakage | Fixed error strings | No path, stack, SQL or env name in any refusal |
| Revocation, budgets | Revocation list re-read per call; call, row and byte budgets | Revocation effective on the next call; oversized result refused, not silently cut |
| Audit | Hash-chained JSONL; argument digests, not raw arguments | Chain verifies; one edited entry breaks it |
| Production exposure | Dataset loader accepts only generator or bench directories; stdio only; no DB env read | No network listener exists |

Gaps (not solved): identity is a local JSON file, not a signed token from an identity provider; no record-level policy inside a tenant (any `enterprise:read` agent sees all customers); counts by customer still reveal order volumes; injection detection is pattern-based and bypassable (the real defence is that no tool can act); audit is a local file; one principal per process. Production remains as Aegis found it on 8 Dec: Railway offline, Supabase exposure not ruled out. **Nothing here should run against production or confidential data until FD-01 and the Aegis P0 items are closed.**

## 9. External agent interoperability evidence

- **Verified**: the official MCP TypeScript SDK client 1.32.2 (protocol 2025-11-25) over stdio, 11/11 harness tests; the independent **MCP Inspector CLI 0.18.0** listed the tools and called `enterprise_search` successfully.
- **Not verified**: Claude Desktop, Claude Code, ChatGPT or Gemini as clients. The Claude CLI in this container is not signed in, so no LLM drove the tools. A ready config to try on your own machine is in `mcp/enterprise-intelligence/README.md`; treat that as untested until you run it.
- The "agent" in the transcripts is a scripted client. It proves the agent does not need raw data in context; it does not prove an LLM will choose the right calls.

## 10. Founder walkthrough (reproducible)

```
git fetch origin claude/project-thread-onsdmk && git checkout claude/project-thread-onsdmk
npm ci
npm --prefix mcp/enterprise-intelligence install        # MCP SDK, isolated from the backend's dependencies
node mcp/enterprise-intelligence/agent-demo.js           # the 9-step agent session, 1,000 records (< 1 s)
node mcp/enterprise-intelligence/agent-demo.js dir:kestrel-cells principals/kestrel-planner.json   # HHO dataset
npm --prefix mcp/enterprise-intelligence test            # 11 protocol + security checks
node lib/intelligence/kernel.test.mjs                    # 7 kernel checks (also in npm test)
node bench/prometheus/run.js --sizes 1000                # quick benchmark; drop the flag for 1k/10k/100k (~4 min)
npx -y @modelcontextprotocol/inspector --cli node mcp/enterprise-intelligence/server.js \
  -e STARLANE_EI_DATASET=orvane:1000 -e STARLANE_EI_PRINCIPAL=$PWD/mcp/enterprise-intelligence/principals/analyst-full.json \
  --method tools/list                                     # independent client
```

The HHO and Tally demos are untouched: `node scripts/deep-core/mfg-demo.js`, `node scripts/deep-core/tally-demo.js`.

## 11. Commercial positioning and potential buyers

| Segment | Shortest path to cash? | Why | What to sell first |
|---|---|---|---|
| 1. Manufacturers and distributors | **Yes** | Pain is concrete (late parts, overdue bills), the demo exists, a ₹25,000 replay needs no integration | Supplier-delay replay on their own exports (as in the Olympus plan: Pneumatics India 19 Dec, Allzone) |
| 2. Software providers needing embedded intelligence (Tally, ERP vendors, SI partners like HHO) | Not before 31 Dec; highest ceiling | They own distribution to thousands of MSMEs and lack exactly A + B; the tool contracts are what they would embed | 18 Dec Tally: show the read-only tools over the Apex Tally dataset; ask whether they would pilot an embedded "consequence" API |
| 3. Developers building agents | No | Crowded (Palantir, Glean, Celonis, Fabric all ship MCP), low willingness to pay for a new context layer, needs a hosted, secure service we do not have | Nothing yet; publish nothing until Aegis P0 is closed |

Pricing to test, in order: fixed-fee intelligence assessment (₹25,000 replay; US$2,000 evaluation for HHO, founder decision pending), then implementation fee + subscription per company; OEM/usage pricing only once a software provider asks for it. ₹50,000 by 31 Dec comes from segment 1, not from this infrastructure.

## 12. Branches, commits and draft PR

Backend branch `claude/project-thread-onsdmk`, stacked on #108 (`claude/project-thread-pfraww` @ `7fb9d58`). Draft PR [#109](https://github.com/ishantswami13-crypto/vantro-flow-backend/pull/109). Commits: `918d34c` (discovery fix above 2,000 rows), `26a8f4b` (kernel, MCP server, benchmark, docs). Do not merge; it inherits the #106 → #107 → #108 stack. Frontend: unchanged.

## 13. Prioritised 30-day roadmap (10 Dec → 9 Jan)

| # | When | Work | Proof required |
|---|---|---|---|
| 1 | 10–12 Dec | Nothing new in the HHO demo. Optionally show the agent transcript on Kestrel as a 30-second "your engineers' agents could ask this" slide, only if rehearsed | HHO reaction recorded in notes |
| 2 | 13–17 Dec | Tally prep: same tools over Apex Tally (`dir:apex-tally`), add receivables tools to it; one-page "embedded consequence API" sketch | Tally demo checks unchanged |
| 3 | 13–20 Dec | Close Aegis FD-01 and the P0 items; nothing infrastructure-shaped touches a customer file before | Aegis checklist |
| 4 | 18 Dec | Tally meeting: ask the four infrastructure questions (§14 test) | Written answers |
| 5 | 19–31 Dec | Revenue: two ₹25,000 replays (segment 1) using the existing engine | ₹50,000 collected |
| 6 | Late Dec | LLM baselines with approved spend (≤ US$50): one model, B vs C on the 4 tasks × 7 datasets, blind-scored | Accuracy, tokens, cost per task |
| 7 | Early Jan | Fix the spurious price relationship; scoped re-planning (target < 2 s at 100k); persist confirmed meanings (`semantic_assertions`) | Benchmark re-run, 0 silent relationship errors |
| 8 | Early Jan | Signed identity (short-lived token) and record-level policy for customers/suppliers | New adversarial tests |
| 9 | If a buyer asks | HTTP transport behind auth, on isolated infrastructure | Aegis review |

## 14. Reasons this thesis could fail

1. Buyers do not pay for "understanding"; they pay for a solved problem. The wedge may be the supplier-delay workflow, not infrastructure.
2. Incumbents add messy-file onboarding (Fabric's ontology agent already proposes entities). If Microsoft makes it good inside Excel/Fabric, our onboarding gap closes.
3. Our discovery is tuned on our own generators; real exports may be much worse (Olympus: 2 of 5 independent variants worked; Chinese headers and ROC dates stop it).
4. LLMs with code execution may get "good enough" answers from raw files for small companies, shrinking the value of exact tools. Unmeasured.
5. Agent-ecosystem buyers want hosted, certified, multi-tenant services; that needs security maturity we do not have yet (production offline, Aegis NO-GO).
6. Founder time: infrastructure work competes with the ₹50,000 and the HHO/Tally commitments.

What would support the thesis: Tally or HHO asks to embed or resell; a replay customer re-runs it monthly; LLM baselines show a large accuracy gap in our favour on real-shaped data.

## 15. Defensibility: what must be proven first

| Possible advantage | Defensible only after |
|---|---|
| Reusable semantic intelligence | Re-imports from 3+ real customers ask 0 questions; held-out accuracy on real exports ≥ 90% with 0 silent errors |
| Reduced onboarding effort | Timed with real people: minutes vs a mapping project, on their files |
| Evaluation and failure-case library | 50+ real, consented export variants with oracles; competitors cannot reproduce without the same customers |
| Organisation-specific context | Confirmed meanings and policies persist and measurably reduce questions over time |
| Verified economic reasoning | Exact on real data and audited by a customer's accountant |
| Reliable permission enforcement | Independent pentest; signed identity; record-level policy |
| Implementation expertise / distribution | A partner (Tally, an SI like HHO) contracts to distribute |
| Decision and outcome histories | Months of real decisions with observed outcomes; none exist yet |

No proprietary foundation model is proposed: nothing measured here needs one.

## 16. Recommendation

**Modify.** Pursue the infrastructure shape (typed, read-only, permission-aware tools over a deterministic kernel) because it costs little, it already works, and it is how software providers like Tally would buy. Do not lead with "infrastructure for the agent economy": agent access is commoditised and we have no hosted, secure service. Lead with the measurable wedge (messy exports → exact consequences in money, with evidence), sell it to manufacturers and distributors now, and use 18 Dec to test whether a software provider wants to embed it. Revisit after Tally, the first two replays and the LLM baselines.

# Project Prometheus II: The Proof — founder report

Date: 11 Dec 2026. Branch `claude/project-thread-onsdmk` (backend draft PR #109, frontend draft PR linked from it).
Everything below ran on synthetic data in an isolated container. Nothing was merged, deployed, sent, bought or connected to production. The HHO demo (PR #107/#108) and the frozen Tally demo were not touched.

## Verdict: PARTIALLY SUPPORTED

The kernel gives exact, evidenced, permission-aware answers on a company it was never tuned on, at 1k, 10k and 100k records, and a competent SQL analyst working over the same raw exports gets the consequence questions wrong once stock allocation matters. That part is supported.

What is not yet supported is the central claim about **agents**: no real language model has been run against either interface, because no model credential exists in this environment (no `GEMINI_API_KEY`, Claude CLI not signed in). The harness for that run is built and bounded; it has not produced a single model result, and none is reported.

## 1. What actually exists now (recovered state + this round)

| Piece | Status | Proof |
|---|---|---|
| Enterprise Intelligence Kernel v0.1 (`lib/intelligence/`) | Built, reuses Deep Core #106 unchanged except one discovery fix (profile all rows) | 7 kernel checks, 100/100 full `npm test` with Postgres 16 |
| 12 read-only typed tools (`contracts.js`) | Built: describe, search, resolve, relationships, evidence, exceptions, exposure, explain, query, data issues (new), compare options, prepare proposal | MCP harness 11/11 via official SDK 1.32.2 |
| Local MCP server (`mcp/enterprise-intelligence`) | Works with MCP Inspector CLI. Not tested in Claude Desktop/ChatGPT/Gemini clients | Stage I |
| Organisational change (`revisions.js`) | Built: new exports recompile; every old exception id returns `STALE` with what changed | 18 change/scope checks |
| Record-level authorisation | Built: credential limited to a department (Region Desk); figures cover only visible records; whole-company decisions refused | same 18 checks |
| Product integration | `/api/intelligence-lab/*` inside the real backend, behind `FEATURE_ENTERPRISE_INTELLIGENCE_LAB_ENABLED` (default OFF), behind the real `authMiddleware`, synthetic only | 14 route checks |
| Founder Intelligence Lab (frontend `/lab/intelligence`) | Built, five explorers in the product's own design system | screenshots in `lab-screenshots/` |
| Real-model experiment | **Harness only.** Not run | no key |

## 2. The new company (never in any demo)

**Veyra Motion Controls Pvt Ltd (fictional)**, servo drives and motion controllers (`bench/prometheus/veyra.js`). Headers were checked against Deep Core's vocabulary before generation ("Article Ident", "Physically Present", "Units Remaining", "Handover Due", "Provider Org"...). Planted: two departments (Region Desk on sales, Buyer Desk on purchases), customers spelled differently in sales and accounts, a duplicate item code with different stock, a sales line with no promised date on an affected assembly, a bill number appearing twice with different amounts, receipts mixed with credit notes, USD lines, three date formats, and an 11-day supplier slip in a second export.

**Freeze:** the held-out set (seed 1777) was written with sha256 hashes in commit `e55a71d` before any final run (`bench/prometheus/frozen/MANIFEST.json`). Development used seed 777 only. The experiment refuses to run if one byte differs.

**Honest caveat:** I wrote both the generator and the system, so "never seen" means "different seed of a generator I built", not an independent company. Two ground-truth bugs were found on the dev seed before freezing (the shared oracle compared USD prices to INR costs; fixed in truth, Deep Core was already right).

## 3. The decisive experiment (deterministic protocol, NOT a model run)

Same frozen exports, same notes from "the business", seven tasks, scored automatically against frozen truth.

- **System A:** an expert-written SQL analyst over read-only SQLite loaded from the raw exports (the strongest non-Starlane baseline I could write: it maps "Pvt Ltd" to "PRIVATE LIMITED", parses three date formats, excludes USD, detects every planted data issue).
- **System B:** a scripted caller of the Starlane tools.

| Records (held out) | SQL analyst correct | Starlane correct | Starlane compile |
|---|---|---|---|
| 908 | 7/7 | 7/7 | ~0.07 s |
| 9,104 | **3/7** | 7/7 | ~0.5 s |
| 91,099 | **4/7** | 7/7 | ~14 s |

Why SQL failed: the analyst's rule ("open lines for assemblies using the delayed part, promised between the old and new arrival date") counted lines that stock already covers. At 10k it named a customer who is not at risk, overstated exposure, and pulled in that customer's overdue receivables; on the recalculation task it still reported 2 lines where the truth is 1 (₹4,89,878 vs ₹1,60,022). The fulfilment plan is the difference.

What this does **not** show: at 1k the simple SQL heuristic was fully correct, and it needed about 1.7k tokens of tool output against 7–9k for Starlane (estimates: characters ÷ 4). A model writing SQL may do better or worse than my analyst; that is exactly the unrun experiment. One harness fix was made after the held-out run: my scripted Starlane caller crashed when the recalculated delay left nothing at risk (100k, task 7); the system's answer was right, the script was fixed and rerun.

## 4. Real model verification: NOT DONE

`bench/prometheus/gemini.js` + `experiment.js --mode=model` is ready: Gemini function calling, ≤220 model calls per process, 4.5 s spacing, synthetic data only, records tokens, latency, tool calls, tool errors and figures not traceable to any tool output. To run it the founder adds `GEMINI_API_KEY` in Project settings (environment), then:

```
node bench/prometheus/experiment.js --mode=model --model=gemini-3.1-flash-lite --size=1k
```

Prompt-injection, invalid-request and permission probes with a model are also unrun.

## 5. Organisational change (all pass, against the independent oracle)

Supplier slips further, partial receipt (20 of 80), invoice correction, customer re-promise, permission revoked (cached comparison refused too), entity correction (an oddly spelled debtor is not merged on similarity; once a person links it, receivables join with basis `CONFIRMED_BY_PERSON` and receipts apply). Old ids return `STALE`, never the old answer.

## 6. Security gates for the prototype

Pass: cross-tenant (lab tenant derived from JWT user; ids don't cross users), record-level (desk), aggregate leakage (restricted totals cover only visible rows; no company-wide counts in titles), field redaction by scope, injection text neutralised, cache isolation (cached costs not released without `purchasing:costs`), revocation re-read each call, closed schemas, byte/row/call budgets, fixed error messages, hash-chained audit. Not done: an external security review, fuzzing, the MCP server over any network transport.

## 7. Developer quick start (measured)

Clean clone → first correct answer (Orvane exposure ₹5,05,532 = oracle): **4.9 s** (clone 0.75 s, `npm ci` 2.5 s + 1.1 s, first answer 0.5 s). Caveat: warm npm cache in this container; a cold machine will be slower.

## 8. Attacking my own assumptions

- **Is SQL simpler?** Yes for lookups and data-quality checks; SQL got all of those right. It is wrong for consequence questions that need allocation, and the failure is silent (a confident wrong number).
- **Is RAG enough?** Stage I measured BM25 recall of the needed rows at 3–18%; no.
- **Too much correction?** Veyra needed 5–7 confirmations; zero silent field errors. Acceptable for a pilot, unproven at real-customer messiness.
- **Entity-resolution errors?** The kernel refuses uncertain merges; the cost is unmatched receivables until a person links names.
- **Latency?** 100k compile ~14 s and option comparison ~30 s per call (Stage I). Fine for a daily brief, too slow for chat. Needs incremental compile.
- **Do agents benefit?** Unknown until the model run. Strongest evidence for: correctness at scale and permission-aware answers. Against: more tokens than a well-written query on small data.
- **Workflow or infrastructure?** Today it is a workflow product (supplier delay → customers → cash). Calling it infrastructure needs external developers and real model clients, neither of which exists yet.

## 9. Product integration (smallest safe)

Done: lab API in the real backend and a lab page in the real frontend, both off by default. Not done: Agents page listing, Vault, Spaces, Missions, Executive Brief, and an App Studio procurement app; those need real tenant data paths that the constraints forbid for this prototype.

## 10. Public launch candidate

Not built. Acceptance tests a public synthetic experience must pass first: lab flag on only in an isolated deployment with no database credential; all 14 route checks plus the 18 change/scope checks green; no route accepting a path, URL or upload; rate limit per IP; a model run with published, real numbers. Railway production is offline and Supabase exposure is not ruled out, so nothing public should go live until that is resolved.

## 11. Commercial

The evidence supports selling a **workflow outcome**, not infrastructure: "a supplier slips, you know by morning which customers, how much, and what they already owe you". Smallest safe paid engagement: a 2-week paid pilot (₹25,000–50,000) on one manufacturer's exports, run offline by us, read-only, no messages sent, ending in a written exposure report. That fits HHO (12 Dec) and the Tally conversation (18 Dec) without new infrastructure. The ₹50,000 by 31 Dec target needs one or two such pilots; nothing here proves demand.

## Completion criteria

| Criterion | Result |
|---|---|
| New company + frozen held-out set before final tests | Met |
| 1k → 10k → 100k | Met |
| Decisive experiment with a real model | **Failed: no model access** |
| Deterministic comparison, strong baseline | Met |
| Organisational change tests | Met (6 kinds) |
| Record-level auth, cache isolation, revocation | Met |
| Product integration, safe and reversible | Partially met (lab only) |
| Founder lab with screenshots | Met |
| Timed quick start | Met (warm cache) |
| App Studio procurement app | Not met |
| Public launch candidate | Not met (criteria written) |
| External client verification (Claude/ChatGPT/Gemini) | Not met |

## How to run everything

```
npm test                                                   # 100 suites incl. kernel, change, lab routes (needs Postgres)
node lib/intelligence/change.test.mjs                      # change + record scope, no DB
node bench/prometheus/freeze.js --verify                   # frozen set unchanged
node bench/prometheus/experiment.js --mode=protocol --size=10k
node scripts/intelligence-lab-local.js                     # lab API on 127.0.0.1:4100
cd ../vantro-flow-frontend && NEXT_PUBLIC_API_URL=http://127.0.0.1:4100 npm run dev   # /lab/intelligence
```

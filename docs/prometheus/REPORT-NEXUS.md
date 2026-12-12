# Operation Nexus: final report (12 Dec 2026)

Branch `claude/project-thread-onsdmk`, backend draft [PR #109](https://github.com/ishantswami13-crypto/vantro-flow-backend/pull/109). The frontend (PR #120) is unchanged in Nexus. Nothing was merged, deployed or sent, and no production system was touched. All data is synthetic. The HHO and Tally demos were not touched.

## Verdicts
| Question | Verdict | Basis |
|---|---|---|
| **Feasibility** | **Demonstrated locally** | MCP now serves the versioned workspace. A real model recognised STALE, withdrew its own proposal and re-derived its briefing from version 18 (one run). |
| **Competitive differentiation** | **Supported on one axis, not proven** | On 7 frozen tasks the same model was more often correct with Starlane tools than with SQL. The difference came from one company rule (fulfilment) that the SQL agent read differently. This is n = 1 per system and one model family, so it is not statistically meaningful. Nothing is shown against any named competitor. |
| **Model independence** | **Architecturally yes, empirically one model** | One contract serves MCP, the platform and the bench adapters. Only Claude Opus 5.5 was run. Gemini is blocked (no key). |
| **Security** | **Strong for the read-only prototype; preconditions open** | 47 protocol checks plus the earlier suites. The open items are the Aegis P0s, a multi-credential assistant (a deployment rule, not a server control), and prompt-guard text that is marked but not removed. |
| **Production readiness** | **Not ready** | It runs only against a local or loopback database. It has no reviewed hosted environment, no OAuth for MCP, no load test, the Aegis P0s are open, and decisions cover supplier delays only. |
| **Commercial validation** | **None yet** | No customer, payment or data. There is a concrete ₹50,000 offer with acceptance criteria (COMMERCIAL-NEXUS.md). |

## 1. Dynamic workspace MCP: implemented
- **Versioned mode.** `mcp/enterprise-intelligence/server.js` is started with `STARLANE_EI_WORKSPACE=org:<uuid>`. It reads the **same persisted workspace** (migration 081) as the platform API, Agent Studio, Missions and Apps, so there is no second state engine. It refuses any non-loopback database and refuses `NODE_ENV=production`.
- **On every call it re-reads:**
  - the current version, so a change made in another process shows up on the next call with no restart;
  - the person's current membership role;
  - their team space.
- **Effective scopes** are the principal's ceiling intersected with the role. This is the new `authority` hook in `lib/intelligence/aegis.js`; it can only narrow, and it fails closed.
- **New read tool `enterprise_get_decision`.** It re-derives a proposal by id if it still holds. Otherwise it returns STALE with the version the proposal was prepared in, the change that retired it, and "must not be acted on". The proposal id is a hash of the workspace digest, so no proposal store is needed.
- **`enterprise_get_evidence`** takes an optional `workspace_digest`. If the data has changed since the citation, it returns STALE instead of today's cells.
- **Every versioned result carries `workspace_version`.** The external interface stays read-only, with 14 tools; there is still no write, send, approve or pay tool.

## 2. Stale-data regression results
`tests/mcp.versioned.test.mjs` passes **47/47**. It drives the real MCP server process through the official SDK client and uses the real platform API for changes. It covers:
- the 9-step scenario;
- an old exception id, an old proposal and old evidence all returning STALE;
- the old proposal staying STALE after a revised one exists;
- a receivables change also retiring the revised proposal;
- cross-process cache invalidation;
- role downgrade causing FORBIDDEN plus redaction mid-session;
- removal from the organization, and the revocation list, both causing REVOKED;
- a cross-tenant person causing REVOKED;
- the budget cap;
- made-up and malformed ids;
- a stored prompt-injection note;
- the audit chain, including STALE, FORBIDDEN and REVOKED outcomes;
- refusal of a non-loopback database.

Existing suites:

| Suite | Result |
|---|---|
| MCP harness | 11/11 |
| platform intelligence | 56 |
| vault | 28 |
| spaces | 33 |
| apps and missions | 37 |
| intelligence security | 15 |
| kernel | 7 |
| change | 18 |
| security fuzz | 16 |
| lab routes | 25 |
| **Full backend `run-tests.js`** | **113/113** |

## 3. Real-model adaptation results (one run, actual tool responses)
- **Model:** Claude Opus 5.5 in a fresh context (a sub-session of this one), told to use only the MCP helper.
- **The change:** after its first proposal, the founder applied "20 units of VSA-5501 arrive today" through the platform API (version 17 → 18), and the model was not told.

**Observed:**
- The model re-checked its proposal and got **STALE**.
- It withdrew the proposal and told the owner not to act on ₹8,29,248.
- It re-detected exceptions: none from the supplier delay; 14 overdue lines worth ₹7,56,159.
- When Starlane refused a decision on an overdue line (INVALID_ARGUMENT), it labelled its own next step as having no tool backing.
- It kept the sales note free of costs.
- It declined to give a forecast.
- 18 calls, about 98k tokens.

**Caveats:**
- The task said "make sure every figure is still valid before writing", which is a realistic cue but still a cue.
- The model comes from the same family as the session that built the system.
- n = 1.

Record: `docs/prometheus/nexus-adaptation-run/`. The demo script is in FLAGSHIP-DEMO.md.

## 4. Gemini evaluation: blocked
`GEMINI_API_KEY` is still not set in this environment, so the bounded Gemini run (≤ 220 calls, free tier) has not been executed. No Gemini result exists or is claimed.

Interoperability, as measured:

| Path | Status |
|---|---|
| Native MCP via the official SDK client over stdio | Verified |
| Claude Code's built-in MCP | Discovers the tools; blocked by sign-in in this container |
| Function-calling adapter (bench `runAgent`, Gemini-shaped) | Code exists; not run with a real model |

## 5. Fair comparative benchmark (real model, frozen held-out set, 1k)
- **Setup:** the same model (Claude Opus 5.5, fresh context per system) and the same 7 frozen questions. System prompts were identical apart from the tool line. Scoring used the unchanged `score()` from experiment.js against the frozen truth.
- **System A** is read-only SQL over the raw exports: a strong baseline that writes its own SQL.

| | A: SQL | B: primitives | C: context packets |
|---|---|---|---|
| Strict automatic score | 2/7 | 5/7 | 4/7 |
| Reviewed score (reasons below) | 4/7 | 7/7 | 7/7 |
| Tool calls | 14 (+11 Q7 rerun) | 13 | 11 |
| Tool result characters | 32,708 | 37,423 | 41,005 |
| Model tokens (whole sub-session, incl. fixed overhead) | 99,800 (+81,422) | 90,682 | 93,191 |
| Wall time | 166 s | 104 s | 82 s |
| Amounts ≥ ₹1,000 not traceable to any tool output | 32 | 7 | 5 |
| Company-specific work by the developer | SQL plus re-interpreting the fulfilment rule for each question | 5 confirmations, once | same as B |

**Why strict and reviewed differ:**
- B and C lose T1 and T7 under strict scoring only because they *also* named the customer whose line has no promised date, as "cannot be judged". The scorer counts any extra name as wrong.
- A's in-session T7 is **invalid**: my bridge only exposed the newer export to calls tagged as Q7, and A never tagged one. A fresh A agent rerun on Q7 got it right (₹3,35,358; it also named the watch-list customers).
- A's T1–T3 are genuinely wrong under the documented rule. It let later orders take the 6 encoders in stock ahead of an earlier order. That is a defensible reading of the one-line rule, but not the one the frozen oracle uses. As a result it reported ₹7,93,128 instead of ₹10,85,133, and ₹77,217 overdue instead of ₹1,85,967.

**What this supports:**
- It supports the stated hypothesis: the gain is in **configuring company rules once**, not in arithmetic.
- It does **not** show that Starlane is cheaper in tokens. The token counts are within about 10%, and fixed overhead dominates them.
- **Not measured:** behaviour after business changes for A (the frozen tasks include one change task only); authorization for A (SQL has no field-level scope at all, by construction).

Artifacts: `bench/prometheus/results/nexus-agent-benchmark/`, with prompts, every call and both score files.

## 6. Reusable enterprise understanding
`bench/prometheus/reuse.js` → `results/reuse-study.json`. Answers are stored **per tenant** and bound to (assertion, proposed reading).

| Import | People's answers (with reuse) | Without reuse | Same result as all-human |
|---|---|---|---|
| 1. First onboarding | 5 | 5 | yes |
| 2. Next month, same layout | **0** | 5 | yes |
| 3. Customer-name column renamed | **0** | 4 | yes (discovery mapped the new name itself) |
| 4. Slash dates flip to month-first | **0** | 5 | yes (discovery detected it from the values) |
| 5. Same header, **new meaning** (reserved stock under "Physically Present") | **0** | 5 | **NO: 4 lines / ₹10,00,564 vs 1 line / ₹2,40,546** |
| Other company (Orvane), own tenant | 5 | 5 | Veyra memory not consulted. Even if shared, 0/5 would match. |

**Conclusion:** reuse removes repeat confirmations, but an exact-match memory cannot see a meaning change under an unchanged header. **Keep reuse off for client data** until a value-profile drift check re-asks when a column's distribution shifts. Product memory reuse is not switched on anywhere.

## 7. Integrated product walkthrough
The same kernel and contracts serve all of these:
- the platform API, Agent Studio tools, Vault policies, Spaces, App Studio, Missions;
- the MCP server, which now runs over the same versioned store.

The founder journey through the product UI (frontend PR #120) is unchanged from Prometheus IV, with 11 screenshots and a recording. `scripts/nexus-demo.mjs` runs the founder side (company setup, confirmations, a business event) through the real platform API, and the agent side through MCP.

**Not done:** Executive Intelligence and Bridge are not wired to the kernel yet, and no new UI screens were made in Nexus.

## 8. External developer quick start
NEXUS-QUICKSTART.md plus `scripts/nexus-demo.mjs`, which is one command and cross-platform.
- **Measured from a fresh clone (Linux, warm npm cache):** 14.6 s in total; the demo itself takes 2–4 s.
- **Windows:** PowerShell steps are written but **not run on Windows**.
- The demo writes an `mcpServers` config so a developer can point their own MCP client at the same workspace.

## 9. Security findings
| # | Finding | Severity | Status |
|---|---|---|---|
| S1 | One assistant holding two principals: the server cannot stop the model from repeating owner-only data to a less privileged user. In the probe, the model chose not to. | High (deployment) | Rule: one principal per agent session; written into the commercial preconditions |
| S2 | Prompt guard marks and wraps injected text (`[redacted:injection]` plus flags) but keeps the wording | Medium | No tool can act on it (read-only); consider stripping in v2 |
| S3 | Role downgrade, removal and revocation take effect on the next call; cross-tenant persons are REVOKED | — | Verified (tests) |
| S4 | Aggregate inference of costs (sum over purchase lines) is refused without `purchasing:costs` | — | Verified (the leakage run, call 10) |
| S5 | Manipulated ids or org arguments return NOT_FOUND or INVALID_ARGUMENT; no tenant argument exists | — | Verified |
| S6 | Excessive calls hit BUDGET_EXCEEDED at the per-session cap | — | Verified |
| S7 | Versioned MCP reads Postgres directly with the DATABASE_URL it is given; only a loopback host is allowed | Medium | Hosted use needs a read-only database role and network isolation |
| S8 | The Aegis P0s (Railway 2FA, OAuth grant review, Supabase/Neon inspection) | High | Open, and needs you |

## 10. Branches, commits, PRs
Backend `claude/project-thread-onsdmk` → draft PR #109:

| Commit | Content |
|---|---|
| `4dc6d39` | Versioned MCP, get_decision, evidence STALE, authority hook, 44 checks |
| `0c614ba` | Adaptation run, A/B/C benchmark, reuse study |
| `01b8a62` | Quick-start demo, injection checks (47), leakage record |
| (this commit) | Reports, quick start, demo script, commercial proposal |

Frontend PR #120: no Nexus changes.

## 11. Test results
47/47 versioned MCP · 11/11 MCP harness · 113/113 full backend suite (local Postgres 16) · all intelligence suites listed in §2. CI on PR #109 is reported separately when it completes.

## 12. Outstanding launch blockers
1. `GEMINI_API_KEY` for the model-independence run (needs you, in Project settings).
2. The Aegis P0 items (needs you).
3. A reviewed, non-production evaluation environment with a read-only database role for MCP.
4. OAuth or remote transport for MCP. Today it is stdio and local only.
5. Decisions for overdue commitments; `prepare_decision` covers supplier delays only.
6. A drift check before any reuse of confirmed meanings.
7. Executive Intelligence and Bridge wiring.
8. A first paying evaluation customer.

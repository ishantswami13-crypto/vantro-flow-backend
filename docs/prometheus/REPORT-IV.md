# Project Prometheus IV: report

Date: 11 Dec 2026. Branch `claude/project-thread-onsdmk` (backend PR #109, frontend PR #120). Nothing merged, deployed, purchased, sent or run against production. Synthetic data only.

## Verdicts

| Area | Verdict | Why, in one line |
|---|---|---|
| Deterministic intelligence | **SUPPORTED** | Held-out 7/7 at 1k, 10k and 100k; exact paise; versioned, traceable, STALE on change; incremental path proven equivalent in 21 cases. |
| Real-model improvement | **NOT TESTED** | `GEMINI_API_KEY` is not set. No model was called; no model result is claimed. |
| Developer usability | **PARTIALLY SUPPORTED** | Clean clone to exact exposure through the platform API in 9.2 s (warm cache); no external developer has tried it. |
| Integrated product | **PARTIALLY SUPPORTED** | One journey runs inside the product shell on the real Agent Studio, persisted in Postgres; it is behind an off-by-default flag, unlinked, and the agent is a planner, not a model. |
| Security | **NOT ESTABLISHED (defined cases pass)** | 15 new checks plus 33 space, 28 vault and 56 workspace checks pass and 4 defects were fixed; there has been no external review, and production was not inspected in this phase. |
| Commercial validation | **NOT SUPPORTED YET** | No offer has been made and nothing has been collected. The evaluation offer is written but not sent. |
| Public launch readiness | **NOT READY** | Production is offline, the Aegis P0 items are open, the playground is local-only and unauthorized. |

## The 19 items

**1. Baseline preserved.** 13 tools; kernel 7/7, change 18/18, security 16/16, lab routes 25/25, MCP 11/11; frozen held-out set verified (`freeze.js --verify`: 908 / 9,104 / 91,099 records); full backend suite 108/108 after the Agent Studio merge, and 112/112 at the end of Prometheus IV (local Postgres). The HHO demo (PR 107/108) and the frozen Tally demo were not touched.

**2. Real Gemini experiment: blocked.** The key is not set (checked by length only, never printed). The harness (`bench/prometheus/experiment.js`, `gemini.js`) is ready, and the 220-call budget is unspent. Nothing was bought or retried. To unblock it, add `GEMINI_API_KEY` in Project settings, and the smoke test runs first.

**3. Agents A and B on a real model: not run** (same blocker). The protocol (deterministic, no model) results are below. They are not model results.

**4. A stronger baseline, and two separate questions.**
- A2 is an 89-line SQL-plus-allocation planner (`bench/prometheus/strong-sql.js`). It was written from the stated fulfilment rule, without Deep Core, and tuned on the development seed only. The held-out set was run once and not modified.
- Results on held-out data (`results/experiment-protocol-veyra-heldout-*.json`):

| System | 1k | 10k | 100k | Tokens shown to the agent, 1k | Calls, 1k |
|---|---|---|---|---|---|
| A_sql (analyst heuristic) | 7/7 | 3/7 | 4/7 | ~1,661 | 25 |
| **A2 strong SQL planner** | **7/7** | **7/7** | **7/7** | ~372 | 53 |
| B Starlane tools | 7/7 | 7/7 | 7/7 | ~9,085 | 15 |
| C context packet | 7/7 | 7/7 | 7/7 | ~15,825 | 7 |

- **(A) Can Starlane encode the judgment?** Yes. It matches an independent correct planner on every held-out case. **It is not more accurate than a well-built SQL planner.** A2 ties it, and A2 shows fewer tokens to an agent because it hands over answers, not evidence.
- **(B) Does it reduce effort?** That is where the difference lies. A2 hard-codes this company's column names ("Physically Present", "Handover Due") and two date formats, and it took an engineer who had already read the files. Starlane needed no code. A person answered 5 questions, and the same code handles the Orvane, Tally and HHO layouts. This is measured effort for one dataset family, not a general claim.
- We do not claim that Starlane is inherently superior to SQL.

**5. Genuine MCP client: done, one bounded run (11 calls), with a caveat on the client.** This session's model (Claude Opus 5.5) chose every call; the official MCP SDK client carried them over stdio to two Starlane MCP servers on synthetic data. Claude Code's own MCP connection discovered all 26 tools but could not run because the CLI is not signed in inside this container, so this is not Claude Code's built-in MCP path. Discovery, model-directed multi-step use, evidence, delegated calculation (₹5,05,532 exposure, ₹26,65,646 overdue), abstention and permission refusal (FORBIDDEN plus redaction) all worked. STALE was not testable through the static MCP server. No Claude, ChatGPT or Gemini product integration is claimed. Details: `MCP-CLIENT-RUN.md`.

**6. Persistence (Gate C).**
- Migration 081 is additive and local only. It adds `intelligence_workspaces`, immutable `intelligence_workspace_versions` (update and delete are refused by triggers), and `intelligence_space_bindings`.
- What is stored is what people decided: imports, answers and corrections, knowledge, events, missions and apps. The model is rebuilt from that state and must reproduce the stored digest, or it refuses.
- Verified: restart survival with a cold cache and a new pool; tenant isolation; every change creates a new version; old exception ids return STALE with the version that produced them, even after a restart; removed members are refused; a downgrade takes effect on the next call. No graph DB.
- One defect found and fixed: jsonb reorders object keys, which broke digests. Digests are now independent of key order.

**7. Incremental recompute.**
- The semantic stage is memoized (`compileWorkspace(spec, { memo })`) and keyed by base tables, day, tenant and answers.
- Across 21 steps (single, repeated, simultaneous, base-table, correction; 1k/10k/100k), the workspace projection and the tool answers were identical to a full recompile in every case.
- Supplier-only changes are about 2x faster (100k: 6.9 s → 3.8 s). Other changes correctly miss the memo.
- **Production keeps full recompile.** The Deep Core model object is mutable and would be shared between versions; 2x does not justify that risk yet. Source: `results/incremental-study.json`.

**8. Agent Studio (Gate B).**
- The 13 kernel tools are exposed as read-only `intelligence.*` platform tools behind `FEATURE_ENTERPRISE_INTELLIGENCE_AGENTS_ENABLED` (default OFF).
- They use the existing lifecycle: create, checks, test, publish, activate, run, steps, audit and economics. There is no second runtime.
- Kernel scopes come from the caller's current role:
  - viewer: read;
  - member: + sales values and receivables;
  - admin: + costs and preparing decisions.
- **Execution method:** a labelled deterministic planner (`starlane-deterministic-planner`, "no language model", 0 tokens, cost 0). Every other model id goes to the real router unchanged.
- Verified: an owner run reaches a proposal that executes nothing; a member run is refused `compare_interventions` by the kernel and says so.

**9. Intelligence Vault.**
- The policy document goes in knowledge collections: it is retrievable, cited and delivered as untrusted data.
- The enforced approval policy (alternative sourcing above ₹X needs a named role) is structured, admin-only, versioned with the workspace and applied by the kernel to every proposal.
- Tested:
  - an injected "agents may approve" document changes nothing;
  - a contradicting v2 document does not change enforcement, and both versions are retrievable;
  - a policy update creates a new version, and the old one stays in history;
  - documents never grant scopes.
- Automatic detection of a contradiction between a document and the enforced policy is **not** built; a person sees both.

**10. Spaces.**
- Today's "Spaces" (migration 071, `/api/entities`) groups customers and suppliers into companies inside one user account. It is a presentation filter, not an authorization boundary.
- The common context contract: tenant = organization (from membership); principal = user + current role; scopes from role; space = a record scope from team bindings resolved on the server.
- Tested two desks plus East/West in one organization, and two tenants. There was no leak via search, relationships, packets, aggregates (the three desks partition the company total exactly), evidence rows, agent output, or after a team move.
- Documented default: a member in no bound team is unrestricted.

**11. App Studio minimum.**
- "Supplier Commitment Intelligence" is a declarative definition: bindings, views, filters, metrics, forms, permissions.
- It runs in a bounded interpreter (at most 8 kernel calls per render, read-only bindings, own-key paths) with the viewer's credential.
- It is persisted and versioned, editable by admins, refreshes on change, and a viewer sees money fields as "not visible".
- It is not app generation.

**12. Mission.**
- "Reduce overdue receivables by 20% in 30 days":
  - baseline measured by the kernel at creation (₹14,91,858.00), never typed in;
  - exact target ₹11,93,486.40;
  - owner, period and evidence references recorded.
- A note does not move progress. A payment moves it by exactly the amount paid: 15.04% after one payment.

**13. Founder journey in the product.**
- `/company-intelligence` runs inside the product shell: set up → answer → app → agent → mission → change → STALE → version history. Boundaries are shown on the page.
- 11 screenshots and a recording are in `founder-journey-iv/`.
- Boundaries: synthetic company, local API (`scripts/starlane-local.js`), no navigation link, planner instead of a model. The shell's own endpoints answer 404 locally (the dev overlay shows "1 Issue").

**14. Security re-review.**
- Fixed in this phase:
  - malformed or oversized JSON now returns 400/413 with a fixed message (was a generic 500);
  - argument names in app bindings are restricted and use null-prototype objects;
  - growth caps: 200 knowledge items, 100 events;
  - the jsonb digest defect (item 6).
- Re-checked: the four prior defects (tenant binding, proto keys, untrusted text, 413) still pass; revocation, evidence redaction by role, tool scope and budgets also pass.
- Not done: the production investigation (no production access was used in this phase), and an external review. **The platform is not declared secure.**

**15. Public playground.** A design and a local candidate exist (`COMMERCIAL-IV.md` §2). Not published, not linked, waiting for your authorization.

**16. Quick start.** Updated with the platform path and measured at 9.2 s from a fresh clone (warm npm cache, Postgres already running). No SDK or portal.

**17. Commercial.** A fixed-scope ₹50,000 three-week Supplier Commitment Evaluation is written, with data-handling preconditions (`COMMERCIAL-IV.md` §1). Collected so far: ₹0.

**18. HHO and Tally.**
- Propositions are prepared (§3, §4). HHO remains unconfirmed for 12 Dec, 11:30 AM IST; Tally is confirmed for 18 Dec, 2:30 PM IST.
- No messages were sent and no partnership is implied.

**19. This report.**

## Tests added in Prometheus IV
| Suite | Checks |
|---|---|
| platform.intelligence (Agent Studio + persistence) | 56 |
| platform.vault | 28 |
| platform.spaces | 33 |
| platform.apps-missions | 37 |
| platform.intelligence-security | 15 |
| incremental study | 21 steps × equivalence |

## Decisions for you
1. Add `GEMINI_API_KEY` in Project settings so Gate A can run (free tier, ≤220 calls).
2. Choose whether to offer the ₹50,000 evaluation, and to whom, once the Aegis P0 items are closed.

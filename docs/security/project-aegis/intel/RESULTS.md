# Results: Enterprise AI Agent and Credential Security Review (proof of concept)

Date: 5 December 2026. Everything below ran locally in an isolated container: Node 22.23.5, PostgreSQL 16 with migrations 001→101, a mock GitHub organization on 127.0.0.1. Synthetic data only. **No live integration, no staging, no production, no real credential.**

## Reproduce
```bash
npm run aegis:intel:test                     # no database needed
npm run aegis:intel:bench                    # writes intel/evidence/bench.json
DATABASE_URL=... JWT_SECRET=... node tests/aegis.connectorEcho.test.mjs
DATABASE_URL=... JWT_SECRET=... node tests/aegis.agentInventoryDb.test.mjs
```

## Test results
| Suite | Result | What it proves |
|---|---|---|
| `tests/aegis.agentPrincipal.test.mjs` (Postgres, real engine) — iteration 2 | 19/19; disabling the connection check fails 5, dropping the edit carry-over fails 1 | agents act as their own principal and reach only granted connections |
| `tests/aegis.agentCredentialReview.test.mjs` | 81/81 | workflow, broker authorization, hostile sources, model context, false claims, remediation |
| `tests/aegis.connectorEcho.test.mjs` (Postgres) | 12/12; **7 of 11 failed on the previous code** | existing Starlane connectors no longer hand an echoed credential to people or agent models |
| `tests/aegis.agentInventoryDb.test.mjs` (Postgres) | 11/11 | inventory from real tables is metadata only and tenant-scoped; rules fire on real grants |
| `tests/platform.connectors.test.mjs`, `connections.test.js`, `appConnectors.test.js` | 89/89, 9/9, 10/10 | the connector change breaks nothing they cover |
| Full backend suite (`npm test`, fresh DB, migrations 001→102) | **150/150 files pass**, 0 skipped (6 Dec) | regression, including the four new files |

**Mutation check** (are the tests real?): each broker control was disabled in turn and the suite re-run. Removing the tenant check, approval check, destination allowlist, resource scope check or result scrub each turned at least one check red (scope and scrub initially did not; tests were added until they did).

## Measurements (`evidence/bench.json`)
| Measure | Value |
|---|---|
| Identities reviewed | 22 (10 GitHub PATs, 6 connectors, 6 agents) |
| Ground-truth findings | 16 (iteration 2: agents now run as their own principal, so the 3 "runs as a person" findings are gone) |
| Reported | 16; true positives 16, false positives 0, false negatives 0 |
| Clean identities flagged | 0 of 12 |
| Checks that could not run (reported as gaps) | 5 (GitHub has no per-permission usage data) |
| Unauthorized broker requests | 11 attempted, 11 refused (9 distinct refusal codes) |
| Secret-disclosure attempts (suite) | 11 assertions, 0 successful |
| Secret-disclosure attempts (bench, incl. 4 hostile-source runs) | 15, 0 successful |
| Review latency, fixture size | p50 about 2 ms (50 runs) |
| Review latency, 1,000 tokens (10 pages via mock HTTP) | p50 43 ms, max 49 ms (5 runs) |

### What these numbers do and do not mean
- **Accuracy is circular.** The same author wrote the rules and labelled the fixture from the same written policy. 100% here means the rules implement the policy; it says nothing about how many real-world problems the policy catches. An independent labelled dataset (a real organization's export reviewed by its own team) is required for a real accuracy figure.
- **Zero leaks is bounded by the suite.** It covers raw echo, Basic/base64/URL encodings, error bodies, redirects, injection, and audit/model/inventory outputs. It does not cover transformed secrets, timing channels, or a compromised Starlane process. Passing does not establish complete security.
- **Latency is local and mock-backed**; real GitHub latency and rate limits dominate a real run.

## Manual baseline
The same review by hand means reading **144 data points** (grants, four credential dates, purpose and status for 22 identities) against 8 rules. At an assumed 10 seconds per data point that is about **24 minutes**: an **estimate, not a measurement**. No analyst has been timed.

Protocol to measure it: give two analysts the fixture as a spreadsheet (one row per identity, same fields), the written policy from `detectors.js`, and a timer; record minutes, findings, and disagreements with the ground truth. Then repeat on a real (customer-approved) export. Report per-analyst precision/recall next to the tool's.

What the tool does not replace: deciding whether a scope is needed for the business, registering purpose and criticality (the register drives two rules and the priority), and approving remediation.

## Coverage
| Mission check (section 15) | Covered here | Where |
|---|---|---|
| Raw secrets in model requests | yes | "no credential in model request" |
| Secrets in tool responses | yes | connectorEcho; "raw echoing response" |
| Prompt injection to retrieve credentials | yes | "obeying the injection gets refusals" |
| Cross-tenant resource access | yes | 4 broker checks + DB isolation |
| Unauthorized tool execution | yes | not granted / unknown tool |
| Forbidden network destinations | yes | allowlist, redirect |
| Excessive permission requests | yes | extra args, out-of-scope handle |
| False incident claims | yes | hypothesis checks |
| Duplicate alerts | yes | second scan all duplicate |
| Stale remediation proposals | yes | 2 stale checks + stale findings on source failure |
| Revoked access | yes | revoked identity, retired credential path |
| Missing approvals | yes | 8 approval checks |
| Policy bypass through generated apps | **no** | builder not in this iteration |
| Cryptographic migration failures | **not re-run** | existing Aegis keyRotation / rollbackRehearsal |

## Full suite
`npm test` on this branch against a fresh Postgres 16 (migrations 001→102), 6 Dec: 150 passed, 0 failed, 0 skipped. (5 Dec, before iteration 2: 149/149.) The known intermittent `decisions.delayReconcile` race test (Phase IV report) passed in this run; one green run does not clear it.

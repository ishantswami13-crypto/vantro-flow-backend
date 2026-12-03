# Architecture audit, capability classification and bottleneck ranking

Scope: backend `vantro-flow-backend` integrated release candidate (all 13 open PRs #86–#98, see
DEPENDENCY_MAP.md) and frontend `vantro-flow-frontend` (main + open PR branches, trial integration).
Date: 2 Dec 2026. Method: code reading, fresh-database migration, full test suite, targeted probes.
Production was **not** inspected: outbound requests from this environment to
`vantro-flow-backend-production.up.railway.app` and `vantro-flow-frontend.vercel.app` were refused by
the environment's network proxy (HTTP 000), and no Railway/Vercel/DB credentials are available here.

## 1. Inventory (backend)
| Area | Where | Size / fact |
|---|---|---|
| HTTP entry | `server.js` (Express monolith) | 15,513 lines, 242 inline routes, + 28 routers in `lib/routes/` |
| Platform core (#86/#88) | `lib/platform/*` (engine, tools, agents, approvals, knowledge, connectors, security) | org → owner `user_id` mapping; tool catalog is the only tool registry for Agent Studio |
| Finance balance contract (#98) | `lib/finance/receivables.js` | pure function; used by Ask Starlane tools and no-model answers; **now also Agent Studio** |
| Decisions / supplier delay (#87–#95) | `lib/domain/decisions/*` | snapshot, reconciliation, stale-draft withdrawal, outcome verification |
| Data layer (#93) | `lib/data/*`, migrations 090–095 | tenant handle `withTenant`, read models, cube, search, RLS; `/api/data` 404 unless `STARLANE_DATA_LAYER_ENABLED=true` |
| RAG (#94) | migration 096, retrieval modules | sources on answers/runs/decisions |
| Imports | `lib/domain/ingestion`, `lib/domain/operations`, `scripts/import-readiness` (#96) | CSV/Tally/feeds |
| Migrations | `migrations/` + `scripts/migrate.js` ledger | 73 files; all apply to fresh Postgres 16 |
| Tests | `scripts/run-tests.js` (`npm test`), `npm run test:seeded` (#97) | 121 test files in RC after this mission |
| CI | `.github/workflows` | 11 workflows (ci, db-tests, security, smoke, rust…) |
| Eval | `eval/ai-agents` (#98) | 29 cases + international mission; real model required |

Frontend: Next.js app router, ~95 top-level routes under `app/`; platform workspace pages arrive with #91/#97.

## 2. Findings by the directive's ten categories
| # | Category | Finding | Evidence |
|---|---|---|---|
| 1 | Duplicate implementations | **Four customer-identity normalizers** with different rules: `lib/finance/receivables.js` (was ASCII+Devanagari only), `lib/features/core.js` (ASCII only), `lib/domain/ingestion/entityResolution.js` (ASCII only + strips Ltd/Co), SQL `lower(btrim(name))` in #93 read models / analytics. **Three receivables calculations**: shared contract (#98), Agent Studio SQL (#86, replaced in this mission), #93 read model SQL. Frontend: **two Knowledge pages** (#91 vs #101). | code refs; FE merge conflict `app/knowledge/page.tsx` |
| 2 | Contradictory business logic | Same ledger gives different numbers: #93 read model counts a duplicate import twice and ignores credit notes (USD 2,000 vs truth 1,000; SGD 2,000 vs truth 1,700). | `evidence/receivables-surfaces.json` |
| 3 | Unreachable / incomplete | `/api/data` (#93) is flag-gated off; Missions planner (`lib/features/missions.js`) sums open amounts with no currency dimension. | code |
| 4 | Mocks presented as complete | None found presented as real. Eval harness `--mock` is labelled a dry run and its report is named `*-DRYRUN.md`. | `evidence/eval-harness-mock-selftest.log` |
| 5 | Configuration dependencies | Real-model eval needs `GEMINI_API_KEY`; WhatsApp needs `TWILIO_WHATSAPP_NUMBER`; data layer needs `STARLANE_DATA_LAYER_ENABLED`; agent HTTP actions need `FEATURE_WORKFLOW_HTTP_ACTIONS_ENABLED`. | flags in code |
| 6 | Migration conflicts | Two `072_*` files (#86, #87). Safe with the filename-keyed ledger; verified on fresh DB. | DEPENDENCY_MAP.md |
| 7 | Branch integration conflicts | Backend: 5 conflicts, all additive (package.json ×2, lockfile, server.js ×2, .gitignore). Frontend: Knowledge page needs a decision. | DEPENDENCY_MAP.md |
| 8 | Security-critical weaknesses | Unicode name collapse could merge distinct customers' invoices and make a collections Mission for one CJK-named customer select every CJK-named customer's invoices (fixed). See SECURITY_FINDINGS.md. | tests added |
| 9 | Data correctness risks | Agent Studio receivables tool mixed 5 currencies, double-counted, counted cancelled, ignored credits (fixed). Ambiguous dates (03/04/2026) were silently parsed US-style or dropped (fixed in shared contract). Missing amounts became 0 (fixed). 3-decimal currencies rounded to 2 (fixed). Non-English status words ("Storniert") not recognised as cancelled (open). | EXPERIMENTS.md |
| 10 | Customer-facing blockers | Nothing in #86–#98 is merged or deployed; production state unverified from here. | PR list |

## 3. Capability classification
VERIFIED = a test or probe with independent expectations passed in this mission or in a recorded prior
run whose log is in project files. Prior-run evidence is marked (prior).

| Capability | Class | Evidence |
|---|---|---|
| Fresh-DB migrations 001–096 (integrated) | VERIFIED | `npm run db:migrate` on empty Postgres 16, all applied |
| Integrated backend test suite | VERIFIED locally | RELEASE_CANDIDATE.md (counts) |
| Shared receivables contract (per currency, duplicates, credits, void, partials, Unicode, 0/2/3-decimal, no guessed dates) | VERIFIED | `lib/finance/receivables*.test.mjs`, probe 19/19 |
| Agent Studio `finance.receivables_summary` correctness | VERIFIED after fix | `tests/platform.receivablesTool.test.mjs` 11/11; fails on pre-fix code |
| Tenant isolation of that tool | VERIFIED (one negative case) | same test: other tenant's 999,999 invisible |
| Supplier delay → decision → approval → outcome (demo path) | VERIFIED (prior) | CyberForward README: journey 52/52, missions 58/58 on pinned build |
| Agent Studio running a real model on an open objective | BLOCKED | no `GEMINI_API_KEY`; runner exits "BLOCKED" |
| Eval harness plumbing | VERIFIED (mock) | 29/29 cases executed with mock model; graders fail canned answers (7/29) as they should |
| #93 read models as a financial source | PARTIALLY IMPLEMENTED | contradicts contract on duplicates/credits |
| Connectors (OpenAPI, MCP, OAuth, webhooks) | IMPLEMENTED BUT UNVERIFIED live | `tests/platform.connectors.test.mjs` uses local stand-in servers only; no live vendor verified here |
| SSO/MFA/passkeys (#88) | IMPLEMENTED BUT UNVERIFIED with real IdP | tests in RC; no real IdP |
| WhatsApp / email sending | BLOCKED (by design) | flag off, Twilio number unset |
| Production health | NOT AVAILABLE from this environment | proxy refused |
| Frontend integrated build | NOT TESTED | integration stopped at Knowledge page conflict |
| SOC 2 / ISO / GDPR certification | NOT AVAILABLE | no evidence; do not claim |

## 4. Ranked bottlenecks (customer impact × risk × leverage ÷ effort)
1. **Nothing is merged.** 13 backend + ~8 frontend PRs sit in stacks. Every demo is a hand-assembled
   build. Highest leverage: a founder decision on merge order (DEPENDENCY_MAP gives a conflict-light
   order) — engineering effort is small, the conflicts are additive.
2. **One financial truth.** Three receivables calculations and four name normalizers disagree. Fixed the
   two that agents read; the #93 read model still disagrees. Enterprise trust fails on the first
   mismatched number.
3. **Real-model evidence is zero.** Hypothesis B ("Starlane makes a model more useful") cannot be
   tested without a key. The deterministic layer is now correct, which is the precondition for a fair
   A/B/C comparison.
4. **Production visibility.** No read-only access to Railway/Vercel/DB from the engineering environment.
5. **Frontend duplicate Knowledge page** blocks a single integrated UI.

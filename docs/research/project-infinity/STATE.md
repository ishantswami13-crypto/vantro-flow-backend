# Project Infinity — state (3 Dec 2026)

## Newest verified state before this program
- Backend release candidate: draft PR #99, branch `claude/project-thread-y6uern`, head `8d88cc8`
  (all open backend PRs integrated; CI 12/12 green on `6c7bbf2`; `8d88cc8` is docs only).
- Frontend release candidate: draft PR #104, branch `claude/project-thread-y6uern`, head `b693d3e`.
- Not in the RC: connectors #101 / FE #105, IT-services research #100 (both draft, separate).
- Pinned CyberForward demo: fixed SHAs on `cyberforward-demo`; not touched.

## This program's branches (stacked on the RCs; draft PRs, not for merge)
| Repo | Branch | Base | Commits |
|---|---|---|---|
| backend | `claude/project-thread-nvtvxn` | `claude/project-thread-y6uern` (8d88cc8) | 6171657 F14, c676124 F13, d2e7807 F9, + docs |
| frontend | `claude/project-thread-nvtvxn` | `claude/project-thread-y6uern` (b693d3e) | 800286b finance access UI |

## P0 work done
| Item | Status | Evidence |
|---|---|---|
| F14 finance authorization | INTEGRATED VERIFIED (local, synthetic) | `tests/platform.financePermission.test.mjs` 50/50 |
| F13 collected cash per currency | LOCALLY VERIFIED | `lib/finance/collected.test.mjs` 20/20; `tests/collectedCash.surfaces.test.mjs` 10/10 (2/10 on the RC code); `lib/features/missionProgress.f13.test.mjs` 5/5 |
| F9 Unicode entity matching | LOCALLY VERIFIED | `lib/domain/ingestion/entityResolution.unicode.test.mjs` 13/13 |
| F12 XLSX | BLOCKED (unchanged, still gated off) | cdn.sheetjs.com refused by this container's proxy (403); `exceljs` 4.4.0 is on npm but switching parsers is founder decision 5 |
| Finance access UI (frontend) | INTEGRATED VERIFIED (local) | browser journey 11/11 |
| Isolated staging | BLOCKED | staging request still not approved |
| Real-model evaluation | BLOCKED | no `GEMINI_API_KEY` (or any provider key) in this environment |

### F14 design (as directed)
`finance.view`: owner/admin by role; an admin can delegate it to a named member or viewer
(`organization_permission_grants`, migration 099; grant/revoke audited; removing a member removes
the grant). Checked against the database at the moment of use:
1. ledger tool calls (`finance.receivables_summary`, `procurement.bills_due`) for the identity the
   run executes as — a run queued before a revocation or demotion is refused when it calls the tool;
2. reading or listing executions that touched finance data — output, and every step from the first
   finance step on, are withheld; a child run handed finance data by its parent is marked and
   withheld too;
3. approvals raised after finance data was read — arguments, evidence and the run input are hidden,
   and such a request cannot be decided without finance access (even when the approver role is met);
4. accounting and payment connectors (catalog category Accounting/Payments: Stripe, Xero) for people
   and agents; a call with no identity is refused.
Record retrieval (RAG) and the legacy `/api/*` screens are scoped to the caller's own `user_id`, so
organization members never reached the owner's ledger through them (checked in code, no change).

### F13 surfaces moved onto `lib/finance/collected.js`
Today summary income, weekly WhatsApp scorecard text, Ask Starlane `get_cash_forecast`,
`/api/cash-forecast` (one curve = base currency; other currencies listed), deep analysis prompt
line, watch runway metric, metrics trend sales (cancelled excluded, per currency), Missions progress
(void = withdrawn; deleted rows and unreviewed statuses never collected).

## Regression (this branch, local Postgres 16, Node 22.23.5)
| Check | Result |
|---|---|
| `npm run db:migrate` (099 added) | applied; rerun applies nothing |
| `npm test` | **129/129 files passed** (124 on the RC + 5 new) |
| `npm run test:seeded` | **10/10** |
| Receivables consistency matrix | **102/102** |
| `npm run security:secrets` | passed |
| F14 browser journey `eval/journeys/finance-access.mjs` (real server.js + built frontend) | **11/11** (`evidence/finance-access.json`, screenshots in `evidence/finance-access/`) |
| Integrated browser journeys `eval/journeys/rc-roles.mjs` (12 pages x 5 people) | **72/72** (`evidence/rc-roles.json`) |
| Frontend `tsc --noEmit`, eslint on changed files, `next build` | clean |

The browser journey found a real bug the API test could not: `server.js` overwrites `req.body.userId`
with the caller's id on every route, so granting finance access to a member was refused as "owner
already has it". The grant API now takes `memberUserId` (as the teams API already does); fixed and
re-verified 11/11.

## Environment limits seen
- `tests/dataFeedSources.test.js` failed once here on the untouched RC (passed in the final run) ("Malformed OpenSSH private
  key" when generating the SFTP test key); it passed in CI on the RC. Container-specific.
- Run `decisions.ledgerImport` through `npm test` (the runner turns the XLSX gate on for tests);
  run alone it fails 2 XLSX checks by design.
- No model provider key; cdn.sheetjs.com blocked; MCP plugins for GitHub/Slack/Linear etc. failed to
  connect (proxy), `gh api` works.

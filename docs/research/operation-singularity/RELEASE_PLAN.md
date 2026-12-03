# Release plan: integrated release candidate → staging

Nothing in this plan has been executed against staging or production. Every step marked **(approval)**
needs the founder's explicit go-ahead; this engineering session is not authorised to merge, deploy or
apply persistent migrations.

## 1. What is being released

| Repo | Branch | PR | Head | Contents |
|---|---|---|---|---|
| backend | `claude/project-thread-y6uern` | #99 (draft, do not merge as-is) | see `git log` (2e58a28 at time of writing) | open PRs #86–#98 integrated + Singularity I/II fixes |
| frontend | `claude/project-thread-y6uern` | #104 (draft, do not merge as-is) | b693d3e | FE stacks 5pa8vf + phkfk5 + lhv1rt, Knowledge page combining #91 collections and #101 RAG search |
| frontend (pinned demo) | fixed SHAs in `cyberforward-demo` | — | unchanged | **not part of this release; do not rebuild from it** |

## 2. Dependency order

1. Backend first. The frontend calls endpoints that exist only on the backend RC (`/api/platform/*`,
   `/api/retrieval/*`, `/api/import/preview` with `statuses`). Shipping the frontend first renders
   error states on Knowledge, Organization and Data import.
2. Backend merge order (each a separate approval): #86 → #88 → #87 → #89 → #90 → #91 → #92 → #95 → #97
   → #93 → #94 → #96 → #98 → the Singularity commits on #99 (rebased as one PR).
   Alternative with less review overhead: merge #99 as a single reviewed release PR. Founder decision.
3. Frontend: the three FE stacks in the order 5pa8vf → phkfk5 → lhv1rt, then the Knowledge
   resolution commit from #104. Or #104 as one release PR.
4. Dependabot #79 (`qs`) can merge independently at any time; the RC already carries the same bump.
5. Not in this RC: backend draft #101 and frontend draft #105 (app connectors: Stripe, HubSpot,
   Pipedrive, Salesforce, Zoho CRM), from another thread. Its author reports three small additive
   conflicts with this RC (provider list in `apps/index.js`, label map in `apps/sync.js`, catalog count
   in `tests/appConnectors.test.js`), resolved locally with connector tests passing. Integrate after
   this RC, or into a second RC; not verified here.

## 3. Migrations (072 → 098)

Rehearsal on an empty Postgres 16, 3 Dec: all files applied in 1.45 s; a second run applies nothing.
Schema drift check passes. The runner keys its ledger by filename (`starlane_migrations`), so the two
files with prefix 072 are safe; do not rename them.

| Files | Nature | Reversible? |
|---|---|---|
| 072–076, 079, 090–096 (new tables, indexes, triggers, RLS policies on new tables) | additive | yes: drop the new objects; no existing rows changed |
| 072 line 45 | backfills `organizations.onboarded_at` where null | data change; harmless, not reverted |
| 077, 078 | relax `NOT NULL` / widen a CHECK on SSO and order-line tables | forward-only once rows rely on the relaxed rule |
| 080 | widens `data_feeds` source-type CHECK | forward-only once used |
| 097 | adds columns with defaults to read-model tables | yes (columns unused by old code) |
| 098 | widens `fact_invoices` status-group CHECK | forward-only once refreshed; rollback = truncate and rebuild facts with old code |

Rollback strategy: **roll forward**, with code rollback alone. Old code ignores every new table and
column, so redeploying the previous backend on the migrated schema works (this is a test to run in
staging: step S6).

## 4. Backups

Before any persistent migration **(approval)**:
1. Confirm the provider's point-in-time recovery window covers the release time (Supabase project
   settings → Backups) and note the timestamp.
2. Take a logical dump: `pg_dump --format=custom --no-owner "$DATABASE_URL" > pre-098.dump` stored
   outside the app host, encrypted. Do not commit it; it contains customer data.
3. Record `SELECT filename FROM starlane_migrations ORDER BY 1` before and after.

## 5. Staging checklist (in order)

| # | Step | Pass criterion |
|---|---|---|
| S1 | Staging DB snapshot (above) | timestamp recorded |
| S2 | Deploy backend RC to staging **(approval)** | `/api/health` 200; startup refuses without `JWT_SECRET` |
| S3 | `npm run db:migrate` on staging **(approval)** | 19 new filenames (072–080, 090–098) in ledger; second run applies nothing |
| S4 | `FEATURE_XLSX_IMPORT_ENABLED` unset | XLSX upload answers 415 `XLSX_DISABLED`; CSV works |
| S5 | Deploy frontend RC preview pointed at staging | Vercel preview build green (already green on #104) |
| S6 | Redeploy previous backend on migrated schema, then forward again | both start and serve `/api/health` |
| S7 | Run `eval/journeys/customer-journey.mjs` with `E2E_API` = staging and a seeded synthetic user | 21/21 |
| S8 | Run `eval/journeys/rc-roles.mjs` against the staging preview | 72/72 |
| S9 | Run `eval/consistency/receivables-surfaces.mjs` against staging DB copy | 102/102 |
| S10 | Cross-tenant test `npm run security:cross-user` | pass |
| S11 | Confirm `FEATURE_EXTERNAL_MESSAGE_SENDING_ENABLED` is off | no message channel configured |
| S12 | Founder review of Knowledge, Organization, Decisions on the preview | written OK |

## 6. Read-only production health

Not obtained. From this container the proxy refuses Railway and Vercel production hosts (HTTP 000,
evidence item 12). Options: allow those hosts in the environment's network policy, or provide a
read-only token; the Vercel connector can list deployments if the founder wants that check.

## 7. Approval request (for the founder)

> Approve deploying backend #99 and frontend #104 to **staging only**, applying migrations 072–098 to
> the **staging** database after a snapshot, and running checklist S1–S12. No production change, no
> merge to main, no messages, synthetic data only.

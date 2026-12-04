# Proposal: apply migration 101 to production (NOT executed)

**Needs separate founder authorization.** It runs on staging first, under the
same steps, once STAGING_PLAN.md steps 1 and 2 pass.

## What 101 changes
File: `migrations/101_rls_deny_by_default.sql`, 83 lines. It is idempotent
and does not rewrite tables.

1. **RLS on.** It turns `ENABLE ROW LEVEL SECURITY` on for every `public`
   table that lacks it. It does not use FORCE, so the table owner keeps
   access.
2. **API roles lose access.** It revokes the privileges of `anon` and
   `authenticated` on public tables, sequences and functions. Default
   privileges are revoked too, for objects the migrating role creates later.
3. **Functions.** It revokes `EXECUTE FROM PUBLIC` on application functions,
   then grants it to `service_role` and `starlane_app`. Default privileges
   are revoked as well.

It changes no data and adds no policies.

## Preconditions. All must be true, and each has a check.
| # | Precondition | Check |
|---|---|---|
| 1 | The production backend's Supabase key is **service_role**. After 101, an anon or authenticated key reads nothing, so this is the step that would cause an outage. | `env-fingerprint.js` on production shows `serverKeyRole: "service_role"`. The RC's `check-production-env.js` also FAILs on an anon key. |
| 2 | `DATABASE_URL` connects as the table owner or a BYPASSRLS role | `env-fingerprint.js` shows `database.user`. Assessment SQL section 10 gives role attributes. |
| 3 | The read-only assessment has been run and its output saved (the "before") | `production-exposure-assessment.sql` output |
| 4 | The rollback snapshot is saved | `containment-rollback-snapshot.sql` output |
| 5 | 101 has passed on staging, with the app working there | Staging rehearsal: browser workflow and pilot journeys green |
| 6 | A recent production backup exists | Dashboard › Database › Backups: the latest date |

## Procedure (about 10 minutes, during a quiet hour)
1. Take the "before" snapshots (preconditions 3 and 4).
2. Apply 101 only, with the project's migration runner:
   `railway run -e production node scripts/migrate.js`. First check
   `--status` to confirm that 101 is the only pending file. If other files
   are pending, stop and review them separately.
   - Alternative: paste the file into the Supabase SQL editor. Then record it
     in the ledger the same way migrate.js does.
3. Each table takes a brief `ACCESS EXCLUSIVE` lock for `ALTER TABLE ...
   ENABLE RLS`. There is no rewrite, so it takes milliseconds per table.
   `lock_timeout` should be set so that it fails fast instead of queueing
   behind a long query.

## Verification right after
1. Re-run the assessment SQL. The section 15 summary must be `0|0|0|0`:
   - no table anon can read without RLS
   - none it can write
   - no app function it can call
   - no view it can read
2. Run the app smoke test: sign in, open Today, Decisions and Approvals, then
   import a small synthetic CSV on a test account.
3. Check the Railway logs for `permission denied` or `42501` in the first
   30 minutes.

## Rollback
- **API grants:** run the saved output of `containment-rollback-snapshot.sql`.
  It restores the exact grants. Tested locally: it brings back exactly what
  it found.
- **RLS:** `ALTER TABLE <t> DISABLE ROW LEVEL SECURITY` for the tables
  section 2 listed as off before (RLS.md has the query).
- **When to roll back:** only if step 2 of the verification fails. The likely
  cause is precondition 1. The better fix is to switch the key to
  service_role, not to reopen the tables.

## Compatibility evidence
- **Full suite:**
  - fresh database with 101: 143/143
  - every object owned by a NOSUPERUSER NOBYPASSRLS role: 142/142
- **Lock-down test:** 14/14. It covers anon refused, tenant role isolation,
  no anon-callable app function and no anon-readable view.
- **Simulated exposed database:** detected by the assessment. Containment
  closed it, and the rollback reopened it exactly.

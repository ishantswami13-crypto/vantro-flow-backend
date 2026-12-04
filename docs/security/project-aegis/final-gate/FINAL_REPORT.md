# Project Aegis: final release gate report

Date: 4 December 2026.

Not touched in any shared or production system:
- merges, deploys and migrations
- key rotation and session invalidation
- configuration changes

External messaging stayed off. No money was spent.

## 1. Production exposure status: **Unverified because access is unavailable**
- **Classification:** a potential exposure. It is not confirmed, and there is
  no evidence of a breach. Missing RLS is a weakness, not proof that anyone
  read anything.
- **What is known:**
  - Production is Supabase project `alepdpyqesevldobjxbo`.
  - Before migration 101, 81 tables had no RLS, including `users` and
    `password_reset_tokens`.
  - The browser app never used the Supabase Data API, but the backend does,
    in about 40 modules. So **disabling the Data API would take the product
    down**, and it is not a safe containment.
  - No Supabase key appears anywhere in either repository's history.
- **What is unknown:**
  - production grants and RLS
  - whether anyone used the anon role
  - **which key the production backend runs on**. The old code read
    `SUPABASE_KEY` first, and the staging script put the anon key there.
- **Ready to run in read-only mode, with no rows read:**
  - `production-exposure-assessment.sql`, which runs in a READ ONLY transaction
  - `scripts/aegis/env-fingerprint.js`, which prints key *roles* and hashes, never values
  - a decision table that maps their output to a classification
  - `containment-revoke-public-roles.sql`, which revokes anon and authenticated
    in `public`, is reversible, and is not applied
  - incident, evidence, rotation, session and notification steps
- All of this is in `PRODUCTION_EXPOSURE.md`.

## 2. Migration 101: independent verification
- **Scope:**
  - RLS on every table in `public`, deny by default
  - privileges revoked from anon and authenticated
  - default privileges set for future tables
  - **added in this gate:** EXECUTE revoked from PUBLIC on every app function,
    because anon inherited it. Grants now go only to `service_role` and
    `starlane_app`. Default privileges for functions are set too.
- **Test file:** `tests/aegis.rlsCoverage.test.mjs`, 14/14. It tests the
  real roles:
  - **anon:** `SET ROLE` reads give 42501 (skipped if the role switch itself
    fails, so it can't pass for the wrong reason).
  - **Functions:** no app function is callable by anon, and every
    SECURITY DEFINER function pins `search_path`.
  - **Views:** none is readable by anon.
  - **Tenant role `starlane_app`:** sees its own synthetic invoice (1), not
    another tenant's (0), and gets 42501 on `users`.
  - **service_role:** checked on Supabase, skipped on plain Postgres.
- **Owner caveat:** owner-level success is **not** treated as proof. The whole
  suite was re-run with every table owned by a NOSUPERUSER NOBYPASSRLS role
  (`app_owner`): **142/142**. That proves the app works under RLS. Isolation is
  proven by the anon and tenant-role tests, not by the owner.
- **New tables:** they get no anon or authenticated privileges by default.
  `starlane_lock_down_table` turns RLS on for runtime partitions. The coverage
  test fails CI if any table lacks RLS.

### Database objects after 001→101 (fresh database)
| Object | Count | State |
|---|---|---|
| Tables | 201 from migrations, plus runtime monthly partitions | RLS on for all of them. 45 policies (tenant policies for `starlane_app`, service role). The others have no policy, which means deny all for non-owners. |
| 203 vs 201 | +2 | `fact_receivables_daily_202611` and `_202612`. They are created at runtime by `starlane_ensure_month_partition`, which calls `starlane_lock_down_table` (RLS on, anon and authenticated revoked). |
| Views | 0 | None |
| Sequences | 20 | No anon or authenticated grants |
| Functions | 14 app functions, 1 SECURITY DEFINER (partition helper, `search_path` pinned) | 0 callable by anon or PUBLIC |
| Storage | Private bucket expected (`UPLOAD_STORAGE=supabase`) | Bucket flags are read by the assessment SQL. Production unverified. |

## 3. Stale customer action: fixed (`e52d67a`)
- **Root cause:** a run had started. A receipt then superseded the decision
  and expired the first draft. The run then wrote a second draft. The run's
  failure path only compensated completed steps, so a pending draft stayed on
  an outdated decision. Approval and send were already blocked by a freshness
  re-check, so nothing could go out, but the draft was visible.
- **The fix has three parts:**
  1. Drafts are written inside a transaction that holds a `FOR SHARE` lock on
     the decision and requires status EXECUTING. That serialises them with
     retirement's `FOR UPDATE`.
  2. If the run is overtaken, it expires its drafts, supersedes its contract,
     records EXECUTION_OVERTAKEN and returns 409 "re-plan".
  3. Discovery sweeps any orphaned notice, which covers interrupted processes.
- **Freshness** is still re-checked before approval and before send.
- **Regression tests** (`tests/decisions.receiptRace.test.js`, 7/7) cover a
  receipt that arrives:
  - before draft generation
  - during it (the test proves the receipt actually waited on the lock)
  - after it
  - during approval
  It also covers duplicate events, 5 concurrent workers and interrupted
  processing.
- **Mutation check:** with the guard removed, the tests fail.
- **Evidence:**
  - stress probe before the fix: 1 stale draft in 36 rounds
  - after the fix: 0 in 45
  - repeated now: race test 10/10, delay reconciliation 10/10, timezone suite
    6/6 (each runs the delay suites in 3 timezones)

## 4. Commits (backend `claude/project-thread-hi9fww`, PR #103, draft)
| Commit | What |
|---|---|
| `e52d67a` | Race fix and tests. The backend prefers `SUPABASE_SERVICE_ROLE_KEY` and logs a security error on an anon key. The production env check fails on an anon or authenticated key (21/21). Migration 101 now covers functions. |
| `fddc1a0` | Read-only exposure assessment, containment SQL, env fingerprint |
| `8afe868` | Pilot demos repaired. Sales orders now import as CSV, because the demo used Excel, which this build refuses on purpose. Drafts are opened at Control › Approvals. Pilot docs stop claiming Excel support. |
| `756f739` | The Node 24 CI failure on `fddc1a0` traced to ssh2 itself: its key generator makes an ed25519 key its own parser rejects about 1 time in 300. The test now keeps only keys ssh2 can read, and the feed assertions are unchanged. |
| `b3937f7` | Pilot plan and customer security summary |

Frontend: there are no new commits in this gate. The RC head is still `8177714` (PR #108).

## 5. Regression results
| Run | Result |
|---|---|
| Full suite, fresh DB, migrations 001→101 (Node 22) | **143/143** |
| Full suite, all objects owned by NOSUPERUSER NOBYPASSRLS `app_owner` | **142/142**. dbBaseline first failed only because the role could not terminate test connections. After `pg_signal_backend` was granted locally, it passed 43/43. |
| GitHub CI on `e52d67a` | All green, including Node 22 and Node 24 |
| GitHub CI on `fddc1a0` | All green, apart from one Node 24 run that hit the ssh2 key issue (fixed in `756f739`). The other Node 24 run of the same commit is green. |
| Customer journey / consistency / roles / finance access | 21/21, 153/153, 72/72, 11/11 |
| Demos: real pilot from an empty account / supplier delay | 52/52, 20/20 |
| Frontend (Phase IV, unchanged): browsers | 5 engines/devices × 14/14, 0 CSP violations |
| Production dependencies (`npm audit --omit=dev`, RC branch) | 1 high: `xlsx`. Mitigated, because Excel parsing is off by default. |

Noted, not product defects:
- Running 5 copies of the race test against one local database at once runs
  out of Postgres connections.
- Some tests need the runner's `FEATURE_XLSX_IMPORT_ENABLED` when run alone.

## 6. Staging verification evidence: **none**. Access was not granted.
Nothing about the staging environment's identity or isolation could be
confirmed:
- separate database, credentials, encryption keys and storage
- backups and a tested restore
- synthetic-only data
- messaging off
- no production connection strings

### Required infrastructure permissions (minimum, no secrets in chat)
1. **Supabase, read-only.** Add the Supabase connector in read-only mode,
   scoped to project `alepdpyqesevldobjxbo`. Alternatively, the founder runs
   `production-exposure-assessment.sql` in the SQL editor and shares the
   output, which contains metadata only.
2. **Railway.** The founder runs
   `railway run -e production node scripts/aegis/env-fingerprint.js`, and the
   same with `-e staging`, then shares both outputs. They print roles, hosts
   with the ref masked, flags and 8-character hashes, never values.
   Identical hashes across the two environments mean credentials are shared.
3. **Staging write, for the rehearsal.** A Railway Deployer (or Member) role
   on the staging environment only. If staging uses its own Supabase project,
   developer access to that project only. Before creating anything that costs
   money, ask the founder.
4. **Backups.** The founder confirms the Supabase plan's backup or PITR
   setting on staging. Then we restore it into a scratch project. That restore
   may cost money, so it needs approval first.

## 7. RC readiness
| Area | Status |
|---|---|
| Auth and sessions (passwords, MFA, passkeys, SSO mock IdP, BFF cookies, CSRF, sign-out) | Verified locally and in CI |
| Financial accuracy (consistency across 7 screens, hand-worked pilot values) | Verified, synthetic data |
| Tenant isolation | App-level verified. DB-level (101) verified locally, **not applied in production** |
| Daily intelligence / exception management / evidence | Verified in the journeys |
| Approval and execution boundaries (drafts only, nothing sent, stale drafts impossible) | Verified |
| Secure uploads (signed, private, size-limited, Excel off) | Verified locally |
| Backup restoration | **Not verified** (no access) |
| Rollback | Rehearsed against the pre-Aegis server in Phase IV (16/16). Not rehearsed on staging. |
| Node 24 | CI green |

**Verdict:** the RC is ready for staging. It is not ready for production until
the blockers below are cleared.

## 8. Remaining production blockers
1. The production exposure classification (§1). It needs the read-only access.
2. Which key the production backend uses. If it is anon, switch it to the
   service-role key before any containment.
3. Staging isolation, backups and a tested restore (§6).
4. Migration 101 applied to staging, then to production. This is separate
   authorization.
5. The web sign-out migration, prepared and not run. Separate authorization.
6. Frontend Dependabot alerts on `main` are not triaged. This integration
   cannot read backend alerts. Of the 6 alerts GitHub reports on `main`, only
   `xlsx` remains on the RC branch, and it is mitigated.

## 9. Pilot readiness
- `PILOT_14_DAY.md`:
  - a ₹50,000 14-day paid pilot, with the 7-step flow mapped to screens and proof
  - a day-by-day plan
  - success measures read from the database
  - a pre-pilot check that takes about 20 minutes
  - what is *not* included
- `SECURITY_SUMMARY.md`: a customer-facing summary. It contains only claims
  verified in code and tests. It states no certifications, no independent
  penetration test, and production not yet verified.
- **Ready to sell and demonstrate now**, on local or synthetic data.
- **Ready to run on customer data** once blockers 1 to 4 are cleared.

## 10. Founder decisions required
1. **Grant read-only Supabase access**, or run the assessment SQL yourself
   (§6.1). This is the top priority.
2. **Run the two env-fingerprint commands** and share the output (§6.2).
3. **If the assessment shows anon can read tables:** authorize containment
   (`containment-revoke-public-roles.sql`), after the key check in item 2.
4. **Grant staging access** (§6.3), and approve any spend for a restore test (§6.4).
5. **Authorize migration 101 on staging, then production.** Separately,
   authorize the web sign-out.
6. **Pilot terms:** confirm the ₹50,000 / 14-day / credited-on-conversion
   terms. Fill in who on our side has data access. Confirm whether any AI
   feature sends data to a model provider during the pilot.

# Founder release decisions: what was done, evidence, blockers, actions

Date: 4 December 2026. These were **not done** in any production system:
- production queries
- migrations
- sign-out
- key rotation
- configuration changes
- spending

No real customer data was used.

## 1. Production security assessment: **still unverified (access not granted)**
- **Access.** Read-only access to `alepdpyqesevldobjxbo` is approved, but this
  session cannot reach Supabase. The connector was offered in the thread
  earlier and has not been connected.
- **The SQL was re-reviewed and hardened:**
  - **A missing table no longer stops the run.** The migration ledger and
    storage tables are read only if they exist. Before, a missing ledger
    aborted every section that came after it.
  - **Extension helpers are counted separately.** pgcrypto, pg_trgm and
    uuid-ossp functions are pure helpers, so they no longer show up as
    exposed RPC.
  - **New checks:**
    - storage-object policies for public roles
    - schema usage and sequence grants
    - a one-line summary: tables anon can read or write without RLS, app
      functions anon can call, and views anon can read
- **What it reads:** catalog metadata only, never a table row, inside
  `BEGIN READ ONLY ... ROLLBACK`.
- **Tests:**
  - Protected database (101 applied): summary `0|0|0|0`.
  - Simulated exposure (`users` and `password_reset_tokens` with RLS off and
    readable by anon): it reports exactly those 2 tables, 1 writable, and
    summary `2|1|0|0`.

## 2. Environment verification
**`env-fingerprint.js` review:**

| Check | Finding |
|---|---|
| Secret leakage | **Fixed a weakness.** Fingerprints were an unkeyed 8-hex SHA-256. That let anyone holding the output guess a weak secret offline. They are now HMAC-SHA256 with a salt generated and kept on the founder's machine. Without the salt, it prints only whether each secret is set. |
| Network | None |
| File writes | None |
| Side effects | None. It reads `process.env` and prints JSON. A test blocks the network and the filesystem and runs it (`tests/aegis.envFingerprint.test.mjs`, 5/5, including a check that no secret, password or fragment of one is printed). |

**Coverage extended to everything the founder listed:**
- databases, including `NEON_READONLY_URL`
- Supabase project
- storage bucket and project
- 42 secrets: signing, encryption, payment, messaging, OAuth and model keys
- messaging state: Twilio, Interakt, WATI, Resend
- live payment keys
- **model-provider configuration and switch**

**New `compare-fingerprints.js`** turns the two outputs into a PASS / FAIL /
UNKNOWN line for each isolation check. Unsalted output reports UNKNOWN,
never PASS.

**Commands for the founder** (a terminal signed in to Railway; nothing to
paste into chat except the two JSON files):
```
export FINGERPRINT_SALT=$(openssl rand -hex 32)
railway run -e staging    node scripts/aegis/env-fingerprint.js > staging.json
railway run -e production node scripts/aegis/env-fingerprint.js > production.json
unset FINGERPRINT_SALT
node scripts/aegis/compare-fingerprints.js staging.json production.json
```

## 3. Emergency containment: ready, proven locally, not applied
- **Containment file:** `containment-revoke-public-roles.sql`. It revokes
  anon and authenticated on public tables, sequences, functions and default
  privileges. It touches no data and no RLS.
- **Rollback file (new):** `containment-rollback-snapshot.sql`. Run it before
  containment. Its output is the exact set of GRANT statements to restore.
- **Tested on a simulated exposed copy:**

  | Step | Summary result |
  |---|---|
  | Before containment | `2|1|0|0` |
  | After containment | `0|0|0|0` |
  | After rollback | exactly the original grants (`1|1|0|0` for the case tested), with data untouched |

- **Compatibility condition:** the production backend must use the
  service-role key (§2 shows it). If it uses anon, switch the key first, or
  production breaks.
- **Not a fix:** disabling the Data API. The backend uses it.
- **Incident steps:** PRODUCTION_EXPOSURE.md §5 and DATA_HANDLING.md §5. An
  open table is not evidence of theft. The API logs decide that.

## 4. Staging: plan ready, no spend needed
- **Plan:** STAGING_PLAN.md.
- **Cheapest suitable option, $0:**
  - the existing free Supabase staging project and Railway staging services
  - fresh keys
  - synthetic data
  - messaging and models off
- **Backups:** logical, through the new manual workflow **Staging backup and
  restore check**. It needs only the GitHub secret `STAGING_DATABASE_URL`.
- **Paid alternative,** only if wanted: Supabase Pro, $25/month with 7-day
  backups, or about $10/month extra compute if production is already on Pro.
  One-time cost $0. **Not purchased.**
- **Backup and restore tooling, tested locally** with
  `scripts/aegis/backup-restore-check.js`:

  | Step | Result |
  |---|---|
  | Dump | 779 KiB in 0.2 s |
  | Restore | 2.1 s |
  | Tables restored | 202/202 |
  | RLS flags | preserved |
  | Policies | 45 → 45 |
  | Functions | 14 → 14 |
  | Row counts | match on every table |
  | Restored copy still locked down | 14/14 |
  | Production as source | refused |

## 5. Migration 101
- **Staging:** approved. It runs once §4 steps 1 and 2 pass, and needs
  staging access.
- **Production:** separate proposal in
  MIGRATION_101_PRODUCTION_PROPOSAL.md. It covers:
  - 6 preconditions, the first being that the backend key is service_role
  - the procedure
  - verification (summary must be `0|0|0|0`)
  - an exact rollback
- **Not executed.**

## 6. Authentication rollout rehearsal
| Area | Evidence | Status |
|---|---|---|
| Web, cookie sessions through the proxy | aegis.bffSession 40/40; aegis.authFlowsBff 33/33 (MFA, handoffs, password change and recovery) | Verified (re-run today) |
| Sign-in methods | sessions 26/26, MFA 36/36, passkeys 33/33, SSO 35/35, SAML 31/31, providers all pass | Verified (re-run today) |
| One-time sign-out of legacy web sessions | `scripts/aegis/web-signout-migration.js` (dry run by default; ends only web sessions, not native app sessions); aegis.webSignout 13/13 | **Prepared, not run.** Needs founder approval at release. |
| Browsers | Chromium, Firefox, WebKit, Pixel 7 and iPhone 15 emulation: 14/14 each, 0 CSP violations (Phase IV CI). Re-dispatched against today's backend (see the report message). | Verified in emulation |
| Real iOS and Android devices | — | **Not verified** (no device access) |
| Desktop and mobile apps | Their API (`/api/auth/native/*`, sessions list and revoke) is covered by auth.sessions 26/26. Native routes are refused through the web proxy. | **App binaries not verified.** Their repositories are not in this session's access. |

## 7. Pilot terms
- **Written into PILOT_14_DAY.md:**
  - INR 50,000 plus taxes
  - 14 days from agreed onboarding
  - one department and one defined problem
  - buyer and daily users
  - payment upfront
  - expansion priced separately
  - the 7 deliverables
- **Changed from the earlier draft:** the pilot no longer offers to run on
  the founder's machine with customer files. That conflicts with §8.
  Customer data goes only into a verified environment.

## 8. Customer data access
DATA_HANDLING.md covers:
- hosting
- 10 subprocessor groups, from the code
- personnel access
- retention and deletion
- incidents

**Honest gap:** anyone with the Supabase or Railway consoles can read every
tenant. The procedure:
- named seats
- written, purpose- and time-limited support access through a read-only SQL
  session
- an access log
- revocation with key rotation

Per-person audited database roles are future work.

## 9. External AI model providers
AI_PROVIDER_AUDIT.md covers:
- **20 transmission paths to 9 providers,** each with the fields sent, the
  gate and the provider terms.
- **No redaction on any path.**
- **New model-disabled mode,** `STARLANE_MODEL_PROVIDERS=off`. It blocks
  every provider host at the process's `fetch`, and the router, scans,
  embeddings and planner report "not configured". With fake keys and the
  switch:

  | Setting | Providers reached |
  |---|---|
  | Unset | 7 |
  | Off | 0 |

- **All pilot journeys pass with it off,** and providers received 0 requests:

  | Journey | Result |
  |---|---|
  | Real-pilot demo | 52/52 |
  | Supplier-delay demo | 20/20 |
  | Pages as each role | 72/72 |
  | Customer journey | 21/21 |
  | Consistency | 153/153 |

- **The production env check now warns** when provider keys are set and the
  switch is not off.

## 10. Remaining blockers before customer data
1. **Production exposure classification.** Needs Supabase read-only access,
   or the founder running the SQL.
2. **Which key production uses, and whether staging is isolated.** Needs the
   fingerprint commands.
3. **Staging restore evidence.** Needs the GitHub secret and one workflow run.
4. **Migration 101 on staging, then production.** Separate approval.
5. **Hosting regions and the named-personnel list** for the pilot letter.
6. **Production backups.** The plan and the latest backup date, from the
   dashboard.
7. **Real devices and the desktop and mobile apps.** Not verified.

## Minimum founder actions (about 30 minutes in total)
1. **Run the assessment SQL** in the Supabase SQL editor, or connect the
   Supabase connector in read-only mode scoped to `alepdpyqesevldobjxbo`.
   **Share the output.**
2. **Run the 5 fingerprint commands** (§2) and **share the two JSON files.**
3. **Add `STAGING_DATABASE_URL`** as a GitHub secret, then **run "Staging
   backup and restore check"** once.
4. **Read Database › Backups for production:** the plan, the latest backup
   and whether PITR is on. **Share them.**
5. **Decide:**
   - if (1) shows exposure, approve containment
   - approve 101 on production after staging passes
   - approve the web sign-out at release
6. **Fill in the pilot letter:** named personnel, and the hosting region
   from (2).

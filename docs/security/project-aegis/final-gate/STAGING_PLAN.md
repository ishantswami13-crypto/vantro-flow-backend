# Isolated staging: plan, costs, verification

## What already exists (from repository docs; founder to confirm it is still there)
- **Railway:**
  - `vantro-automation-staging` (Rust sidecar, live per `docs/node-staging-baseline.md`)
  - `vantro-node-staging` (Node staging service, named in `scripts/create-supabase-staging.js`)
  - a staging Railway Postgres for the Rust service
- **Supabase:** `scripts/create-supabase-staging.js` creates a separate
  **free-plan** project `vantro-node-staging` in ap-southeast-1. Whether it
  was ever created is unknown.
- **Known risk:** that script wrote the **anon** key into `SUPABASE_KEY` on
  staging. Since `e52d67a`, the backend prefers `SUPABASE_SERVICE_ROLE_KEY`,
  and the production env check fails on an anon server key.

## Cheapest suitable option (recommended): no new spend
| Need | How | Cost |
|---|---|---|
| Separate database, credentials and storage | The Supabase **Free** staging project. It is separate by construction: its own ref, keys, bucket and database password. | $0 (2 free projects allowed; pauses after a week idle) |
| Separate encryption and signing keys | Generate fresh `OUTBOUND_CREDENTIALS_KEY`, `JWT_SECRET`, `UPLOAD_SIGNING_KEY` and `BFF_SHARED_SECRET` for staging on the founder's machine (`openssl rand -base64 32`) and set them in Railway staging only | $0 |
| App hosting | The existing Railway `vantro-node-staging` service | Already being paid as usage; no new plan |
| Backups and **tested restoration** | The Free plan has no downloadable backups, so take logical backups instead. The `Staging backup and restore check` GitHub workflow dumps staging, restores into a throwaway Postgres 17, compares tables, RLS, policies, functions and row counts, and re-runs the lock-down test. | $0 (GitHub Actions minutes) |
| Synthetic data only | `npm run demo:supplier-delay`, the real-pilot demo files and the eval journeys create everything. No import from production. | $0 |
| Messaging and integrations off | `FEATURE_EXTERNAL_MESSAGE_SENDING_ENABLED=false`, no Twilio number, `STARLANE_MODEL_PROVIDERS=off`, Razorpay test keys only | $0 |

**Limits of the free option:**
- It proves the *procedure* and the *staging* restore.
- It does **not** prove production's backups. That needs the founder to read
  the production plan's backup settings (below).

## If paid backups on staging are wanted
- **Supabase Pro** organisation: $25/month base, including $10/month compute
  credit (one Micro project), 8 GB disk and **7 days of daily backups**.
- Each additional project is compute billed hourly (Micro is about $10/month).
- PITR is a separately priced add-on (price not confirmed; see
  supabase.com/pricing).
- Sources:
  - [Supabase FAQ](https://supabase.com/kb/faqs/platform/database-only-cost)
  - [Third-party summary](https://makerkit.dev/blog/saas/supabase-pricing)
- **Note:** if production is already on Pro, a second project in the same
  organisation costs only its compute (about $10/month at Micro). It does
  not need a second $25 base.
- **One-time cost: $0.** Recurring cost: $10 to $25 per month.
- **Not purchased. Needs founder approval.**

Railway charges by usage. The Hobby plan is $5/month and Pro is $20/month,
and the plan fee counts toward usage
([docs](https://docs.railway.com/reference/pricing)). A staging service
that idles costs a few dollars a month. Nothing new is needed if
`vantro-node-staging` exists.

## Verification, in order. Each step has a PASS/FAIL output.
1. **Isolation.** The founder runs:
   ```
   export FINGERPRINT_SALT=$(openssl rand -hex 32)
   railway run -e staging    node scripts/aegis/env-fingerprint.js > staging.json
   railway run -e production node scripts/aegis/env-fingerprint.js > production.json
   unset FINGERPRINT_SALT
   node scripts/aegis/compare-fingerprints.js staging.json production.json
   ```
   The compare step checks, one PASS/FAIL each:
   - separate database
   - separate Supabase project
   - no production connection string (including `NEON_READONLY_URL`)
   - separate storage
   - service-role server keys
   - **no shared secret**
   - separate encryption and signing keys
   - staging cannot message anyone
   - staging takes no live payments

   It also reports the model-provider settings. Share both JSON files,
   which hold no secret values, and never share the salt.
2. **Backup and restore.**
   - Add the repository secret `STAGING_DATABASE_URL` in GitHub ›
     Settings › Secrets.
   - Run **Actions › Staging backup and restore check**.
   - Expected result: 5 PASS lines and lock-down 14/14.
3. **Migration 101 on staging.** Only after steps 1 and 2 pass. See
   MIGRATION_101_PRODUCTION_PROPOSAL.md (same procedure, staging first).
4. **Release rehearsal on staging:**
   - deploy the RC branch
   - set `UPLOAD_STORAGE=supabase`, pin Node 24, set `CSP_REPORT_ONLY=1`
   - run the browser workflow against staging
   - run the pilot journeys against staging

## Production backups (founder, 2 minutes, read-only)
In the Supabase dashboard for `alepdpyqesevldobjxbo`, open Database › Backups
and note:
- the plan
- whether daily backups exist, and the date of the latest one
- whether PITR is enabled

No restore is done on production.

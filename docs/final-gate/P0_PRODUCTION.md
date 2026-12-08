# P0: production backend 404 and tenant exposure (Final Gate, 8 Dec 2026)

Read-only. Nothing in production was touched. This environment cannot reach
`*.up.railway.app`, `*.supabase.co` or Railway's API (network policy), so the
evidence below comes from GitHub's deployment records, which Railway writes.

## 1. The 404: what the records show

| Fact | Evidence |
|---|---|
| Last production deployment | GitHub deployment `7712226433`, env `handsome-stillness / production`, commit `8186eb7` (main, PR #85), created 2026-11-11 14:06 UTC by `railway-app[bot]` |
| It went live | status `success` at 2026-11-11 14:10 UTC |
| It was taken out of service | status `inactive` at **2026-11-24 23:39:33 UTC** (25 Nov, 05:09 IST) |
| Nothing replaced it | no newer deployment exists for the project; nothing merged to `main` after 11 Nov |

Command to reproduce: `gh api repos/ishantswami13-crypto/vantro-flow-backend/deployments/7712226433/statuses`.

### What this rules in and out

| Candidate cause | Verdict | Why |
|---|---|---|
| Deployment failure | **Ruled out** | no failed deployment; the last one succeeded and served for 13 days |
| Incorrect routing or endpoint in the app | **Ruled out as the trigger** | no code change after 11 Nov; the 404 began with the deployment going inactive, not with a release |
| Environment configuration failure | **Unlikely** | a bad variable makes a running deployment crash (Railway shows "Crashed", the edge returns 502/503), it does not mark it inactive with no successor |
| Database connectivity failure | **Unlikely** | same reasoning: the process would crash-loop, not be removed |
| Stopped / removed service or deployment | **Possible** | Railway marks the active deployment inactive when it is removed or the service is stopped; its edge then answers 404 "Application not found" |
| Billing or resource restriction | **Possible** | a lapsed plan, failed payment or exhausted usage also takes deployments offline at a point in time with no new deploy |

Most likely: **stopped/removed or billing**. Which one is **unknown** and only the
dashboard can tell.

### Founder steps (read only, about 5 minutes)
1. Railway > project `ef15ae28-4a41-472f-8eb0-b3554b280fc0` > environment `production` > backend service > **Deployments**. Read the state of `8186eb7`: *Removed*, *Crashed* or *Sleeping*, and who/what removed it.
2. Railway > workspace > **Billing / Usage**: trial ended, payment failed, or usage limit reached around 24–25 Nov?
3. Railway > project > **Activity**: any "service stopped/removed" event at 23:39 UTC on 24 Nov.
4. Do not redeploy yet. Restarting production revives the Supabase-backed API while
   the RLS question below is open; decide that together.

## 2. Tenant exposure

Prior Aegis work already prepared the assessment and containment
(`docs/security/project-aegis/final-gate/` on PR #103's branch
`claude/project-thread-hi9fww`). I reviewed it again rather than duplicating it.

| Item | Status | Evidence |
|---|---|---|
| Both repositories are **public** on GitHub | **Confirmed** | `gh api repos/...` → `visibility: public` (both) |
| Production Supabase project ref is in the public repo | **Confirmed** | `tests/staging-customer-overdue-summary.test.js` and 4 scripts name it. A project URL is not a credential. |
| Supabase anon/publishable or service key ever committed | **Not found** | history scan of both repos for legacy JWT keys and `sb_publishable_`/`sb_secret_` prefixes: only scanner regexes and test tokens |
| Browser app ships a Supabase key | **Not found in code** (never imported supabase-js); live bundle unchecked |
| Public tables without RLS in production | **Unknown** | locally 81 of 203 tables had RLS off before migration 101; production never read |
| anon/authenticated grants in production | **Unknown** | same |
| Migration 101 in production | **Not applied** (verified only locally; needs approval) |
| Anyone actually read data through the REST API | **Unknown** | needs Supabase API logs |
| Supabase project running or paused | **Unknown** | Railway being down does **not** stop Supabase's REST API |

**Classification: potential exposure, unverified. No confirmed exposure and no
evidence of a breach.** Exploitation needs the anon key, which Starlane has not
published as far as both repositories show.

### Founder steps (read only, about 10 minutes)
1. Supabase dashboard > project > SQL editor: paste
   `docs/security/project-aegis/final-gate/production-exposure-assessment.sql`
   (branch `claude/project-thread-hi9fww`). It runs inside `BEGIN READ ONLY`,
   selects catalog metadata only, never an application row. Paste the output back.
2. Supabase > Advisors > Security: note any `rls_disabled_in_public` lints (count only).
3. Supabase > Logs > API: filter role = `anon` for the last 30 days. Count of requests and table names only.
4. Never paste keys, connection strings or row data into chat.

### If section 3 of the SQL output is non-empty
Containment is prepared and reviewed: `containment-revoke-public-roles.sql`
(revokes anon/authenticated privileges in `public`; no data change; rollback
`containment-rollback-snapshot.sql`). Before running it, confirm which key the
production backend used (`scripts/aegis/env-fingerprint.js` prints the key's
role, never its value), because a backend on the anon key would lose access.
With the backend currently offline, the containment has **no user impact**.
Approval needed from the founder before anything runs.

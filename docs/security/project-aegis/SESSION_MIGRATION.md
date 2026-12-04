# One-time web sign-out — production plan (FOR FOUNDER AUTHORIZATION)

Status: **script implemented and tested on a local synthetic database (13/13). Not run on staging or production.** Running it on production needs separate founder authorization.

## Why

After the move to cookie-only sessions, web tokens issued under the old setup (30-day JWTs that were readable by JavaScript and may have been copied) stay valid until they expire. Ending them once closes that window.

## What it ends and what it does not

| Ends | Does not touch |
|---|---|
| Every open `web_sessions` row (`revoked_at = cut-off`) | Desktop/mobile app sessions (`auth_sessions`) and their refresh |
| Every older web token without a row (`users.sessions_valid_after = cut-off`) | Connector, OAuth, SSO, push tables (`starlane_connections`, `platform_app_connections`, `app_connector_accounts`, `connector_devices`, `data_connections`, `platform_sso_connections`, `push_devices`) |
| | Provider credentials, API keys, service credentials |

Proven byte-for-byte unchanged by `tests/aegis.webSignout.test.mjs` (md5 over each table before and after). Running servers notice within 15 seconds.

## Procedure (one window, about 10 minutes)

Preconditions: frontend same-origin mode already live and verified (`SESSION_ARCHITECTURE.md` steps 1–3); Supabase backup/PITR point recorded; support message ready.

```bash
# 1. Dry run (read-only transaction, counts only)
railway run --environment production node scripts/aegis/web-signout-migration.js
# 2. Apply (single transaction; 60 s statement / 5 s lock timeout)
railway run --environment production node scripts/aegis/web-signout-migration.js --apply --i-have-approval
# 3. Verify: open web sessions = 0; desktop app still signed in; a new web sign-in works.
```

Rollback: none needed for data (nothing is deleted). People sign in again. If the cut-off was set by mistake, people are signed out once; there is no way to "un-sign-out" tokens and none is wanted.

## User communication (draft)

> **We've signed you out of Starlane on the web**
> We moved web sign-in to a more secure setup that keeps your session out of reach of other websites and scripts. Please sign in again. The Starlane desktop and mobile apps are not affected, and your connected apps and settings are unchanged.

Send in-app (banner on the login page for 7 days) and by email to account owners, the same day.

## Founder decision

Authorize steps 1–3 in a named window, after the same-origin frontend has run cleanly on production for at least 24 hours.

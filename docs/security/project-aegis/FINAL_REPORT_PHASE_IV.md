# Project Aegis Phase IV: release readiness report

Date: 4 December 2026. Nothing was merged, deployed, migrated, rotated or
invalidated in any shared or production system. External messaging stayed off.

## Release candidate
The Aegis branches already contain release candidate #99, Project Infinity
(#102), every Operation Singularity commit and current `main`, so they are the
integrated RC. Left out on purpose: #100 (synthetic IT-services research probe)
and #101 (new read-only CRM connectors), both separate work.

| Repo | Branch | RC head | PR |
|---|---|---|---|
| backend | `claude/project-thread-hi9fww` | see `git log` (Phase IV commits below) | #103 (draft) |
| frontend | `claude/project-thread-hi9fww` | `8177714` | #108 (draft) |

## Phase IV commits
Backend
- `2ba7bdd` plaintext legacy write format removed; rollback rehearsed against the real pre-Aegis server
- `b1fd1cb` direct signed uploads to private storage
- `d426e5a` native app sessions refused through the web proxy; sign-in flows proven in BFF mode
- `1e30966` migration 101: RLS on every table, deny by default
- `f0f8ea5` key rotation covers MFA, SSO and feed secrets; refuses partial runs

Frontend
- `8177714` strict CSP with zero violations (report-only and enforced); cross-browser e2e workflow

## Findings fixed (actual security risks)
1. **81 of 203 tables without RLS**, including `users` (password hashes) and
   `password_reset_tokens` (live reset codes). On Supabase the anon key reads
   such tables via REST. Migration 101 closes it; nothing in the product uses
   those roles. Whether production is exposed today: UNKNOWN (no Supabase access).
2. **Key rotation would have locked out every MFA user.** The rotation script
   skipped 4 of 9 encrypted columns (MFA secrets, SSO client secrets, feed
   secrets). Following its procedure (rotate, remove old key) strands them.
3. **Page scripts could mint native app tokens** through the web proxy
   (`/api/auth/native/exchange|login|refresh`): a long-lived bearer that
   survives logout. Now 403 `NATIVE_ONLY` via the proxy.
4. **Plaintext write path** (`PROVIDER_SECRETS_WRITE_FORMAT=legacy`) removed.
5. **Strict CSP was unenforceable**: 884 violations over 25 pages (static pages
   carry no nonce). Now 0, enforced, in five engines/devices.
6. **Middleware redirects** used the internal host and could send the browser
   to another origin behind a proxy. Fixed.

## Test results (this session)
| Suite | Result |
|---|---|
| Backend full suite, fresh DB, migrations 001→101 | 141/142 (1 = pre-existing flaky test, below) |
| Same suite, all tables owned by a NOSUPERUSER NOBYPASSRLS role | 140/140 after the dbBaseline assertion update |
| aegis.uploads | 45/45 |
| aegis.authFlowsBff (MFA, handoffs, password change and recovery via proxy) | 33/33 |
| aegis.bffSession / webSignout | 40/40, 13/13 |
| auth.sessions / mfa / passkeys / sso / saml / authProviders | 26, 36, 33, 35, 31, all pass |
| aegis.rlsCoverage | 9/9 |
| aegis.keyRotation | 15/15 |
| aegis.rollbackRehearsal | 16/16 |
| frontend bffProxy / csp | 41/41, 11/11; lint and typecheck clean |
| GitHub CI on the RC head (Node 22 and 24) | all workflows green except the flaky test below |

## Browser compatibility (GitHub Actions, integrated app + backend + Postgres, HTTPS, CSP enforced)
| Engine / device | Sessions, proxy, cross-site, CSRF, logout | CSP violations (25 pages) |
|---|---|---|
| Chromium | 14/14 | 0 |
| Firefox | 14/14 | 0 |
| WebKit | 14/14 | 0 |
| Pixel 7 (Chromium) | 14/14 | 0 |
| iPhone 15 (WebKit) | 14/14 | 0 |
Not verified: real iOS Safari / Android Chrome devices, the native desktop
apps (their API flows are covered by the backend tests), live Google/Apple
OAuth and a real SSO IdP (mock IdP tests pass).

## Staging isolation
**Not verified.** No Railway or Supabase access, and the Vercel connector sees
no team. Without it: no staging inventory rehearsal, no Node 24 pin on staging,
no staging encryption rollout, no backup check. Nothing was created or paid for.

## Deployment readiness
Ready for staging, not for production. Before production, each needing approval:
1. Staging access, then: apply migrations 100 and 101, set `UPLOAD_STORAGE=supabase`
   with a private bucket, Node 24 pin, `CSP_REPORT_ONLY=1` build, browser job against staging.
2. Read production grants (count-only) to confirm the RLS exposure.
3. Production: migration 101, then the session invalidation already prepared
   (`scripts/aegis/web-signout-migration.js`, not executed).

## Remaining risks
- **Flaky payment-notice race test** (`decisions.delayReconcile`, "a receipt
  racing a run never leaves a sendable draft on an outdated decision"). Fails
  intermittently in the full suite on several commits including before Phase IV;
  passes 9/9 rounds in isolation. Impact if real: a stale customer-update draft
  left awaiting approval (sending is off and needs owner approval). Needs a
  targeted look at the run/receipt interleaving before launch.
- With the strict CSP flag on, every page renders per request (no static
  landing page). Flags off: unchanged.
- Connector, MFA and SSO secrets use the v1 format (AES-GCM, no context
  binding). Swapping needs database write access; deferred. No KMS (paid; not opened).
- Per-tenant RLS for the main application queries still relies on
  `user_id = req.user.id` in each query (RLS.md).
- Frontend `main` has Dependabot alerts (2 critical); not triaged here.
- No admin path to reset a user's MFA if both device and recovery codes are lost.

## Next highest-value action
Grant Railway and Supabase access (read and staging write) so staging can be
confirmed isolated and backed up, and the RC rehearsed there end to end.

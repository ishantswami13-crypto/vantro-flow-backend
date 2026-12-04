# Migration plan (Phase III)

All migrations are expand/contract: readers first, writers second, data third, retirement last. Every stage can be rolled back to the previous release without losing access to any value. **No production step has been run.**

## 1. Provider secrets (Twilio, WATI, Interakt, WhatsApp Cloud, Razorpay) → `sl2`

| Stage | What changes | Setting | Rollback | Evidence |
|---|---|---|---|---|
| **A. Readers** | Release reads both plain and `sl2` values and writes only `sl2` (Phase IV removed the plaintext `legacy` write format: any other setting refuses writes); writes with a missing or malformed key are **refused** | `PROVIDER_SECRETS_WRITE_FORMAT` unset or `sealed` | redeploy an Aegis release (a pre-Aegis release fails closed on `sl2`, rehearsed 16/16) | providerSecrets 90/90; rollbackRehearsal 16/16 |
| **B. Verify readers** | Confirm every process that reads these columns runs stage A (web, cron/workers — same `server.js` here; the Rust sidecar reads none of these columns) | — | — | `tests/aegis.secretReaders.test.mjs`; grep of the Rust workspace: no reads |
| **C. Sealed writes** | Default since Phase IV (merged into stage A) | — | as stage A | rollbackRehearsal 16/16 |
| **D. Migrate old rows** | `scripts/seal-provider-secrets.js` re-seals remaining plaintext rows: dry run (counts) → canary (`--users`) → all. Resumable, compare-and-swap per value, verifies before writing, never overwrites a value it cannot open. Production use needs **separate authorization** | `--apply --i-have-approval` | values stay readable while the key is configured | seal migration 10/10 (interrupt + resume, rotation, foreign values untouched) |
| **E. Retire** | After the count-only inventory shows `legacy_plaintext = 0` for every provider: remove the plaintext read path in a later release. Keys are never destroyed; a previous key is removed only after a dry run shows no values under it | — | previous release | inventory 37/37 (counts) |

Throughout: no key → write refused with a generic message (503, `CREDENTIAL_STORAGE_UNAVAILABLE`), nothing partially saved, startup logs the key id only and fails in production when writes are impossible. Production re-encryption: not performed.

## 2. Web sessions → cookie-only through the same-origin proxy

See `SESSION_ARCHITECTURE.md` (rollout steps 1–5) and `SESSION_MIGRATION.md` (one-time sign-out, separate authorization).

## 3. v1 connector credentials → `sl2` (not started)

Same A–E pattern, with the record id in the sealing context. `credentials.js` already refuses writes without a valid key.

## 4. Rotation

New key as current, old as `OUTBOUND_CREDENTIALS_KEY_PREVIOUS`, run stage D until the dry run reports none under the previous key, then remove it. `scripts/check-production-env.js` warns while a previous key is set and fails on a malformed one.

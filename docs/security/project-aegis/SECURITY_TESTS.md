# Security tests added by Aegis

| File | Checks | What it proves | Independent reference |
|---|---|---|---|
| `lib/security/crypto/sealed.test.mjs` | 44 | AES-256-GCM and HKDF match published vectors; tamper of nonce/ciphertext/tag refused; wrong key, unknown key id, other tenant/field/purpose/record refused; algorithm downgrade (`A128GCM`, `none`, `__proto__`) refused; truncated tag refused; no key → no plaintext fallback; rotation and retirement; 2,000 distinct nonces | McGrew–Viega GCM test cases 13–16 (AES-256); RFC 5869 A.1, A.3 |
| `lib/connectors/safeHttp.aegis.test.mjs` | 64 | 33 internal addresses refused, 5 public allowed, 20 URLs refused, live loopback listener never reached | 18 of these fail on the previous code |
| `tests/aegis.providerSecrets.test.mjs` | 37 | sealed at rest for all 5 columns, masked in API, cross-tenant copy unusable, WATI SSRF refused on both save routes, legacy plaintext rows still work, failed opens log no secret | real HTTP + Postgres |
| `tests/aegis.sealMigration.test.mjs` | 8 | dry run changes nothing; interrupted + resumed job; previous-key values rotated; unopenable value untouched; idempotent re-run | real Postgres |
| `scripts/aegis/tls-hybrid-wire-check.js` | — | negotiated TLS group read from wire bytes; required-hybrid fails closed | wire format, not library self-report |

Directive §29 items not yet covered: backup restoration, sensitive data in logs (beyond the new failed-open check), unauthorized export, malicious connector responses beyond SSRF, staging/production verification.

# Crypto agility — the `sl2` sealed format

Code: `lib/security/crypto/sealed.js`. Status: **Implemented, locally tested** (44/44).

```
sl2.<kid>.<alg>.<nonce>.<ciphertext>.<tag>        (base64url, no padding)
AAD = "sl2.<kid>.<alg>" || 0x00 || canonical JSON [purpose, tenant, field, record]
key = HKDF-SHA256(master, salt="starlane/aegis/sealed/v2", info="purpose:<purpose>")
kid = first 8 bytes of HMAC-SHA256(master, "starlane/aegis/kid/v1")
```

| Requirement (directive §11) | How |
|---|---|
| Format version, algorithm id, key id, nonce, ciphertext, tag | all in the value |
| Authenticate metadata, bind to context | header + context are GCM AAD; moving a value to another tenant, field, purpose or record fails (`AUTH_FAILED`) |
| Untrusted algorithm ids never select an implementation | own-property lookup in a frozen allowlist (`A256GCM` only); `none`, `A128GCM`, `__proto__` refused |
| Key chosen by id, not by trial | unknown kid → `KEY_UNKNOWN` |
| Never plaintext fallback | no key → `KEY_UNAVAILABLE` |
| Truncated tags | refused (exact 16-byte tag) |
| Usage limits | random 96-bit nonces; ≤ 2^32 seals per key (SP 800-38D) — far above credential volumes; per-purpose subkeys |
| Rotation | `OUTBOUND_CREDENTIALS_KEY_PREVIOUS` decrypt-only; `open()` reports `current:false` → re-seal |

Deliberately not built: a generic "crypto provider" interface for KEM/signatures. There is nothing in Starlane yet that needs them at rest, and an abstraction without a second real implementation hides algorithm-specific requirements. Add ML-KEM key wrapping when a KMS or customer-managed key design needs it (see KEY_MANAGEMENT.md).

Users today: per-business provider secrets (`lib/security/providerSecrets.js`). Not yet moved: connector credentials, MFA TOTP secrets, SSO client secrets (format v1 via `credentials.js`) — next iteration, each with a dual-read period.

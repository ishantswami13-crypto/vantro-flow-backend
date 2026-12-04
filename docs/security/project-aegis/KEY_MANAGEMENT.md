# Key management

## Today (verified in code)
| Key | Where | Who can read it | Rotation |
|---|---|---|---|
| `JWT_SECRET` (+ `_PREVIOUS`) | Railway env | anyone with Railway project access; the app process | previous-secret window |
| `OUTBOUND_CREDENTIALS_KEY` (+ `_PREVIOUS`) | Railway env | same | `scripts/rotate-credentials-key.js` (v1), `scripts/seal-provider-secrets.js` (sl2) |
| VAPID, Razorpay, Twilio, provider API keys | Railway env | same | manual |

Weakness: application identity and key-administration identity are the same (Railway env). There is no KMS, no HSM, no key-access audit, no customer-managed key. **Nothing here is BYOK/HYOK and nothing claims to be.**

## Lifecycle the code now supports (sl2)
Generation (operator, `openssl rand -hex 32`) → activation (set as current) → use (per-purpose subkeys) → rotation (old key becomes `_PREVIOUS`, re-seal job, dry run shows zero `previous`) → retirement (remove `_PREVIOUS`; values not migrated fail closed with `KEY_UNKNOWN`, never misread). Destruction must only follow a dry run reporting zero dependent values.

## Next (designed, needs approval and possibly spend)
1. Envelope encryption: per-tenant DEK wrapped by a KMS KEK (AWS KMS / GCP KMS / Azure Key Vault). App identity gets encrypt/decrypt on one key only; admin identity is separate. Cost: roughly USD 1/key/month + per-10k-request fees on the public price lists (not re-checked this session) — **no account will be opened without approval**.
2. Customer-managed keys only after (1) exists and a revocation test proves data becomes unreadable.

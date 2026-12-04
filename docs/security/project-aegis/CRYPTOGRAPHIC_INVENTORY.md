# Cryptographic inventory (CBOM)

Machine-readable: [`cbom.json`](cbom.json) (20 assets). Built by reading code and lockfiles on this branch, not by trusting package names. Coverage denominators are stated, not hidden.

**Inventoried:** backend Node code (`server.js`, `lib/`), Rust `Cargo.lock`, frontend auth storage and CSP. **Not inventoried:** inside Railway, Vercel and Supabase/Neon (disk encryption, backups, TLS termination), the Rust sidecar's code paths beyond its lockfile, the mobile and desktop apps, and third-party SaaS. Those are listed as unverified boundaries, not as safe.

## Summary by quantum exposure

| Class | Assets | Why |
|---|---|---|
| Symmetric / hash, adequate (no action for quantum) | C1 JWT HS256, C2, C3, C4/C5 AES-256-GCM, C7 bcrypt, C8 TOTP, C11 SHA-256 chain, C12 webhook HMAC, C19 CSPRNG | Grover's algorithm at most halves effective strength; 256-bit keys keep a large margin |
| Public-key, quantum-vulnerable, **Starlane controls the fix** | C15 outbound TLS key agreement (Node runtime version), C18 Rust sidecar → Postgres (rustls with ring), C13 SFTP key exchange | Runtime or library choice |
| Public-key, quantum-vulnerable, **ecosystem controls the fix** | C9 passkeys (WebAuthn), C10 SAML/OIDC signatures, C14 Web Push (VAPID/ECDH), C16 browser ↔ Vercel/Railway, C17 Postgres server side, all certificates | Needs browsers, IdPs, CAs and hosts to move first |

## Runtime capability (measured, not assumed)

| Runtime | Version | PQ key agreement | PQ signatures / KEM API |
|---|---|---|---|
| Node (this container) | 22.23.5, OpenSSL 3.5.9 | **Yes, on the wire**: default ClientHello offers X25519MLKEM768 first, a supporting server selects it; SecP256r1MLKEM768 and SecP384r1MLKEM1024 negotiate when configured | No: `crypto.generateKeyPairSync('ml-kem-768' / 'ml-dsa-65')` is refused on Node 22 (added in later Node lines) |
| Node (production, Railway) | **Unverified** — `engines: ">=18"`, CI uses 18 and 20 | Node 18/20 bundle OpenSSL 3.0 → none | none |
| Rust sidecar | rustls 0.23.46 + ring 0.17.14 | None (ring provider has no ML-KEM) | none |
| System OpenSSL (container) | 3.0.13 | none | none |

## Present-day weaknesses found by the inventory

1. Per-business messaging/payment secrets were stored in plaintext (C6) → fixed for new writes this iteration.
2. Credential format v1 (C4) has no key id, no algorithm id and no context binding; one key encrypts every purpose → `sl2` (C5) introduced; v1 callers not yet moved.
3. The encryption key lives in the same environment as the database credentials; no KMS separation (C4/C5).
4. Session JWT in browser `localStorage` with a CSP that allows `unsafe-inline`/`unsafe-eval`: an XSS steals a 30-day bearer token (C1). Cookie mode exists behind `ENABLE_AUTH_COOKIES`.
5. Audit hash chain is unkeyed: someone with database write access can rewrite it consistently (C11).

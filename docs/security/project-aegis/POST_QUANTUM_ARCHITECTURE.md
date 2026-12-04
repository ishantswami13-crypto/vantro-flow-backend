# Post-quantum architecture

## Principles
Standard algorithms only (FIPS 203 ML-KEM, FIPS 204 ML-DSA, FIPS 205 SLH-DSA), reviewed implementations only (OpenSSL 3.5+, rustls with aws-lc-rs), no home-made hybrids. Key establishment and authentication are reported separately: a hybrid key exchange protects confidentiality against harvest-now-decrypt-later; it does **not** make the connection's authentication post-quantum while certificates are ECDSA/RSA.

## Transport boundaries

| Boundary | Who terminates / configures TLS | Hybrid key agreement today | Evidence |
|---|---|---|---|
| Browser → frontend (Vercel) | Vercel | Unverified | Not reachable through a non-intercepting path from this container (egress proxy re-terminates TLS) |
| Browser → API (Railway) | Railway edge | Unverified | same |
| CDN/edge → origin | Railway / Vercel internal | Unverified, not visible to us | — |
| Backend → model providers, Twilio, Razorpay, Resend, connectors | **Starlane (Node runtime)** | Offered when Node bundles OpenSSL ≥ 3.5; selected only if the provider supports it | Local wire capture `evidence/tls-hybrid-wire.json`; production Node version unverified |
| Backend → Postgres | Node client (Starlane) + DB provider server | Depends on both; unverified | — |
| Rust sidecar → Postgres | rustls + ring (Starlane) | **No** | `Cargo.lock` |
| Webhooks in (Razorpay, Twilio, WhatsApp) | Railway edge | Unverified | — |
| SFTP feeds | ssh2 client | Unverified (needs `mlkem768x25519-sha256` or `sntrup761x25519-sha512` support check) | — |

## Locally verified (wire-level, independent of the TLS library's own report)
`scripts/aegis/tls-hybrid-wire-check.js` relays a handshake and parses the ClientHello/ServerHello bytes:
- Node 22.23.5 / OpenSSL 3.5.9 defaults: client offers `X25519MLKEM768` (1216-byte share) and `x25519`; a default server selects `X25519MLKEM768` (1120-byte share). Sizes match ML-KEM-768 encapsulation key 1184 + 32 and ciphertext 1088 + 32.
- Classical-only server: falls back to `x25519` (compatibility preserved).
- Client that **requires** `X25519MLKEM768` against a classical server: handshake **fails** (alert 40). Required policy does not silently downgrade.
- `SecP256r1MLKEM768` (1249/1153 bytes) and `SecP384r1MLKEM1024` (1665/1665 bytes) negotiate when both ends allow them.
- Cost on loopback (300 handshakes): X25519 median 1.16 ms, X25519MLKEM768 1.22 ms, SecP384r1MLKEM1024 3.34 ms (`evidence/bench.json`).

## Recommended path (needs founder approval where marked)
1. **Pin production Node to 22.x with OpenSSL ≥ 3.5** (`engines` + `NIXPACKS_NODE_VERSION=22`) — *approval: changes the production runtime*. Gains hybrid key agreement to every provider that supports it, with automatic classical fallback. Passkeys already need Node ≥ 20.
2. Rust sidecar: switch rustls to the aws-lc-rs provider (X25519MLKEM768 is a default group in rustls 0.23.27+) — Rust gate applies.
3. Measure each host edge (Vercel, Railway, DB provider) from an un-proxied client with an OpenSSL 3.5 `s_client -groups X25519MLKEM768` and record the result; do not infer from marketing.
4. Do **not** require hybrid on any path until every hop on it supports it; offer-first is the safe default. A "require hybrid" policy is a per-path switch for high-sensitivity customers later.
5. Signatures: ML-DSA for **internal** artifacts first (agent definition versions, policy packages, audit checkpoints) once Node exposes ML-DSA (Node 24 line) or via a reviewed library; keep JWT, SAML, OIDC, WebAuthn as they are until their standards and clients support PQ.

## ML-KEM / ML-DSA / SLH-DSA notes
- ML-KEM-768 (category 3) is the right default for hybrid TLS; ML-KEM-1024 only where a customer policy demands category 5; ML-KEM-512 not recommended for new deployments. ML-KEM is a KEM, never used for bulk encryption.
- ML-DSA-65 is the expected default for internal signing; signatures ~3.3 KB, public keys ~1.9 KB.
- SLH-DSA: small keys, large (~8–50 KB) slow signatures; a fit for rarely-signed, long-lived roots (release signing keys), not per-request use.
- Sizes above are from the FIPS documents as summarized in our knowledge; NIST pages were not reachable from this environment to re-check.

# Project Aegis — founder report, iteration 1 (4 Dec 2026)

Everything below is **implemented and locally tested on synthetic data** unless it says otherwise. Nothing is staged, deployed or merged.

## 1. Executive assessment
Starlane's cryptography is standard and sound where it exists (AES-256-GCM, HMAC-SHA256, bcrypt, SHA-256 chain, reviewed SAML/WebAuthn libraries). The real risks today are not quantum: they were plaintext provider secrets in the database, one unchecked tenant-typed URL called with a bearer token, small gaps in the SSRF filter, and a session token kept in `localStorage` under a permissive CSP. The first three are fixed on this branch; the fourth needs your decision. Quantum readiness: our outbound TLS is hybrid-capable **if** production runs Node 22 with OpenSSL ≥ 3.5, which we have not verified; everything signed (certificates, SSO, passkeys) stays classical until the ecosystem moves.

## 2–3. Inventory and quantum-vulnerable dependencies
20 assets in `cbom.json` / `CRYPTOGRAPHIC_INVENTORY.md`. Quantum-vulnerable, fixable by us: outbound TLS runtime version, Rust sidecar → Postgres (rustls with ring), SFTP key exchange. Fixable only by the ecosystem: passkeys, SAML/OIDC, Web Push, browser ↔ Vercel/Railway, certificates.

## 4. High-priority risks remaining
T1 session token theft via XSS (localStorage + CSP), T2 existing plaintext secret rows until re-seal, T10 keys co-located with the app (no KMS), v1 credentials still movable between rows, xlsx (gated off).

## 5. Implemented this iteration
| Change | Proof |
|---|---|
| Twilio/WATI/Interakt/WhatsApp/Razorpay secrets sealed at rest, bound to business + field; legacy rows still work; optional fail-closed `PROVIDER_SECRETS_REQUIRE_ENCRYPTION` | 37/37 |
| WATI address SSRF closed (save + send) | in 37/37 |
| SSRF filter: IPv6 transition ranges, full-length mapped forms, trailing-dot names | 64/64 (18 fail on old code) |
| `sl2` versioned, context-bound format (allowlisted algorithm, key id, HKDF per-purpose keys) | 44/44 incl. NIST GCM + RFC 5869 vectors |
| Resumable, verified re-seal/rotation job (dry run default, refuses without approval flag) | 8/8 incl. interrupt + resume |
| Device-token JWT algorithm pinned | full suite |
| Security posture: 3 new evidence-computed controls (secret sealing mode, format/key id, outbound PQ capability from the live OpenSSL version) | code |

## 6–7. PQ feasibility and verified hybrid TLS
Verified on the wire, locally only: Node 22.23.5/OpenSSL 3.5.9 offers X25519MLKEM768 first, falls back to X25519 for classical servers, and fails closed when hybrid is required. Not verified: Vercel, Railway, the database provider, model providers (no un-intercepted path from this environment). Hybrid key agreement ≠ PQ authentication.

## 8–9. Agility and key management
`sl2` format (CRYPTO_AGILITY.md). Keys still in Railway env; no KMS/HSM/BYOK, none claimed. KMS envelope design in KEY_MANAGEMENT.md, needs approval and small spend.

## 10–11. Authorization, AI and connectors
F14 inherited from PR #102 and re-run green. Retrieval scoping re-checked in code (every query by user/org/team). All tenant URLs go through `safeHttp` now including WATI.

## 12–13. Correctness and performance
Independent vectors match Node/OpenSSL. sl2 seal median 14.6 µs; hybrid handshake +0.07 ms median over X25519 on loopback; SecP384r1MLKEM1024 ~3× slower. Dev machine only.

## 14. Security Center screenshots
Not produced: the frontend was not changed this iteration; the new posture controls appear through the existing endpoint. Next iteration.

## 15. Customer trust documentation
`CUSTOMER_TRUST_PACK.md` draft, every line labelled with its proof level. Internal until reviewed.

## 16–17. Infrastructure and cost
No new infrastructure. Pinning Node 22: free. Managed KMS: roughly USD 1 per key per month plus small request fees on public price lists (not re-checked). Independent crypto review / pen test: external quote needed.

## 18. Branches and commits
Backend `claude/project-thread-hi9fww`, stacked on `claude/project-thread-nvtvxn` (75e1591). Draft PR, do not merge. Frontend: no change.

## 19. Production blockers
Approval for the re-seal run; production Node version unknown; migrations 072–099 not applied in production; no staging; RLS not applied; no independent review.

## 20. Independent review needed before production
The `sl2` format and HKDF labels, the re-seal job, and the safeHttp address rules — by a qualified cryptography/security reviewer.

## 21. Founder decisions
1. Approve a **dry run** (then, separately, the apply) of `scripts/seal-provider-secrets.js` on production.
2. Pin production to **Node 22** (OpenSSL ≥ 3.5) for hybrid outbound TLS.
3. Move sessions to **httpOnly cookies** + stricter CSP (staging first).
4. Set `PROVIDER_SECRETS_REQUIRE_ENCRYPTION=true` once `OUTBOUND_CREDENTIALS_KEY` is confirmed in production.
5. Still open from before: staging deploy, xlsx path, GEMINI_API_KEY.

## 22. Three highest-value next improvements
Session tokens out of localStorage; v1 credentials → sl2; KMS-held keys with a separate admin identity.

## 23. Next execution prompt
`NEXT_EXECUTION_PROMPT.md`.

# Project Aegis — Phase III report (4 Dec 2026)

Labels: **implemented** (code on the branch), **locally tested** (synthetic data, this container or GitHub Actions), **verified on the wire** (bytes observed), **designed** (document only), **not done**. Nothing is merged, staged or deployed. No production key, session, role, function, runtime, DNS or data was touched.

## 1. Both P0 results

**P0-1 Plaintext fallback eliminated — implemented, locally tested.** Every credential write (provider secrets and v1 connector credentials) goes through `lib/security/credentialPolicy.js`: a missing, malformed or unusable key, an unknown write format or an encryption failure refuses the write with a generic 503 (`CREDENTIAL_STORAGE_UNAVAILABLE`, "Nothing was changed"), all values are prepared before the single UPDATE (no partial updates), the server validates keys at startup (fails in production, logs the key id only), and no secret reaches logs. Tests: providerSecrets **88/88** (missing key, malformed key, unavailable provider, invalid key id, no partial update incl. unrelated fields, logs free of secrets, SSRF, sealed at rest, cross-tenant), outbound unit, env checker **16/16**.

**P0-2 Rollback-safe expand/contract — implemented, rehearsed locally.** Stages A–E in `MIGRATION_PLAN.md`. Readers ship first (`PROVIDER_SECRETS_WRITE_FORMAT=legacy` default), every read site is guarded by a static test (**5/5**, fails on the pre-Aegis code), sealed writes are a setting (stage C), and a real-process rehearsal A→C→A (**13/13**) proves a rollback still reads sealed values and never rewrites them. Migration job: resumable, verified, **10/10**. Production re-encryption: not performed.

## 2. Branches and commits

| Repo | Branch | Commits this phase | PR |
|---|---|---|---|
| backend | `claude/project-thread-hi9fww` | 5256935 (P0), 8c0b391 (inventory), a9d7c51 (proxy trust + sessions + sign-out), 1872a2d (CI runtime/PQ), 280a4f6 (Node 24 test fix + docs), docs commit | draft #103 (do not merge) |
| frontend | `claude/project-thread-hi9fww` | f948616 (proxy, cookie-only browser sessions, CSP report-only) | draft #108, stacked on #106 (do not merge) |

## 3. Authentication architecture
Same-origin proxy on Vercel → fixed Railway origin, host-only `__Host-` HttpOnly SameSite=Lax cookies, 12 h tokens renewed in use with a 30-day absolute cap, CSRF double-submit on writes and logout plus Origin/Sec-Fetch-Site at the proxy, no bearer through the proxy, server-side revocation, admin termination, desktop/mobile bearer unchanged. Full table and rollout: `SESSION_ARCHITECTURE.md`. Off by default (`NEXT_PUBLIC_SAME_ORIGIN_API`, `BFF_*`). Opaque server-side session ids were considered; the JWT is already bound to a revocable row (`wsid`) and never visible to scripts, so the remaining gain is small — not implemented.

## 4. Browser compatibility
Chromium 158: **14/14** real-browser checks (sign-in, nothing in storage, cookie flags, no direct API contact, cross-site read/write refused, CSRF, logout). Firefox, Safari/WebKit, Edge, iOS, Android: **unverified** (not available here). Required before rollout.

## 5. Legacy-session invalidation
`scripts/aegis/web-signout-migration.js`, dry run by default, **13/13** locally: ends all web sessions and row-less web tokens; native sessions and their refresh, connector/OAuth/SSO/push tables and provider credentials byte-for-byte unchanged; refuses `--apply` without approval. Production plan and user message: `SESSION_MIGRATION.md`. **Not run** on staging or production.

## 6. Credential inventory security
`inventory/01–03.sql`: expiring single-connection runner role with no table privileges, NOLOGIN owner with SELECT on six columns, argument-less SECURITY DEFINER function with pinned search_path, counts only, refuses under RLS. Rehearsal on an isolated throwaway database **37/37**; removing three controls makes 4 checks fail. Format ≠ decryptability (tampered and copied `sl2` counted as `sl2`). Production SQL and procedure for review: `inventory/README.md`. **Not created** in production.

## 7. Node 22 vs 24
Both OpenSSL 3.5.9 bundled, both select X25519MLKEM768 by default (verified on the wire), only 24 exposes ML-KEM/ML-DSA in `crypto`, native modules build on both, start time equal, RSS +6 MB on 24, full suite **138/138 on both** after pinning one test's reporter. Recommendation Node 24. Production's actual runtime is **unknown** (Nixpacks, unpinned, system OpenSSL). `RUNTIME_COMPARISON.md`.

## 8. Third-party PQ matrix
Measured on the wire from GitHub Actions: **hybrid** — Vercel, Railway edge (incl. our API domain), Supabase, OpenAI, Anthropic, Google Gemini, Twilio, Meta WhatsApp, Resend; **classical** — Microsoft Graph, Salesforce, Stripe, Slack, GitHub, Razorpay. All certificates classical. Unverified: backend → Postgres, production outbound client side, Supabase project host. `PQ_READINESS_MATRIX.md`.

## 9. Staging
**Blocked, not attempted.** Section 10 requires confirmed staging isolation and backups; this session has no Railway or Supabase access to confirm either, so nothing was deployed. The pinned CyberForward demo was not touched.

## 10. Remaining vulnerabilities
1. Until rollout: 30-day web tokens readable by JavaScript (current production).
2. Existing plaintext provider-secret rows until stage D is authorized.
3. Keys live in Railway env next to the app (no KMS).
4. v1 connector credentials not yet context-bound (`sl2`).
5. Enforced CSP still allows `unsafe-inline`/`unsafe-eval`; the strict policy cannot be enforced yet because static pages carry no nonce (28 report-only violations on /login).
6. Uploads over 4 MB cannot go through the proxy (Vercel limit).
7. Rust sidecar TLS has no PQ groups (rustls + ring).
8. xlsx path still gated off (founder decision pending from before).
9. RLS migration 006 not applied.

## 11. Independent verification required
Crypto review of `sl2`/HKDF labels and the re-seal job; review of the proxy and cookie/CSRF design; inventory SQL review by a DBA; browser matrix on real devices; a penetration test of the proxy on staging (authorized, scoped).

## 12. Exact production migration plan (each step separately approved)
1. Runtime report on production (read-only) → pin Node 24 on staging, then production.
2. Inventory: run `inventory/README.md` steps 1–4 → counts in the ledger.
3. Provider secrets: confirm key in production (`check-production-env.js`) → stage C → stage D dry run → canary → all → re-run inventory.
4. Sessions: staging in three browser engines → backend `BFF_SHARED_SECRET` → frontend same-origin → 24 h clean → one-time web sign-out → `WEB_AUTH_REQUIRE_BFF=true`.
5. CSP: `CSP_REPORT_ONLY=1` in production, fix violations (dynamic rendering for nonces or hashes), then enforce.

## 13. Founder decisions
1. Confirm a staging environment that meets section 10 (isolated database with backups, no production credentials) or authorize creating one.
2. Approve the production inventory run (`inventory/README.md`).
3. Approve pinning Node 24 (staging first).
4. Approve stage C, then the stage D dry run, for provider secrets.
5. Approve the session rollout order and, separately, the one-time web sign-out.
6. Decide large uploads under the proxy: direct signed upload URLs vs a 4 MB cap.
7. Still open: xlsx path, GEMINI_API_KEY, KMS (small monthly cost).

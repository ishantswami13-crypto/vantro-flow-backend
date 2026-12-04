# Next execution prompt (Project Aegis, iteration 2)

Inherits every limit of the 4 Dec 2026 directive and grants nothing: no merges, deploys, production migrations, key rotation, re-encryption of live data, TLS/DNS changes, paid KMS, third-party testing.

## Resume
```
cd vantro-flow-backend && git fetch origin claude/project-thread-hi9fww && git checkout claude/project-thread-hi9fww
npm ci && service postgresql start
su postgres -c "psql -c \"ALTER USER postgres PASSWORD 'postgres'\" -c 'CREATE DATABASE starlane_aegis'"
export PGSSLMODE=disable DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/starlane_aegis JWT_SECRET=<32+ chars>
npm run db:migrate && npm test
```
Read `STATE.md`, `THREAT_MODEL.md`, `cbom.json` first.

## Highest-value next tasks, in order
1. **Move v1 credentials to sl2** (`lib/domain/outbound/credentials.js` callers: platform connectors, connections, apps/accounts, feeds, gmailInbox, MFA, SSO): dual-read, sl2 writes with record id in context, migration job on the seal-provider-secrets pattern, tests incl. cross-record move refused.
2. **Session token out of localStorage** (T1): staging-test `ENABLE_AUTH_COOKIES=true` with the frontend; plan a CSP with nonces to remove `unsafe-inline`/`unsafe-eval`. Frontend + backend, browser journey proof.
3. **Signed audit checkpoints**: HMAC (now) → ML-DSA (when Node exposes it) over the hash-chain head, exportable for external anchoring.
4. Rust sidecar rustls → aws-lc-rs provider (hybrid to Postgres), behind the Rust gate.
5. Per-organization model-provider allowlist for finance data, enforced in the model gateway.

## Waiting on the founder
Approval to run the provider-secret re-seal (dry run first); approval to pin production Node 22; staging deploy approval; xlsx decision; GEMINI_API_KEY; network allowance for nist.gov / rfc-editor.org / cloudflare.com to re-read primary sources.

# Evidence ledger

Environment: cloud container, Node 22.23.5 (OpenSSL 3.5.9), PostgreSQL 16 local, synthetic data only. Base: `claude/project-thread-nvtvxn` @ 75e1591. Branch: `claude/project-thread-hi9fww`.

| # | Command | Result |
|---|---|---|
| E1 | `npm run db:migrate` (fresh DB) | applied through 099 |
| E2 | `npm test` on the base, before any change | **129/129** files (6m38s) |
| E3 | `node lib/security/crypto/sealed.test.mjs` | **44/44** (NIST GCM TC13–16, RFC 5869 A.1/A.3 match) |
| E4 | `node lib/connectors/safeHttp.aegis.test.mjs` | **64/64**; same file against the previous `safeHttp.js`: 46/64 (18 failures = the gaps fixed) |
| E5 | `node tests/aegis.providerSecrets.test.mjs` | **37/37** |
| E6 | `node tests/aegis.sealMigration.test.mjs` | **8/8** |
| E7 | `node scripts/seal-provider-secrets.js --apply` (no approval flag) | refused, exit 2 |
| E8 | `npm test` after all changes | **133/133** files (7m13s) |
| E9 | `npm run security:secrets` / `security:tenant-isolation` / `security:deps` | pass / 93 reads scoped / pass with 1 reviewed exception (xlsx) |
| E10 | `npx eslint` on changed files | 0 errors (server.js: pre-existing warnings only) |
| E11 | `scripts/aegis/tls-hybrid-wire-check.js` | `evidence/tls-hybrid-wire.json` |
| E12 | `node scripts/aegis/bench.js` | `evidence/bench.json` |
| E13 | `npm run test:seeded` | **10/10** |

Not reachable from this environment (egress policy): rfc-editor.org, csrc.nist.gov, blog.cloudflare.com, openai.com. The joint statement was read from anthropic.com. Public Starlane endpoints were not TLS-probed because the container's egress proxy re-terminates TLS, which would measure the proxy, not Vercel/Railway.

## Phase III (4 Dec 2026)

Local: Node 22.23.5 / OpenSSL 3.5.9, PostgreSQL 16, synthetic data. CI: GitHub Actions ubuntu-latest, workflow `aegis-runtime.yml` run 47282183352 (commit 280a4f6) and db-tests.

| # | Command | Result |
|---|---|---|
| P1 | `node tests/aegis.providerSecrets.test.mjs` | **88/88** (fail-closed writes, malformed/missing key, no partial update, logs, SSRF, cross-tenant) |
| P2 | `node tests/aegis.rollbackRehearsal.test.mjs` | **13/13** (stage A→C→A, real server processes) |
| P3 | `node tests/aegis.secretReaders.test.mjs` | **5/5** (fails on pre-Aegis server.js) |
| P4 | `node tests/aegis.sealMigration.test.mjs` | **10/10** |
| P5 | `node tests/aegis.credentialInventory.test.mjs` | **37/37**; with search_path pin, RLS guard and statement_timeout removed: 33/37 (mutation check) |
| P6 | `node tests/aegis.bffSession.test.mjs` | **40/40** |
| P7 | `node tests/aegis.webSignout.test.mjs` | **13/13** |
| P8 | `node tests/checkProductionEnv.test.mjs`, `tests/outbound.unit.test.js` | 16/16, pass |
| P9 | frontend `npm run test:bff` | **41/41** |
| P10 | frontend `scripts/e2e/same-origin-session.mjs` (Chromium 158, local backend, production build) | **14/14**; 28 report-only CSP violations on /login (static pages carry no nonce) |
| P11 | frontend typecheck, lint, `security:auth-usage`, `test:auth-mode`, `next build` (same-origin mode) | pass |
| P12 | CI Node 22.23.5: Aegis suites + `npm test` | all pass, **138/138** files |
| P13 | CI Node 24.22.3: Aegis suites + `npm test` | first run 137/138 (`decisions.timezone` reporter assumption); after pinning `--test-reporter=tap`: **138/138** |
| P14 | CI `tls-hybrid-wire-check.js` on 22 and 24 | defaults select X25519MLKEM768; classical server → x25519; required hybrid vs classical → handshake failure; P-256/P-384 hybrids selected when configured |
| P15 | CI `runtime-report.js --server` | 22: ready 447 ms, RSS 119 MB, ML-KEM API no; 24: ready 449–454 ms, RSS 125 MB, ML-KEM/ML-DSA API yes |
| P16 | CI `pq-readiness-probe.js` on 22 and 24 | identical: 10 hybrid, 6 classical (`PQ_READINESS_MATRIX.md`) |

Not done: Firefox/WebKit/real devices; staging; any production command. Artifact downloads from Actions are blocked by this container's egress policy, so results were read from job logs.

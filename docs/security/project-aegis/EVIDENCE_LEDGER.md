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

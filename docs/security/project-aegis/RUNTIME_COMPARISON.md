# Node.js 22 vs 24 (Phase III)

Measured in GitHub Actions (`.github/workflows/aegis-runtime.yml`, ubuntu-latest, 4 Dec 2026), same commit, same Postgres 16 service. **Production runtime was not changed.**

| | Node 22 | Node 24 |
|---|---|---|
| Exact version | v22.23.5 | v24.22.3 |
| OpenSSL | 3.5.9, bundled with Node | 3.5.9, bundled with Node |
| TLS defaults | TLS 1.2–1.3, `ecdhCurve: auto` | same |
| Default key agreement on the wire (loopback relay) | **X25519MLKEM768** selected | **X25519MLKEM768** selected (re-run on the fix commit) |
| SecP256r1MLKEM768 / SecP384r1MLKEM1024 when configured | selected | selected |
| Client requiring hybrid vs classical-only server | handshake failure (alert 40), no silent downgrade | same |
| ML-KEM-768 / ML-DSA-65 in `crypto` API | **no** | **yes** |
| Native modules (`ssh2` sshcrypto, `cpu-features`) | build and load | build and load |
| `npm ci` | 385 packages, OK | 385 packages, OK |
| Server ready (`/api/live`) | 447 ms | 449 ms |
| RSS after warm-up | 119 MB | 125 MB |
| `/api/live` p50 / p95 (200 sequential) | 0.63 / 1.10 ms | 0.46 / 0.82 ms |
| Aegis suites (sealed 44, SSRF 64, providerSecrets 88, rollback 13, inventory 37, BFF 40, sign-out 13, seal migration 10, readers 5, env 16) | all pass | all pass |
| Full suite (`npm test`, 138 files) | 138/138 | 137/138 on first run: `decisions.timezone` assumed the TAP reporter, which Node 23+ no longer uses by default. Test pinned to `--test-reporter=tap` (assertion unchanged); re-run result in `EVIDENCE_LEDGER.md` |

Not covered by this comparison: the Rust sidecar (separate service, rustls without PQ groups), Supabase client behaviour under load, worker processes on Railway, memory under real traffic, Railway's build image.

## Recommendation

Prefer **Node 24 LTS** for the backend: same OpenSSL and hybrid TLS as 22, adds ML-KEM/ML-DSA in the crypto API (needed for any future hybrid encryption or signatures without a third-party library), and Node 22 leaves maintenance earlier. The only incompatibility found was test tooling.

## Unknown today: what production actually runs

`nixpacks.toml` pins no Node version and `package.json` says `"node": ">=18.0.0"`, so Railway's Nixpacks picks the version. Nixpacks builds Node from nixpkgs, which links a **system OpenSSL** instead of the one bundled in official Node builds; the hybrid group depends on that OpenSSL being 3.5+. This cannot be checked from here (no Railway access).

## Pin plan (each step needs approval; nothing applied)

1. Read the real runtime: `railway run --environment production node scripts/aegis/runtime-report.js` (prints versions only, no secrets).
2. Staging: set `NIXPACKS_NODE_VERSION=24` (or `engines.node: "24.x"`), deploy, run the runtime report and the Aegis suites against staging.
3. Production: same variable, deployed in a quiet window; rollback = previous deployment in Railway (one click) or unset the variable.
4. Patch process: Dependabot/Renovate for `actions/setup-node` and engines; monthly check of Node security releases (nodejs.org/en/blog/vulnerability); the runtime report runs in CI on every push.

Frontend: CI still builds on Node 20 (end of life April 2026); the new `same-origin` job builds on 22 and 24. Vercel's project Node setting should move to 22 or 24 after a preview build passes.

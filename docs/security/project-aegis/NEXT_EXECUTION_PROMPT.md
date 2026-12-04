# Next execution prompt (Project Aegis, after Phase III)

Inherits every limit of the Phase III directive and grants nothing: no merges, production deploys, production roles/functions, production sign-out, runtime change, re-encryption of live data, key destruction, DNS/domain changes, paid infrastructure, third-party testing beyond ordinary handshakes.

## Resume
Backend `claude/project-thread-hi9fww` (draft #103), frontend `claude/project-thread-hi9fww` (draft #108, stacked on #106). Read `FINAL_REPORT.md`, `EVIDENCE_LEDGER.md` (Phase III), `SESSION_ARCHITECTURE.md`, `MIGRATION_PLAN.md`.

## Next work, in order
1. When the founder confirms a staging environment meeting section 10: deploy both branches there with `BFF_*`, `NEXT_PUBLIC_SAME_ORIGIN_API=1`, `CSP_REPORT_ONLY=1`; run `scripts/e2e/same-origin-session.mjs` in Chromium, Firefox and WebKit; run the runtime report and Aegis suites against staging; Node 22 then Node 24, sequentially.
2. Make the strict CSP enforceable: nonces need dynamic rendering (or move to hashes / `experimental.sri`); burn down report-only violations.
3. Large uploads under the proxy: implement the founder's choice (signed direct uploads or 4 MB cap).
4. v1 connector credentials → `sl2` with the A–E pattern.
5. KMS envelope keys (if approved).
6. Rust sidecar: rustls with aws-lc-rs and `prefer-post-quantum`.

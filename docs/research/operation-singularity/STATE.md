# STATE — Operation Singularity checkpoint

Updated: 3 Dec 2026 ~04:30 UTC (Singularity II + commercial directive).

## Where the work is
- Backend: branch `claude/project-thread-y6uern`, draft PR #99 (do not merge as-is). Local worktree
  was `rc-integration`. Latest commits this phase: 43c680c, 3f98160, 6e96c4c, 9895e65, 80d8179,
  80b2a78 (legacy-key upgrade), 2e58a28 (customer journey) and the docs commit after it.
- Frontend: branch `claude/project-thread-y6uern`, draft PR #104 (b693d3e), Knowledge page combines
  FE #91 collections and FE #101 record search.
- Pinned CyberForward demo: untouched.
- Files: this folder, copied to `/mnt/project-files/operation-singularity/`.

## Done (Singularity II)
- P1 unified financial truth: F7 (read model, analytics facts) and F8 (Missions, Bridge) fixed;
  11 surfaces = ground truth (102/102) on six currencies; the matrix runs in CI.
- Reviewed localized statuses at import; credits never allocated; Unicode identity everywhere it
  matters; upgrade-safe decision keys (F15).
- P2 knowledge: team/personal/org scope enforced in the retrieval query; agents only narrow (12/12).
  No new vector or graph store.
- P3 frontend RC: tsc, lint, build, browser journeys 72/72 (4 roles + new org, existing org).
- P4 F12 mitigated (XLSX gated off by default), `qs` fixed; Dependabot #79 reviewed (green).
- P5 blocked: no `GEMINI_API_KEY`.
- P6/commercial: CUSTOMER_PACKAGES.md (stages, minimum paid capability, acceptance criteria,
  measured journey 21/21, costs, pricing hypotheses). Nothing sent.
- P7: RELEASE_PLAN.md (order, migrations 072–098, reversibility, backups, staging checklist,
  approval request). Fresh-DB rehearsal done.

## Remaining
NEXT_ACTIONS.md. Top: staging approval; model key; F13 collected-cash currencies; F14 decision.

## Failed / blocked
- Real-model evaluation (no key). Production health (proxy refuses Railway/Vercel hosts).
- SheetJS CDN refused by the proxy (403); the supported XLSX fix must be fetched in CI.

## Exact next action
Founder answers NEXT_ACTIONS decisions 1 and 3. Then, in a new session with the key present:
`node eval/ai-agents/run.mjs && node eval/ai-agents/mission-intl.mjs --runs=3` on a local DB, and the
staging checklist S1–S12 once staging is approved.

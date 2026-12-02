# Evidence ledger

| # | Claim | Evidence |
|---|---|---|
| 1 | All 13 backend PRs #86–#98 are open and unmerged; main = 8186eb7 | `gh api repos/ishantswami13-crypto/vantro-flow-backend/pulls?state=all` at 17:57 UTC |
| 2 | The 13 PRs integrate with only additive conflicts | DEPENDENCY_MAP.md table; branch `claude/project-thread-y6uern` |
| 3 | 73 migrations apply to an empty Postgres 16 | `npm run db:migrate` exit 0 on `starlane_rc` and `starlane_rc2` |
| 4 | Backend suite 121/121 files, seeded 10/10 | `evidence/rc-npm-test.log`, `evidence/rc-test-seeded.log` |
| 5 | Agent Studio receivables tool was wrong on 19/19 mission facts before; 19/19 right after | `evidence/mission-intl-probe-baseline.json`, `evidence/mission-intl-probe-after-fix.json` |
| 6 | Shared contract failed 7/8 unseen-business edge cases before, 8/8 after | EXPERIMENTS E2; `lib/finance/receivables.intl.test.mjs` (fails 4/4 on pre-fix file) |
| 7 | New tool test fails on pre-fix code, passes 11/11 after | `tests/platform.receivablesTool.test.mjs`, run both ways in this session |
| 8 | #93 read model disagrees with the contract | `evidence/receivables-surfaces.json` |
| 9 | Missions picked every CJK customer for one CJK name | `lib/features/features.test.mjs` new checks; `customerKey('上海精密机械') === ''` before |
| 10 | Real-model evaluation not run | runner output "GEMINI_API_KEY is not set"; mission "BLOCKED" |
| 11 | Eval harness executes all 29 cases | `evidence/eval-harness-mock-selftest.log` |
| 12 | Production not inspected | curl to Railway/Vercel hosts returned HTTP 000 (proxy refusal) |
| 13 | `xlsx` high and `qs` moderate advisories | `npm audit --omit=dev --json` |
| 14 | Pinned CyberForward demo untouched | its SHAs (#94 696587c, #95 995682e) unchanged on origin; no push to those branches |
| 15 | Prior demo proof 52/52 journey, 58/58 missions | `/mnt/project-files/cyberforward-demo/README.md` (prior run, not re-run here) |
| 16 | Frontend Knowledge page is implemented twice | merge conflict `app/knowledge/page.tsx` between FE #97 stack and #101 |

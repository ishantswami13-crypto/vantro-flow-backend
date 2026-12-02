# Integrated backend release candidate

Branch: `claude/project-thread-y6uern` (vantro-flow-backend). Draft PR, **not for merge**: it exists so
the integrated build is reproducible and reviewable. Merge the underlying PRs individually.

## Contents
Base `claude/project-thread-5pa8vf` (#88 incl. #86) + #94 + #97 (incl. #87, #89–#92, #95) + #93 + #96
+ #98 + `pr86-agent-studio-token-cost.patch` + mission commits (see FINAL_REPORT §6).
Conflict resolutions: DEPENDENCY_MAP.md.

## Verification (2 Dec 2026, Node 22.23.5, Postgres 16, fresh database `starlane_rc2`)
| Check | Command | Result |
|---|---|---|
| Migrations | `npm run db:migrate` | 73 files applied, exit 0 |
| Full suite | `npm test` | **121 passed, 0 failed, 0 skipped** files; 10 of them each skipped 1 check on an empty DB |
| The 10 skipping suites, seeded | `npm run test:seeded` | **10 passed, 0 failed, 0 skipped** |
| Secret scan | `npm run security:secrets` | passed |
| Dependency audit | `npm audit --omit=dev` | 1 high (`xlsx`), 1 moderate (`qs`) — open, SECURITY_FINDINGS F12 |
| Mission probe | `node eval/ai-agents/mission-intl.mjs --probe` | 19/19 (was 0/19) |
| Surface consistency | `node eval/consistency/receivables-surfaces.mjs` | contract = truth; #93 read model ≠ truth (F7) |
| Eval harness self-test | `node eval/ai-agents/run.mjs --mock` | 29/29 cases executed; 7/29 graded pass with a canned model (expected) |
| Real-model eval | `node eval/ai-agents/run.mjs` | **BLOCKED** (no `GEMINI_API_KEY`) |
| Rust workspace | `cargo test` | NOT RUN (no Rust changes in the stack under review) |
| Browser journey on RC | `npm run demo:real-pilot:journey` | NOT RUN on RC (frontend RC not assembled); prior 52/52 on pinned demo build |
| Frontend build/typecheck/lint | — | NOT RUN (Knowledge page conflict) |

Logs: `evidence/rc-npm-test.log`, `evidence/rc-test-seeded.log`.

## Reproduce
```
git fetch origin claude/project-thread-y6uern && git worktree add ../rc origin/claude/project-thread-y6uern
cd ../rc && npm ci && service postgresql start
su postgres -c "psql -c \"ALTER USER postgres PASSWORD 'postgres'\" -c 'CREATE DATABASE starlane_rc'"
export PGSSLMODE=disable DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/starlane_rc JWT_SECRET=<any 32+ char local value>
npm run db:migrate && npm test && npm run test:seeded
```
Never point DATABASE_URL at production; the eval scripts refuse non-local hosts.

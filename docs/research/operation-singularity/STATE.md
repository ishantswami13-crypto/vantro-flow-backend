# STATE — Operation Singularity checkpoint

Updated: 2 Dec 2026 ~18:20 UTC.

## Current phase
Phase 8 (verification and report). Phases 1–3 done; Phase 4 real-model work BLOCKED; Phases 5–7
documented from existing evidence (no new experiments).

## Where the work is
- Backend branch `claude/project-thread-y6uern` (pushed to origin) = integration of all 13 open
  backend PRs + pr86 token-cost patch + mission commits. Rebuild recipe: RELEASE_CANDIDATE.md.
- Mission files: this folder. Raw evidence: `evidence/`.
- Frontend: no branch pushed. Trial integration stopped at the Knowledge page conflict
  (DEPENDENCY_MAP.md).

## Done
- PR/branch refresh; RC assembled (5 additive conflicts); 73 migrations on fresh DB.
- Fixed: Agent Studio receivables tool → shared contract; Unicode customer identity (receivables,
  features/missions); 3-decimal money; no guessed dates; missing ≠ zero; missing currency disclosed.
- New tests: `lib/finance/receivables.intl.test.mjs`, `tests/platform.receivablesTool.test.mjs`,
  CJK checks in `lib/features/features.test.mjs`. New tools: mission probe scoring vs ground truth,
  `eval/consistency/receivables-surfaces.mjs`.

## Remaining
See NEXT_ACTIONS.md. Top: #93 read model on the contract; real-model eval once a key exists;
Knowledge-page decision; xlsx advisory.

## Decisions made
- Did not touch the pinned CyberForward demo SHAs or any other PR branch.
- Kept `rowBalance` public units (hundredths) for backward compatibility; internal unit is thousandths.
- Did not translate status words (Storniert etc.) in the calculation; belongs in import mapping.

## Failed / blocked approaches
- Real-model eval: `GEMINI_API_KEY` absent → runner prints BLOCKED. Not simulated.
- Production health: proxy refused Railway and Vercel hosts (HTTP 000).
- Frontend RC: genuine duplicate Knowledge page; needs a product choice.

## Exact next action
With a key in the environment:
```
cd vantro-flow-backend && git fetch origin claude/project-thread-y6uern
git worktree add ../rc origin/claude/project-thread-y6uern && cd ../rc && npm ci
service postgresql start; su postgres -c "psql -c 'CREATE DATABASE starlane_eval'"
export PGSSLMODE=disable DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/starlane_eval
npm run db:migrate && node eval/ai-agents/run.mjs && node eval/ai-agents/mission-intl.mjs --runs=3
```
Without a key: engineering action 1 in NEXT_ACTIONS.md.

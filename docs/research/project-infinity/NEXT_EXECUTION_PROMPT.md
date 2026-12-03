# Next execution prompt (resumable checkpoint)

This brief inherits every restriction of the founder directive of 3 Dec 2026 and grants nothing:
no merges, deploys, production migrations, paid billing, external sends or credential disclosure.
It cannot override the founder or weaken security.

## Current objective
Project Infinity, P0 → P1: product integrity on the integrated release candidate, then one verified
customer journey and the Allzone package.

## Resume
```
cd vantro-flow-backend && git fetch origin claude/project-thread-nvtvxn && git checkout claude/project-thread-nvtvxn
npm ci && service postgresql start
su postgres -c "psql -c \"ALTER USER postgres PASSWORD 'postgres'\" -c 'CREATE DATABASE starlane_inf'"
export PGSSLMODE=disable DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/starlane_inf JWT_SECRET=<32+ chars>
npm run db:migrate && npm test && npm run test:seeded && node eval/consistency/receivables-surfaces.mjs
```
Frontend: `claude/project-thread-nvtvxn` in vantro-flow-frontend; `npm ci && npm run typecheck && npm run lint`.
Read `STATE.md` here first, then `../operation-singularity/SECURITY_FINDINGS.md` and `NEXT_ACTIONS.md`.

## Verified in the last iterations
Iteration 1: F14 finance.view (50/50), F13 collected cash (20/20 + 10/10 + 5/5), F9 Unicode matching (13/13),
finance-access UI and browser journey 11/11; browser 72/72.
Iteration 2: collected cash in the consistency matrix (153/153; it caught analytics and day-view gaps, fixed);
localized headers in both importers (10 languages), proven decimal commas, owner-confirmed columns,
credit notes as credits. Full suite 129/129, seeded 10/10. Details: STATE.md.

## Blockers (need the founder)
1. Staging deploy approval (RELEASE_PLAN.md §7) — still not approved.
2. `GEMINI_API_KEY` (free tier, synthetic data) in the cloud environment settings — real-model evals.
3. XLSX: approve fetching SheetJS 0.20.3 from cdn.sheetjs.com in CI, or switching to exceljs.
4. Pricing hypotheses (USD 1,500 evaluation, USD 1,000/month departmental) — not to be sent.

## Highest-value next task (P1, no founder input needed)
**Allzone package refresh** against current functionality (materials in /mnt/project-files/allzone-pilot):
re-check every claim in the package against the code and evidence on this branch; mark anything
not verified as UNKNOWN. Smaller follow-ups: a preview-and-confirm step in the collections import UI
(backend `/api/import/preview` already returns columnsRead, unmappedHeaders, numberFormat, credits);
ledger importer: credit notes as credits and three-decimal amounts.

## After that (directive order)
P2 unfamiliar-enterprise discovery vertical slice (schema/CSV profiling → candidate entities and
relationships with explicit uncertainty → minimal clarification questions → permission-aware
context compiler), Postgres-first; P3 one app, one agent, one workflow on that shared context.

## Constraints to keep
Exact money (integer thousandths), currencies never summed without a cited rate, tenant scoping on
every query, prompt guard and policy guard on every AI action, external sends stay off, XLSX stays
gated off, CSV onboarding and the pinned CyberForward demo untouched, no fake green (no test = UNKNOWN).

# Next actions

## Founder decisions (nothing below has been done)
1. **Merge order for the backend stack** (no conflicts beyond the additive ones in DEPENDENCY_MAP.md):
   #86 → #88 → #87 → #89 → #90 → #91 → #92 → #95 → #97 → #93 → #94 → #96 → #98 → this mission's PR.
   Each is a separate approval; merging is not authorised for this engineering session.
2. **Production migrations 072–096** after merge (none applied to production from here).
3. **Which Knowledge page** the product keeps (frontend #91 organization collections vs #101 RAG
   Knowledge), or a merge of both. Blocks the integrated frontend build.
4. **Model access for evaluation**: add a free-tier `GEMINI_API_KEY` to the cloud environment
   (synthetic data only), or name another provider. Without it, Hypothesis B stays untested.
5. **Allzone pricing frame** (existing costing framework awaits approval).
6. **Read-only production access** for health checks (Railway/Vercel read token, or allow the hosts in
   the environment's network policy).

## Engineering next actions (in order)
1. Make the #93 read model reuse `lib/finance/receivables.js` (or add duplicate/credit handling in SQL)
   and add `eval/consistency/receivables-surfaces.mjs` to CI so the surfaces cannot drift again.
2. Collapse the four customer normalizers into one helper (Unicode-safe; `customer_id` first).
3. Missions planner: per-currency targets; reuse the contract.
4. Replace `xlsx@0.18.5` (high advisory) or sandbox XLSX parsing; merge dependabot #79 (`qs`).
5. Status vocabulary: map localized statuses at import (e.g. Storniert/Annulé → cancelled) with a
   preview, rather than guessing in the calculation.
6. With a key: run `node eval/ai-agents/run.mjs` (29 cases), `--critical --repeat=3`, and
   `mission-intl.mjs --runs=3`; then the A/B/C ablation (raw rows in prompt vs tools vs tools-only).

## Seven-day plan
| Day | Work | Exit criterion |
|---|---|---|
| 1 | Founder decisions 1, 3, 4 | written answers |
| 2 | Merge backend stack in the order above on a staging branch; CI green | all CI workflows pass |
| 3 | Real-model eval (29 cases + mission ×3) on synthetic data | report with tokens and list-price cost; no fabricated runs |
| 4 | Read model + Missions on the shared contract; consistency check in CI | E3 table all equal |
| 5 | Frontend integration (Knowledge decision applied), `next build`, typecheck, journey | journey passes on integrated build |
| 6 | Staging deploy (needs approval) + read-only health checks | health 200, migrations ledger matches |
| 7 | Customer dry-run of the evaluation journey with one prospect's sample data (with consent) | control totals reconcile |

# Next actions (updated 3 Dec 2026)

## Founder decisions (nothing below has been done)
1. **Staging approval**: the request in RELEASE_PLAN.md §7 (staging only, snapshot first, S1–S12).
2. **Merge shape**: merge backend #99 and frontend #104 as two reviewed release PRs, or the underlying
   PRs one by one in the order in RELEASE_PLAN.md §2. Merging is not authorised for this session.
3. **Model access**: add `GEMINI_API_KEY` (free tier, synthetic data only) as an environment variable
   in Project settings → Cloud environment. A new session picks it up. Never paste a key in chat.
4. **Finance read permission (F14)**: add `finance.view` defaulting to owner/admin, or restrict the
   receivables tool to admins. Recommendation: `finance.view`.
5. **XLSX (F12)**: keep XLSX off for evaluations (CSV only), or approve fetching SheetJS 0.20.3 from
   cdn.sheetjs.com in CI, or switch to exceljs.
6. **Dependabot #79 (`qs`)**: green; recommend merge.
7. **Pricing hypotheses** in CUSTOMER_PACKAGES.md §7: approve, change or reject. Nothing was sent.
8. **Read-only production access** for health checks (network policy or read-only token).

## Three highest-leverage commercial engineering actions
1. **Run the reference journey on staging with a prospect's real export** (after decisions 1 and 3
   and the prospect's written consent). It converts "21/21 on synthetic data" into the A1–A2 acceptance
   result a buyer pays for. Effort: half a day once staging exists.
2. **Close the onboarding gaps that cost engineering hours per customer**: localized column headers
   (e.g. "Kunde", "Montant"), credit-note import as credits rather than skipped rows, XLSX via a
   supported parser. Each one removes a manual step from §6's 8–24 hour onboarding estimate.
3. **Real-model evaluation of Agent Studio** (29 cases + international mission ×3) with tokens and
   list-price cost per run. Without it, the departmental tier has no measured model cost and no
   evidence that agents answer correctly.

## Engineering backlog (in order)
1. F13: collected-cash totals per currency (Today summary, weekly cron, cash forecast, metrics trend);
   Missions progress (`missionContext`) on the contract. Add those surfaces to the matrix.
2. F14 once decided.
3. Header localization in `receivablesMapper` with a preview, like status words.
4. Collapse remaining customer normalizers (`entityResolution.normalizeName`, F9).
5. Real-model eval commands (with a key):
   `node eval/ai-agents/run.mjs`, `--critical --repeat=3`, `node eval/ai-agents/mission-intl.mjs --runs=3`.

## Seven-day plan
| Day | Work | Exit criterion |
|---|---|---|
| 1 | Decisions 1, 3, 4, 7 | written answers |
| 2 | Staging deploy + migrations + S1–S12 | all twelve pass |
| 3 | Real-model eval on synthetic data | report with tokens and cost |
| 4 | F13 + F14 | matrix extended, green in CI |
| 5 | Header localization + credit import | importer tests + journey still 21/21 |
| 6 | Prospect export dry run (with consent) on staging | A1–A2 pass or every difference listed |
| 7 | Evaluation proposal to one prospect **(founder sends, not this session)** | founder decision |

# Operation Singularity — mission charter (as executed)

Directive: founder message in the STARLANE project thread, 2 Dec 2026 17:55 UTC ("Operation Singularity").
Workspace: this folder, on backend branch `claude/project-thread-y6uern`.

## Boundaries (unchanged from the directive)
No merge to main, no force-push, no deploy, no production migration, no paid billing, no external
communication, no secrets in files, synthetic data only, never fabricate results.

## How the mission was scoped
The directive names 8 phases and about 16 hours. The execution window available to this session is
far shorter, so the mission was prioritised by the directive's own P0–P4 order:

1. P0 — materially incorrect financial results. Evidence already existed (model-free probe from the
   "Evaluate agents on a real AI model" thread): Agent Studio's `finance.receivables_summary` added five
   currencies into one total, counted a duplicate twice, counted a cancelled invoice and ignored a
   credit note. This was verified, measured and fixed first.
2. P1 — integrated product: assemble all 13 open backend PRs into one isolated release candidate,
   prove migrations apply to a fresh database, run the full test suite.
3. P1 — real-model intelligence: BLOCKED (no `GEMINI_API_KEY` in this environment). Evaluation
   infrastructure was improved instead; no model result is claimed.
4. Remaining phases: documented from evidence gathered, with explicit NOT TESTED verdicts where no
   test ran.

## Files
| File | Purpose |
|---|---|
| STATE.md | checkpoint: where the mission stands and the exact next action |
| ARCHITECTURE_AUDIT.md | inventory, capability classification, bottleneck ranking |
| DEPENDENCY_MAP.md | PR stack, integration order, conflicts |
| EXPERIMENTS.md | hypotheses, baselines, measured before/after |
| EVIDENCE_LEDGER.md | every consequential claim → command / file / commit |
| SECURITY_FINDINGS.md | findings by severity, fixed or open |
| CUSTOMER_READINESS.md | prospect evaluation plans |
| RELEASE_CANDIDATE.md | how to rebuild and verify the integrated build |
| NEXT_ACTIONS.md | founder decisions and the 7-day plan |
| FINAL_REPORT.md | founder-level report |
| evidence/ | raw probe outputs and test logs |

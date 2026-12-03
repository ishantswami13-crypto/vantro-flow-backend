# Operation Singularity II + commercial directive — final report

3 Dec 2026. Synthetic data only. Nothing merged, deployed, migrated in production, billed or sent.
The pinned CyberForward demo was not touched. Singularity I's report: FINAL_REPORT_SINGULARITY_I.md.

## Outcome in one paragraph
Every receivables surface now gives the same answer as independent ground truth on a six-currency
ledger (102/102, enforced in CI). One complete customer journey (CSV export → reviewed import →
Today → customer view → decision → shadow approval → outcome verified from later receipts) runs end to
end in 10 owner actions with every figure correct (21/21). The integrated backend and frontend release
candidates are green in CI and in browser journeys for four roles plus a new organization (72/72).
Real-model evaluation is still blocked by a missing `GEMINI_API_KEY`.

## 1. Consistency matrix
Ground truth: INR 2,40,000 open / 1,90,000 overdue / 15,000 unallocated credit / 2,25,000 net;
JPY 5,000,000 / 4,000,000; CNY 10,000 / 10,000; KWD 1,500.125 / 1,000; EUR 27,650.50 / 18,450.50 /
credit 1,450.50 / net 26,200; USD 600 / 600. Includes a duplicate import, a void row, a German
status word, a credit note under a name variant, and CJK customer names.

| Surface | Measures | Agrees |
|---|---|---|
| Receivables contract | gross open, overdue, net | 18/18 |
| Agent Studio tool | overdue, net | 12/12 |
| Read model (F7) | gross open, overdue, net | 18/18 |
| Analytics facts, invoice grain (F7) | gross open | 6/6 |
| Analytics facts, daily grain | gross open, overdue | 12/12 |
| Decision engine | gross open, overdue, net | 18/18 |
| Retrieval customer card | net per customer | 3/3 |
| Today | gross open, overdue | 5/5 |
| Missions preview (F8) | overdue target | 6/6 |
| Customer intelligence | net per customer | 3/3 |
| ML briefing | open INR bills | 1/1 |
| **Total** | | **102/102** |

Evidence: `evidence/consistency-matrix.json`; CI step "Receivables consistency matrix".
Not yet on the contract: collected-cash totals (F13).

## 2. F7, F8, F12
- **F7 fixed**: read model and analytics facts follow the contract (migrations 097, 098).
- **F8 fixed**: Missions and Bridge use the contract per currency; Missions progress SQL remains (F13).
- **F12 mitigated**: XLSX parsing off by default, capped and formula-free when on; CSV is the
  supported path. The installed package still carries the advisory; the clean fix is SheetJS 0.20.3
  from its CDN (refused by this container's proxy) or exceljs. `qs` fixed (same as Dependabot #79).

## 3. Branches
| Repo | Branch | PR | Head |
|---|---|---|---|
| backend | `claude/project-thread-y6uern` | #99 draft | 6c7bbf2 + docs commit |
| frontend | `claude/project-thread-y6uern` | #104 draft | b693d3e |
| pinned demo | fixed SHAs | — | unchanged |

## 4. Exact test results
| Check | Result |
|---|---|
| `npm test`, fresh DB | 123/124 files; the failure was a random-port `EADDRINUSE`, re-run alone 25/25 |
| `npm run test:seeded` | 10/10 |
| CI on #99 head 6c7bbf2 | 12/12 check runs green |
| CI on #104 | build-and-test + Vercel previews green |
| Consistency matrix | 102/102 |
| Customer journey | 21/21 |
| Browser journeys (roles, orgs) | 72/72 |
| New suites | receivablesMapper 32/32, fileImport 19/19, xlsxGate 10/10, knowledgeTeams 12/12, keyUpgrade 1/1 |

## 5. Real-model evaluation
**Blocked.** `GEMINI_API_KEY` is not set in this environment; the Google endpoint is reachable (403
without a key). Fix: add the key as an environment variable in Project settings → Cloud environment;
a new session picks it up. Commands in STATE.md. No model result is claimed.

## 6. Security readiness
Fixed: F7, F8, F10, F15 (upgrade would have duplicated open decisions), knowledge authorization at
the retrieval query (12/12, including agents of another team). Open: **F14** (any member with
`agents.run` can read the organization ledger through the finance tool: founder decision), F13,
F12 residual, F9. Secret scan passes. Not done: penetration test, SSRF/rate-limit negative tests on
the integrated build. No certification is claimed. Details: SECURITY_FINDINGS.md.

## 7. Customer packages
CUSTOMER_PACKAGES.md: capability by stage (implemented / tested / staged / deployed / proposed), the
minimum paid-evaluation capability, acceptance criteria A1–A8, measured journey, packages for HHO
Automation, Pneumatics India, CyberForward and Allzone, cost per evaluation, and the founder's
pricing hypotheses marked unapproved. Nothing sent.

## 8. Staging prerequisites
RELEASE_PLAN.md: backend before frontend; migrations 072–098 (additive except four forward-only
constraint relaxations); snapshot + `pg_dump` first; checklist S1–S12; approval request in §7.
Production health not checked (hosts refused by the proxy).

## 9. Founder decisions
Staging approval; merge shape (#99/#104 as release PRs or the underlying PRs); model key; F14
permission; XLSX route; Dependabot #79; pricing hypotheses; read-only production access.
NEXT_ACTIONS.md lists them with recommendations.

## 10. Differentiation hypothesis
Owners will pay for **numbers they can reconcile to their own books on the first day**, not for an
agent: Starlane accounts for every row (imported, held for review, or excluded with a reason), keeps
currencies apart, and measures outcomes without crediting itself for cash that would have arrived
anyway. Test: in each evaluation, criterion A2 (control totals equal the customer's own report) and
A8 (one decision they would have acted on differently). Unproven until a real export is run.

## 11. Exact next action
Founder approves staging (RELEASE_PLAN §7) and adds `GEMINI_API_KEY`; then run checklist S1–S12 and
`node eval/ai-agents/run.mjs` in a new session.

## Commercial directive
- **Demonstrated enterprise objective**: "Show me which customer exposure to act on today, and prove
  afterwards what it was worth": `eval/journeys/customer-journey.mjs`, 21/21.
- **Three highest-leverage commercial engineering actions** (NEXT_ACTIONS.md): (1) run the reference
  journey on staging with one prospect's consented export; (2) remove onboarding hours (localized
  headers, credit import, supported XLSX); (3) real-model evaluation with measured cost.
- **Costs**: about USD 25–75/month for a shared non-production instance (list prices to verify),
  USD 0 model cost for the minimum package, 8–24 engineering hours onboarding and 3–5 support
  hours/month per evaluation.
- Left to the other thread: IT services use case and partner distribution.

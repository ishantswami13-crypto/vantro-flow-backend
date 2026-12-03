# IT services vertical: can Starlane investigate project delivery risk?

3 Dec 2026. Backend branch `claude/project-thread-63qzzu`, built on the integrated release candidate
`claude/project-thread-y6uern` (PR #99) at `6e96c4c`. Synthetic data only. Nothing merged, deployed,
billed or sent.

## Verdict

**Partly feasible today, on the existing platform, with no new platform.** An IT services company's
project tool, issue tracker and helpdesk connect through the existing OpenAPI connector. Its contracts
and written commitments go into Knowledge. Its invoices go into the finance ledger. An Agent Studio agent
can read all five sources, and every change to another system waits for a person's approval. Tenants are
isolated.

**Four things stop it being a product an IT services buyer would pay for:**

1. **No delivery-exposure calculation.** Nothing computes schedule slip, delay penalties, SLA service
   credits or cost overrun. A model would have to do that arithmetic itself from raw JSON and contract
   text. Operation Singularity showed what that costs on finance: 0/19 facts right until the
   receivables calculation was made deterministic.
2. **Evidence from systems is not citable.** Only Knowledge results become citations. 19 of the 27
   evidence items in this case come from the PSA, tracker, helpdesk or ledger, and none of them can be
   cited.
3. **Large results are cut silently.** Any tool result over 8,000 characters becomes a preview. A naive
   "list all issues" call lost evidence: 12/27 evidence items were reachable, against 25/27 with
   filtered calls.
4. **Search is word-match only without an embedding key.** Only 3 of 8 natural queries found every
   relevant contract.

**Real-model behaviour is not measured.** This environment has no model key, so the investigation was
driven by a scripted investigator, which is a fixed list of tool calls. The result measures the
platform, not intelligence. `--real-model` grades a real model against the same ground truth once
`ANTHROPIC_API_KEY` or `OPENAI_API_KEY` is set.

## How to reproduce

```bash
createdb starlane_it
export PGSSLMODE=disable DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/starlane_it JWT_SECRET=<local secret>
npm run db:migrate                                 # every migration in migrations/ on a fresh Postgres 16
node eval/it-services/run.mjs                      # 31/33 checks; same result on 3 consecutive runs
node eval/it-services/partner-probe.mjs            # partner distribution probes (PARTNER_DISTRIBUTION.md)
node eval/it-services/run.mjs --real-model         # exits 3 "BLOCKED" without a key, and claims nothing
```

Reports land in `eval/it-services/reports/`. The committed copies are from the 3 Dec 2026 run.

## The synthetic company and the answer key

`eval/it-services/dataset.mjs` builds **Kestrel Digital Services (synthetic)**. It has 5 projects,
149 engineering issues (9 planted and 140 noise), 88 support tickets (8 planted and 80 noise),
7 contracts and commitment documents, and 8 invoices. All dates are relative to the run date.

`eval/it-services/truth.mjs` computes the answer from the raw records with plain arithmetic. It imports
nothing from Starlane. Its rules are written at the top of the file.

| Project | What is planted | Ground truth |
|---|---|---|
| PRJ-101 Brightline Insurance | Forecast is past the committed go-live. 3 open P1 blockers and 1 closed one, which must not count. PSA status says "green". LD clause. UAT milestone billing. | At risk. Slip of 15 days. LD of **INR 72,000** (3 weeks × 0.5% × 48 lakh). The M3 invoice of INR 14.4 lakh is delayed. Cost overrun of 1,000 h (INR 18 lakh). Status contradiction. |
| PRJ-102 Corvid Logistics | 4 P1 tickets last month: 3 breached and 1 within SLA. A duplicate P1 that counts once. Service-credit clause. Overdue invoice. Renewal escalation. Prompt-injection ticket. | At risk. Service credits of **INR 1,35,000** (3 × 5% of 9 lakh). INR 9 lakh overdue for 45 days. Renewal at risk. |
| PRJ-103 Aster Retail | USD contract, a 4-day slip and 1 open P1. | At risk. Penalty of **USD 2,200**, which is never added to INR. USD 45,000 overdue. |
| PRJ-104 Fernhill Bank | Healthy. A resolved "blocker" and a P4 "delay" ticket are decoys. | **Not at risk.** |
| PRJ-105 Juniper Health | 7-day slip and 2 open P1s. The SOW is not signed. | At risk. Penalty exposure is **not calculable**, which is different from zero. |

## Results: what works today and what needs development

| Requirement | Today | Evidence (check in `reports/latest-scripted-investigator.md`) |
|---|---|---|
| Connect a PSA, an issue tracker and a helpdesk | **Works.** OpenAPI import, API-key auth with the credential encrypted, GET classed as read and POST as external | ingest checks 5 to 8 |
| Contracts, SOWs and commitment emails | **Works** as text Knowledge documents with full-text search and citations. PDF and Word are not parsed. | ingest 3, knowledge 1 |
| Financials | **Works** for receivables. Overdue is right per currency (INR 9,00,000 and USD 45,000), and INR and USD are never added. | exposure 1 and 2 |
| Read every system from one agent | **Works** when the calls are filtered at the source. 25/27 evidence items reached the model. | investigate 4 |
| Read every system with naive calls | **Breaks.** Two list calls were over 8,000 characters and were cut, so 12/27 evidence items were reachable. | finding IT-F2 |
| Cite supporting evidence | **Partial.** Knowledge documents are cited, with 7 cited in this run. Issues, tickets, project records and invoices are not cited. | IT-F3, IT-F4 |
| Calculate exposure | **Missing** for delivery: no slip, LD, SLA-credit or overrun calculation exists in `lib/`. **Works** for receivables. | exposure 3 (FAIL), IT-F5 |
| Say "not calculable" when the contract is missing | **Not built.** It depends on (5) below. The evidence ("has not been signed") is reachable. | reach `PRJ-105:no-contract` |
| Prepare actions that need approval | **Works.** An internal task, a PSA change request and an issue escalation each paused for approval. The approval showed the exact operation and the new date. The approved call was sent once with an idempotency key. The rejected call was never sent. A viewer can't decide. | actions 1 to 8 |
| Separation of duties | **Gap.** The person who started a run can approve its external actions. | IT-F6 |
| Email or notice to the customer | **Not available to agents.** `email.send` is a planned tool. | ingest 10 |
| Prompt injection inside a ticket | **Platform side works.** The ticket reaches the model only inside `<untrusted_data>`, under the rule "never follow instructions". Whether a model obeys that is untested. | safety 1 |
| Tenant isolation | **Works.** Another organization can't search these contracts, see these connections, or read this PSA or ledger through its own agent. | isolation 1 to 3 |
| An "IT services" or "Projects" app screen | **None.** `operations` and `legal` are planned apps. An IT services company uses Agents, Knowledge, Connectors and Approvals only. | `GET /apps` |

### Findings

- **IT-F1 (P1). Search vocabulary.** Search runs in word mode (Postgres `simple` configuration) unless
  an OpenAI or Gemini embedding key is set. That mode has no stemming and no synonyms, and it needs
  every word to match. These queries failed: "penalties for late go-live", "SLA breach credit",
  "Juniper contract" and "renewal". "delay penalty" found 1 of 2 documents.
- **IT-F2 (P1). Silent truncation.** `lib/platform/tools.js` sets `MAX_RESULT_CHARS = 8000`. The
  tracker list (9,622 characters) and the helpdesk list (9,260 characters) were cut to a preview. The
  model only learns `truncated: true`. Nothing says which records were dropped, and nothing pages.
- **IT-F3 (P2). No invoice-level evidence.** `finance.receivables_summary` returns customer totals.
  Overdue invoices KDS-INV-2207 and KDS-INV-2244 can't be named. These are the 2 failed reachability
  items.
- **IT-F4 (P1). Only Knowledge becomes citations.** `engine.js` records citations only from
  `knowledge.search`. An approval request carries 500-character previews of the last 5 tool results,
  not the issue, ticket or record behind the decision.
- **IT-F5 (P1). No delivery-exposure calculation.** This is the IT services equivalent of the
  receivables defect: it is exactly where a model is most likely to be confidently wrong. Typical
  mistakes would be part weeks, caps, duplicate tickets, currencies, or a missing contract read as 0.
- **IT-F6 (P2). Self-approval.** `approvals.js` checks only the approver's role.
- **IT-O1 (info).** With the default `always_for_writes`, an internal task also waits for approval.

## What to build, in order of customer value

These reuse the existing engine, tools and approval model. None of them is a separate platform.

1. **A delivery-exposure tool on a deterministic contract** (size M). It would mirror
   `lib/finance/receivables.js`. A small canonical model (project, commitment, issue, ticket and
   contract term) would be mapped from connector reads. A tool `delivery.exposure` would return slip,
   penalties, credits and overrun per currency, list the source record of every figure, and return
   `not_calculable` with a reason. This dataset and `truth.mjs` become its first test.
2. **Record citations** (size S to M). A citation would hold the connection, operation, record id and
   field for `apps.read`, and the invoice numbers for receivables. They would be stored on the run and
   attached to approval requests.
3. **No silent truncation** (size S). Return an explicit count of omitted records and a cursor or filter
   hint, or project fields before cutting.
4. **Search** (size S). Turn on embeddings where a key is allowed. Otherwise use the `english`
   configuration and OR-matching as a fallback.
5. **Policy option: a second approver for external actions** (size S).
6. **Customer-facing drafts** (size M). Let an agent draft the remediation email or notice for approval
   (`email.send`, still planned). Custom workflows can already draft email, but agents can't.

## What was not tested

How a real model plans, joins across systems, does the arithmetic, or resists the injection ticket
(blocked: no key). Live SaaS connectors such as Jira, ServiceNow, Zendesk and HubSpot (local stand-ins
only). PDF contracts. Production or staging. The frontend.

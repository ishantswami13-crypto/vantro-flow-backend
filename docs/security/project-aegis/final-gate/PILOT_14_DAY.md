# Starlane 14-day paid pilot (first enterprise evaluation)

## Commercial terms (founder's offer, 4 Dec 2026)
| Term | Offer |
|---|---|
| Fee | **INR 50,000, plus applicable taxes**, fixed |
| Duration | 14 days from the agreed onboarding date |
| Scope | One department and one defined business problem, written into the letter (for example "overdue receivables, finance team" or "supplier delays against open orders, operations") |
| Buyer | CFO, COO or Managing Director |
| Daily users | The finance or operations team (2 to 5 people) |
| Payment | Upfront, subject to the commercial agreement |
| Expansion | Priced separately after a successful evaluation |
| Deliverables | 1. Authorized data onboarding<br>2. Daily enterprise intelligence<br>3. Evidence-backed exception identification<br>4. Recommended actions<br>5. Governed approvals<br>6. Measurable outcome reporting<br>7. Final evaluation and expansion proposal (day 13 to 14) |

**Where the pilot runs (precondition).** Customer data goes only into an
environment that has passed the isolation and backup checks
(STAGING_PLAN.md) and the production steps in FOUNDER_DECISIONS.md.

**Customer data never goes** into a laptop, a development database, an AI
chat or a coding-agent session (DATA_HANDLING.md §3). Until an environment
qualifies, sell and demonstrate with the synthetic demos and schedule
onboarding for after it qualifies.

- External messages stay off.
- Model providers are off (`STARLANE_MODEL_PROVIDERS=off`) unless the
  customer authorises them in writing (AI_PROVIDER_AUDIT.md).

## What the customer gets: the 7-step flow, on their own data

Each step below names the screen where the customer sees it and the evidence
that it worked. Every step was demonstrated end to end on synthetic data on
this release candidate (results are at the end).

| # | Step | Where | Proof the step worked |
|---|---|---|---|
| 1 | **Import authorized records:** receivables, and optionally products, BOM, open POs and open sales orders, as CSV exports | Decisions › Import orders & POs; Data import | Each import shows rows accepted, rows refused with a reason, and assumptions. Nothing is saved before a person confirms the column mapping. |
| 2 | **Identify changes:** a second upload or a feed run is compared with the first | Command Center; Operational intelligence | Changed balances, new overdue items, receipts and supplier date moves appear as events. |
| 3 | **Prioritize exceptions:** who to call first, which orders are at risk, and what cash is exposed | Today; Decisions | A ranked list with the value at risk. Each figure matches the source on every screen (the consistency check covers 153 points across 7 screens). |
| 4 | **Explain the evidence:** each recommendation cites the rows behind it | Decision detail › Evidence | Invoice and PO lines, dates and amounts. Anything assumed is labelled as an assumption. |
| 5 | **Prepare actions:** reminder or customer-update drafts, and internal records | Decision detail › Choose | Choosing and approving writes nothing. Running writes **drafts only**, and nothing is sent. |
| 6 | **Obtain authorization:** a named approver per action. Roles are enforced: members without finance access cannot see figures | Control › Approvals; Organization › Members and roles | Approval history records who approved what and when. |
| 7 | **Track and verify outcomes:** the next upload confirms or refutes each decision | Decisions › Outcome verification; decision History | Outcomes are checked against new data, not marked done by hand. |

## Day by day

| Day | Who | What | Exit check |
|---|---|---|---|
| 0 | Buyer and founder | Sign the pilot letter and data-processing note (below). Agree the 3 success measures. Invoice is issued. | Signed and invoiced |
| 1 | Finance lead | First import of receivables (and supply files if in scope), on a call. We map columns together, and refused rows are explained. | File imported without developer help |
| 2 | Finance and ops | Review the Today list and the top 5 exceptions. Mark each one Useful / Already knew / Wrong. | At least 1 finding they did not already know, and 0 "Wrong" left unexplained |
| 3–4 | Finance | Choose and approve actions in shadow mode. See drafts and evidence. | At least 1 decision approved |
| 5 | Buyer | Mid-point review: 20 minutes, numbers only | Go / adjust |
| 6–9 | Daily users | Daily 10-minute habit: Today, Approvals, exceptions. Second upload, or a scheduled feed. | Second import completed |
| 10 | Finance | Outcome verification on the second upload | At least 1 outcome verified from data |
| 11–12 | Ops (if supply in scope) | Supplier-delay flow: report a delay, see affected orders, prepare updates (drafts only) | Affected orders match their own records |
| 13 | Founder | Written pilot result: the measures below, from the database | Report sent |
| 14 | Buyer | Decision meeting: convert, extend or stop | Signed order, or written reason |

## Success measures (read from the database, not from impressions)

| Measure | Target |
|---|---|
| Files imported without developer help | Day 1 |
| Rows refused | Under 5%, each with a reason the customer accepts |
| Findings they did not already know | At least 3 over the 14 days |
| Figures marked Wrong | 0 still open at day 13 |
| Decisions approved | At least 5 |
| Outcomes verified from a later import | At least 2 |
| Days on which a daily user opened Today | At least 8 of 10 working days |

## What we say is **not** included (say it before they ask)
- **No messages are sent to their customers or suppliers.** Every
  customer-facing output is a draft that needs approval, and sending is off in
  this build.
- **Excel upload is switched off** until a spreadsheet-library security fix
  ships. Customers export CSV (File › Save As › CSV UTF-8).
- **Only the synthetic demo files have been tested.** Column suggestions know
  common Tally/Zoho/Busy names, but no real export from those systems has been
  imported yet. The pilot's day-1 call is where that gets proven.
- No live connector is verified for production use. Tally is read-only.
- There are no certifications and no independent penetration test (see
  SECURITY_SUMMARY.md).

## Data-processing note for the pilot letter
- **What is uploaded.** The customer chooses what to upload: only records
  needed for the defined problem. No bank credentials. Personal data is
  limited to counterparty business names and contacts.
- **Use.** The data is used only to provide the pilot to that customer, and
  never for development or testing.
- **AI.** The core pilot flow is deterministic code and needs no AI model.
  External model providers are **switched off** for the pilot environment.
  Turning on any AI feature needs the customer's written authorisation,
  naming the feature and provider. The letter lists the providers and their
  terms (AI_PROVIDER_AUDIT.md).
- **Hosting and subprocessors.** DATA_HANDLING.md §1 to §2. The region is
  confirmed in writing before upload.
- **Access on our side.** Named people only *(founder to fill in)*. Support
  access only at the customer's written request, for a stated purpose and
  time, and logged.
- **End of pilot.** Deletion on request, or after 30 days if the customer
  does not convert, confirmed in writing. Backups age out under the
  provider's retention (stated in the letter).
- **Incidents.** We notify on confirmed facts (DATA_HANDLING.md §5).

## Repeatability: what to run before each pilot (about 20 minutes, local)
```
npm run eval:consistency                 # figures agree across screens
node eval/journeys/customer-journey.mjs  # 7-step journey on synthetic data
npm run demo:real-pilot:journey          # import → delay → drafts, from an empty account
npm run demo:supplier-delay && npm run demo:supplier-delay:journey
node eval/journeys/rc-roles.mjs          # every page as each role
```
All five must pass on the build you will run the pilot on.

## Release-candidate results (4 Dec 2026, this branch)
| Check | Result |
|---|---|
| Customer journey (7 steps, synthetic) | 21/21; 10 owner actions, 1.6 s of system time |
| Receivables consistency across screens | 153/153 |
| Pages as each role (owner, admin, finance, member, new org) | 72/72 |
| Finance access granted, then removed | 11/11 |
| Real-pilot demo from an empty account (import → delay → drafts → receipt) | 52/52 |
| Supplier-delay demo (shadow → live → drafts, nothing sent) | 20/20 |

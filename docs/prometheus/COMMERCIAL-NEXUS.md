# Operation Nexus: commercial evaluation proposal

**Target:** ₹50,000 collected by 31 Dec 2026. **Current traction:** none. No customer has signed, paid or shared data. HHO (12 Dec, still unconfirmed) and Tally (18 Dec 2:30 PM IST) are conversations, not commitments.

## The customer benefit, in one sentence
Your planners and any AI assistant you approve get the same checked answer to "a supplier slipped: which customer orders are now late, how much revenue is at risk, who already owes us, and what is the cheapest response?" Your team doesn't have to rebuild the BOM, fulfilment and receivables logic in spreadsheets or prompts each time. When the data changes, old answers are withdrawn automatically.

**Why that matters (measured on synthetic data, small sample, see REPORT-NEXUS §5):**
- **Raw tables get the rule wrong.** The same strong model, working from raw tables with SQL, misread the fulfilment rule once. It then reported **₹7,93,128 at risk instead of ₹10,85,133** and named 3 customers instead of 5.
- **Starlane's tools got it right.** Through Starlane's tools the same model got it right, with every figure traceable to a source row.
- **The benefit is not the arithmetic.** It is that the company's rules are configured once (5 confirmations from a person) and reused by every consumer.

## Offer: Supplier Commitment Evaluation (three weeks, fixed scope)
This is unchanged from COMMERCIAL-IV in scope and price. Nexus adds an optional fourth deliverable.

| In scope | Out of scope |
|---|---|
| One company, one month of exports (item master, BOM, sales orders, purchase orders, one later purchase export, receivables) as CSV or Tally export | Live ERP, Tally or bank connections |
| Exceptions, exposure, options and a PROPOSED (never executed) decision for each supplier slip | Sending anything, or writing to the client's systems |
| One Mission measured from the client's data | Model features on client data (none are needed for the figures) |
| **New (optional):** a read-only MCP connection over the client's evaluation workspace, for one AI assistant the client chooses. It runs on our evaluation environment under one named person's role, every call is audited, and STALE is returned after each new export | Any assistant holding more than one person's credential |
| Two review calls and a written findings report | An ongoing subscription (offered afterwards) |

## Price and payment milestones
| Milestone | Amount | When |
|---|---|---|
| Signed scope and data-processing letter | ₹25,000 (50%) | on signing |
| Findings report accepted against the criteria below | ₹25,000 (50%) | about 3 weeks later |

Overseas manufacturers: the US$2,000 / three weeks / 50-50 proposal already on file stands. That decision is yours.

## Acceptance criteria (measurable by the client)
1. **Lines.** For every at-risk order line Starlane lists, the client's planner agrees it is late after the supplier change. Pass if at least 95% are agreed, with each disagreement explained by a data issue Starlane flagged.
2. **Money.** Each exposure figure matches the client's own sum to the paisa for the same lines.
3. **Evidence.** Every figure in the report opens to its source rows.
4. **Change.** After the client supplies a newer purchase export, every earlier exception and proposal returns STALE, and the refreshed figures pass criteria 1 and 2.
5. **Permissions.** A member-role credential cannot see purchase costs, and this is shown live (FORBIDDEN, plus redaction).
6. **Effort.** Report the number of human confirmations for the first import and for the second. On synthetic data this was 5, then 0.

## Delivery requirements
- **From the client:** one person who knows the exports, for about 2 hours in total (confirmations plus two calls); the exports; and a named approver for the report.
- **From us:** a separate, reviewed evaluation environment (does not exist yet); the findings report; and deletion of the data afterwards, with written confirmation.

## Security preconditions (all must be true before any real file arrives)
1. **Aegis P0 items closed:** Railway 2FA, the OAuth grant review, and the Supabase/Neon inspection. All three are still open.
2. **Signed data-processing letter:**
   - copy of the exports only;
   - one isolated workspace;
   - no model sees the data;
   - no training;
   - deleted at the end.
3. **The evaluation environment:**
   - reviewed;
   - not production;
   - loopback or private network only for the MCP server (versioned mode already refuses a non-local database).
4. **One principal per assistant session.** Written into the MCP option: the assistant gets one person's role and nothing more.
5. **Memory reuse across imports stays OFF for client data** until the drift check described in REPORT-NEXUS §6 exists. The reuse study showed one case where silent reuse would give a wrong answer.

## Technical demonstration for a prospect (10 minutes)
1. `node scripts/nexus-demo.mjs` live (2 s): delay → exposure → proposal → change → STALE → revised proposal.
2. Walk through FLAGSHIP-DEMO.md: the real-model run where the agent dropped its own stale proposal.
3. Show the permission refusal and the audit log.

Say plainly that the data is synthetic and that nothing is sent or executed.

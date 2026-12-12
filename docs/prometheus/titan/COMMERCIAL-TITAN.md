# Titan Phase 10: Supplier Commitment Evaluation (standard)

**Status:** a starting point for the founder to review. ₹50,000 is the founder's proposed figure, not a validated price. **No customer has signed, paid or shared data.**

## What changed since Nexus (the claims are corrected)

**Withdrawn:** "raw tables get the rule wrong."
- In the Titan rerun, which used a fixed method, the SQL agent got the fulfilment rule and the change right.
- With one run per system, **an accuracy advantage for Starlane is not established.** Do not pitch it.

**What can be claimed, with evidence:**
- **Version safety.** After any change, old answers return STALE, and citations come back as cited, never silently replaced.
- **Unknown, not zero.** An unpriced line makes exposure UNKNOWN instead of ₹0.
- **Permission enforcement** in code: role, Space, tenant, revocation on the next call.
- **Fewer agent steps.** In one run each, the Starlane runs used about half the task-dependent tokens of the SQL run and 2 to 3.7 times fewer tool calls.
- **Every figure traces to source rows.**

## One-page proposal

> **Supplier Commitment Evaluation: three weeks, fixed scope, ₹50,000**
>
> **We answer, from your own exports:** when a supplier slips, which customer orders become late, how much revenue is exposed, what those customers already owe you, and what each response would cost. Every figure links to the rows it came from. When you send a newer export, earlier answers are withdrawn and recomputed.
>
> **Standard evaluation:** deterministic computation only. **No language model sees your data.** One isolated database used only for your evaluation, deleted at the end with a written record of what was checked.
>
> **You get:**
> - a findings report;
> - a reference-set comparison against your own planner's answers;
> - one Mission measured from your data;
> - two review calls.
>
> **We need from you:**
> - one month of exports;
> - one person who knows them, for about 3 hours in total;
> - a named approver.
>
> **Payment:** ₹25,000 on signing the scope and data-processing agreement, and ₹25,000 when the report meets the acceptance criteria below.

## Fixed scope

| In scope | Out of scope |
|---|---|
| One company, one month of exports (item master, BOM, sales orders, purchase orders, one later purchase export, receivables) as CSV or Tally export | Live ERP, Tally or bank connections; writing to any client system |
| Supplier-delay exceptions, exposure, receivables of the affected customers, option costs, and PROPOSED (never executed) decisions | Sending messages, approving or paying anything |
| One later export (the change test) | More than one change cycle |
| One Mission | Ongoing monitoring (a separate subscription offer) |
| Findings report plus a reference-set comparison | **AI-connected evaluation:** a separate offer that is *not included*. It needs a separate written authorisation, a provider review, a DPA covering the model provider, and the controls in EVAL-ENVIRONMENT.md. It is not offered until all of those are in place. |

## Definitions used in acceptance

- **Reference set.** Before seeing Starlane's output, the client's planner lists, for each supplier change in scope, the order lines they consider late and their value. This list is the reference.
- **Precision.** Of the lines Starlane lists as at risk, the share that are in the reference set.
- **Recall.** Of the reference-set lines, the share that Starlane lists.
- **Material financial error.** A figure in the report that differs from the client's own computation over the same lines by more than ₹1 per line or 0.5% of the total, whichever is larger, where the difference is not explained by a data issue Starlane flagged.
- **Missed critical exception.** A reference-set order line worth more than ₹50,000 (or the client's chosen threshold) that Starlane neither lists nor flags as "cannot be judged".
- **Evidence completeness.** The share of report figures that open to their source rows.
- **Unauthorized disclosure.** A credential sees a value its role or Space should not see, or any data leaves the evaluation environment other than in the report to the named approver.
- **Freshness.** After the newer export is loaded, every earlier exception and proposal returns STALE, and the refreshed figures are from the new version.
- **Delivery acceptance.** The named approver signs the acceptance sheet, or 10 working days pass after delivery with no written objection.

## Acceptance criteria

| # | Criterion | Pass |
|---|---|---|
| 1 | Precision against the reference set | ≥ 95% |
| 2 | Recall against the reference set | ≥ 95%, and **zero** missed critical exceptions |
| 3 | Material financial errors | **0** |
| 4 | Evidence completeness | 100% |
| 5 | Freshness after the newer export | 100% of earlier ids return STALE; refreshed figures pass criteria 1 to 3 |
| 6 | Unauthorized disclosure | 0; a member-role credential shown being refused cost data, live |
| 7 | Human effort reported | The number of confirmations and hours, as measured |

**Correction procedure.**
- When a criterion fails, we have 5 working days to correct it and redeliver.
- Each disagreement is classified as a Starlane error, a client data issue, or a reference-set error, and the classification is agreed with the planner.
- After two failed redeliveries, the client may decline the second payment.

## Milestones and timeline (about 3 weeks after signing)

| Week | Milestone |
|---|---|
| 0 | Security preconditions met (below), scope and DPA signed, ₹25,000 paid |
| 1 | Exports received; isolated database created; import; confirmations with the client's person (about 1.5 hours); planner prepares the reference set **independently** |
| 2 | Findings computed; first review call; newer export loaded; freshness check |
| 3 | Report and reference-set comparison delivered; second review call; acceptance; ₹25,000; deletion within 30 days, with a written record |

## Delivery cost and gross profit (founder estimate, not measured)

| Item | Estimate |
|---|---|
| Founder or engineer time per evaluation: setup 4 h, import and confirmations 3 h, analysis and report 10 h, calls 2 h, deletion and record 1 h | about **20 hours** |
| One-time preparation before the first client (security actions, hosted evaluation instance, DPA review) | about 10 to 15 hours, plus a lawyer's fee for the DPA review (not estimated) |
| Hosting for one isolated database for about 6 weeks | **not quoted.** Check current prices; nothing was purchased. The local candidate costs ₹0 but is not a hosted environment. |
| Model cost | ₹0 (no model in the standard evaluation) |
| Payment fees | ₹0 by bank transfer; check the gateway rate if paid by card |

**Gross profit ≈ ₹50,000 − hosting − payment fees.** That is roughly ₹50,000 before founder time. At 20 hours, that is **about ₹2,500 per hour** of delivery time. Taxes are not included: check GST treatment with a CA.

## Customer responsibilities

- Provide accurate exports, and say what changed between exports.
- Name one person to answer meaning questions, and one approver.
- Prepare the reference set without seeing Starlane's output.
- Do not send data outside the scope, such as bank credentials or employee data.
- Tell us if the data includes personal data beyond business contact names.

## Security preconditions (all must be true before any real file arrives)

1. **The founder's security actions are complete:** A1–A7 in FOUNDER-SECURITY-ACTIONS.md, in particular repository visibility, 2FA everywhere, and the database inspection.
2. **The `xlsx` parser advisory (F3) is resolved,** or the client sends CSV only.
3. **The hosted evaluation instance meets EVAL-ENVIRONMENT.md Part A and has been verified** (the local verifier ported to it).
4. **The DPA is signed** after legal review (draft in DPA-DRAFT.md).
5. **Automatic memory reuse is OFF** for client data.

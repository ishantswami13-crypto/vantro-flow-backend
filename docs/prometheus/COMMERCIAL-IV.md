# Prometheus IV: commercial readiness (Gate E)

Prepared, not sent. Nothing here has been shared with anyone outside this project. No partnership exists or is implied. Willingness to pay is still unproven: no one has been asked for money yet.

Target: **₹50,000 collected by 31 Dec 2026.**

## 1. Fixed-scope paid evaluation (manufacturers and distributors)

**Name.** Supplier Commitment Evaluation, three weeks.

**The question it answers for the buyer.** "When a supplier slips, which of our customer orders become late, how much revenue is at risk, which customers already owe us money, and what is the cheapest response?", answered on their own exports with every figure traceable to a source row.

**Scope (fixed).**
| In | Out |
|---|---|
| One company, one month of exports: item master, BOM, sales orders, purchase orders, one later copy of the purchase file, receivables and receipts (CSV or Tally export) | Live connections to Tally, an ERP or a bank |
| Starlane reads the files, asks the client's person what it is unsure of, then reports exceptions, exposure, options and a proposal for each case | Sending anything to customers or suppliers; any write to the client's systems |
| One Mission (e.g. overdue receivables -20% in 30 days) measured from their data | Language-model features (none are needed for the figures) |
| Two review calls and a written findings report | Ongoing subscription (offered separately, after the evaluation) |

**Price.** ₹50,000 fixed for an Indian MSME (50% on signing, 50% on the findings report). For an overseas manufacturer, the proposal already on file (US$2,000 for three weeks, 50/50) stands; that decision is yours.

**Data handling (must be in writing before any file arrives).** Copy of exports only; processed in an isolated workspace; deleted at the end with a written confirmation; no model sees the data; no use for training. **Blockers before accepting real data:** the Aegis P0 items (Railway 2FA, the OAuth grant review, Supabase/Neon inspection) and a signed data-processing letter. Production is offline; the evaluation would run on a separate, reviewed environment that does not exist yet.

**Success criterion the client can check.** For every at-risk order Starlane lists, the client's planner agrees the order is late after the supplier change, and the rupee figure matches their own sum to the paisa.

**What we can show today (synthetic).** The founder journey inside the product: `founder-journey-iv/` (11 screenshots and a recording).

## 2. Public playground candidate (NOT published)

**What exists.** `scripts/starlane-local.js` plus the `/company-intelligence` page: one synthetic company, the real platform router, a local Postgres, the labelled deterministic planner, nothing external. Measured setup 9.2 s from a fresh clone (warm cache).

**What a public version would need before you authorize it.**
- A per-visitor sandbox organization created on first visit, deleted after 24 hours (resettable); one synthetic dataset; no uploads.
- Hard limits: 1,000 records, 30 workspace changes, 50 tool calls and 3 agent test runs per visitor per day; the 200-knowledge-item and 100-event caps already exist.
- No model (or a capped free-tier model only with your approval); no email, no outbound calls; the flag stays off on the production API, so the playground would be a separate deployment.
- A security review of the visitor sign-in path (the local stub is not acceptable in public).
- Your explicit authorization. **Not deployed, not linked anywhere.**

## 3. HHO: manufacturing proposition (for the proposed 12 Dec, 11:30 AM IST call; still awaiting HHO's confirmation)

Use only if the conversation goes there. One sentence: *"When one of your suppliers slips, Starlane tells you within seconds which customer orders become late, the exact revenue at risk, and the cheapest way to protect it, from the exports you already have, with every number traceable to a row."*

Talking points, each tied to something demonstrable:
1. BOM-aware: a delayed component makes the right assemblies late (Deep Core planner; held-out 7/7 at 1k, 10k, 100k).
2. Asks before it assumes: unclear columns become questions; figures are withheld until answered.
3. Traceable: every figure links to source rows; changes create new versions and old answers become STALE.
4. Policy-safe: proposals execute nothing and list the approvals your own rules require.

Honest limits to say out loud: synthetic demonstrations only so far; no live ERP connection; no language model is involved; a paid evaluation needs a data agreement first.

The HHO demo (PR 107/108) and the sample video are unchanged.

## 4. Tally: complementary read-only proposition (confirmed 18 Dec, 2:30 PM IST, Teams)

Positioning: **complementary, read-only, on top of Tally exports.** Tally remains the system of record; Starlane never writes to it.

- What Starlane adds for a Tally business: supplier-delay consequences across orders and BOM, exact exposure, receivables context per customer, approvals-aware proposals.
- What it needs from Tally: the standard exports already supported in the frozen Tally demo (vouchers, bills, stock items); no API access is required for an evaluation.
- Questions for Tally (listening, not pitching): which exports partners most often hand to third-party analytics; whether there is a sanctioned read-only path for partners; how Tally views add-ons that never write back.
- Do not imply a partnership, an integration agreement or an endorsement. The frozen Tally demo is unchanged; the clarification was already sent, so no follow-up message is needed before the call.

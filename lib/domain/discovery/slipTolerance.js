// FILE: lib/domain/discovery/slipTolerance.js
// How many days each open purchase line can slip before a customer order that
// is on time today becomes late. The question a buyer asks before calling a
// supplier: "how much room do I have on this PO?"
//
// For each open line (quantity not fully received, expected on or after the
// as-of day, linked to an item) the plan is re-run with that one line moved
// 1, 2, 3 ... days later, every other line held on its date, until an order
// line that was ON_TIME is no longer ON_TIME, or maxDays is reached. Linear
// and exact: the allocation is earliest-promise-first, so the first day that
// breaks a promise is found by trying each day, not assumed by bisection.
// Same planner and build rules as the delay findings (commitments.js).
// Pure: no database, no network, no model.

const { planFulfilment } = require('../decisions/commitments');

const dayMs = 86400000;
const addDays = (day, n) => new Date(Date.parse(`${String(day).slice(0, 10)}T00:00:00Z`) + n * dayMs).toISOString().slice(0, 10);
const r2 = (n) => Math.round(n * 100) / 100;

/**
 * inputs: plannerInputs shape (+ buildDays, buildSlots).
 * Returns one entry per open line:
 *   { purchaseLineId, poRef, supplier, expectedAt, slackDays, firstLate, valueAtRisk }
 * slackDays: whole days it can slip with no new late order (0 = one day hurts);
 * null when nothing breaks within maxDays (firstLate null too).
 */
function slipTolerance(inputs, { asOfDay, maxDays = 90 } = {}) {
  const base = { asOfDay, orderLines: inputs.orderLines, stock: inputs.stock, inbound: inputs.inbound, bom: inputs.bom, buildDays: inputs.buildDays || null, buildSlots: inputs.buildSlots || null };
  const now = planFulfilment(base);
  const onTime = new Set(now.filter((l) => l.status === 'ON_TIME').map((l) => l.orderLineId));
  const out = [];
  for (const l of inputs.inbound) {
    const open = Number(l.quantity) - Number(l.receivedQuantity || 0);
    const day = l.expectedAt ? String(l.expectedAt).slice(0, 10) : null;
    if (!l.productId || !(open > 0) || !day || day < asOfDay) continue;
    let broke = null;
    for (let d = 1; d <= maxDays && !broke; d++) {
      const plan = planFulfilment({ ...base, overrides: { [l.purchaseLineId]: addDays(day, d) } });
      const late = plan.filter((p) => onTime.has(p.orderLineId) && p.status !== 'ON_TIME');
      if (late.length) broke = { d, late };
    }
    const value = broke ? r2(broke.late.reduce((s, p) => s + (Number.isFinite(Number(p.unitPrice)) ? Number(p.unitPrice) * Number(p.quantity) : 0), 0)) : 0;
    out.push({
      purchaseLineId: l.purchaseLineId, poRef: l.poRef, supplier: l.supplier, productId: l.productId, expectedAt: day,
      slackDays: broke ? broke.d - 1 : null,
      lastSafeDay: broke ? addDays(day, broke.d - 1) : null,
      firstLate: broke ? broke.late.map((p) => ({ orderId: p.orderId, orderLineId: p.orderLineId, customerName: p.customerName, neededBy: p.neededDay, value: Number.isFinite(Number(p.unitPrice)) ? r2(Number(p.unitPrice) * Number(p.quantity)) : null })) : null,
      valueAtRisk: value,
      searchedDays: maxDays,
    });
  }
  // Tightest first; lines with no limit found last.
  return out.sort((a, b) => (a.slackDays == null) - (b.slackDays == null) || (a.slackDays - b.slackDays) || String(a.poRef).localeCompare(String(b.poRef)));
}

module.exports = { slipTolerance };

// FILE: lib/domain/discovery/slipTolerance.js
// How many days each open purchase line can slip before a customer order that
// is on time today becomes late. The question a buyer asks before calling a
// supplier: "how much room do I have on this PO?"
//
// For each open line (quantity not fully received, expected on or after the
// as-of day, linked to an item) the plan is re-run with that one line moved
// 1, 2, 3 ... days later, every other line held on its date, until an order
// line that was ON_TIME is no longer ON_TIME, or maxDays is reached.
//
// Exact, without trying all 90 days. The plan can only change on a day where
//   - the moved line passes another line of the same item (the order in
//     which lots are drawn changes), or
//   - it passes an on-time order's promise minus the build path from that
//     item (that order's ready date crosses its promise).
// Between such days the allocation and every status are the same, so only
// those days are planned, earliest first. A line whose item no on-time order
// needs (directly or through a bill of materials) cannot break a promise and
// is not planned at all. Items that feed a build with limited slots are
// scanned day by day (the queue adds breakpoints of its own).
// Same planner and build rules as the delay findings (commitments.js).
// Pure: no database, no network, no model.

const { planFulfilment, expandBom, bomPathLead, daysBetween, supplyGroups } = require('../decisions/commitments');

const dayMs = 86400000;
const addDays = (day, n) => new Date(Date.parse(`${String(day).slice(0, 10)}T00:00:00Z`) + n * dayMs).toISOString().slice(0, 10);
const r2 = (n) => Math.round(n * 100) / 100;

/**
 * inputs: plannerInputs shape (+ buildDays, buildSlots).
 * Returns one entry per open line:
 *   { purchaseLineId, poRef, supplier, expectedAt, slackDays, firstLate, valueAtRisk }
 * slackDays: whole days it can slip with no new late order (0 = one day hurts);
 * null when nothing breaks within maxDays (firstLate null too).
 * exhaustive: plan every day 1..maxDays (the reference the breakpoints are
 * checked against in the tests).
 */
function slipTolerance(inputs, { asOfDay, maxDays = 90, exhaustive = false } = {}) {
  const base = { asOfDay, orderLines: inputs.orderLines, stock: inputs.stock, inbound: inputs.inbound, bom: inputs.bom, buildDays: inputs.buildDays || null, buildSlots: inputs.buildSlots || null };
  const now = planFulfilment(base);
  const onTime = new Set(now.filter((l) => l.status === 'ON_TIME').map((l) => l.orderLineId));
  // Per item: the latest arrival that keeps each on-time order on time
  // (promise minus build path), and whether a slotted build uses it.
  const bom = inputs.bom || [];
  const buildDays = inputs.buildDays || null;
  const slots = inputs.buildSlots || {};
  const limits = new Map(); // itemId -> [last safe arrival day]
  const slotted = new Set();
  const note = (item, lastDay) => { const k = String(item); if (!limits.has(k)) limits.set(k, []); limits.get(k).push(lastDay); };
  for (const p of now) {
    if (p.status !== 'ON_TIME' || !p.productId || !p.neededDay) continue;
    const hasBom = bom.some((r) => String(r.finished_product_id) === String(p.productId));
    note(p.productId, p.neededDay);
    if (!hasBom) continue;
    const lead = buildDays ? bomPathLead(p.productId, bom, buildDays) : null;
    const isSlotted = Number(slots[String(p.productId)] || 0) > 0;
    for (const item of expandBom(p.productId, bom).keys()) {
      note(item, addDays(p.neededDay, -((lead && lead.get(item)) || 0)));
      if (isSlotted) slotted.add(item);
    }
  }
  // Moving a line of one item can only change orders in that item's group
  // (commitments.supplyGroups), so each re-plan runs on that group alone.
  const groups = supplyGroups(inputs);
  const out = [];
  for (const l of inputs.inbound) {
    const open = Number(l.quantity) - Number(l.receivedQuantity || 0);
    const day = l.expectedAt ? String(l.expectedAt).slice(0, 10) : null;
    if (!l.productId || !(open > 0) || !day) continue;
    // A line past its date and not received is planned as arriving today
    // (the planner's rule), so its room is counted from today.
    const from = day < asOfDay ? asOfDay : day;
    const overdueDays = day < asOfDay ? daysBetween(day, asOfDay) : 0;
    const key = String(l.productId);
    let days = [];
    if (exhaustive || slotted.has(key)) days = Array.from({ length: maxDays }, (_, i) => i + 1);
    else if (limits.has(key)) {
      const set = new Set([1]);
      for (const last of limits.get(key)) set.add(daysBetween(from, last) + 1);
      for (const o of inputs.inbound) {
        if (o === l || String(o.productId) !== key || !o.expectedAt) continue;
        const d = daysBetween(from, String(o.expectedAt).slice(0, 10));
        set.add(d); set.add(d + 1);
      }
      days = [...set].filter((d) => d >= 1 && d <= maxDays).sort((a, b) => a - b);
    }
    let broke = null;
    for (const d of days) {
      if (broke) break;
      const g = groups.groupOf(key);
      const plan = planFulfilment({ ...base, orderLines: g ? groups.lines.get(g).map((x) => x.line) : [], stock: (g && groups.stock.get(g)) || [], inbound: (g && groups.inbound.get(g)) || [], overrides: { [l.purchaseLineId]: addDays(from, d) } });
      const late = plan.filter((p) => onTime.has(p.orderLineId) && p.status !== 'ON_TIME');
      if (late.length) broke = { d, late };
    }
    const value = broke ? r2(broke.late.reduce((s, p) => s + (Number.isFinite(Number(p.unitPrice)) ? Number(p.unitPrice) * Number(p.quantity) : 0), 0)) : 0;
    out.push({
      purchaseLineId: l.purchaseLineId, poRef: l.poRef, supplier: l.supplier, productId: l.productId, expectedAt: day,
      ...(overdueDays ? { overdueDays } : {}),
      slackDays: broke ? broke.d - 1 : null,
      lastSafeDay: broke ? addDays(from, broke.d - 1) : null,
      firstLate: broke ? broke.late.map((p) => ({ orderId: p.orderId, orderLineId: p.orderLineId, customerName: p.customerName, neededBy: p.neededDay, value: Number.isFinite(Number(p.unitPrice)) ? r2(Number(p.unitPrice) * Number(p.quantity)) : null })) : null,
      valueAtRisk: value,
      searchedDays: maxDays,
    });
  }
  // Tightest first; lines with no limit found last.
  return out.sort((a, b) => (a.slackDays == null) - (b.slackDays == null) || (a.slackDays - b.slackDays) || String(a.poRef).localeCompare(String(b.poRef)));
}

module.exports = { slipTolerance };

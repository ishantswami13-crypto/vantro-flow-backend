// FILE: bench/deep-core/oracle.js
// Independent reference answers for a synthetic enterprise, computed from the
// generator's clean canonical records. Written separately from Starlane's
// planner (lib/domain/decisions/commitments.js) and sharing no code with it,
// so agreement between the two is evidence, not a tautology.
//
// Rules (the documented fulfilment policy):
//   - Open order lines are served earliest promised date first; ties by
//     order reference.
//   - A line is served all-or-nothing from on-hand stock and inbound
//     purchase lines (earliest arrival first). A kit uses its own finished
//     stock first, then is built from its components.
//   - A line is ON_TIME if all its units are available on or before its
//     promised date (or today, whichever is later).
//   - A delay puts a line AT RISK if it was on time with the purchase line at
//     its earlier expected date and is not on time at the later one.
//   - Below cost: an open order line priced under the unit cost of the most
//     recent purchase line of the same item.
//   - Overdue: promised before the as-of day and still outstanding.

function addDays(day, n) { return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10); }

function plan(c, purchaseLines, asOfDay) {
  // supply: item -> [{at, qty}]
  const supply = {};
  const put = (sku, at, qty) => { (supply[sku] = supply[sku] || []).push({ at, qty }); };
  for (const p of c.products) if (p.onHand > 0) put(p.sku, asOfDay, p.onHand);
  for (const l of purchaseLines) {
    const left = l.quantity - l.received;
    if (left > 0) put(l.sku, l.expected < asOfDay ? asOfDay : l.expected, left);
  }
  for (const k of Object.keys(supply)) supply[k].sort((a, b) => a.at.localeCompare(b.at));
  const kitParts = {};
  for (const b of c.bom) (kitParts[b.finished] = kitParts[b.finished] || []).push(b);

  const lines = c.orders.filter((o) => o.outstanding > 0).slice().sort((a, b) => a.promised.localeCompare(b.promised) || a.orderRef.localeCompare(b.orderRef));
  const out = {};
  for (const o of lines) {
    const needs = [];
    if (kitParts[o.sku]) {
      const own = (supply[o.sku] || []).reduce((s, x) => s + x.qty, 0);
      const fromOwn = Math.min(own, o.outstanding);
      if (fromOwn > 0) needs.push([o.sku, fromOwn]);
      const build = o.outstanding - fromOwn;
      if (build > 0) for (const b of kitParts[o.sku]) needs.push([b.component, build * b.perUnit]);
    } else needs.push([o.sku, o.outstanding]);
    // trial allocation
    let ok = true;
    let ready = asOfDay;
    const takes = [];
    for (const [sku, qty] of needs) {
      let need = qty;
      for (const lot of supply[sku] || []) {
        if (need <= 0) break;
        const t = Math.min(lot.qty, need);
        if (t <= 0) continue;
        takes.push([lot, t]);
        need -= t;
        if (lot.at > ready) ready = lot.at;
      }
      if (need > 0) ok = false;
    }
    if (ok) for (const [lot, t] of takes) lot.qty -= t;
    out[o.orderRef] = { ready: ok ? ready : null, onTime: ok && ready <= (o.promised < asOfDay ? asOfDay : o.promised) && o.promised >= asOfDay, value: o.outstanding * o.price };
  }
  return out;
}

function answers(ent) {
  const c = ent.truth.canonical;
  // "Today" is the day of the latest export, as in the pipeline.
  const asOf = ent.snapshotDay || ent.asOfDay;
  const delays = [];
  for (const after of c.purchaseLinesAfter) {
    const before = c.purchaseLinesBefore.find((b) => b.poRef === after.poRef && b.sku === after.sku);
    if (before && after.expected > before.expected) {
      const was = plan(c, c.purchaseLinesBefore, asOf);
      const now = plan(c, c.purchaseLinesAfter, asOf);
      const atRisk = Object.keys(now).filter((k) => was[k].onTime && !now[k].onTime).sort();
      delays.push({
        poRef: after.poRef, sku: after.sku, fromDay: before.expected, toDay: after.expected,
        atRisk,
        valueAtRisk: Math.round(atRisk.reduce((s, k) => s + now[k].value, 0) * 100) / 100,
        customers: [...new Set(atRisk.map((k) => c.orders.find((o) => o.orderRef === k).customer))].sort(),
      });
    }
  }
  const latestCost = {};
  for (const l of c.purchaseLinesAfter) if (!latestCost[l.sku] || l.poDate > latestCost[l.sku].poDate) latestCost[l.sku] = l;
  const belowCost = c.orders.filter((o) => o.outstanding > 0 && latestCost[o.sku] && o.price < latestCost[o.sku].cost)
    .map((o) => ({ orderRef: o.orderRef, sku: o.sku, leakage: Math.round((latestCost[o.sku].cost - o.price) * o.outstanding * 100) / 100 }))
    .sort((a, b) => a.orderRef.localeCompare(b.orderRef));
  const overdue = c.orders.filter((o) => o.outstanding > 0 && o.promised < asOf).map((o) => o.orderRef).sort();
  return { delays, belowCost, overdue };
}

module.exports = { answers, plan, addDays };

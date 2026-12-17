// FILE: lib/domain/decisions/commitments.js
// Pure, DB-free fulfilment planning for "which customer commitments can we
// still keep?". Given what is on hand, what is inbound and when, the bill of
// materials, and the open order lines with their promised dates, it allocates
// supply to orders earliest-promise-first and reports, per order line, the
// date it can be ready and whether that beats the promise.
//
// It answers the supplier-delay question by running the same plan twice:
// once with the delayed shipment at its ORIGINAL expected date (the plan the
// business was relying on) and once at its CURRENT expected date. A line that
// was on time in the first plan and late in the second is at risk BECAUSE of
// the delay; a line late in both was already at risk.
//
// Industry-neutral: a product with a bill of materials is built from its
// components; a product with none is bought and resold, so its own stock and
// inbound purchases are its supply. Nothing here calls a model or guesses a
// number: a missing promise date or product link is reported as UNKNOWN.

const DAY_MS = 86400000;

function isoDay(value) {
  if (value == null || value === '') return null;
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

function daysBetween(fromDay, toDay) {
  return Math.round((Date.parse(`${toDay}T00:00:00Z`) - Date.parse(`${fromDay}T00:00:00Z`)) / DAY_MS);
}

/**
 * Per-unit requirement of leaf items (things that are stocked or bought) for
 * one unit of `productId`. A product with no BOM rows is its own leaf.
 * Cycles in the BOM are reported, never followed forever.
 */
function expandBom(productId, bomRows, multiplier = 1, path = new Set()) {
  const out = new Map();
  const children = bomRows.filter((r) => String(r.finished_product_id) === String(productId));
  if (!children.length) {
    out.set(String(productId), multiplier);
    return out;
  }
  if (path.has(String(productId))) throw new Error(`Bill of materials has a cycle at product ${productId}`);
  const next = new Set(path).add(String(productId));
  for (const row of children) {
    const sub = expandBom(row.component_product_id, bomRows, multiplier * Number(row.quantity_per_unit || 1), next);
    for (const [k, v] of sub) out.set(k, (out.get(k) || 0) + v);
  }
  return out;
}

/**
 * Build time on the path from `productId` down to each leaf component:
 * the finished item's own build days plus every sub-assembly's on the way.
 * A leaf reached by two paths takes the longer one. With build days for the
 * top item only this is that number for every leaf (the earlier behaviour).
 */
function bomPathLead(productId, bomRows, buildDays, acc = 0, path = new Set()) {
  const out = new Map();
  const children = bomRows.filter((r) => String(r.finished_product_id) === String(productId));
  if (!children.length) { out.set(String(productId), acc); return out; }
  if (path.has(String(productId))) throw new Error(`Bill of materials has a cycle at product ${productId}`);
  const next = new Set(path).add(String(productId));
  const here = acc + Number((buildDays && buildDays[String(productId)]) || 0);
  for (const row of children) {
    for (const [k, v] of bomPathLead(row.component_product_id, bomRows, buildDays, here, next)) out.set(k, Math.max(out.get(k) ?? 0, v));
  }
  return out;
}

/**
 * Supply lots per item: on-hand stock (available as of today) plus each open
 * inbound purchase line at its expected date. `overrides` maps a purchase
 * line id to a different expected date (used for the "as originally planned"
 * scenario).
 */
function buildSupply({ asOfDay, stock, inbound, overrides = {} }) {
  const lots = new Map();
  const push = (itemId, lot) => {
    const k = String(itemId);
    if (!lots.has(k)) lots.set(k, []);
    lots.get(k).push(lot);
  };
  for (const s of stock) {
    const qty = Number(s.onHand);
    if (Number.isFinite(qty) && qty > 0) push(s.productId, { at: asOfDay, qty, source: 'on_hand', purchaseLineId: null });
  }
  for (const line of inbound) {
    const remaining = Number(line.quantity) - Number(line.receivedQuantity || 0);
    const at = isoDay(overrides[line.purchaseLineId] ?? line.expectedAt);
    if (!(remaining > 0) || !at) continue;
    push(line.productId, { at: at < asOfDay ? asOfDay : at, qty: remaining, source: 'inbound', purchaseLineId: line.purchaseLineId });
  }
  for (const list of lots.values()) list.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  return lots;
}

// Plans taking `qty` from an item's lots, earliest arrival first, without
// changing them. Returns the date the last needed unit arrives (null when
// supply on record cannot cover it), how much each purchase line would
// contribute, and the takes to apply if the whole order line is covered.
function planDraw(lots, itemId, qty) {
  const list = lots.get(String(itemId)) || [];
  let need = qty;
  let readyAt = null;
  const takes = [];
  const fromPurchaseLines = {};
  for (const lot of list) {
    if (need <= 1e-9) break;
    if (lot.qty <= 1e-9) continue;
    const take = Math.min(lot.qty, need);
    takes.push({ lot, take });
    need -= take;
    readyAt = lot.at;
    if (lot.purchaseLineId) fromPurchaseLines[lot.purchaseLineId] = (fromPurchaseLines[lot.purchaseLineId] || 0) + take;
  }
  const covered = need <= 1e-9;
  return { covered, readyAt: covered ? readyAt : null, shortfall: covered ? 0 : Math.ceil(need * 1000) / 1000, fromPurchaseLines, takes };
}

/**
 * Allocates supply to open order lines, earliest promise first (lines with
 * no promise date go last and are reported UNKNOWN). A product with a BOM
 * first uses its own finished stock, then is built from components; it is
 * ready when the last required unit is.
 */
function addDays(day, n) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
}

// `buildDays` (optional): { [finishedProductId]: calendar days } from the
// last component's arrival to the finished unit being ready to ship
// (assembly, integration, test). Applies only to units built from
// components, never to finished stock on hand. Absent = 0, which is the
// behaviour every earlier caller relies on.
// `buildSlots` (optional): { [finishedProductId]: units that can be built
// at the same time } (assembly bays, integration teams). Each built unit
// holds a slot for the item's own build days; a unit whose parts are ready
// waits for the next free slot. Absent = unlimited (the earlier behaviour).
function planFulfilment({ asOfDay, orderLines, stock, inbound, bom, overrides, priority = null, buildDays = null, buildSlots = null }) {
  const lots = buildSupply({ asOfDay, stock, inbound, overrides });
  const slotFree = new Map(); // productId -> [day each slot is free]
  // `priority` (optional) ranks lines before the default earliest-promise
  // order; interventions.js uses it to test "serve these customers first".
  const ordered = orderLines
    .map((l, i) => ({ ...l, _i: i, neededDay: isoDay(l.neededBy) }))
    .sort((a, b) => {
      const p = priority ? priority(a, b) : 0;
      if (p) return p;
      if (a.neededDay && b.neededDay && a.neededDay !== b.neededDay) return a.neededDay < b.neededDay ? -1 : 1;
      if (a.neededDay && !b.neededDay) return -1;
      if (!a.neededDay && b.neededDay) return 1;
      return String(a.orderId).localeCompare(String(b.orderId)) || a._i - b._i;
    });

  const results = [];
  for (const line of ordered) {
    const qty = Number(line.quantity);
    if (!line.productId || !(qty > 0)) {
      results.push({ ...line, readyAt: null, status: 'UNKNOWN', reason: !line.productId ? 'Order line is not linked to a product' : 'Order line has no quantity', fromPurchaseLines: {}, shortfalls: [] });
      continue;
    }
    // All-or-nothing: an order line that cannot be fully supplied reserves
    // nothing, so one unfillable order does not starve the ones after it.
    const draws = [];
    const hasBom = bom.some((r) => String(r.finished_product_id) === String(line.productId));
    // Build time per leaf component: this item's days plus every
    // sub-assembly's between it and the leaf (a gearbox built in 5 days
    // inside a cell built in 21: parts for the gearbox need 26).
    const pathLead = hasBom && buildDays ? bomPathLead(line.productId, bom, buildDays) : null;
    const topLead = hasBom && buildDays ? Number(buildDays[String(line.productId)] || 0) : 0;
    const nSlots = hasBom && buildSlots ? Math.floor(Number(buildSlots[String(line.productId)] || 0)) : 0;
    let toBuild = 0;
    if (hasBom) {
      const own = (lots.get(String(line.productId)) || []).filter((l) => l.source === 'on_hand');
      const fromStock = Math.min(own.reduce((s, l) => s + l.qty, 0), qty);
      if (fromStock > 0) draws.push({ itemId: line.productId, ...planDraw(new Map([[String(line.productId), own]]), line.productId, fromStock) });
      toBuild = qty - fromStock;
      if (toBuild > 0) {
        for (const [itemId, perUnit] of expandBom(line.productId, bom)) draws.push({ itemId, built: true, perUnit, ...planDraw(lots, itemId, toBuild * perUnit) });
      }
    } else {
      draws.push({ itemId: line.productId, ...planDraw(lots, line.productId, qty) });
    }
    const covered = draws.every((d) => d.covered);
    const fromPurchaseLines = {};
    for (const d of draws) for (const [k, v] of Object.entries(d.fromPurchaseLines)) fromPurchaseLines[k] = (fromPurchaseLines[k] || 0) + v;
    const shortfalls = draws.filter((d) => !d.covered).map((d) => ({ itemId: String(d.itemId), units: d.shortfall }));
    let readyAt = asOfDay;
    let buildQueue = null;
    let finishes = null; // per built unit, when slotted
    if (covered) {
      const slotted = nSlots > 0 && topLead > 0 && toBuild > 0;
      let partsAt = asOfDay; // when every part (and sub-assembly) for this line's builds is in
      for (const d of draws) {
        for (const t of d.takes) t.lot.qty -= t.take;
        const lead = d.built && pathLead ? pathLead.get(String(d.itemId)) || 0 : 0;
        if (slotted && d.built) {
          const sub = lead - topLead;
          const base = d.readyAt && d.readyAt < asOfDay ? asOfDay : d.readyAt;
          const at = base && sub > 0 ? addDays(base, sub) : base;
          if (at && at > partsAt) partsAt = at;
          continue;
        }
        const at = d.readyAt && lead > 0 ? addDays(d.readyAt < asOfDay ? asOfDay : d.readyAt, lead) : d.readyAt;
        if (at && at > readyAt) readyAt = at;
      }
      if (slotted) {
        // Each unit takes the earliest free slot, no earlier than its parts.
        const key = String(line.productId);
        if (!slotFree.has(key)) slotFree.set(key, Array(nSlots).fill(asOfDay));
        const free = slotFree.get(key);
        let waited = 0;
        for (let u = 0; u < Math.ceil(toBuild); u++) {
          let i = 0;
          for (let j = 1; j < free.length; j++) if (free[j] < free[i]) i = j;
          const start = free[i] > partsAt ? free[i] : partsAt;
          if (start > partsAt) waited = Math.max(waited, daysBetween(partsAt, start));
          const finish = addDays(start, topLead);
          (finishes = finishes || []).push(finish);
          free[i] = finish;
          if (finish > readyAt) readyAt = finish;
        }
        buildQueue = { slots: nSlots, partsReadyAt: partsAt, waitedDays: waited };
      }
    }
    const ready = covered ? readyAt : null;
    // Units of this line that could ship by the promise if the customer took
    // a part shipment (allocation unchanged: the line still reserves all of
    // its supply). Not computed for a line supply on record cannot cover.
    let onTimeQty = null;
    if (covered && line.neededDay) {
      if (ready <= line.neededDay) onTimeQty = qty;
      else {
        const byNeed = (d) => d.takes.filter((t) => t.lot.at <= line.neededDay).reduce((x, t) => x + t.take, 0);
        if (!hasBom) onTimeQty = byNeed(draws[0]);
        else {
          const own = draws.filter((d) => !d.built).reduce((x, d) => x + d.takes.reduce((y, t) => y + t.take, 0), 0);
          let built = 0;
          if (toBuild > 0) {
            if (finishes) built = finishes.filter((f) => f <= line.neededDay).length;
            else {
              built = toBuild;
              for (const d of draws.filter((x) => x.built)) {
                const lead = pathLead ? pathLead.get(String(d.itemId)) || 0 : 0;
                const cutoff = addDays(line.neededDay, -lead);
                const arrived = d.takes.filter((t) => t.lot.at <= cutoff).reduce((x, t) => x + t.take, 0);
                built = Math.min(built, Math.floor(arrived / d.perUnit + 1e-9));
              }
            }
          }
          onTimeQty = Math.min(qty, own + built);
        }
      }
    }
    let status;
    if (!line.neededDay) status = 'UNKNOWN';
    else if (ready == null) status = 'NOT_COVERED';
    else status = ready <= line.neededDay ? 'ON_TIME' : 'LATE';
    results.push({
      ...line,
      readyAt: ready,
      status,
      slipDays: ready && line.neededDay && ready > line.neededDay ? daysBetween(line.neededDay, ready) : 0,
      reason: !line.neededDay ? 'Order line has no promised date' : null,
      fromPurchaseLines,
      shortfalls,
      onTimeQty,
      ...(buildQueue ? { buildQueue } : {}),
    });
  }
  // eslint-disable-next-line no-unused-vars
  return results.sort((a, b) => a._i - b._i).map(({ _i, ...r }) => r);
}

/**
 * Orders only compete for supply through shared items: an order line draws
 * on its own item and, for an assembled item, on every leaf of its bill of
 * materials. Items joined that way form groups. Moving one PO line can only
 * change the plans of orders in its item's group: other orders draw on other
 * lots and other build slots. Returns each group's order lines (with their
 * index in orderLines), stock and inbound lines.
 */
function supplyGroups({ orderLines, stock, inbound, bom }) {
  const rows = bom || [];
  const parent = new Map();
  const find = (x) => { let r = x; while (parent.has(r) && parent.get(r) !== r) r = parent.get(r); if (!parent.has(r)) parent.set(r, r); let y = x; while (y !== r) { const n = parent.get(y) || r; parent.set(y, r); y = n; } return r; };
  const union = (a, b) => { const ra = find(a); const rb = find(b); if (ra !== rb) parent.set(ra, rb); };
  const hasBomRows = new Set(rows.map((r) => String(r.finished_product_id)));
  for (const o of orderLines) {
    if (!o.productId) continue;
    const p = String(o.productId);
    find(p);
    if (hasBomRows.has(p)) for (const k of expandBom(p, rows).keys()) union(p, k);
  }
  const groupOf = (pid) => (pid != null && parent.has(String(pid)) ? find(String(pid)) : null);
  const lines = new Map();
  const stockBy = new Map();
  const inboundBy = new Map();
  const add = (m, g, x) => { if (!m.has(g)) m.set(g, []); m.get(g).push(x); };
  orderLines.forEach((o, i) => { const g = groupOf(o.productId); if (g) add(lines, g, { line: o, i }); });
  for (const x of stock || []) { const g = groupOf(x.productId); if (g) add(stockBy, g, x); }
  for (const x of inbound || []) { const g = groupOf(x.productId); if (g) add(inboundBy, g, x); }
  return { groupOf, lines, stock: stockBy, inbound: inboundBy };
}

/**
 * The plan as it stands and the item groups, computed once, for many
 * single-line moves on the same inputs (every delay found, every undo).
 */
function prepareMoves(base) {
  return { base, current: planFulfilment(base), groups: supplyGroups(base) };
}

/** The full plan with overrides on lines of one item: the plan as it stands outside that item's group, a re-plan of the group inside it. Same result as a full re-plan. */
function planOneMove(prepared, productId, overrides) {
  const { base, current, groups } = prepared;
  const g = groups.groupOf(productId);
  if (!g) return current;
  const gl = groups.lines.get(g) || [];
  const sub = planFulfilment({ ...base, orderLines: gl.map((x) => x.line), stock: groups.stock.get(g) || [], inbound: groups.inbound.get(g) || [], overrides });
  const out = current.slice();
  gl.forEach((x, j) => { out[x.i] = sub[j]; });
  return out;
}

/**
 * The supplier-delay question for one delayed purchase line.
 * Returns every open order line with its plan-as-relied-on and current
 * outcome, and the classification:
 *   AT_RISK_FROM_DELAY  on time as planned, late (or uncovered) now
 *   ALREADY_AT_RISK     late even with the shipment on its original date
 *   ON_TIME             still on time
 *   UNKNOWN             no promise date / no product link
 */
function assessSupplierDelay({ asOfDay, delayedLine, orderLines, stock, inbound, bom, buildDays = null, buildSlots = null }, prepared = null) {
  const originalDay = isoDay(delayedLine.originalExpectedAt);
  const currentDay = isoDay(delayedLine.expectedAt);
  if (!originalDay || !currentDay) return { sufficientData: false, reason: 'The delayed shipment has no original or current expected date on record.' };
  const delayDays = daysBetween(originalDay, currentDay);
  const overrides = { [delayedLine.purchaseLineId]: originalDay };
  const planned = prepared ? planOneMove(prepared, delayedLine.productId, overrides) : planFulfilment({ asOfDay, orderLines, stock, inbound, bom, buildDays, buildSlots, overrides });
  const current = prepared ? prepared.current : planFulfilment({ asOfDay, orderLines, stock, inbound, bom, buildDays, buildSlots });

  const lines = current.map((now, i) => {
    const before = planned[i];
    const okBefore = before.status === 'ON_TIME';
    const okNow = now.status === 'ON_TIME';
    let classification;
    if (now.status === 'UNKNOWN') classification = 'UNKNOWN';
    else if (okBefore && !okNow) classification = 'AT_RISK_FROM_DELAY';
    else if (!okBefore && !okNow) classification = 'ALREADY_AT_RISK';
    else classification = 'ON_TIME';
    const unitPrice = Number(now.unitPrice);
    const value = Number.isFinite(unitPrice) ? Math.round(unitPrice * Number(now.quantity) * 100) / 100 : null;
    return {
      orderId: now.orderId,
      orderLineId: now.orderLineId || null,
      customerName: now.customerName || null,
      customerId: now.customerId || null,
      productId: now.productId,
      productName: now.productName || null,
      quantity: Number(now.quantity),
      value,
      neededBy: now.neededDay,
      plannedReadyAt: before.readyAt,
      readyAt: now.readyAt,
      slipDays: now.slipDays,
      plannedStatus: before.status,
      status: now.status,
      classification,
      ...(now.buildQueue ? { buildQueueNow: now.buildQueue } : {}),
      onTimeQtyNow: now.onTimeQty,
      dependsOnDelayedShipment: Number(before.fromPurchaseLines[delayedLine.purchaseLineId] || 0),
      shortfalls: now.shortfalls,
      reason: now.reason,
    };
  });

  const atRisk = lines.filter((l) => l.classification === 'AT_RISK_FROM_DELAY');
  const sum = (arr) => Math.round(arr.reduce((s, l) => s + (l.value || 0), 0) * 100) / 100;
  return {
    sufficientData: true,
    delayDays,
    originalExpectedAt: originalDay,
    expectedAt: currentDay,
    lines,
    atRisk,
    alreadyAtRisk: lines.filter((l) => l.classification === 'ALREADY_AT_RISK'),
    unaffected: lines.filter((l) => l.classification === 'ON_TIME'),
    unknown: lines.filter((l) => l.classification === 'UNKNOWN'),
    valueAtRisk: sum(atRisk),
    // If customers take part shipments: only the units that miss the promise.
    // A line supply cannot cover counts in full.
    valueAtRiskIfPartial: Math.round(atRisk.reduce((s, l) => s + (l.value == null ? 0 : l.onTimeQtyNow == null ? l.value : l.value * (1 - l.onTimeQtyNow / l.quantity)), 0) * 100) / 100,
    valueExcluded: atRisk.filter((l) => l.value == null).length,
    unitsNeededFromShipment: Math.round(atRisk.reduce((s, l) => s + l.dependsOnDelayedShipment, 0) * 1000) / 1000,
    earliestAtRiskNeededBy: atRisk.map((l) => l.neededBy).filter(Boolean).sort()[0] || null,
  };
}

module.exports = { isoDay, daysBetween, expandBom, bomPathLead, buildSupply, planFulfilment, assessSupplierDelay, supplyGroups, prepareMoves, planOneMove };

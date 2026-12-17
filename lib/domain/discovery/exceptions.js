// FILE: lib/domain/discovery/exceptions.js
// Enterprise discovery: find financially important exceptions in a business's
// own records without being told which workflow to look at.
//
// Three deterministic detectors, each returning findings that carry:
//   money      the amount at stake and how it was calculated
//   evidence   the source rows (file, row, value) behind every number
//   affected   the customers, suppliers, items and documents involved,
//              walked from the entity graph
//   uncertainty what the finding assumes and what could make it wrong
// Detectors:
//   COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY  an ETA moved between two exports
//       and customer orders that were on time are now late (commitments.js,
//       the same planner the supplier-delay decision uses)
//   SALE_BELOW_COST  an open order line priced under the latest purchase cost
//   OVERDUE_COMMITMENT  promised date passed, quantity still open
// Findings are ranked by money at stake in the base currency; findings in
// another currency are listed but not added in.

const { assessSupplierDelay, planFulfilment, prepareMoves, planOneMove } = require('../decisions/commitments');

const r2 = (n) => Math.round(n * 100) / 100;

// If the customers took part shipments: the value of only the units that
// miss the promise. A line supply on record cannot cover counts in full.
function partialFigure(lines) {
  const late = (l) => (l.value == null ? 0 : l.onTimeQtyNow == null ? l.value : l.value * (1 - l.onTimeQtyNow / l.quantity));
  return {
    amountIfAccepted: r2(lines.reduce((s, l) => s + late(l), 0)),
    lines: lines.filter((l) => l.onTimeQtyNow > 0).map((l) => ({ orderId: l.orderId, onTimeQty: l.onTimeQtyNow, quantity: l.quantity })),
    basis: 'units that can still ship by the promise leave the late value; the plan itself still reserves whole lines',
  };
}

// Lookup by key, first row wins (as Array.find would).
function firstBy(rows, key) {
  const m = new Map();
  for (const r of rows) if (!m.has(r[key])) m.set(r[key], r);
  return m;
}

function delayFindings(inputs, events, { asOfDay, baseCurrency }) {
  const out = [];
  const delays = events.filter((x) => x.type === 'ETA_MOVED' && x.to > x.from);
  // Many delays (a projection from receipt history moves every open line of a
  // late supplier): the plan as it stands is made once, each delay re-plans
  // only the orders that share items with it.
  const prepared = delays.length > 1 ? prepareMoves({ asOfDay, orderLines: inputs.orderLines, stock: inputs.stock, inbound: inputs.inbound, bom: inputs.bom, buildDays: inputs.buildDays || null, buildSlots: inputs.buildSlots || null }) : null;
  const byLine = firstBy(inputs.inbound, 'purchaseLineId');
  const byOrderLine = firstBy(inputs.orderLines, 'orderLineId');
  for (const e of delays) {
    const line = byLine.get(e.lineKey);
    if (!line || !line.productId) continue;
    const a = assessSupplierDelay({
      asOfDay,
      delayedLine: { purchaseLineId: line.purchaseLineId, productId: line.productId, originalExpectedAt: e.from, expectedAt: e.to },
      orderLines: inputs.orderLines,
      stock: inputs.stock,
      inbound: inputs.inbound,
      bom: inputs.bom,
      buildDays: inputs.buildDays || null,
      buildSlots: inputs.buildSlots || null,
    }, prepared);
    if (!a.sufficientData || !a.atRisk.length) continue;
    const atRisk = a.atRisk.map((l) => ({ ...l, src: byOrderLine.get(l.orderLineId) }));
    const inBase = atRisk.filter((l) => !l.src.currency || l.src.currency === baseCurrency);
    out.push({
      type: 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY',
      title: `${line.supplier} moved ${line.poRef} by ${a.delayDays} days: ${atRisk.length} customer order line(s) that were on time are now late`,
      money: { amount: r2(inBase.reduce((s, l) => s + (l.value || 0), 0)), currency: baseCurrency, basis: 'open quantity x unit price of each order line that is on time with the earlier ETA and late with the new one', excludedOtherCurrency: atRisk.length - inBase.length },
      assessment: a,
      partialShipment: partialFigure(inBase),
      event: e,
      evidence: [
        ...e.evidence.map((x) => ({ ...x, says: `expected date ${x.value}` })),
        ...atRisk.map((l) => ({ file: l.src._table, row: l.src._row, says: `${l.orderId} for ${l.customerName}: ${l.quantity} x ${l.productName || l.productId}, promised ${l.neededBy}, ready ${l.plannedReadyAt} before the move, ${l.readyAt || 'not covered by supply on record'} after` })),
      ],
      affected: {
        supplier: line.supplier,
        purchaseLine: line.poRef,
        items: [...new Set(atRisk.map((l) => l.productName || l.productId))],
        customers: [...new Set(atRisk.map((l) => l.customerName))],
        orders: atRisk.map((l) => l.orderId),
        alreadyLateNotCounted: a.alreadyAtRisk.map((l) => l.orderId),
      },
      uncertainty: [
        'Plans allocate stock and inbound goods to the earliest promised date first, all-or-nothing per line. If the business serves orders in a different order, the affected set can differ.',
        'Stock is as stated in the item master on the export day; movements after that are not seen.',
        e.projected ? 'This date move is a projection from the supplier\'s past receipts (usual lateness), not a change the supplier has made.' : `The ETA change was observed between exports of ${e.observedBetween[0]} and ${e.observedBetween[1]}; the supplier may move it again.`,
        a.unknown.length ? `${a.unknown.length} order line(s) have no promised date or item link and were left out.` : null,
      ].filter(Boolean),
    });
  }
  return out;
}

// Several shipments moved at once. Each single-delay finding holds the other
// delays fixed, so an order that is late only because two parts slipped
// together appears in none of them (with either one restored it is still
// late, so each calls it "already at risk"). This finding compares the plan
// with every delayed line on its original date against the plan now, and
// says for each late line which single delay, if undone, would save it.
function combinedDelayFinding(inputs, events, { asOfDay, baseCurrency, singles }) {
  const moved = [];
  for (const e of events.filter((x) => x.type === 'ETA_MOVED' && x.to > x.from)) {
    const line = inputs.inbound.find((l) => l.purchaseLineId === e.lineKey);
    if (line && line.productId) moved.push({ e, line });
  }
  if (moved.length < 2) return [];
  const base = { asOfDay, orderLines: inputs.orderLines, stock: inputs.stock, inbound: inputs.inbound, bom: inputs.bom, buildDays: inputs.buildDays || null, buildSlots: inputs.buildSlots || null };
  const allBack = Object.fromEntries(moved.map((m) => [m.line.purchaseLineId, m.e.from]));
  const planned = planFulfilment({ ...base, overrides: allBack });
  const prepared = prepareMoves(base);
  const now = prepared.current;
  const ifUndone = moved.map((m) => ({ m, plan: planOneMove(prepared, m.line.productId, { [m.line.purchaseLineId]: m.e.from }) }));
  const inSingle = new Set(singles.flatMap((f) => f.assessment.atRisk.map((l) => l.orderLineId)));
  const byOrderLine = firstBy(inputs.orderLines, 'orderLineId');
  const atRisk = [];
  now.forEach((l, i) => {
    if (planned[i].status !== 'ON_TIME' || l.status === 'ON_TIME' || l.status === 'UNKNOWN') return;
    const src = byOrderLine.get(l.orderLineId) || {};
    const savedBy = ifUndone.filter((u) => u.plan[i].status === 'ON_TIME').map((u) => u.m.line.poRef);
    const unitPrice = Number(l.unitPrice);
    atRisk.push({ orderId: l.orderId, orderLineId: l.orderLineId, customerName: l.customerName, productId: l.productId, productName: l.productName, quantity: Number(l.quantity), value: Number.isFinite(unitPrice) ? r2(unitPrice * Number(l.quantity)) : null, neededBy: l.neededDay, plannedReadyAt: planned[i].readyAt, readyAt: l.readyAt, slipDays: l.slipDays, onTimeQty: l.onTimeQty, savedByUndoingOneOf: savedBy, onlyTogether: !inSingle.has(l.orderLineId), src });
  });
  if (!atRisk.length) return [];
  const inBase = atRisk.filter((l) => !l.src.currency || l.src.currency === baseCurrency);
  const together = atRisk.filter((l) => l.onlyTogether);
  return [{
    type: 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAYS_COMBINED',
    title: `${moved.length} shipments moved together: ${atRisk.length} customer order line(s) that were on time are now late${together.length ? `, ${together.length} of them only because of the combination` : ''}`,
    money: { amount: r2(inBase.reduce((s, l) => s + (l.value || 0), 0)), currency: baseCurrency, basis: 'open quantity x unit price of each order line on time with every moved shipment on its earlier date and late with all of them moved; counted once', excludedOtherCurrency: atRisk.length - inBase.length },
    events: moved.map((m) => m.e),
    assessment: { atRisk: atRisk.map(({ src, ...l }) => l) },
    partialShipment: partialFigure(inBase.map((l) => ({ ...l, onTimeQtyNow: l.onTimeQty }))),
    evidence: [
      ...moved.flatMap((m) => m.e.evidence.map((x) => ({ ...x, says: `expected date ${x.value}` }))),
      ...atRisk.map((l) => ({ file: l.src._table, row: l.src._row, says: `${l.orderId} for ${l.customerName}: promised ${l.neededBy}, ready ${l.plannedReadyAt} before the moves, ${l.readyAt || 'not covered'} after; ${l.savedByUndoingOneOf.length ? `on time again if ${l.savedByUndoingOneOf.join(' or ')} keeps its date` : 'late unless more than one shipment keeps its date'}` })),
    ],
    affected: {
      suppliers: [...new Set(moved.map((m) => m.line.supplier))],
      purchaseLines: moved.map((m) => m.line.poRef),
      customers: [...new Set(atRisk.map((l) => l.customerName))],
      orders: atRisk.map((l) => l.orderId),
      onlyTogether: together.map((l) => l.orderId),
    },
    uncertainty: [
      'Same planning rule as the single-delay findings: earliest promise first, all-or-nothing per line.',
      'Lines are counted once here; the single-delay findings can count the same line under more than one shipment.',
    ],
  }];
}

function belowCostFindings(inputs, { baseCurrency }) {
  const latest = new Map();
  for (const l of inputs.inbound) {
    if (!l.productId || l.unitCost == null) continue;
    const k = `${l.productId}|${l.currency || baseCurrency}`;
    const prev = latest.get(k);
    if (!prev || String(l.poDate || '') > String(prev.poDate || '')) latest.set(k, l);
  }
  const out = [];
  for (const o of inputs.orderLines) {
    if (!o.productId || o.unitPrice == null) continue;
    const cost = latest.get(`${o.productId}|${o.currency || baseCurrency}`);
    if (!cost || !(o.unitPrice < cost.unitCost)) continue;
    const leak = r2((cost.unitCost - o.unitPrice) * o.quantity);
    out.push({
      type: 'SALE_BELOW_COST',
      title: `${o.orderId} for ${o.customerName} sells ${o.productName || o.sku} at ${o.unitPrice}, below the latest purchase cost ${cost.unitCost}`,
      money: { amount: o.currency && o.currency !== baseCurrency ? 0 : leak, currency: baseCurrency, basis: '(latest purchase unit cost - order unit price) x open quantity', excludedOtherCurrency: o.currency && o.currency !== baseCurrency ? 1 : 0 },
      evidence: [
        { file: o._table, row: o._row, says: `${o.orderId}: ${o.quantity} open at ${o.unitPrice}` },
        { file: cost._table, row: cost._row, says: `${cost.poRef} (${cost.poDate || 'date not stated'}): unit cost ${cost.unitCost}` },
      ],
      affected: { customers: [o.customerName], orders: [o.orderId], items: [o.productName || o.sku], supplier: cost.supplier },
      uncertainty: [
        'Compares against the most recent purchase line only; older stock may have been bought cheaper.',
        'Freight, duties and discounts that are not in the files are not counted.',
        'A deliberate loss-leader or a contract price would also show here; confirm before acting.',
      ],
    });
  }
  return out;
}

function overdueFindings(inputs, { asOfDay, baseCurrency }) {
  return inputs.orderLines.filter((o) => o.neededBy && o.neededBy < asOfDay).map((o) => ({
    type: 'OVERDUE_COMMITMENT',
    title: `${o.orderId} for ${o.customerName} was promised for ${o.neededBy} and ${o.quantity} is still open`,
    money: { amount: o.unitPrice == null || (o.currency && o.currency !== baseCurrency) ? 0 : r2(o.unitPrice * o.quantity), currency: baseCurrency, basis: 'open quantity x unit price (revenue not yet invoiced, not a loss)' },
    evidence: [{ file: o._table, row: o._row, says: `promised ${o.neededBy}, ${o.quantity} open` }],
    affected: { customers: [o.customerName], orders: [o.orderId], items: [o.productName || o.sku] },
    uncertainty: ['The export may lag dispatches; the line may already have left the warehouse.'],
  }));
}

/**
 * Run every detector. inputs: materialize.plannerInputs(); events:
 * materialize.snapshotEvents(). Returns findings, largest money first.
 */
function discoverExceptions(inputs, events, { asOfDay, baseCurrency = 'INR' } = {}) {
  const singles = delayFindings(inputs, events, { asOfDay, baseCurrency });
  const findings = [
    ...singles,
    ...combinedDelayFinding(inputs, events, { asOfDay, baseCurrency, singles }),
    ...belowCostFindings(inputs, { baseCurrency }),
    ...overdueFindings(inputs, { asOfDay, baseCurrency }),
  ];
  findings.sort((a, b) => b.money.amount - a.money.amount);
  findings.forEach((f, i) => { f.rank = i + 1; f.evidenceComplete = f.evidence.length > 0 && f.evidence.every((e) => e.file && e.row); });
  return findings;
}

module.exports = { discoverExceptions, delayFindings, combinedDelayFinding, belowCostFindings, overdueFindings };

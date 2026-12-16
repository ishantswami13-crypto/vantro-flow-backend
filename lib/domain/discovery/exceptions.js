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

const { assessSupplierDelay } = require('../decisions/commitments');

const r2 = (n) => Math.round(n * 100) / 100;

function delayFindings(inputs, events, { asOfDay, baseCurrency }) {
  const out = [];
  for (const e of events.filter((x) => x.type === 'ETA_MOVED' && x.to > x.from)) {
    const line = inputs.inbound.find((l) => l.purchaseLineId === e.lineKey);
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
    });
    if (!a.sufficientData || !a.atRisk.length) continue;
    const atRisk = a.atRisk.map((l) => ({ ...l, src: inputs.orderLines.find((o) => o.orderLineId === l.orderLineId) }));
    const inBase = atRisk.filter((l) => !l.src.currency || l.src.currency === baseCurrency);
    out.push({
      type: 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY',
      title: `${line.supplier} moved ${line.poRef} by ${a.delayDays} days: ${atRisk.length} customer order line(s) that were on time are now late`,
      money: { amount: r2(inBase.reduce((s, l) => s + (l.value || 0), 0)), currency: baseCurrency, basis: 'open quantity x unit price of each order line that is on time with the earlier ETA and late with the new one', excludedOtherCurrency: atRisk.length - inBase.length },
      assessment: a,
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
        `The ETA change was observed between exports of ${e.observedBetween[0]} and ${e.observedBetween[1]}; the supplier may move it again.`,
        a.unknown.length ? `${a.unknown.length} order line(s) have no promised date or item link and were left out.` : null,
      ].filter(Boolean),
    });
  }
  return out;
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
  const findings = [
    ...delayFindings(inputs, events, { asOfDay, baseCurrency }),
    ...belowCostFindings(inputs, { baseCurrency }),
    ...overdueFindings(inputs, { asOfDay, baseCurrency }),
  ];
  findings.sort((a, b) => b.money.amount - a.money.amount);
  findings.forEach((f, i) => { f.rank = i + 1; f.evidenceComplete = f.evidence.length > 0 && f.evidence.every((e) => e.file && e.row); });
  return findings;
}

module.exports = { discoverExceptions, delayFindings, belowCostFindings, overdueFindings };

// FILE: lib/domain/discovery/promiseBoard.js
// Every open customer promise, as the plan stands today: broken, tight or
// safe, how many days of margin it has, and which purchase orders it waits
// on. The owner's first question before any supplier news: "which promises
// can I keep?"
//
// Same planner as the delay findings (commitments.planFulfilment: earliest
// promise first, all-or-nothing per line, build days and slots as given).
//   BROKEN       ready after the promise
//   NOT_COVERED  stock and open purchase orders on record cannot cover it
//   TIGHT        ready on or before the promise with tightDays or fewer to spare
//   SAFE         more margin than that
//   UNKNOWN      no promise date or no item link
// Pure: no database, no network, no model.

const { planFulfilment, daysBetween } = require('../decisions/commitments');

const r2 = (n) => Math.round(n * 100) / 100;
const ORDER = { BROKEN: 0, NOT_COVERED: 1, TIGHT: 2, SAFE: 3, UNKNOWN: 4 };

// priority (optional): the planner's ranking ahead of earliest promise, for
// "what if these customers were served first".
function promiseBoard(inputs, { asOfDay, tightDays = 3, baseCurrency = null, priority = null } = {}) {
  const plan = planFulfilment({ asOfDay, orderLines: inputs.orderLines, stock: inputs.stock, inbound: inputs.inbound, bom: inputs.bom, buildDays: inputs.buildDays || null, buildSlots: inputs.buildSlots || null, priority });
  const byLine = new Map(inputs.inbound.map((l) => [l.purchaseLineId, l]));
  const lines = plan.map((p) => {
    const slack = p.readyAt && p.neededDay ? daysBetween(p.readyAt, p.neededDay) : null;
    let state;
    if (p.status === 'UNKNOWN') state = 'UNKNOWN';
    else if (p.status === 'NOT_COVERED') state = 'NOT_COVERED';
    else if (p.status === 'LATE') state = 'BROKEN';
    else state = slack <= tightDays ? 'TIGHT' : 'SAFE';
    const price = Number(p.unitPrice);
    return {
      orderId: p.orderId, orderLineId: p.orderLineId, customerName: p.customerName, productName: p.productName || p.productId, quantity: Number(p.quantity),
      value: Number.isFinite(price) && p.unitPrice != null ? r2(price * Number(p.quantity)) : null, currency: p.currency || baseCurrency,
      neededBy: p.neededDay, readyAt: p.readyAt, slackDays: slack, state,
      onTimeQty: p.onTimeQty,
      shortfalls: (p.shortfalls || []).map((x) => { const pr = (inputs.products || []).find((y) => String(y.id) === String(x.itemId)); return { ...x, item: pr ? (pr.sku || pr.name) : String(x.itemId) }; }),
      waitsOn: Object.entries(p.fromPurchaseLines || {}).map(([id, qty]) => { const l = byLine.get(id) || {}; return { poRef: l.poRef || id, supplier: l.supplier || null, qty, expectedAt: l.expectedAt ? String(l.expectedAt).slice(0, 10) : null }; }),
    };
  }).sort((a, b) => ORDER[a.state] - ORDER[b.state] || ((a.slackDays ?? 1e9) - (b.slackDays ?? 1e9)) || String(a.neededBy).localeCompare(String(b.neededBy)));
  const totals = {};
  for (const l of lines) {
    const t = totals[l.state] || (totals[l.state] = { lines: 0, value: 0, otherCurrencyLines: 0 });
    t.lines += 1;
    if (l.value != null && (!baseCurrency || !l.currency || l.currency === baseCurrency)) t.value = r2(t.value + l.value);
    else if (l.value != null) t.otherCurrencyLines += 1;
  }
  return { asOfDay, tightDays, lines, totals };
}

module.exports = { promiseBoard };

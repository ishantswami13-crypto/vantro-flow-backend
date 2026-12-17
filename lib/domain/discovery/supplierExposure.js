// FILE: lib/domain/discovery/supplierExposure.js
// If one supplier stopped delivering: which customer orders that are on
// time now would become late or uncovered, and how much they are worth.
// The question a buyer asks before leaning harder on a supplier, and the
// one a risk review asks of every supplier at once.
//
// Same planner as the promise check (commitments.planFulfilment). Each
// supplier's open PO lines are taken out, and only the orders that share
// items with those lines are planned again (commitments.supplyGroups):
// the rest cannot change. An item is "sole-sourced" here when every open
// PO line for it is from that supplier; stock on hand still counts.
// Pure: no database, no network, no model.

const { planFulfilment, prepareMoves } = require('../decisions/commitments');
const { normalizeName } = require('../ingestion/entityResolution');

const r2 = (n) => Math.round(n * 100) / 100;
const keyOf = (s) => normalizeName(s || '') || String(s || '').toLowerCase();

function supplierExposure(inputs, { asOfDay, baseCurrency = null } = {}) {
  const base = { asOfDay, orderLines: inputs.orderLines, stock: inputs.stock, inbound: inputs.inbound, bom: inputs.bom, buildDays: inputs.buildDays || null, buildSlots: inputs.buildSlots || null };
  const { current, groups } = prepareMoves(base);
  const open = (l) => l.productId && Number(l.quantity) - Number(l.receivedQuantity || 0) > 0;
  const bySupplier = new Map();
  for (const l of inputs.inbound) {
    if (!open(l) || !l.supplier) continue;
    const k = keyOf(l.supplier);
    if (!bySupplier.has(k)) bySupplier.set(k, { supplier: l.supplier, lines: [] });
    bySupplier.get(k).lines.push(l);
  }
  const sourcesOf = new Map(); // productId -> set of supplier keys with open lines
  for (const l of inputs.inbound) {
    if (!open(l) || !l.supplier) continue;
    const p = String(l.productId);
    if (!sourcesOf.has(p)) sourcesOf.set(p, new Set());
    sourcesOf.get(p).add(keyOf(l.supplier));
  }
  const products = new Map((inputs.products || []).map((p) => [String(p.id), p]));
  const out = [];
  for (const [k, s] of bySupplier) {
    const gone = new Set(s.lines);
    const after = current.slice();
    const touched = new Set(s.lines.map((l) => groups.groupOf(l.productId)).filter(Boolean));
    for (const g of touched) {
      const gl = groups.lines.get(g) || [];
      const sub = planFulfilment({ ...base, orderLines: gl.map((x) => x.line), stock: groups.stock.get(g) || [], inbound: (groups.inbound.get(g) || []).filter((l) => !gone.has(l)) });
      gl.forEach((x, j) => { after[x.i] = sub[j]; });
    }
    const orders = [];
    current.forEach((now, i) => {
      if (now.status !== 'ON_TIME' || after[i].status === 'ON_TIME') return;
      const price = Number(now.unitPrice);
      orders.push({
        orderId: now.orderId, orderLineId: now.orderLineId, customerName: now.customerName, productName: now.productName || now.productId,
        value: Number.isFinite(price) && now.unitPrice != null ? r2(price * Number(now.quantity)) : null, currency: now.currency || baseCurrency,
        neededBy: now.neededDay, readyAt: after[i].readyAt || null, status: after[i].status,
      });
    });
    const inBase = (o) => o.value != null && (!baseCurrency || !o.currency || o.currency === baseCurrency);
    const items = [...new Set(s.lines.map((l) => String(l.productId)))];
    out.push({
      supplier: s.supplier, key: k,
      openLines: s.lines.length, poRefs: [...new Set(s.lines.map((l) => l.poRef))],
      orders, value: r2(orders.filter(inBase).reduce((x, o) => x + o.value, 0)),
      otherCurrencyLines: orders.filter((o) => o.value != null && !inBase(o)).length,
      customers: [...new Set(orders.map((o) => o.customerName))],
      soleSourceItems: items.filter((p) => sourcesOf.get(p).size === 1).map((p) => { const pr = products.get(p); return pr ? (pr.sku || pr.name || p) : p; }),
    });
  }
  return out.sort((a, b) => b.value - a.value || b.orders.length - a.orders.length || a.supplier.localeCompare(b.supplier));
}

module.exports = { supplierExposure };

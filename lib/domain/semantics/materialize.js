// FILE: lib/domain/semantics/materialize.js
// Confirmed meaning -> records, through the importer's own validators.
//
// The mapping comes from the model (model.toImportMapping); rows are then
// validated and normalised by the same functions the production import uses
// (operationalImport.validateMapping / normalizeRows and
// masterDataImport.normalizeMaster), so a discovered mapping is held to
// exactly the rules a hand-made one is. Products are linked by exact SKU,
// then exact normalised name, never fuzzily (as resolveProducts does).
//
// Also builds the entity graph (customers, suppliers, items, orders, purchase
// lines and the edges between them, each with its source row) and the
// business events between two snapshots of the same file.

const op = require('../operations/operationalImport');
const { normalizeMaster } = require('../operations/masterDataImport');
const { normalizeName } = require('../ingestion/entityResolution');
const { toImportMapping, current } = require('./model');
const { splitDrCr } = require('./profile');

// A mapped column whose every amount carries the same Tally side (all "Dr"
// or all "Cr") is read without the suffix. A column that mixes sides is left
// as written, so the importer refuses the suffixed rows instead of guessing
// a sign. Only columns the mapping uses are touched, and only after the
// model allowed the mapping (a Dr/Cr money column always needs a person).
function withoutUniformDrCr(raw, mapping) {
  const used = new Set(Object.values(mapping));
  const strip = [];
  raw.headers.forEach((h, i) => {
    if (!used.has(h)) return;
    const vals = raw.rows.map((r) => String(r[i] == null ? '' : r[i]).trim()).filter((v) => v);
    const sides = new Set(vals.map((v) => splitDrCr(v).side));
    if (vals.length && sides.size === 1 && !sides.has(null)) strip.push(i);
  });
  if (!strip.length) return { raw, stripped: [] };
  const rows = raw.rows.map((r) => r.map((v, i) => (strip.includes(i) ? splitDrCr(v).value : v)));
  return { raw: { ...raw, rows }, stripped: strip.map((i) => raw.headers[i]) };
}

function validated(model, table, raw0, { strict, currency, asOfMs }) {
  const m = toImportMapping(model, table.name, { strict });
  if (!m.ok) return { ok: false, kind: m.kind, blockedBy: m.blockedBy };
  const { raw } = withoutUniformDrCr(raw0, m.mapping);
  const v = op.validateMapping(m.kind, raw.headers, { mapping: m.mapping, dateOrders: m.dateOrders, sourceSystem: 'Discovered import', currency, stockFollows: 'EXTERNAL' }, raw.rows);
  if (!v.ok) return { ok: false, kind: m.kind, errors: v.errors };
  const norm = (m.kind === 'products' || m.kind === 'components')
    ? normalizeMaster(m.kind, raw.headers, raw.rows, v)
    : op.normalizeRows(m.kind, raw.headers, raw.rows, v, { asOf: asOfMs });
  return { ok: true, kind: m.kind, v, provisional: m.provisional, ...norm };
}

/**
 * tables: the raw files given to discover(). Returns canonical records keyed
 * by kind, plus rejected rows and anything that blocked a table.
 * opts: { strict = true, currency = 'INR', asOfDay }
 */
function materialize(model, tables, { strict = true, currency = 'INR', asOfDay = null } = {}) {
  const asOfMs = asOfDay ? Date.parse(`${asOfDay}T00:00:00Z`) : Date.now();
  const out = { products: [], components: [], orders: [], purchase_lines: [], rejected: [], duplicates: [], blocked: [], provisional: [], sources: {}, excluded: [] };
  const cur = current(model);
  for (const t of tables) {
    // A person said this file is none of the lists the workflow reads (a
    // summary, a note): it is left out, and does not block the other files.
    const role = cur.get(`role:${t.name}`);
    if (role && role.status === 'REJECTED') { out.excluded.push(t.name); continue; }
    const r = validated(model, t, t, { strict, currency, asOfMs });
    if (!r.ok) { out.blocked.push({ table: t.name, kind: r.kind, blockedBy: r.blockedBy || [], errors: r.errors || [] }); continue; }
    out.sources[r.kind] = t.name;
    for (const rec of r.records) out[r.kind].push({ ...rec, _table: t.name });
    for (const x of r.rejected) out.rejected.push({ table: t.name, ...x });
    // Rows identical to an earlier row are counted once by the importer; kept so a report can say so.
    const dup = r.warnings && r.warnings.duplicateRow;
    if (dup && dup.count) out.duplicates.push({ table: t.name, kind: r.kind, count: dup.count, rows: dup.rows });
    out.provisional.push(...r.provisional);
  }
  return out;
}

function productIndex(products) {
  const bySku = new Map();
  const byName = new Map();
  for (const p of products) {
    const id = p.sku ? `sku:${op.keyOf(p.sku)}` : `name:${normalizeName(p.name)}`;
    p.id = id;
    if (p.sku) bySku.set(op.keyOf(p.sku), p);
    byName.set(normalizeName(p.name), p);
  }
  const resolve = (sku, name) => (sku && bySku.get(op.keyOf(sku))) || (name && byName.get(normalizeName(name))) || null;
  return { resolve };
}

/** Planner inputs (commitments.js shapes) from materialized records. */
function plannerInputs(rec) {
  const { resolve } = productIndex(rec.products);
  const stock = rec.products.filter((p) => p.onHand != null).map((p) => ({ productId: p.id, onHand: Number(p.onHand) }));
  const bom = [];
  for (const c of rec.components) {
    const fin = resolve(c.fin.sku, c.fin.name);
    const com = resolve(c.com.sku, c.com.name);
    if (fin && com) bom.push({ finished_product_id: fin.id, component_product_id: com.id, quantity_per_unit: Number(c.qty) });
  }
  const unlinked = [];
  // Lines the export itself marks closed or cancelled are not supply or demand.
  // Kept in `closed` so a report can name them.
  const closed = [];
  const poOpen = (l) => { if (l.status === 'closed' || l.status === 'cancelled') { closed.push({ table: l._table, row: l._row, ref: l.docRef, kind: 'purchase_lines', status: l.status }); return false; } return true; };
  const soOpen = (o) => { if (op.CLOSED_ORDER_STATUSES.has(o.status)) { closed.push({ table: o._table, row: o._row, ref: o.docRef, kind: 'orders', status: o.status }); return false; } return true; };
  const inbound = rec.purchase_lines.filter(poOpen).map((l) => {
    const p = resolve(l.sku, l.productName);
    if (!p) unlinked.push({ table: l._table, row: l._row, ref: l.docRef });
    return { purchaseLineId: l.lineKey, productId: p ? p.id : null, quantity: Number(l.quantity), receivedQuantity: Number(l.received || 0), expectedAt: l.dueDate, supplier: l.party, poRef: l.docRef, unitCost: l.price == null ? null : Number(l.price), currency: l.currency, poDate: l.docDate, sku: l.sku, itemName: l.productName, _row: l._row, _table: l._table };
  });
  const orderLines = rec.orders.filter(soOpen).map((o) => {
    const p = resolve(o.sku, o.productName);
    if (!p) unlinked.push({ table: o._table, row: o._row, ref: o.docRef });
    const open = o.outstanding != null ? Number(o.outstanding) : Number(o.quantity);
    return { orderId: o.docRef, orderLineId: o.lineKey, customerName: o.party, customerId: `name:${normalizeName(o.party)}`, productId: p ? p.id : null, productName: p ? p.name : o.productName, sku: o.sku, quantity: open, unitPrice: o.price == null ? null : Number(o.price), currency: o.currency, neededBy: o.dueDate, orderDate: o.docDate, _row: o._row, _table: o._table };
  }).filter((o) => o.quantity > 0);
  return { stock, bom, inbound, orderLines, products: rec.products, unlinked, ...(closed.length ? { closedByStatus: closed } : {}) };
}

/** Entity graph with provenance. */
function buildGraph(inputs) {
  const nodes = new Map();
  const edges = [];
  const node = (id, type, label, source) => { if (!nodes.has(id)) nodes.set(id, { id, type, label, sources: [] }); if (source) nodes.get(id).sources.push(source); return id; };
  for (const p of inputs.products) node(`item:${p.id}`, 'item', p.name, { table: p._table, row: p._row });
  for (const b of inputs.bom) edges.push({ from: `item:${b.finished_product_id}`, to: `item:${b.component_product_id}`, type: 'BUILT_FROM', qty: b.quantity_per_unit });
  for (const l of inputs.inbound) {
    const s = node(`supplier:${normalizeName(l.supplier)}`, 'supplier', l.supplier);
    const pl = node(`po_line:${l.purchaseLineId}`, 'purchase_line', `${l.poRef}`, { table: l._table, row: l._row });
    edges.push({ from: s, to: pl, type: 'SUPPLIES' });
    if (l.productId) edges.push({ from: pl, to: `item:${l.productId}`, type: 'DELIVERS' });
  }
  for (const o of inputs.orderLines) {
    const c = node(`customer:${o.customerId.slice(5)}`, 'customer', o.customerName);
    const ol = node(`order_line:${o.orderLineId}`, 'order_line', o.orderId, { table: o._table, row: o._row });
    edges.push({ from: c, to: ol, type: 'ORDERED' });
    if (o.productId) edges.push({ from: ol, to: `item:${o.productId}`, type: 'NEEDS' });
  }
  return { nodes: [...nodes.values()], edges };
}

/**
 * Business events between two snapshots of the purchase lines, matched by
 * the importer's line identity. Returns ETA_MOVED and RECEIVED events with
 * the before/after rows as evidence.
 */
function snapshotEvents(beforeLines, afterLines, { beforeDay, afterDay, file }) {
  const byKey = new Map(beforeLines.map((l) => [l.lineKey, l]));
  const events = [];
  for (const a of afterLines) {
    const b = byKey.get(a.lineKey);
    if (!b) { events.push({ type: 'LINE_ADDED', lineKey: a.lineKey, at: afterDay, evidence: [{ file, snapshot: afterDay, row: a._row }] }); continue; }
    if (a.dueDate && b.dueDate && a.dueDate !== b.dueDate) {
      events.push({ type: 'ETA_MOVED', lineKey: a.lineKey, poRef: a.docRef, supplier: a.party, sku: a.sku, from: b.dueDate, to: a.dueDate, observedBetween: [beforeDay, afterDay],
        evidence: [{ file, snapshot: beforeDay, row: b._row, value: b.dueDate }, { file, snapshot: afterDay, row: a._row, value: a.dueDate }] });
    }
    if (Number(a.received || 0) > Number(b.received || 0)) {
      events.push({ type: 'RECEIVED', lineKey: a.lineKey, poRef: a.docRef, qty: Number(a.received) - Number(b.received || 0), observedBetween: [beforeDay, afterDay], evidence: [{ file, snapshot: beforeDay, row: b._row }, { file, snapshot: afterDay, row: a._row }] });
    }
  }
  return events;
}

module.exports = { withoutUniformDrCr, materialize, plannerInputs, buildGraph, snapshotEvents };

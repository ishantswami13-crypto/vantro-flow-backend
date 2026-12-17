// FILE: lib/domain/discovery/supplierReliability.js
// Supplier track record from a receipt history (GRN or PO receipt export):
// who slips, how often and by how much, and what would happen to open
// customer orders if each supplier slipped on its open lines the way it
// usually does. Pure: no database, no network, no model.
//
// Reading
//   Columns are found by exact header name from the lists below (English and
//   Chinese ERP headers), or named by the person (columns option). Nothing is
//   guessed from values: a file whose supplier, promised or received column
//   cannot be found is refused with the headers it has.
//   Day/month order is decided per date column with detectDateOrder; a column
//   whose values contradict each other is refused.
// Track record (per supplier, received lines only)
//   lateness = received date - promised date, in days (negative = early)
//   on-time share = share with lateness <= 0
//   median and p80 lateness use the nearest-rank method on the raw values
//   A supplier with fewer than minReceipts (5) receipts gets no prediction.
// Projection ("if suppliers slip as usual")
//   For each open inbound line whose supplier has a prediction and p80 > 0,
//   the expected date moves by p80 days. The moves become ETA_MOVED events
//   and go through the same exception detectors the export comparison uses
//   (single-delay and combined findings). Lines already past their date are
//   left alone: the planner already treats them as overdue.

const { normHeader, detectDateOrder, parseDateWithOrder } = require('../decisions/ledgerImport');
const { normalizeName } = require('../ingestion/entityResolution');
const { discoverExceptions } = require('./exceptions');

const dayMs = 86400000;
const isoOf = (t) => new Date(t).toISOString().slice(0, 10);
const addDays = (day, n) => isoOf(Date.parse(`${String(day).slice(0, 10)}T00:00:00Z`) + n * dayMs);

const ALIASES = {
  supplier: ['supplier', 'supplier name', 'vendor', 'vendor name', 'party', 'party name', 'creditor', 'supplier code', 'vendor code', '供應商', '供应商', '廠商', '厂商', '供應商名稱', '供应商名称', '廠商名稱', '厂商名称'],
  po: ['po', 'po no', 'po number', 'po ref', 'po reference', 'purchase order', 'purchase order no', 'order no', 'voucher no', '採購單號', '采购单号', '採購單', '采购订单号'],
  sku: ['sku', 'item code', 'part no', 'part number', 'material', 'material code', 'stock item', '料號', '料号', '品號', '品号', '物料編碼', '物料编码'],
  promised: ['promised', 'promised date', 'due', 'due date', 'expected', 'expected date', 'eta', 'delivery date', 'required date', 'need by', 'need by date', 'confirmed date', '預交日', '預計交貨日', '预计交货日', '交期', '預定交貨日', '约定交货日', '承諾交期', '承诺交期'],
  received: ['received', 'received date', 'receipt date', 'grn date', 'goods received date', 'mrn date', 'actual date', 'actual receipt date', 'arrival date', 'inward date', '收貨日', '收貨日期', '收货日期', '進貨日期', '进货日期', '入庫日期', '入库日期', '到貨日', '到货日期'],
};
const REQUIRED = ['supplier', 'promised', 'received'];

function nearestRank(sorted, p) {
  if (!sorted.length) return null;
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
}

/**
 * Find the columns. columns: { field: header } from the person overrides the
 * alias lists. Returns { ok, columns: { field: index }, headers } or
 * { ok: false, error }.
 */
function findColumns(headers, columns = {}) {
  const norm = headers.map(normHeader);
  const out = {};
  for (const field of Object.keys(ALIASES)) {
    if (columns[field]) {
      const i = norm.indexOf(normHeader(columns[field]));
      if (i < 0) return { ok: false, error: `column "${columns[field]}" given for ${field} is not in the file (headers: ${headers.join(', ')})` };
      out[field] = i;
      continue;
    }
    const hits = norm.map((h, i) => (ALIASES[field].includes(h) ? i : -1)).filter((i) => i >= 0);
    if (hits.length > 1) return { ok: false, error: `more than one column could be the ${field} date or name (${hits.map((i) => headers[i]).join(', ')}); name it with --history-columns ${field}=<header>` };
    if (hits.length) out[field] = hits[0];
  }
  const missing = REQUIRED.filter((f) => out[f] == null);
  if (missing.length) return { ok: false, error: `could not find the ${missing.join(', ')} column(s) (headers: ${headers.join(', ')}); name them with --history-columns ${missing.map((f) => `${f}=<header>`).join(',')}` };
  return { ok: true, columns: out };
}

/**
 * Read a receipt history table { name, headers, rows }.
 * Returns { ok, file, columns, dateOrders, receipts, notReceived, rejected } or { ok: false, error }.
 */
function readHistory(table, { columns = {} } = {}) {
  const found = findColumns(table.headers, columns);
  if (!found.ok) return found;
  const c = found.columns;
  const dateOrders = {};
  for (const f of ['promised', 'received']) {
    const d = detectDateOrder(table.rows.map((r) => r[c[f]]));
    if (d.verdict === 'CONFLICT') return { ok: false, error: `${table.headers[c[f]]}: ${d.reason}; the day/month order cannot be read` };
    dateOrders[f] = { header: table.headers[c[f]], order: d.order, verdict: d.verdict, reason: d.reason };
  }
  const receipts = [];
  const rejected = [];
  let notReceived = 0;
  table.rows.forEach((r, i) => {
    const row = i + 2; // header is row 1
    const supplier = String(r[c.supplier] == null ? '' : r[c.supplier]).trim();
    const promisedRaw = r[c.promised];
    const receivedRaw = r[c.received];
    if (!supplier && !String(promisedRaw || '').trim() && !String(receivedRaw || '').trim()) return; // blank line
    if (!supplier) { rejected.push({ row, reason: 'no supplier' }); return; }
    const promised = parseDateWithOrder(promisedRaw, dateOrders.promised.order);
    if (promised == null) { rejected.push({ row, reason: `promised date "${promisedRaw == null ? '' : promisedRaw}" not readable` }); return; }
    if (receivedRaw == null || !String(receivedRaw).trim()) { notReceived += 1; return; }
    const received = parseDateWithOrder(receivedRaw, dateOrders.received.order);
    if (received == null) { rejected.push({ row, reason: `received date "${receivedRaw}" not readable` }); return; }
    receipts.push({
      supplier, key: normalizeName(supplier) || supplier.toLowerCase(), row,
      po: c.po != null ? String(r[c.po] == null ? '' : r[c.po]).trim() || null : null,
      sku: c.sku != null ? String(r[c.sku] == null ? '' : r[c.sku]).trim() || null : null,
      promised: isoOf(promised), received: isoOf(received), lateDays: Math.round((received - promised) / dayMs),
    });
  });
  return { ok: true, file: table.name, columns: Object.fromEntries(Object.entries(c).map(([f, i]) => [f, table.headers[i]])), dateOrders, receipts, notReceived, rejected };
}

// Whether a supplier has been getting later (or earlier): its most recent
// receipts (the last third, at least minReceipts) against the ones before,
// by received date. Said only with enough receipts on both sides and a
// change of 3 days or more in the typical (median) lateness.
const TREND_DAYS = 3;
function lately(receipts, minReceipts) {
  const byDay = [...receipts].sort((a, b) => (a.received < b.received ? -1 : a.received > b.received ? 1 : a.row - b.row));
  const k = Math.max(minReceipts, Math.ceil(byDay.length / 3));
  if (byDay.length < k + minReceipts) return { trend: null };
  const at = (arr, q) => nearestRank(arr.map((r) => r.lateDays).sort((a, b) => a - b), q);
  const recent = byDay.slice(-k);
  const before = byDay.slice(0, -k);
  const r = { receipts: recent.length, since: recent[0].received, medianLateDays: at(recent, 0.5), p80LateDays: at(recent, 0.8) };
  const b = { receipts: before.length, medianLateDays: at(before, 0.5), p80LateDays: at(before, 0.8) };
  // Both the typical and the 80% lateness must move the same way: one
  // moving alone is noise in a few dozen receipts.
  const dm = r.medianLateDays - b.medianLateDays;
  const dp = r.p80LateDays - b.p80LateDays;
  const trend = dm >= TREND_DAYS && dp >= TREND_DAYS ? 'LATER' : dm <= -TREND_DAYS && dp <= -TREND_DAYS ? 'EARLIER' : null;
  return { trend, recent: r, before: b };
}

/** Per-supplier statistics. minReceipts: fewest receipts that allow a prediction. */
function trackRecord(receipts, { minReceipts = 5 } = {}) {
  const by = new Map();
  for (const r of receipts) {
    if (!by.has(r.key)) by.set(r.key, { supplier: r.supplier, key: r.key, lateDays: [], rows: [] });
    const s = by.get(r.key);
    s.lateDays.push(r.lateDays);
    s.rows.push(r.row);
    s.dated = s.dated || [];
    s.dated.push(r);
  }
  return [...by.values()].map((s) => {
    const sorted = [...s.lateDays].sort((a, b) => a - b);
    const n = sorted.length;
    const onTime = sorted.filter((x) => x <= 0).length;
    const lt = lately(s.dated, minReceipts);
    const p80 = nearestRank(sorted, 0.8);
    // What a projection uses: the 80% lateness, or the recent one when the
    // supplier has been getting later (the older record would understate it).
    // Getting earlier does not shorten it: one good run is not yet a habit.
    const later = lt.trend === 'LATER';
    return {
      ...lt,
      usualLateDays: later ? lt.recent.p80LateDays : p80,
      usualBasis: later ? `80% of its last ${lt.recent.receipts} receipts (since ${lt.recent.since}), later than before` : `80% of ${n} past receipts`,
      supplier: s.supplier, key: s.key, receipts: n,
      onTimeShare: Math.round((onTime / n) * 1000) / 1000,
      lateCount: n - onTime,
      medianLateDays: nearestRank(sorted, 0.5),
      p80LateDays: nearestRank(sorted, 0.8),
      maxLateDays: sorted[n - 1],
      predicts: n >= minReceipts,
      basis: n >= minReceipts ? `${n} receipts` : `only ${n} receipt(s); ${minReceipts} needed before predicting`,
      rows: s.rows,
    };
  }).sort((a, b) => (b.p80LateDays - a.p80LateDays) || a.supplier.localeCompare(b.supplier));
}

/**
 * What happens to open orders if each supplier slips by its usual (p80)
 * lateness on its open lines. inputs: plannerInputs shape. Returns
 * { moved, events, findings, unmatchedSuppliers }. skipPoRefs: POs whose
 * date was already changed by the person; they keep that date.
 */
function projectUsualSlips(inputs, record, { asOfDay, baseCurrency, historyFile = 'history', skipPoRefs = new Set() }) {
  const byKey = new Map(record.map((s) => [s.key, s]));
  const moved = [];
  const unmatched = new Set();
  const inbound = inputs.inbound.map((l) => {
    const key = normalizeName(l.supplier || '') || String(l.supplier || '').toLowerCase();
    const s = byKey.get(key);
    if (skipPoRefs.has(l.poRef)) return l;
    if (!s) { if (l.supplier) unmatched.add(l.supplier); return l; }
    const open = Number(l.quantity) - Number(l.receivedQuantity || 0);
    if (!s.predicts || !(s.usualLateDays > 0) || !(open > 0) || !l.expectedAt || String(l.expectedAt).slice(0, 10) < asOfDay) return l;
    const from = String(l.expectedAt).slice(0, 10);
    const to = addDays(from, s.usualLateDays);
    moved.push({ line: l, track: s, from, to });
    return { ...l, expectedAt: to };
  });
  const events = moved.map((m) => ({
    type: 'ETA_MOVED', projected: true, lineKey: m.line.purchaseLineId, poRef: m.line.poRef, supplier: m.line.supplier, from: m.from, to: m.to,
    observedBetween: null,
    evidence: [
      { file: m.line._table, row: m.line._row, value: m.from },
      { file: historyFile, row: m.track.rows[0], rows: m.track.rows, value: m.to, says: `${m.track.supplier} delivered ${m.track.usualLateDays} or fewer days late on ${m.track.usualBasis}` },
    ],
  }));
  const all = events.length ? discoverExceptions({ ...inputs, inbound }, events, { asOfDay, baseCurrency }) : [];
  const findings = all.filter((f) => f.type === 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY' || f.type === 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAYS_COMBINED');
  return { moved: moved.map((m) => ({ poRef: m.line.poRef, supplier: m.line.supplier, from: m.from, to: m.to, byDays: m.track.usualLateDays, ...(m.track.trend === 'LATER' ? { recentlyLater: true } : {}) })), events, findings, unmatchedSuppliers: [...unmatched] };
}

module.exports = { ALIASES, findColumns, readHistory, trackRecord, projectUsualSlips, nearestRank };

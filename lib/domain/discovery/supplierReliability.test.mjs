// Supplier track record from a receipt history, and what open orders look like
// if each supplier slips as usual. SYNTHETIC, hand-worked.
// Run: node lib/domain/discovery/supplierReliability.test.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { readHistory, trackRecord, projectUsualSlips, findColumns, nearestRank } = require('./supplierReliability.js');

let passed = 0;
function check(name, fn) { fn(); passed += 1; console.log(`ok ${name}`); }

// Arcwell: lateness 0, 2, 3, 7, 9, 12 days (six receipts, day/month dates,
// 13/11 proves the order). Median = 3rd of 6 = 3; p80 = ceil(4.8) = 5th = 9.
// Lumina: four receipts 10 days late each (too few to predict).
// Guardline: five receipts, all early or on time (p80 <= 0).
const history = {
  name: 'grn-history.csv',
  headers: ['GRN No', 'PO No', 'Vendor', 'Part No', 'Due Date', 'GRN Date'],
  rows: [
    ['G1', 'PO-1', 'Arcwell Robotics', 'ROB', '01/11/2026', '01/11/2026'],
    ['G2', 'PO-2', 'Arcwell Robotics', 'ROB', '05/11/2026', '07/11/2026'],
    ['G3', 'PO-3', 'Arcwell Robotics Pvt. Ltd.', 'ROB', '10/11/2026', '13/11/2026'],
    ['G4', 'PO-4', 'Arcwell Robotics', 'ROB', '12/11/2026', '19/11/2026'],
    ['G5', 'PO-5', 'Arcwell Robotics', 'ROB', '15/11/2026', '24/11/2026'],
    ['G6', 'PO-6', 'Arcwell Robotics', 'ROB', '18/11/2026', '30/11/2026'],
    ['G7', 'PO-7', 'Lumina Vision', 'CAM', '01/11/2026', '11/11/2026'],
    ['G8', 'PO-8', 'Lumina Vision', 'CAM', '02/11/2026', '12/11/2026'],
    ['G9', 'PO-9', 'Lumina Vision', 'CAM', '03/11/2026', '13/11/2026'],
    ['G10', 'PO-10', 'Lumina Vision', 'CAM', '04/11/2026', '14/11/2026'],
    ['G11', 'PO-11', 'Guardline Safety', 'FEN', '10/11/2026', '08/11/2026'],
    ['G12', 'PO-12', 'Guardline Safety', 'FEN', '11/11/2026', '11/11/2026'],
    ['G13', 'PO-13', 'Guardline Safety', 'FEN', '12/11/2026', '10/11/2026'],
    ['G14', 'PO-14', 'Guardline Safety', 'FEN', '14/11/2026', '14/11/2026'],
    ['G15', 'PO-15', 'Guardline Safety', 'FEN', '16/11/2026', '15/11/2026'],
    ['G16', 'PO-16', 'Guardline Safety', 'FEN', '20/11/2026', ''],
    ['G17', 'PO-17', '', 'FEN', '20/11/2026', '21/11/2026'],
    ['G18', 'PO-18', 'Guardline Safety', 'FEN', 'soon', '21/11/2026'],
  ],
};

check('nearest rank', () => {
  assert.equal(nearestRank([0, 2, 3, 7, 9, 12], 0.5), 3);
  assert.equal(nearestRank([0, 2, 3, 7, 9, 12], 0.8), 9);
  assert.equal(nearestRank([5], 0.8), 5);
});

check('reads the history: columns by name, day/month proven, unreadable rows listed, open receipts counted', () => {
  const h = readHistory(history);
  assert.equal(h.ok, true);
  assert.deepEqual(h.columns, { supplier: 'Vendor', po: 'PO No', sku: 'Part No', promised: 'Due Date', received: 'GRN Date' });
  assert.equal(h.dateOrders.received.verdict, 'PROVEN');
  assert.equal(h.dateOrders.received.order, 'DMY');
  assert.equal(h.receipts.length, 15);
  assert.equal(h.notReceived, 1);
  assert.deepEqual(h.rejected.map((r) => r.row), [18, 19]);
});

check('track record per supplier; legal suffix variants are the same supplier', () => {
  const t = trackRecord(readHistory(history).receipts);
  const arc = t.find((s) => s.supplier.startsWith('Arcwell'));
  assert.equal(arc.receipts, 6);
  assert.equal(arc.medianLateDays, 3);
  assert.equal(arc.p80LateDays, 9);
  assert.equal(arc.maxLateDays, 12);
  assert.equal(arc.onTimeShare, 0.167);
  assert.equal(arc.predicts, true);
  const lum = t.find((s) => s.supplier === 'Lumina Vision');
  assert.equal(lum.p80LateDays, 10);
  assert.equal(lum.predicts, false);
  const gua = t.find((s) => s.supplier === 'Guardline Safety');
  assert.equal(gua.onTimeShare, 1);
  assert.equal(gua.p80LateDays, 0);
});

check('a missing column is refused with the headers, never guessed; a named column is used', () => {
  const r = findColumns(['Vendor', 'Due Date', 'Posting Date']);
  assert.equal(r.ok, false);
  assert.match(r.error, /received/);
  assert.match(r.error, /Posting Date/);
  const ok = findColumns(['Vendor', 'Due Date', 'Posting Date'], { received: 'Posting Date' });
  assert.equal(ok.ok, true);
  assert.equal(ok.columns.received, 2);
});

check('Chinese ERP headers and ROC dates are read', () => {
  const h = readHistory({ name: 'zh.csv', headers: ['採購單號', '供應商', '預交日', '收貨日期'], rows: [['P1', '北門閥門', '115/11/01', '115/11/04']] });
  assert.equal(h.ok, true);
  assert.deepEqual(h.receipts.map((r) => [r.promised, r.received, r.lateDays]), [['2026-11-01', '2026-11-04', 3]]);
});

check('contradictory day/month order in a date column is refused', () => {
  const h = readHistory({ name: 'x.csv', headers: ['Vendor', 'Due Date', 'GRN Date'], rows: [['A', '13/01/2026', '13/01/2026'], ['A', '01/13/2026', '01/14/2026']] });
  assert.equal(h.ok, false);
  assert.match(h.error, /day-first/);
});

// One robot line from Arcwell due 18 Dec; an order needs it by 24 Dec.
// Usual slip (p80 9 days) moves it to 27 Dec: the order becomes late.
// Lumina's line is not moved (too few receipts), Guardline's not (on time).
const asOfDay = '2026-12-10';
const inputs = {
  products: [], stock: [], bom: [],
  inbound: [
    { purchaseLineId: 'L1', poRef: 'PO-26-2611', supplier: 'Arcwell Robotics', productId: 'ROB', quantity: 1, receivedQuantity: 0, expectedAt: '2026-12-18', _table: 'po.csv', _row: 2 },
    { purchaseLineId: 'L2', poRef: 'PO-26-2612', supplier: 'Lumina Vision', productId: 'CAM', quantity: 1, receivedQuantity: 0, expectedAt: '2026-12-16', _table: 'po.csv', _row: 3 },
    { purchaseLineId: 'L3', poRef: 'PO-26-2613', supplier: 'Guardline Safety', productId: 'FEN', quantity: 1, receivedQuantity: 0, expectedAt: '2026-12-21', _table: 'po.csv', _row: 4 },
    { purchaseLineId: 'L4', poRef: 'PO-26-2699', supplier: 'Unknown Metals', productId: 'BAR', quantity: 1, receivedQuantity: 0, expectedAt: '2026-12-21', _table: 'po.csv', _row: 5 },
  ],
  orderLines: [
    { orderId: 'SO-1', orderLineId: 'SO-1-1', customerName: 'Northgate Valve', productId: 'ROB', quantity: 1, unitPrice: 700000, neededBy: '2026-12-24', _table: 'so.csv', _row: 2 },
    { orderId: 'SO-2', orderLineId: 'SO-2-1', customerName: 'Harbor', productId: 'CAM', quantity: 1, unitPrice: 50000, neededBy: '2026-12-20', _table: 'so.csv', _row: 3 },
  ],
};

check('projection: only predicted, late-prone suppliers move; the order that becomes late is found', () => {
  const t = trackRecord(readHistory(history).receipts);
  const p = projectUsualSlips(inputs, t, { asOfDay, baseCurrency: 'TWD', historyFile: 'grn-history.csv' });
  assert.deepEqual(p.moved, [{ poRef: 'PO-26-2611', supplier: 'Arcwell Robotics', from: '2026-12-18', to: '2026-12-27', byDays: 9 }]);
  assert.equal(p.findings.length, 1);
  assert.equal(p.findings[0].type, 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY');
  assert.deepEqual(p.findings[0].affected.orders, ['SO-1']);
  assert.equal(p.findings[0].money.amount, 700000);
  assert.deepEqual(p.unmatchedSuppliers, ['Unknown Metals']);
  assert.equal(p.events[0].projected, true);
  assert.ok(p.findings[0].evidenceComplete);
});

check('a line already past its date or fully received is not moved', () => {
  const t = trackRecord(readHistory(history).receipts);
  const past = { ...inputs, inbound: [{ ...inputs.inbound[0], expectedAt: '2026-12-05' }, { ...inputs.inbound[0], purchaseLineId: 'L9', receivedQuantity: 1 }] };
  const p = projectUsualSlips(past, t, { asOfDay, baseCurrency: 'TWD' });
  assert.deepEqual(p.moved, []);
  assert.deepEqual(p.findings, []);
});

console.log(`\n${passed} checks passed`);

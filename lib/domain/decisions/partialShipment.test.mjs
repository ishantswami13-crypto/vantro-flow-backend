// How many units of a late order line could still ship by the promise as a
// part shipment. Allocation and statuses are unchanged. SYNTHETIC, hand-worked.
// Run: node lib/domain/decisions/partialShipment.test.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { planFulfilment, assessSupplierDelay } = require('./commitments.js');

let passed = 0;
function check(name, fn) { fn(); passed += 1; console.log(`ok ${name}`); }
const asOfDay = '2026-12-10';

check('bought item: 4 on hand by the promise, 6 arrive after it', () => {
  const [l] = planFulfilment({ asOfDay, bom: [], stock: [{ productId: 'V', onHand: 4 }],
    inbound: [{ purchaseLineId: 'P', productId: 'V', quantity: 6, receivedQuantity: 0, expectedAt: '2026-12-25' }],
    orderLines: [{ orderId: 'S', orderLineId: 'S1', productId: 'V', quantity: 10, neededBy: '2026-12-20' }] });
  assert.equal(l.status, 'LATE');
  assert.equal(l.onTimeQty, 4);
});
check('built item: 2 robots per cell, 5-day build; robots in by 25 Dec make 1 cell by 30 Dec', () => {
  const [l] = planFulfilment({ asOfDay, buildDays: { CELL: 5 }, stock: [{ productId: 'ROB', onHand: 2 }],
    bom: [{ finished_product_id: 'CELL', component_product_id: 'ROB', quantity_per_unit: 2 }],
    inbound: [{ purchaseLineId: 'P', productId: 'ROB', quantity: 4, receivedQuantity: 0, expectedAt: '2026-12-28' }],
    orderLines: [{ orderId: 'S', orderLineId: 'S1', productId: 'CELL', quantity: 3, neededBy: '2026-12-30' }] });
  assert.equal(l.status, 'LATE');
  assert.equal(l.readyAt, '2027-01-02');
  assert.equal(l.onTimeQty, 1);
});
check('one build bay: with parts in 18 Dec, cells finish 23 and 28 Dec; promise 25 Dec ships 1', () => {
  const [l] = planFulfilment({ asOfDay, buildDays: { CELL: 5 }, buildSlots: { CELL: 1 }, stock: [{ productId: 'ROB', onHand: 2 }],
    bom: [{ finished_product_id: 'CELL', component_product_id: 'ROB', quantity_per_unit: 1 }],
    inbound: [], orderLines: [{ orderId: 'S', orderLineId: 'S1', productId: 'CELL', quantity: 2, neededBy: '2026-12-25' }] });
  // Parts in on 10 Dec: bay 10-15 Dec, then 15-20 Dec. Both by 25 Dec.
  assert.equal(l.status, 'ON_TIME');
  assert.equal(l.onTimeQty, 2);
  const [m] = planFulfilment({ asOfDay, buildDays: { CELL: 5 }, buildSlots: { CELL: 1 }, stock: [],
    bom: [{ finished_product_id: 'CELL', component_product_id: 'ROB', quantity_per_unit: 1 }],
    inbound: [{ purchaseLineId: 'P', productId: 'ROB', quantity: 2, receivedQuantity: 0, expectedAt: '2026-12-18' }],
    orderLines: [{ orderId: 'S', orderLineId: 'S1', productId: 'CELL', quantity: 2, neededBy: '2026-12-25' }] });
  assert.equal(m.readyAt, '2026-12-28');
  assert.equal(m.onTimeQty, 1);
});
check('a line supply cannot cover has no part-shipment figure', () => {
  const [l] = planFulfilment({ asOfDay, bom: [], stock: [{ productId: 'V', onHand: 4 }], inbound: [],
    orderLines: [{ orderId: 'S', orderLineId: 'S1', productId: 'V', quantity: 10, neededBy: '2026-12-20' }] });
  assert.equal(l.status, 'NOT_COVERED');
  assert.equal(l.onTimeQty, null);
});
check('supplier delay: value at risk if part shipments are taken counts only the late units', () => {
  const a = assessSupplierDelay({ asOfDay, bom: [], stock: [{ productId: 'V', onHand: 4 }],
    inbound: [{ purchaseLineId: 'P', productId: 'V', quantity: 6, receivedQuantity: 0, expectedAt: '2026-12-25' }],
    delayedLine: { purchaseLineId: 'P', productId: 'V', originalExpectedAt: '2026-12-15', expectedAt: '2026-12-25' },
    orderLines: [{ orderId: 'S', orderLineId: 'S1', productId: 'V', quantity: 10, unitPrice: 100, neededBy: '2026-12-20' }] });
  assert.equal(a.valueAtRisk, 1000);
  assert.equal(a.valueAtRiskIfPartial, 600);
  assert.equal(a.atRisk[0].onTimeQtyNow, 4);
});
console.log(`\n${passed} checks passed`);

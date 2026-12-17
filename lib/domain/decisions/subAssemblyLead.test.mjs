// Build time chained through sub-assemblies: a part inside a sub-assembly
// waits for the sub-assembly's build and then the finished item's build.
// SYNTHETIC data only. Run: node lib/domain/decisions/subAssemblyLead.test.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { planFulfilment, assessSupplierDelay } = require('./commitments.js');

let passed = 0;
function check(name, fn) { fn(); passed += 1; console.log(`ok ${name}`); }

const asOfDay = '2026-12-10';
// CELL = ROBOT + GEARBOX; GEARBOX = GEAR + MOTOR. Cell 10 days, gearbox 5.
const bom = [
  { finished_product_id: 'CELL', component_product_id: 'ROBOT', quantity_per_unit: 1 },
  { finished_product_id: 'CELL', component_product_id: 'GEARBOX', quantity_per_unit: 1 },
  { finished_product_id: 'GEARBOX', component_product_id: 'GEAR', quantity_per_unit: 2 },
  { finished_product_id: 'GEARBOX', component_product_id: 'MOTOR', quantity_per_unit: 1 },
];
const stock = [{ productId: 'MOTOR', onHand: 5 }];
const inbound = [
  { purchaseLineId: 'PO-ROBOT', productId: 'ROBOT', quantity: 1, receivedQuantity: 0, expectedAt: '2026-12-22' },
  { purchaseLineId: 'PO-GEAR', productId: 'GEAR', quantity: 2, receivedQuantity: 0, expectedAt: '2026-12-20' },
];
const order = [{ orderId: 'S1', orderLineId: 'S1-1', customerName: 'A', productId: 'CELL', quantity: 1, unitPrice: 1000, neededBy: '2027-01-02' }];

check('top-level build days only: unchanged (robot 22 Dec + 10 = 1 Jan)', () => {
  const [p] = planFulfilment({ asOfDay, orderLines: order, stock, inbound, bom, buildDays: { CELL: 10 } });
  assert.equal(p.readyAt, '2027-01-01');
  assert.equal(p.status, 'ON_TIME');
});
check('gearbox build days chain: gears 20 Dec + 5 + 10 = 4 Jan, so the order is late', () => {
  const [p] = planFulfilment({ asOfDay, orderLines: order, stock, inbound, bom, buildDays: { CELL: 10, GEARBOX: 5 } });
  assert.equal(p.readyAt, '2027-01-04');
  assert.equal(p.status, 'LATE');
  assert.equal(p.slipDays, 2);
});
check('no build days: ready on the last part (22 Dec)', () => {
  const [p] = planFulfilment({ asOfDay, orderLines: order, stock, inbound, bom });
  assert.equal(p.readyAt, '2026-12-22');
});
check('a gear delay of 3 days is caught only when the gearbox build time is known', () => {
  const delayedLine = { purchaseLineId: 'PO-GEAR', productId: 'GEAR', originalExpectedAt: '2026-12-17', expectedAt: '2026-12-20' };
  const inb = inbound.map((l) => (l.purchaseLineId === 'PO-GEAR' ? { ...l, expectedAt: '2026-12-20' } : l));
  const flat = assessSupplierDelay({ asOfDay, delayedLine, orderLines: order, stock, inbound: inb, bom, buildDays: { CELL: 10 } });
  const chained = assessSupplierDelay({ asOfDay, delayedLine, orderLines: order, stock, inbound: inb, bom, buildDays: { CELL: 10, GEARBOX: 5 } });
  assert.equal(flat.atRisk.length, 0);
  assert.deepEqual(chained.atRisk.map((l) => l.orderId), ['S1']);
});
check('a part used on two paths takes the longer one', () => {
  const bom2 = [...bom, { finished_product_id: 'CELL', component_product_id: 'GEAR', quantity_per_unit: 1 }];
  const inb = [...inbound.slice(0, 1), { purchaseLineId: 'PO-GEAR', productId: 'GEAR', quantity: 3, receivedQuantity: 0, expectedAt: '2026-12-20' }];
  const [p] = planFulfilment({ asOfDay, orderLines: order, stock, inbound: inb, bom: bom2, buildDays: { CELL: 10, GEARBOX: 5 } });
  assert.equal(p.readyAt, '2027-01-04');
});
console.log(`\n${passed} passed`);

// Build capacity: when only N units of an item can be built at once, a unit
// whose parts are in waits for the next free slot. SYNTHETIC, hand-worked.
// Run: node lib/domain/decisions/buildSlots.test.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { planFulfilment, assessSupplierDelay } = require('./commitments.js');

let passed = 0;
function check(name, fn) { fn(); passed += 1; console.log(`ok ${name}`); }

const asOfDay = '2026-12-10';
const bom = [{ finished_product_id: 'CELL', component_product_id: 'ROBOT', quantity_per_unit: 1 }];
const stock = [{ productId: 'ROBOT', onHand: 1 }];
const inbound = [{ purchaseLineId: 'PO-R', productId: 'ROBOT', quantity: 3, receivedQuantity: 0, expectedAt: '2026-12-18' }];
// Three cell orders, 10 build days each.
const orders = [
  { orderId: 'S1', orderLineId: 'S1-1', customerName: 'A', productId: 'CELL', quantity: 1, unitPrice: 100, neededBy: '2026-12-25' },
  { orderId: 'S2', orderLineId: 'S2-1', customerName: 'B', productId: 'CELL', quantity: 2, unitPrice: 100, neededBy: '2027-01-10' },
];
const buildDays = { CELL: 10 };

check('no slots given: unlimited, as before (S1 10 Dec+10 = 20 Dec; S2 18 Dec+10 = 28 Dec)', () => {
  const p = planFulfilment({ asOfDay, orderLines: orders, stock, inbound, bom, buildDays });
  assert.deepEqual(p.map((x) => x.readyAt), ['2026-12-20', '2026-12-28']);
  assert.ok(!p[0].buildQueue);
});
check('one slot: S1 builds 10-20 Dec; S2 builds 20-30 Dec then 30 Dec-9 Jan', () => {
  const p = planFulfilment({ asOfDay, orderLines: orders, stock, inbound, bom, buildDays, buildSlots: { CELL: 1 } });
  assert.equal(p[0].readyAt, '2026-12-20');
  assert.equal(p[1].readyAt, '2027-01-09');
  assert.equal(p[1].status, 'ON_TIME');
  assert.deepEqual(p[1].buildQueue, { slots: 1, partsReadyAt: '2026-12-18', waitedDays: 12 });
});
check('two slots: S2 units start 18 and 20 Dec, ready 30 Dec', () => {
  const p = planFulfilment({ asOfDay, orderLines: orders, stock, inbound, bom, buildDays, buildSlots: { CELL: 2 } });
  assert.equal(p[1].readyAt, '2026-12-30');
});
check('a 3-day robot slip is harmless with unlimited builders but late with one', () => {
  const late = inbound.map((l) => ({ ...l, expectedAt: '2026-12-21' }));
  const delayedLine = { purchaseLineId: 'PO-R', productId: 'ROBOT', originalExpectedAt: '2026-12-18', expectedAt: '2026-12-21' };
  const free = assessSupplierDelay({ asOfDay, delayedLine, orderLines: orders, stock, inbound: late, bom, buildDays });
  const one = assessSupplierDelay({ asOfDay, delayedLine, orderLines: orders, stock, inbound: late, bom, buildDays, buildSlots: { CELL: 1 } });
  assert.equal(free.atRisk.length, 0);
  // One slot: S2 starts 21 Dec, units ready 31 Dec and 10 Jan: on time (10 Jan).
  assert.equal(one.atRisk.length, 0);
  const tight = orders.map((o) => (o.orderId === 'S2' ? { ...o, neededBy: '2027-01-09' } : o));
  const one2 = assessSupplierDelay({ asOfDay, delayedLine, orderLines: tight, stock, inbound: late, bom, buildDays, buildSlots: { CELL: 1 } });
  assert.deepEqual(one2.atRisk.map((l) => l.orderId), ['S2']);
});
check('slots without build days change nothing (no time is held)', () => {
  const p = planFulfilment({ asOfDay, orderLines: orders, stock, inbound, bom, buildSlots: { CELL: 1 } });
  assert.deepEqual(p.map((x) => x.readyAt), ['2026-12-10', '2026-12-18']);
});
console.log(`\n${passed} passed`);

// If one supplier stopped delivering: which on-time orders depend on it.
// SYNTHETIC, hand-worked, plus a check against a full re-plan.
// Run: node lib/domain/discovery/supplierExposure.test.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { supplierExposure } = require('./supplierExposure.js');
const { planFulfilment } = require('../decisions/commitments');

let passed = 0;
function check(name, fn) { fn(); passed += 1; console.log(`ok ${name}`); }

const asOfDay = '2026-12-10';

check('hand-worked: a sole source, a shared item, and a supplier nothing depends on', () => {
  // Bolts: 5 in stock, 20 from Acme (15 Dec) and 20 from Brite (16 Dec).
  // Nuts: 0 in stock, 10 from Acme only. Washers: 50 in stock, 10 from Cleo.
  const inputs = {
    products: [{ id: 'B', sku: 'BOLT' }, { id: 'N', sku: 'NUT' }, { id: 'W', sku: 'WASHER' }],
    bom: [],
    stock: [{ productId: 'B', onHand: 5 }, { productId: 'N', onHand: 0 }, { productId: 'W', onHand: 50 }],
    inbound: [
      { purchaseLineId: 'A1', poRef: 'PO-A1', supplier: 'Acme Ltd', productId: 'B', quantity: 20, receivedQuantity: 0, expectedAt: '2026-12-15' },
      { purchaseLineId: 'A2', poRef: 'PO-A2', supplier: 'ACME LIMITED', productId: 'N', quantity: 10, receivedQuantity: 0, expectedAt: '2026-12-15' },
      { purchaseLineId: 'B1', poRef: 'PO-B1', supplier: 'Brite', productId: 'B', quantity: 20, receivedQuantity: 0, expectedAt: '2026-12-16' },
      { purchaseLineId: 'C1', poRef: 'PO-C1', supplier: 'Cleo', productId: 'W', quantity: 10, receivedQuantity: 0, expectedAt: '2026-12-12' },
    ],
    orderLines: [
      // O1 25 bolts by 20 Dec: 5 stock + 20 Acme (15th). Without Acme: 5 + 20 Brite (16th) = 25, still on time.
      { orderId: 'O1', orderLineId: 'O1', customerName: 'X', productId: 'B', quantity: 25, unitPrice: 10, neededBy: '2026-12-20' },
      // O2 20 bolts by 22 Dec: after O1, 20 Brite. Without Acme, Brite went to O1: not covered.
      { orderId: 'O2', orderLineId: 'O2', customerName: 'Y', productId: 'B', quantity: 20, unitPrice: 10, neededBy: '2026-12-22' },
      // O3 10 nuts: only Acme.
      { orderId: 'O3', orderLineId: 'O3', customerName: 'Z', productId: 'N', quantity: 10, unitPrice: 5, neededBy: '2026-12-20' },
      // O4 washers: stock covers it, Cleo's line is spare.
      { orderId: 'O4', orderLineId: 'O4', customerName: 'Z', productId: 'W', quantity: 30, unitPrice: 2, neededBy: '2026-12-11' },
    ],
  };
  const exp = supplierExposure(inputs, { asOfDay, baseCurrency: 'INR' });
  const by = Object.fromEntries(exp.map((e) => [e.supplier, e]));
  // "Acme Ltd" and "ACME LIMITED" are one supplier.
  assert.equal(exp.length, 3);
  assert.deepEqual(by['Acme Ltd'].orders.map((o) => o.orderId), ['O2', 'O3']);
  assert.equal(by['Acme Ltd'].value, 250);
  assert.deepEqual(by['Acme Ltd'].customers, ['Y', 'Z']);
  assert.deepEqual(by['Acme Ltd'].soleSourceItems, ['NUT']);
  assert.equal(by['Acme Ltd'].openLines, 2);
  // Without Brite: O1 has 5 + Acme 20; O2 has nothing left.
  assert.deepEqual(by.Brite.orders.map((o) => o.orderId), ['O2']);
  assert.deepEqual(by.Brite.soleSourceItems, []);
  assert.deepEqual(by.Cleo.orders, []);
  assert.deepEqual(exp.map((e) => e.supplier), ['Acme Ltd', 'Brite', 'Cleo']);
});

check('re-planning only the touched item groups gives the same answer as a full re-plan (150 random plans)', () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const day = (n) => new Date(Date.parse('2026-12-10T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
  const bom = [
    { finished_product_id: 'K1', component_product_id: 'A', quantity_per_unit: 1 },
    { finished_product_id: 'K1', component_product_id: 'B', quantity_per_unit: 2 },
    { finished_product_id: 'K2', component_product_id: 'C', quantity_per_unit: 1 },
  ];
  const items = ['A', 'B', 'C', 'D', 'E', 'K1', 'K2'];
  const sup = ['S1', 'S2', 'S3'];
  for (let k = 0; k < 150; k++) {
    const inputs = {
      products: [], bom,
      buildDays: rnd() < 0.5 ? { K1: Math.floor(rnd() * 4), K2: Math.floor(rnd() * 4) } : null,
      stock: items.map((p) => ({ productId: p, onHand: Math.floor(rnd() * 4) })),
      inbound: Array.from({ length: 8 }, (_, i) => ({ purchaseLineId: `L${i}`, poRef: `PO${i}`, supplier: sup[Math.floor(rnd() * 3)], productId: items[Math.floor(rnd() * 5)], quantity: 1 + Math.floor(rnd() * 6), receivedQuantity: 0, expectedAt: day(Math.floor(rnd() * 20)) })),
      orderLines: Array.from({ length: 10 }, (_, i) => ({ orderId: `O${i}`, orderLineId: `O${i}`, customerName: 'X', productId: items[Math.floor(rnd() * items.length)], quantity: 1 + Math.floor(rnd() * 3), unitPrice: 10, neededBy: day(2 + Math.floor(rnd() * 35)) })),
    };
    const base = { asOfDay, orderLines: inputs.orderLines, stock: inputs.stock, inbound: inputs.inbound, bom, buildDays: inputs.buildDays };
    const now = planFulfilment(base);
    for (const e of supplierExposure(inputs, { asOfDay })) {
      const after = planFulfilment({ ...base, inbound: inputs.inbound.filter((l) => l.supplier !== e.supplier) });
      const ref = now.filter((l, i) => l.status === 'ON_TIME' && after[i].status !== 'ON_TIME').map((l) => l.orderId);
      assert.deepEqual(e.orders.map((o) => o.orderId), ref, `plan ${k} ${e.supplier}`);
    }
  }
});

console.log(`\n${passed} checks passed`);

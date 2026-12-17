// Two shipments slip together: an order late only because of the
// combination is found (each single-delay finding misses it by design).
// SYNTHETIC, hand-worked. Run: node lib/domain/discovery/combinedDelays.test.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { discoverExceptions } = require('./exceptions.js');

let passed = 0;
function check(name, fn) { fn(); passed += 1; console.log(`ok ${name}`); }

const asOfDay = '2026-12-10';
const inputs = {
  products: [], stock: [],
  bom: [
    { finished_product_id: 'CELL', component_product_id: 'ROBOT', quantity_per_unit: 1 },
    { finished_product_id: 'CELL', component_product_id: 'FENCE', quantity_per_unit: 1 },
  ],
  inbound: [
    { purchaseLineId: 'L-R', poRef: 'PO-R', supplier: 'Robo Co', productId: 'ROBOT', quantity: 2, receivedQuantity: 0, expectedAt: '2026-12-25' },
    { purchaseLineId: 'L-F', poRef: 'PO-F', supplier: 'Fence Co', productId: 'FENCE', quantity: 1, receivedQuantity: 0, expectedAt: '2026-12-25' },
  ],
  orderLines: [
    // A cell needs a robot AND a fence by 22 Dec.
    { orderId: 'S-CELL', orderLineId: 'S-CELL-1', customerName: 'A', productId: 'CELL', quantity: 1, unitPrice: 1000, neededBy: '2026-12-22', _table: 'so.csv', _row: 2 },
    // A spare robot by 20 Dec: late because of the robot alone.
    { orderId: 'S-ROBOT', orderLineId: 'S-ROBOT-1', customerName: 'B', productId: 'ROBOT', quantity: 1, unitPrice: 300, neededBy: '2026-12-20', _table: 'so.csv', _row: 3 },
  ],
};
const ev = (lineKey, from, to) => ({ type: 'ETA_MOVED', lineKey, from, to, evidence: [{ file: 'po.csv', row: 2, value: to }], observedBetween: ['2026-12-09', '2026-12-10'] });
const events = [ev('L-R', '2026-12-18', '2026-12-25'), ev('L-F', '2026-12-18', '2026-12-25')];

check('each single-delay finding misses the cell (the other delay is held fixed)', () => {
  const f = discoverExceptions(inputs, events, { asOfDay, baseCurrency: 'INR' });
  const singles = f.filter((x) => x.type === 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY');
  assert.ok(singles.every((x) => !x.affected.orders.includes('S-CELL')));
  assert.deepEqual(singles.map((x) => x.affected.orders), [['S-ROBOT']]);
});
check('the combined finding catches it, counts each line once, and says what would save it', () => {
  const f = discoverExceptions(inputs, events, { asOfDay, baseCurrency: 'INR' });
  const c = f.find((x) => x.type === 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAYS_COMBINED');
  assert.ok(c);
  assert.deepEqual([...c.affected.orders].sort(), ['S-CELL', 'S-ROBOT']);
  assert.deepEqual(c.affected.onlyTogether, ['S-CELL']);
  assert.equal(c.money.amount, 1300);
  const cell = c.assessment.atRisk.find((l) => l.orderId === 'S-CELL');
  assert.deepEqual(cell.savedByUndoingOneOf, [], 'both shipments must keep their dates');
  const spare = c.assessment.atRisk.find((l) => l.orderId === 'S-ROBOT');
  assert.deepEqual(spare.savedByUndoingOneOf, ['PO-R']);
  assert.equal(f[0], c, 'ranked first: largest amount');
});
check('one delay only: no combined finding (nothing changes for single-delay files)', () => {
  const f = discoverExceptions(inputs, events.slice(0, 1), { asOfDay, baseCurrency: 'INR' });
  assert.ok(!f.some((x) => x.type === 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAYS_COMBINED'));
});
console.log(`\n${passed} passed`);

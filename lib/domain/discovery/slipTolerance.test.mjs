// How many days each open purchase line can slip before an on-time order goes
// late. SYNTHETIC, hand-worked. Run: node lib/domain/discovery/slipTolerance.test.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { slipTolerance } = require('./slipTolerance.js');

let passed = 0;
function check(name, fn) { fn(); passed += 1; console.log(`ok ${name}`); }

const asOfDay = '2026-12-10';
// Robot line due 18 Dec. Cell = robot + 5-day build. Order A needs a cell by
// 30 Dec: robot can arrive up to 25 Dec, so 7 days of room. Order B needs a
// spare robot by 15 Jan (from the same line, second unit).
const inputs = {
  products: [], stock: [],
  bom: [{ finished_product_id: 'CELL', component_product_id: 'ROB', quantity_per_unit: 1 }],
  buildDays: { CELL: 5 },
  inbound: [
    { purchaseLineId: 'L1', poRef: 'PO-1', supplier: 'Robo', productId: 'ROB', quantity: 2, receivedQuantity: 0, expectedAt: '2026-12-18' },
    { purchaseLineId: 'L2', poRef: 'PO-2', supplier: 'Spare Co', productId: 'BOLT', quantity: 5, receivedQuantity: 0, expectedAt: '2026-12-20' },
    { purchaseLineId: 'L3', poRef: 'PO-3', supplier: 'Done Co', productId: 'ROB', quantity: 1, receivedQuantity: 1, expectedAt: '2026-12-19' },
    { purchaseLineId: 'L4', poRef: 'PO-4', supplier: 'Past Co', productId: 'NUT', quantity: 1, receivedQuantity: 0, expectedAt: '2026-12-01' },
  ],
  orderLines: [
    { orderId: 'A', orderLineId: 'A-1', customerName: 'Alpha', productId: 'CELL', quantity: 1, unitPrice: 1000, neededBy: '2026-12-30' },
    { orderId: 'B', orderLineId: 'B-1', customerName: 'Beta', productId: 'ROB', quantity: 1, unitPrice: 400, neededBy: '2027-01-15' },
  ],
};

check('room per open line: tightest first, with the order that goes late first', () => {
  const t = slipTolerance(inputs, { asOfDay });
  assert.deepEqual(t.map((x) => x.poRef), ['PO-1', 'PO-2'], 'received and past-due lines are left out');
  assert.equal(t[0].slackDays, 7);
  assert.equal(t[0].lastSafeDay, '2026-12-25');
  assert.deepEqual(t[0].firstLate.map((o) => o.orderId), ['A']);
  assert.equal(t[0].valueAtRisk, 1000);
});
check('a line no order depends on has no limit within the search', () => {
  const t = slipTolerance(inputs, { asOfDay, maxDays: 30 });
  assert.equal(t[1].slackDays, null);
  assert.equal(t[1].firstLate, null);
  assert.equal(t[1].searchedDays, 30);
});
check('an order already late is not what breaks: room is measured from on-time orders only', () => {
  const late = { ...inputs, orderLines: [{ ...inputs.orderLines[0], neededBy: '2026-12-20' }, inputs.orderLines[1]] };
  // A is late already (ready 23 Dec). B: robot by 15 Jan, so 28 days.
  const t = slipTolerance(late, { asOfDay });
  assert.equal(t[0].slackDays, 28);
  assert.deepEqual(t[0].firstLate.map((o) => o.orderId), ['B']);
});
console.log(`\n${passed} checks passed`);

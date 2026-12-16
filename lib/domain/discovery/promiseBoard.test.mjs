// Every open promise as the plan stands: late, not covered, tight, safe.
// SYNTHETIC, hand-worked. Run: node lib/domain/discovery/promiseBoard.test.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { promiseBoard } = require('./promiseBoard.js');

let passed = 0;
function check(name, fn) { fn(); passed += 1; console.log(`ok ${name}`); }

const inputs = {
  products: [], bom: [],
  stock: [{ productId: 'V', onHand: 6 }],
  inbound: [{ purchaseLineId: 'L1', poRef: 'PO-1', supplier: 'Valve Co', productId: 'V', quantity: 10, receivedQuantity: 0, expectedAt: '2026-12-20' }],
  orderLines: [
    // Earliest promise first. E (8 Dec, already passed) takes 1 on hand:
    // ready 10 Dec, 2 days late. A takes the other 5 on hand: 12 days spare.
    { orderId: 'A', orderLineId: 'A1', customerName: 'Alpha', productId: 'V', quantity: 5, unitPrice: 100, neededBy: '2026-12-22' },
    // B: 6 from PO-1 on 20 Dec vs 23 Dec: 3 days, tight.
    { orderId: 'B', orderLineId: 'B1', customerName: 'Beta', productId: 'V', quantity: 6, unitPrice: 100, neededBy: '2026-12-23' },
    // C: 4 from PO-1 on 20 Dec vs 15 Jan: safe. Priced in USD.
    { orderId: 'C', orderLineId: 'C1', customerName: 'Gamma', productId: 'V', quantity: 4, unitPrice: 10, currency: 'USD', neededBy: '2027-01-15' },
    // D: 5 more, nothing left: not covered.
    { orderId: 'D', orderLineId: 'D1', customerName: 'Delta', productId: 'V', quantity: 5, unitPrice: 100, neededBy: '2027-01-20' },
    { orderId: 'E', orderLineId: 'E1', customerName: 'Echo', productId: 'V', quantity: 1, unitPrice: 50, neededBy: '2026-12-08' },
    { orderId: 'F', orderLineId: 'F1', customerName: 'Fox', productId: 'V', quantity: 1, unitPrice: 50, neededBy: null },
  ],
};

check('states, margins and what each line waits on', () => {
  const b = promiseBoard(inputs, { asOfDay: '2026-12-10', baseCurrency: 'INR' });
  const by = Object.fromEntries(b.lines.map((l) => [l.orderId, l]));
  assert.deepEqual(b.lines.map((l) => [l.orderId, l.state, l.slackDays]), [['E', 'BROKEN', -2], ['D', 'NOT_COVERED', null], ['B', 'TIGHT', 3], ['A', 'SAFE', 12], ['C', 'SAFE', 26], ['F', 'UNKNOWN', null]]);
  assert.deepEqual(by.B.waitsOn, [{ poRef: 'PO-1', supplier: 'Valve Co', qty: 6, expectedAt: '2026-12-20' }]);
  assert.deepEqual(by.A.waitsOn, []);
  assert.equal(by.E.readyAt, '2026-12-10');
  assert.deepEqual(by.E.waitsOn, []);
});
check('totals in the base currency; another currency is counted, not added', () => {
  const b = promiseBoard(inputs, { asOfDay: '2026-12-10', baseCurrency: 'INR' });
  assert.deepEqual(b.totals.SAFE, { lines: 2, value: 500, otherCurrencyLines: 1 });
  assert.deepEqual(b.totals.BROKEN, { lines: 1, value: 50, otherCurrencyLines: 0 });
  assert.equal(b.totals.TIGHT.value, 600);
});
check('tightDays sets the line between tight and safe', () => {
  const b = promiseBoard(inputs, { asOfDay: '2026-12-10', tightDays: 2 });
  assert.equal(b.lines.find((l) => l.orderId === 'B').state, 'SAFE');
});
console.log(`\n${passed} checks passed`);

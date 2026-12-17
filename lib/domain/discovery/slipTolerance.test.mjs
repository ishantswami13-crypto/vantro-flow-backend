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

check('a past-due line: room counted from today, since it is planned as arriving today', () => {
  // Robots were due 5 Dec, not received by 10 Dec. Cell = robot + 5 days; A needs it by 30 Dec,
  // so the robots can come up to 25 Dec: 15 days from today.
  const late = { ...inputs, inbound: [{ ...inputs.inbound[0], expectedAt: '2026-12-05' }] };
  const t = slipTolerance(late, { asOfDay });
  assert.deepEqual([t[0].poRef, t[0].overdueDays, t[0].slackDays, t[0].lastSafeDay], ['PO-1', 5, 15, '2026-12-25']);
  assert.deepEqual(t[0].firstLate.map((o) => o.orderId), ['A']);
  const ex = slipTolerance(late, { asOfDay, exhaustive: true });
  assert.deepEqual([ex[0].slackDays, ex[0].lastSafeDay], [15, '2026-12-25'], 'same as the day-by-day scan');
});
check('room per open line: tightest first, with the order that goes late first', () => {
  const t = slipTolerance(inputs, { asOfDay });
  assert.deepEqual(t.map((x) => x.poRef), ['PO-1', 'PO-2', 'PO-4'], 'received lines are left out; a past-due line is kept');
  // PO-4 was due 1 Dec and is not received: 9 days overdue, nothing depends on it.
  assert.deepEqual([t[2].overdueDays, t[2].slackDays], [9, null]);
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
check('planning only the breakpoint days gives the same answer as trying every day (200 random plans)', () => {
  let seed = 11;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const day = (n) => new Date(Date.parse('2026-12-10T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
  for (let k = 0; k < 200; k++) {
    const items = ['A', 'B', 'C', 'D', 'E', 'K1', 'K2'];
    const bom = [
      { finished_product_id: 'K1', component_product_id: 'A', quantity_per_unit: 1 + Math.floor(rnd() * 2) },
      { finished_product_id: 'K1', component_product_id: 'B', quantity_per_unit: 1 },
      { finished_product_id: 'K2', component_product_id: 'K1', quantity_per_unit: 1 },
      { finished_product_id: 'K2', component_product_id: 'C', quantity_per_unit: 2 },
    ];
    const inp = {
      products: [], bom,
      buildDays: rnd() < 0.7 ? { K1: Math.floor(rnd() * 6), K2: Math.floor(rnd() * 6) } : null,
      buildSlots: rnd() < 0.3 ? { K2: 1 + Math.floor(rnd() * 2) } : null,
      stock: items.map((p) => ({ productId: p, onHand: Math.floor(rnd() * 4) })),
      inbound: Array.from({ length: 6 }, (_, i) => ({ purchaseLineId: `L${i}`, poRef: `PO${i}`, supplier: 'S', productId: items[Math.floor(rnd() * 5)], quantity: 1 + Math.floor(rnd() * 6), receivedQuantity: 0, expectedAt: day(Math.floor(rnd() * 20)) })),
      orderLines: Array.from({ length: 7 }, (_, i) => ({ orderId: `O${i}`, orderLineId: `O${i}`, customerName: 'X', productId: items[Math.floor(rnd() * items.length)], quantity: 1 + Math.floor(rnd() * 3), unitPrice: 10, neededBy: day(2 + Math.floor(rnd() * 35)) })),
    };
    const fast = slipTolerance(inp, { asOfDay: '2026-12-10', maxDays: 40 });
    const slow = slipTolerance(inp, { asOfDay: '2026-12-10', maxDays: 40, exhaustive: true });
    assert.deepEqual(fast, slow, `plan ${k}`);
  }
});
check('re-planning only the orders that share items with the moved line gives the same answer as re-planning all of them (150 random plans)', () => {
  const { planFulfilment } = require('../decisions/commitments');
  let seed = 29;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const day = (n) => new Date(Date.parse('2026-12-10T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
  const add = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
  for (let k = 0; k < 150; k++) {
    const items = ['A', 'B', 'C', 'D', 'E', 'F', 'K1', 'K2'];
    const bom = [
      { finished_product_id: 'K1', component_product_id: 'A', quantity_per_unit: 1 },
      { finished_product_id: 'K1', component_product_id: 'B', quantity_per_unit: 2 },
      { finished_product_id: 'K2', component_product_id: 'C', quantity_per_unit: 1 },
    ];
    const inp = {
      products: [], bom,
      buildDays: rnd() < 0.5 ? { K1: Math.floor(rnd() * 4), K2: Math.floor(rnd() * 4) } : null,
      stock: items.map((p) => ({ productId: p, onHand: Math.floor(rnd() * 4) })),
      inbound: Array.from({ length: 8 }, (_, i) => ({ purchaseLineId: `L${i}`, poRef: `PO${i}`, supplier: 'S', productId: items[Math.floor(rnd() * 6)], quantity: 1 + Math.floor(rnd() * 6), receivedQuantity: 0, expectedAt: day(Math.floor(rnd() * 20)) })),
      orderLines: Array.from({ length: 10 }, (_, i) => ({ orderId: `O${i}`, orderLineId: `O${i}`, customerName: 'X', productId: items[Math.floor(rnd() * items.length)], quantity: 1 + Math.floor(rnd() * 3), unitPrice: 10, neededBy: day(2 + Math.floor(rnd() * 35)) })),
    };
    const asOfDay = '2026-12-10';
    const base = { asOfDay, orderLines: inp.orderLines, stock: inp.stock, inbound: inp.inbound, bom, buildDays: inp.buildDays };
    const onTime = new Set(planFulfilment(base).filter((l) => l.status === 'ON_TIME').map((l) => l.orderLineId));
    const got = slipTolerance(inp, { asOfDay, maxDays: 40 });
    for (const l of inp.inbound) {
      let ref = null;
      for (let d = 1; d <= 40 && !ref; d++) {
        const late = planFulfilment({ ...base, overrides: { [l.purchaseLineId]: add(l.expectedAt, d) } }).filter((p) => onTime.has(p.orderLineId) && p.status !== 'ON_TIME');
        if (late.length) ref = { slack: d - 1, orders: late.map((p) => p.orderId).sort() };
      }
      const g = got.find((x) => x.purchaseLineId === l.purchaseLineId);
      assert.equal(g.slackDays, ref ? ref.slack : null, `plan ${k} ${l.purchaseLineId}`);
      assert.deepEqual((g.firstLate || []).map((o) => o.orderId).sort(), ref ? ref.orders : [], `plan ${k} ${l.purchaseLineId}`);
    }
  }
});
console.log(`\n${passed} checks passed`);

// "Since your last check": comparing two promise checks. Hand-built
// snapshots; every expectation is worked out by hand.
// Run: node lib/domain/discovery/promiseChanges.test.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { promiseSnapshot, comparePromiseSnapshots } = require('./promiseChanges');
const { promiseBoard } = require('./promiseBoard');

let passed = 0;
function check(name, fn) { fn(); passed += 1; console.log(`ok ${name}`); }

const line = (orderId, item, state, slackDays, extra = {}) => ({ orderId, customerName: `C-${orderId}`, item, quantity: 1, value: 100, currency: 'INR', neededBy: '2027-01-10', readyAt: null, slackDays, state, ...extra });
const po = (poRef, item, expectedAt, openQty = 5) => ({ poRef, supplier: 'S', item, openQty, expectedAt });
const keyed = (rows, f) => { const seen = {}; return rows.map((r) => { const k = f(r); seen[k] = (seen[k] || 0) + 1; return { ...r, key: seen[k] === 1 ? k : `${k}#${seen[k]}` }; }); };
const snap = (asOfDay, lines, purchases) => ({ asOfDay, tightDays: 3, lines: keyed(lines, (l) => `${l.orderId}|${l.item}`), purchases: keyed(purchases, (p) => `${p.poRef}|${p.item}`) });

try {
  check('rows in a different order match; nothing changed means empty lists', () => {
    const a = snap('2026-12-10', [line('SO-1', 'A', 'SAFE', 9), line('SO-2', 'B', 'TIGHT', 2)], [po('PO-1', 'X', '2026-12-20')]);
    const b = snap('2026-12-11', [line('SO-2', 'B', 'TIGHT', 2), line('SO-1', 'A', 'SAFE', 9)], [po('PO-1', 'X', '2026-12-20')]);
    const c = comparePromiseSnapshots(a, b);
    for (const k of ['worse', 'better', 'newLines', 'closedLines', 'poMoves', 'poQtyChanges', 'newPurchases', 'closedPurchases']) assert.deepEqual(c[k], [], k);
    assert.equal(c.since, '2026-12-10');
  });
  check('worse, better, new, closed and PO moves, worst first', () => {
    const a = snap('2026-12-10', [line('SO-1', 'A', 'SAFE', 9), line('SO-2', 'B', 'TIGHT', 2), line('SO-3', 'C', 'BROKEN', -4), line('SO-4', 'D', 'SAFE', 30), line('SO-9', 'Z', 'SAFE', 5)],
      [po('PO-1', 'X', '2026-12-20'), po('PO-2', 'Y', '2026-12-22', 10), po('PO-3', 'W', '2026-12-30')]);
    const b = snap('2026-12-12', [line('SO-1', 'A', 'TIGHT', 1), line('SO-2', 'B', 'BROKEN', -3), line('SO-3', 'C', 'SAFE', 6), line('SO-4', 'D', 'SAFE', 20), line('SO-5', 'E', 'NOT_COVERED', null)],
      [po('PO-1', 'X', '2027-01-04'), po('PO-2', 'Y', '2026-12-19', 6), po('PO-4', 'V', '2027-01-02')]);
    const c = comparePromiseSnapshots(a, b);
    assert.deepEqual(c.worse.map((l) => [l.orderId, l.from, l.to, l.slackFrom, l.slackTo]), [['SO-2', 'TIGHT', 'BROKEN', 2, -3], ['SO-1', 'SAFE', 'TIGHT', 9, 1]]);
    assert.deepEqual(c.better.map((l) => [l.orderId, l.from, l.to]), [['SO-3', 'BROKEN', 'SAFE']]);
    // SO-4 lost 10 days but stayed safe: not listed as worse.
    assert.ok(!c.worse.some((l) => l.orderId === 'SO-4'));
    assert.deepEqual(c.newLines.map((l) => l.orderId), ['SO-5']);
    assert.deepEqual(c.closedLines.map((l) => l.orderId), ['SO-9']);
    // PO-1 20 Dec -> 4 Jan = 15 days later; PO-2 22 Dec -> 19 Dec = 3 days earlier.
    assert.deepEqual(c.poMoves.map((m) => [m.poRef, m.days]), [['PO-1', 15], ['PO-2', -3]]);
    assert.deepEqual(c.poQtyChanges.map((q) => [q.poRef, q.from, q.to]), [['PO-2', 10, 6]]);
    assert.deepEqual(c.newPurchases.map((p) => p.poRef), ['PO-4']);
    assert.deepEqual(c.closedPurchases.map((p) => p.poRef), ['PO-3']);
  });
  check('the same order and item twice: matched by occurrence, not merged', () => {
    const a = snap('2026-12-10', [line('SO-1', 'A', 'SAFE', 9), line('SO-1', 'A', 'SAFE', 4)], []);
    const b = snap('2026-12-11', [line('SO-1', 'A', 'SAFE', 9), line('SO-1', 'A', 'TIGHT', 2)], []);
    const c = comparePromiseSnapshots(a, b);
    assert.deepEqual(c.worse.map((l) => [l.orderId, l.slackFrom, l.slackTo]), [['SO-1', 4, 2]]);
  });
  check('a snapshot from a real board: open PO quantity is ordered less received, items by SKU', () => {
    const inputs = {
      products: [{ id: 'p1', sku: 'FG-1', name: 'Finished' }, { id: 'p2', sku: 'RM-1', name: 'Raw' }],
      bom: [], stock: [],
      inbound: [{ purchaseLineId: 'h1', productId: 'p1', quantity: 10, receivedQuantity: 4, expectedAt: '2026-12-15', supplier: 'S1', poRef: 'PO-7' }],
      orderLines: [{ orderId: 'SO-7', orderLineId: 'x', customerName: 'Cust', productId: 'p1', productName: 'Finished', quantity: 5, unitPrice: 10, currency: 'INR', neededBy: '2026-12-20' }],
    };
    const s = promiseSnapshot(promiseBoard(inputs, { asOfDay: '2026-12-10', baseCurrency: 'INR' }), inputs);
    assert.deepEqual(s.purchases, [{ poRef: 'PO-7', supplier: 'S1', item: 'FG-1', openQty: 6, expectedAt: '2026-12-15', key: 'PO-7|FG-1' }]);
    // 6 arriving 15 Dec covers 5 needed 20 Dec: 5 days to spare, safe.
    assert.deepEqual(s.lines.map((l) => [l.key, l.state, l.slackDays, l.value]), [['SO-7|Finished', 'SAFE', 5, 50]]);
  });
  console.log(`\n${passed} passed`);
} catch (e) { console.error(e); process.exitCode = 1; }

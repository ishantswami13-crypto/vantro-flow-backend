// Pure tests for build lead time in the fulfilment planner and for the
// two-sided penalty sensitivity, plus the Kestrel manufacturing demo end to
// end. SYNTHETIC data only. No database, network or model.
// Run: node lib/domain/decisions/buildLead.test.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { planFulfilment, assessSupplierDelay } = require('./commitments.js');
const { compareInterventions } = require('./interventions.js');
const { runDemo } = require('../../../scripts/deep-core/mfg-demo.js');

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`ok ${name}`);
}

const asOfDay = '2026-12-10';
// One cell built from one robot and one fence; 10 days to assemble and test.
const bom = [
  { finished_product_id: 'CELL', component_product_id: 'ROBOT', quantity_per_unit: 1 },
  { finished_product_id: 'CELL', component_product_id: 'FENCE', quantity_per_unit: 1 },
];
const stock = [{ productId: 'FENCE', onHand: 5 }, { productId: 'CELL', onHand: 1 }, { productId: 'ROBOT', onHand: 0 }];
const robotPo = { purchaseLineId: 'PO-R', productId: 'ROBOT', quantity: 3, receivedQuantity: 0, expectedAt: '2026-12-20' };
const orderLines = [
  { orderId: 'S1', orderLineId: 'S1-1', customerName: 'A', productId: 'CELL', quantity: 1, unitPrice: 1000, neededBy: '2026-12-11' }, // finished stock
  { orderId: 'S2', orderLineId: 'S2-1', customerName: 'B', productId: 'CELL', quantity: 1, unitPrice: 1000, neededBy: '2026-12-25' }, // robot 12-20 + 10 = 12-30
  { orderId: 'S3', orderLineId: 'S3-1', customerName: 'C', productId: 'FENCE', quantity: 1, unitPrice: 100, neededBy: '2026-12-12' }, // resale, no build
];
const buildDays = { CELL: 10 };

check('without buildDays the planner is unchanged (ready on the last part)', () => {
  const p = planFulfilment({ asOfDay, orderLines, stock, inbound: [robotPo], bom });
  assert.equal(p[1].readyAt, '2026-12-20');
  assert.equal(p[1].status, 'ON_TIME');
});

check('a built unit is ready buildDays after its last part; finished stock and resale items are not delayed', () => {
  const p = planFulfilment({ asOfDay, orderLines, stock, inbound: [robotPo], bom, buildDays });
  assert.equal(p[0].readyAt, asOfDay, 'finished stock ships at once');
  assert.equal(p[0].status, 'ON_TIME');
  assert.equal(p[1].readyAt, '2026-12-30');
  assert.equal(p[1].status, 'LATE');
  assert.equal(p[1].slipDays, 5);
  assert.equal(p[2].readyAt, asOfDay, 'resale item has no build');
});

check('build starts no earlier than today when parts are already on hand', () => {
  const p = planFulfilment({ asOfDay, orderLines: [orderLines[1]], stock: [{ productId: 'FENCE', onHand: 1 }, { productId: 'ROBOT', onHand: 1 }], inbound: [], bom, buildDays });
  assert.equal(p[0].readyAt, '2026-12-20');
});

check('a supplier delay is found only when the build lead time is counted', () => {
  const delayed = { ...robotPo, originalExpectedAt: '2026-12-12', expectedAt: '2026-12-20' };
  const late = [{ ...orderLines[1], neededBy: '2026-12-26' }];
  const noCells = stock.filter((x) => x.productId !== 'CELL');
  const without = assessSupplierDelay({ asOfDay, delayedLine: delayed, orderLines: late, stock: noCells, inbound: [delayed], bom });
  assert.equal(without.atRisk.length, 0);
  const withLead = assessSupplierDelay({ asOfDay, delayedLine: delayed, orderLines: late, stock: noCells, inbound: [delayed], bom, buildDays });
  assert.equal(withLead.atRisk.length, 1);
  assert.equal(withLead.atRisk[0].plannedReadyAt, '2026-12-22');
  assert.equal(withLead.atRisk[0].readyAt, '2026-12-30');
});

check('penalty sensitivity reports the side where the recommendation flips (below the base rate)', () => {
  const delayedLine = { purchaseLineId: 'PO-R', productId: 'ROBOT', originalExpectedAt: '2026-12-12', expectedAt: '2027-01-30' };
  const inputs = { orderLines: [{ ...orderLines[1], unitPrice: 1000000, neededBy: '2027-01-01' }], stock: stock.filter((x) => x.productId !== 'CELL'), inbound: [{ ...robotPo, expectedAt: '2027-01-30' }], bom, buildDays, products: [] };
  const cmp = compareInterventions({ asOfDay, inputs, delayedLine }, { expedite: { available: true, newDay: '2026-12-15', cost: 5000 }, costOfMoneyPctPerYear: { low: 0, base: 0, high: 0 } });
  assert.equal(cmp.recommendation.key, 'EXPEDITE');
  const below = cmp.sensitivity.find((s) => s.direction === 'below');
  assert.ok(below, 'a below-base flip is reported');
  assert.equal(below.flipsTo, 'NOTIFY');
  assert.ok(below.below < 0.5 && below.below >= 0);
  const up = cmp.sensitivity.find((s) => s.assumption === 'latePenaltyPctPerWeek' && !s.direction);
  assert.equal(up.at, null, 'expedite stays cheapest above the base rate');
  assert.ok(!/0% per week or more/.test(up.statement));
});

check('Kestrel demo end to end: 2 cells late, NT$10,210,000, expedite recommended, simulated outcome matched', () => {
  const r = runDemo();
  assert.equal(r.ok, true);
  const f = r.findings.find((x) => x.type === 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY');
  assert.equal(f.money.amount, 10210000);
  assert.equal(f.money.currency, 'TWD');
  assert.deepEqual(f.affected.orders.sort(), ['SO-26-7001', 'SO-26-7002']);
  const slips = Object.fromEntries(f.assessment.atRisk.map((l) => [l.orderId, l.slipDays]));
  assert.deepEqual(slips, { 'SO-26-7001': 16, 'SO-26-7002': 7 });
  assert.equal(r.comparison.recommendation.key, 'EXPEDITE');
  assert.equal(r.action.approvedBy.id, 'gm@kestrel.example');
  assert.equal(r.verdict.verdict, 'MATCHED');
  assert.equal(r.trace.steps.find((s) => s.n === 8).ledger.verify.ok, true);
  // Independent hand calculation of the do-nothing cost (base: 0.5%/week, cap 5%, 4%/year):
  // 3,450,000 x 0.5% x 16/7 + 6,760,000 x 0.5% x 7/7 + 3,450,000 x 4% x 16/365 + 6,760,000 x 4% x 7/365
  const hand = Math.round((3450000 * 0.005 * 16 / 7 + 6760000 * 0.005 + 3450000 * 0.04 * 16 / 365 + 6760000 * 0.04 * 7 / 365) * 100) / 100;
  const dn = r.comparison.options.find((o) => o.key === 'DO_NOTHING');
  assert.ok(Math.abs(dn.money.totalBase - hand) < 0.02, `${dn.money.totalBase} vs ${hand}`);
});

check('Kestrel demo without build lead times finds nothing (the gap this change closes)', () => {
  const r = runDemo({ withBuildLead: false });
  assert.equal((r.findings || []).filter((f) => f.type === 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY').length, 0);
});

console.log(`\n${passed} checks passed`);

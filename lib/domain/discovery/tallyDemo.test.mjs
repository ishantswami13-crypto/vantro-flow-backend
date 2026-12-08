// Starlane x Tally demo: figures checked against hand-worked numbers
// (docs/tally-ascension/DEMO_EXPECTED.md), not against Starlane's own output.
// SYNTHETIC DATA. Run: node lib/domain/discovery/tallyDemo.test.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { billwise, creditExposureAtRisk } = require('./receivables.js');

let passed = 0;
function check(name, fn) { fn(); passed += 1; console.log(`ok ${name}`); }

// Silence the demo's own narration while it runs.
const log = console.log; console.log = () => {};
process.argv = [process.argv[0], 'tally-demo.js', '--quiet-json-capture'];
const { main } = require('../../../scripts/deep-core/tally-demo.js');
const r = main();
console.log = log;

check('bridge parser reads every voucher (2 opening bills, 9 sales, 3 receipts)', () => {
  assert.deepEqual(r.tally.byType, { 'Opening Bill': 2, Sales: 9, Receipt: 3 });
});
check('receivables control totals match the hand calculation', () => {
  assert.equal(r.receivables.totals.outstanding, 3300800);
  assert.equal(r.receivables.totals.overdue, 2303100);
  assert.equal(r.receivables.totals.over90, 741200);
  assert.equal(r.receivables.totals.bills, 9);
});
check('part payment and full settlement are applied to the named bills', () => {
  const b = Object.fromEntries(r.receivables.bills.map((x) => [x.bill, x]));
  assert.equal(b['S/2433'].outstanding, 440500);
  assert.equal(b['S/2390'], undefined);
  assert.equal(b['S/2011'], undefined);
  assert.equal(b['S/2401'].daysOverdue, 119);
  assert.equal(b['S/1988'].daysOverdue, 271);
});
check('Deep Core asks exactly two questions and refuses no row', () => {
  const s2 = r.deepCore.steps.find((s) => s.n === 2);
  assert.equal(s2.questionsAsked, 2);
  assert.equal(s2.rejectedRows.length, 0);
});
check('supplier delay finding: 2 lines, 9,93,000 at risk (10 x 24,900 + 12 x 62,000)', () => {
  assert.equal(r.economics.grossAtRisk, 10 * 24900 + 12 * 62000);
  const s4 = r.deepCore.steps.find((s) => s.n === 4);
  assert.deepEqual([...s4.orders].sort(), ['SO/26-27/0418', 'SO/26-27/0419']);
});
check('below-cost sale found: 25 x (2,400 - 2,300) = 2,500', () => {
  assert.equal(r.findings.find((f) => f.type === 'SALE_BELOW_COST').amount, 2500);
});
check('expected cost of the delay at 0.5%/week and 12% cost of money = 4,402.73', () => {
  const pen = 249000 * (0.5 * 5 / 7) / 100 + 744000 * (0.5 * 4 / 7) / 100;
  const money = 249000 * 0.12 * 5 / 365 + 744000 * 0.12 * 4 / 365;
  assert.equal(Math.round((pen + money) * 100) / 100, r.economics.expectedCostOfDelay.base);
});
check('penalty break-even names ALT_SOURCE, not a tied option (regression)', () => {
  const s = r.economics.sensitivity.find((x) => x.assumption === 'latePenaltyPctPerWeek');
  assert.equal(s.flipsTo, 'ALT_SOURCE');
  const money = 249000 * 0.12 * 5 / 365 + 744000 * 0.12 * 4 / 365;
  const exact = (33600 - money) / ((249000 * 5 / 7 + 744000 * 4 / 7) / 100);
  assert.ok(s.at >= exact && s.at < exact + 0.011, `${s.at} vs ${exact}`);
});
check('cross-system: Narmada exposure if dispatched = 22,50,650 + 7,44,000', () => {
  const n = r.crossSystem[0];
  assert.equal(n.customer, 'Narmada Valves & Fittings Pvt Ltd');
  assert.equal(n.overdue, 1635500);
  assert.equal(n.exposureIfDispatched, 2994650);
  assert.equal(n.carryingCostPerDay, Math.round(1635500 * 0.12 / 365 * 100) / 100);
});
check('approvals: maker refused, stale refused, nothing sent, ledgers verify', () => {
  assert.ok(r.paymentRequest.guards.every((g) => g.result.startsWith('refused')));
  assert.equal(r.paymentRequest.sent, false);
  assert.equal(r.messagesSent, 0);
  assert.equal(r.paymentLedger.verify.ok, true);
  assert.equal(r.deepCore.steps.find((s) => s.n === 8).ledger.verify.ok, true);
});
check('receipt with no bill named is reported on account, not guessed', () => {
  const x = billwise([
    { type: 'Sales', party: 'A', voucherNo: 'S1', date: '2026-01-01', dueDate: '2026-01-31', amount: 100, bills: [{ name: 'S1', type: 'new', amount: 100 }] },
    { type: 'Receipt', party: 'A', voucherNo: 'R1', date: '2026-02-01', amount: 40, bills: [] },
  ], { asOfDay: '2026-03-01' });
  assert.equal(x.totals.outstanding, 100);
  assert.equal(x.onAccount.length, 1);
});
check('no exposure row for a customer with nothing owed', () => {
  const x = creditExposureAtRisk({ customers: [], bills: [] }, { assessment: { atRisk: [{ customerName: 'Z', value: 5, orderId: 'O' }] } });
  assert.deepEqual(x, []);
});
check('walkthrough page carries the six meeting figures, the synthetic label and no external requests', () => {
  const { render } = require('../../../scripts/deep-core/tally-demo-html.js');
  const html = render(r);
  for (const f of ['₹33,00,800', '₹23,03,100', '₹7,41,200', '₹9,93,000', '₹2,500', '₹16,35,500']) assert.ok(html.includes(f), `missing ${f}`);
  assert.ok(html.includes('Synthetic data'));
  assert.ok(!/(src|href)=["']https?:/i.test(html) && !/url\(https?:/i.test(html), 'page must work offline');
});
console.log(`\n${passed} checks passed`);

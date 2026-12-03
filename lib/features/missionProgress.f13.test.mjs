// F13: Missions progress never counts a bill deleted from the books, a
// cancelled bill or a bill with an unreviewed status as cash collected.
// Run: node lib/features/missionProgress.f13.test.mjs
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { progressOf } = require('./missions');

let pass = 0; let fail = 0;
const check = (name, ok, d) => { if (ok) { pass += 1; console.log(`  ✅ ${name}`); } else { fail += 1; console.log(`  ❌ ${name}`, JSON.stringify(d)); } };

const mission = { status: 'active', target: { amount: 400000 }, baseline: { invoices: [
  { id: 'a', customer: 'A', invoiceNumber: 'A-1', amount: 100000 }, // paid in full -> collected 100,000
  { id: 'b', customer: 'B', invoiceNumber: 'B-1', amount: 100000 }, // part-paid, 60,000 left -> collected 40,000
  { id: 'c', customer: 'C', invoiceNumber: 'C-1', amount: 100000 }, // cancelled -> 0
  { id: 'd', customer: 'D', invoiceNumber: 'D-1', amount: 100000 }, // deleted from the books -> 0
  { id: 'e', customer: 'E', invoiceNumber: 'E-1', amount: 50000 },  // unreviewed status, still owed -> 0
] } };
const p = progressOf({
  mission,
  current: [{ id: 'b', invoice_amount: 60000 }, { id: 'e', invoice_amount: 50000, status_unreviewed: true }],
  withdrawn: ['c'], removed: ['d'],
});
check('collected = 100,000 + 40,000 only', p.collected === 140000, p.collected);
check('deleted bill is removed_from_books, not collected', p.byInvoice.find((i) => i.id === 'd').status === 'removed_from_books' && p.byInvoice.find((i) => i.id === 'd').collected === 0);
check('cancelled bill is not collected', p.byInvoice.find((i) => i.id === 'c').collected === 0);
check('blockers name the deleted and the unreviewed bill', p.blockers.some((b) => b.code === 'removed_from_books') && p.blockers.some((b) => b.code === 'status_unreviewed'), p.blockers);
const legacy = progressOf({ mission, current: [{ id: 'b', invoice_amount: 60000 }], withdrawn: ['c'] });
check('callers that pass no removed list behave as before', legacy.byInvoice.find((i) => i.id === 'd').status === 'paid_or_removed');
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);

// Regression tests for the shared receivables balance (lib/finance/receivables.js).
// Pure: no database. Run: node --test lib/finance/receivables.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { receivablesPosition, rowBalance } = require('./receivables');
const { answerFromLedger } = require('../ai/directAnswers');

const AS_OF = Date.UTC(2026, 11, 1, 12);
const daysAgo = (n) => new Date(AS_OF - n * 86_400_000).toISOString().slice(0, 10);
const inv = (o) => ({ customer_name: 'Acme', invoice_amount: 1000, payment_amount: null, payment_status: 'Pending', due_date: daysAgo(10), currency: 'INR', ...o });
const pos = (rows) => receivablesPosition(rows, { asOf: AS_OF });

test('a part-paid invoice is owed only what is left on it', () => {
  const p = pos([inv({ customer_name: 'Patel Industries', invoice_number: 'MT-1003', invoice_amount: 250000, payment_amount: 100000, due_date: daysAgo(70) })]);
  assert.equal(p.totals.INR.outstanding, 150000);
  assert.equal(p.totals.INR.overdue, 150000);
  assert.equal(p.bills[0].open_amount, 150000);
  assert.equal(p.bills[0].paid_amount, 100000);
});

test('the Ask Starlane eval fixture: ₹5,55,000 outstanding, not the ₹6,55,000 the old tools reported', () => {
  const rows = [
    inv({ customer_name: 'Sharma Traders', invoice_number: 'MT-1041', invoice_amount: 180000, due_date: daysAgo(45) }),
    inv({ customer_name: 'Gupta Hardware', invoice_number: 'MT-1052', invoice_amount: 95000, due_date: daysAgo(20) }),
    inv({ customer_name: 'Gupta Hardware', invoice_number: 'MT-1066', invoice_amount: 40000, due_date: daysAgo(5) }),
    inv({ customer_name: 'Patel Industries', invoice_number: 'MT-1003', invoice_amount: 250000, payment_amount: 100000, due_date: daysAgo(70) }),
    inv({ customer_name: 'Reddy Electricals', invoice_number: 'MT-1080', invoice_amount: 60000, due_date: daysAgo(-10) }),
    inv({ customer_name: 'Khan Motors', invoice_number: 'MT-1071', invoice_amount: 30000, due_date: daysAgo(12) }),
    inv({ customer_name: 'Sharma Traders', invoice_number: 'MT-0990', invoice_amount: 50000, payment_amount: 50000, payment_status: 'Paid', due_date: daysAgo(60) }),
  ];
  const p = pos(rows);
  assert.equal(p.totals.INR.outstanding, 555000);
  assert.equal(p.totals.INR.overdue, 495000);
  assert.equal(p.customers[0].customer, 'Sharma Traders');
  assert.equal(p.customers[0].outstanding, 180000);
  assert.equal(p.customers.find((c) => c.customer === 'Gupta Hardware').outstanding, 135000);
  const ans = answerFromLedger('what is my total outstanding', rows, { asOf: AS_OF });
  assert.match(ans.message, /5,55,000/);
  assert.doesNotMatch(ans.message, /6,55,000/);
  const top = answerFromLedger('who owes me the most', rows, { asOf: AS_OF });
  assert.match(top.message, /^Sharma Traders owes you the most: ₹1,80,000/);
});

test('status words: Paid owes nothing whatever payment_amount says; Partial and lower-case pending are open', () => {
  assert.equal(rowBalance(inv({ payment_status: 'Paid', payment_amount: null })).owedP, 0);
  assert.equal(rowBalance(inv({ payment_status: 'PAID', payment_amount: 200 })).owedP, 0);
  assert.equal(rowBalance(inv({ payment_status: 'Partial', payment_amount: 400 })).owedP, 60000);
  assert.equal(rowBalance(inv({ payment_status: 'pending' })).owedP, 100000);
  assert.equal(rowBalance(inv({ payment_status: null })).owedP, 100000);
});

test('cancelled, void and written-off bills are never owed', () => {
  for (const s of ['Cancelled', 'canceled', 'VOID', 'Written off', 'reversed']) {
    assert.equal(pos([inv({ payment_status: s })]).customers.length, 0, s);
  }
});

test('an overpayment is an advance: the bill owes nothing and the excess is credit, never a negative balance', () => {
  const p = pos([inv({ invoice_number: 'A1', invoice_amount: 1000, payment_amount: 1300, payment_status: 'Pending' })]);
  assert.equal(p.bills.length, 0);
  assert.equal(p.totals.INR.outstanding, 0);
  assert.equal(p.totals.INR.owed_to_customers, 300);
});

test('a credit note row (negative amount) nets the customer position but is not allocated to any invoice', () => {
  const p = pos([
    inv({ invoice_number: 'A1', invoice_amount: 1000, due_date: daysAgo(40) }),
    inv({ invoice_number: 'A2', invoice_amount: 500, due_date: daysAgo(-5) }),
    inv({ invoice_number: 'CN-1', invoice_amount: -300, payment_status: 'Pending' }),
  ]);
  // Invoice level stays gross: 1,000 overdue + 500 not yet due.
  assert.equal(p.totals.INR.gross_open, 1500);
  assert.equal(p.totals.INR.overdue, 1000);
  assert.equal(p.totals.INR.not_yet_due, 500);
  // The credit is shown beside it and nets only the customer position.
  assert.equal(p.totals.INR.unallocated_credits, 300);
  assert.equal(p.totals.INR.net_outstanding, 1200);
  assert.equal(p.customers[0].unallocated_credit, 300);
  assert.equal(p.credits[0].source, 'credit_note');
});

test('an advance paid on a Paid bill also counts as that customer\'s credit', () => {
  const p = pos([
    inv({ invoice_number: 'A1', invoice_amount: 1000, payment_amount: 1500, payment_status: 'Paid', due_date: daysAgo(60) }),
    inv({ invoice_number: 'A2', invoice_amount: 2000, due_date: daysAgo(5) }),
  ]);
  assert.equal(p.totals.INR.outstanding, 1500);
});

test('one customer\'s credit never reduces another customer\'s balance; leftover credit is reported as owed to them', () => {
  const p = pos([
    inv({ customer_name: 'Acme', invoice_number: 'CN-9', invoice_amount: -5000 }),
    inv({ customer_name: 'Beta', invoice_number: 'B1', invoice_amount: 2000 }),
  ]);
  assert.equal(p.totals.INR.outstanding, 2000);
  assert.equal(p.totals.INR.owed_to_customers, 5000);
  assert.equal(p.customers.find((c) => c.customer === 'Beta').outstanding, 2000);
});

test('identical duplicate copies of a bill count once', () => {
  const p = pos([
    inv({ invoice_number: 'MT-1', invoice_amount: 1000 }),
    inv({ invoice_number: 'mt-1 ', invoice_amount: 1000, customer_name: '  ACME ' }),
  ]);
  assert.equal(p.totals.INR.outstanding, 1000);
  assert.equal(p.duplicates.length, 1);
  assert.equal(p.conflicts.length, 0);
});

test('conflicting copies of a bill count once at the smaller balance and are reported, not silently picked', () => {
  const rows = [
    inv({ invoice_number: 'MT-2', invoice_amount: 1000, payment_amount: 400, payment_status: 'Partial' }),
    inv({ invoice_number: 'MT-2', invoice_amount: 1000, payment_amount: null }),
  ];
  const p = pos(rows);
  assert.equal(p.totals.INR.outstanding, 600);
  assert.equal(p.conflicts.length, 1);
  assert.equal(p.conflicts[0].copies, 2);
  const ans = answerFromLedger('total outstanding', rows, { asOf: AS_OF });
  assert.match(ans.message, /MT-2/);
  assert.match(ans.message, /more than once/);
});

test('rows without an invoice number are never merged', () => {
  const p = pos([inv({ invoice_number: null }), inv({ invoice_number: '' })]);
  assert.equal(p.totals.INR.outstanding, 2000);
});

test('the same invoice number for two different customers is two bills', () => {
  const p = pos([inv({ customer_name: 'Acme', invoice_number: '101' }), inv({ customer_name: 'Beta', invoice_number: '101' })]);
  assert.equal(p.totals.INR.outstanding, 2000);
});

test('currencies are never added together', () => {
  const p = pos([inv({ invoice_number: 'I1', currency: 'INR', invoice_amount: 1000 }), inv({ invoice_number: 'U1', currency: 'usd', invoice_amount: 50 })]);
  assert.equal(p.singleCurrency, null);
  assert.equal(p.totals.INR.outstanding, 1000);
  assert.equal(p.totals.USD.outstanding, 50);
  assert.match(answerFromLedger('total outstanding', [inv({ invoice_number: 'I1' }), inv({ invoice_number: 'U1', currency: 'USD' })], { asOf: AS_OF }).message, /more than one currency/);
});

test('overdue is worked out from the due date, not the stored days_overdue column', () => {
  const p = pos([inv({ due_date: daysAgo(-3), days_overdue: 99 }), inv({ invoice_number: 'X', due_date: daysAgo(3), days_overdue: 0 })]);
  assert.equal(p.totals.INR.overdue, 1000);
  assert.equal(p.bills[0].days_overdue, 3);
});

test('no due date falls back to the invoice date; neither means not overdue', () => {
  const p = pos([inv({ due_date: null, invoice_date: daysAgo(8) }), inv({ invoice_number: 'N', due_date: null, invoice_date: null })]);
  assert.equal(p.totals.INR.overdue, 1000);
  assert.equal(p.totals.INR.outstanding, 2000);
});

test('paise are exact (no floating-point drift on many part-payments)', () => {
  const rows = Array.from({ length: 300 }, (_, i) => inv({ invoice_number: `P${i}`, invoice_amount: 100.1, payment_amount: 0.2 }));
  assert.equal(pos(rows).totals.INR.outstanding, 29970);
});

test('garbage amounts count as zero, never NaN', () => {
  const p = pos([inv({ invoice_amount: 'abc' }), inv({ invoice_number: 'Z', invoice_amount: '1200.50', payment_amount: '200.25' })]);
  assert.equal(p.totals.INR.outstanding, 1000.25);
  assert.ok(Number.isFinite(p.totals.INR.overdue));
});

test('an empty ledger has no totals and no customers', () => {
  const p = pos([]);
  assert.deepEqual(p.customers, []);
  assert.deepEqual(p.totals, {});
});

// Unseen synthetic businesses for the shared receivables calculation
// (lib/finance/receivables.js). Every expected figure below is worked out by
// hand in the comments, never by calling the code under test.
// Pure: no database. Run: node --test lib/finance/receivables.intl.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { receivablesPosition, customerKey, dayOf } = require('./receivables');
const { reviewStatuses, canonicalStatus } = require('./statusVocabulary');

const AS_OF = Date.UTC(2026, 11, 1, 12); // 1 Dec 2026
const pos = (rows, base = 'INR') => receivablesPosition(rows, { asOf: AS_OF, baseCurrency: base });

test('European manufacturer (EUR, German names, credit note, part payment, duplicate import, unreviewed German status)', () => {
  const rows = [
    { customer_name: 'Müller Antriebstechnik GmbH', invoice_number: 'RE-2026-0412', invoice_amount: '18450.50', payment_amount: null, payment_status: 'Pending', due_date: '2026-10-15', currency: 'EUR' },
    { customer_name: 'Müller Antriebstechnik GmbH', invoice_number: 'RE-2026-0412', invoice_amount: '18450.50', payment_amount: null, payment_status: 'Pending', due_date: '2026-10-15', currency: 'EUR' }, // same bill imported twice
    { customer_name: 'MÜLLER  Antriebstechnik GmbH', invoice_number: 'GS-2026-0031', invoice_amount: '-1450.50', payment_status: 'Pending', due_date: '2026-11-20', currency: 'EUR' }, // credit note, case/space variant of the same name
    { customer_name: 'Mäller Feinmechanik AG', invoice_number: 'RE-2026-0415', invoice_amount: '9200.00', payment_amount: '4200.00', payment_status: 'Partial', due_date: '2026-12-31', currency: 'EUR' },
    { customer_name: 'Brennerei Ölmühle KG', invoice_number: 'RE-2026-0399', invoice_amount: '3000.00', payment_status: 'Storniert', due_date: '2026-09-01', currency: 'EUR' }, // German "cancelled": not in our void list, so counted; see assertion
  ];
  const p = pos(rows, 'EUR');
  // Müller: 18,450.50 once (duplicate), all overdue (due 15 Oct). The credit note
  // of 1,450.50 is not allocated to that invoice: it nets the position to 17,000.
  const m = p.customers.find((c) => c.customer.startsWith('Müller'));
  assert.equal(m.overdue, 18450.5);
  assert.equal(m.unallocated_credit, 1450.5);
  assert.equal(m.net_outstanding, 17000);
  assert.equal(p.duplicates.length, 1);
  // Mäller is a different company from Müller (different letters): 9,200 - 4,200 = 5,000, not yet due.
  const ma = p.customers.find((c) => c.customer.startsWith('Mäller'));
  assert.equal(ma.gross_open, 5000);
  assert.equal(ma.not_yet_due, 5000);
  assert.notEqual(customerKey('Müller Antriebstechnik GmbH'), customerKey('Mäller Antriebstechnik GmbH'));
  // "Storniert" is not in the reviewed vocabulary: not guessed, left out, listed.
  assert.equal(p.customers.some((c) => c.customer.startsWith('Brennerei')), false);
  assert.equal(p.unrecognized_statuses.length, 1);
  assert.equal(p.unrecognized_statuses[0].status, 'Storniert');
  // EUR: gross 18,450.50 + 5,000 = 23,450.50; overdue 18,450.50; net 17,000 + 5,000 = 22,000.
  assert.deepEqual([p.totals.EUR.gross_open, p.totals.EUR.overdue, p.totals.EUR.not_yet_due, p.totals.EUR.net_outstanding], [23450.5, 18450.5, 5000, 22000]);
});

test('North American distributor (USD + CAD, same customer name, different customer ids)', () => {
  const rows = [
    { customer_id: 'c-1', customer_name: 'Summit Supply Co.', invoice_number: '100231', invoice_amount: 12500.25, payment_status: 'Open', due_date: '2026-11-10', currency: 'USD' },
    { customer_id: 'c-2', customer_name: 'Summit Supply Co.', invoice_number: '100231', invoice_amount: 8000, payment_status: 'Open', due_date: '2026-11-10', currency: 'USD' }, // a different Summit (Denver vs Toronto), same number in their own sequence
    { customer_id: 'c-2', customer_name: 'Summit Supply Co.', invoice_number: 'C-77', invoice_amount: 4100.10, payment_amount: 100.10, payment_status: 'Partial', due_date: '2026-12-15', currency: 'CAD' },
    { customer_id: 'c-3', customer_name: 'Great Lakes Fastener', invoice_number: '100240', invoice_amount: null, payment_status: 'Open', due_date: '2026-11-01', currency: 'USD' }, // amount missing in export
  ];
  const p = pos(rows, 'USD');
  // Two different customers, so both 100231 bills are owed: 12,500.25 + 8,000 = 20,500.25 USD.
  assert.equal(p.totals.USD.outstanding, 20500.25);
  assert.equal(p.duplicates.length + p.conflicts.length, 0);
  // CAD kept separate: 4,100.10 - 100.10 = 4,000.00, not yet due.
  assert.deepEqual(p.currencies.sort(), ['CAD', 'USD']);
  assert.equal(p.totals.CAD.outstanding, 4000);
  assert.equal(p.singleCurrency, null);
  // Missing amount is not zero and not owed: listed, excluded.
  assert.equal(p.incomplete.length, 1);
  assert.equal(p.incomplete[0].invoice_number, '100240');
});

test('Asian manufacturer (JPY, CNY, KWD; CJK names; ambiguous and day-month-name dates)', () => {
  const rows = [
    { customer_name: '上海精密机械有限公司', invoice_number: 'INV-001', invoice_amount: 250000, payment_status: 'Pending', due_date: '2026-10-31', currency: 'CNY' },
    { customer_name: '深圳华强电子', invoice_number: 'INV-001', invoice_amount: 98000.5, payment_status: 'Pending', due_date: '15-Nov-2026', currency: 'CNY' },
    { customer_name: '株式会社トヨダ部品', invoice_number: 'T-88', invoice_amount: 4560000, payment_amount: 560000, payment_status: 'Partial', due_date: '2026-11-30', currency: 'JPY' },
    { customer_name: 'Al Mansour Trading', invoice_number: 'KW-9', invoice_amount: '1234.567', payment_amount: '234.567', payment_status: 'Partial', due_date: '03/11/2026', currency: 'KWD' }, // 3 Nov or 11 Mar? unknown
    { customer_name: 'شركة الخليج', invoice_number: 'KW-10', invoice_amount: '500.125', payment_status: 'Pending', due_date: '2027-01-15', currency: 'KWD' },
    { customer_name: 'Lotus Components', invoice_number: 'L-1', invoice_amount: 1000, payment_status: 'Pending', due_date: '2026-11-01', currency: '' }, // no currency
  ];
  const p = pos(rows, 'SGD');
  // CJK customers stay apart even with the same invoice number: 250,000 + 98,000.50.
  assert.equal(p.customers.filter((c) => c.currency === 'CNY').length, 2);
  assert.equal(p.totals.CNY.outstanding, 348000.5);
  assert.equal(p.totals.CNY.overdue, 348000.5); // 31 Oct and 15 Nov both before 1 Dec
  // JPY: 4,560,000 - 560,000 = 4,000,000, due 30 Nov, overdue 1 day.
  assert.equal(p.totals.JPY.overdue, 4000000);
  // KWD to the fils: 1,234.567 - 234.567 = 1,000.000 (overdue unknown: 03/11/2026), plus 500.125 not yet due.
  assert.equal(p.totals.KWD.outstanding, 1500.125);
  assert.equal(p.totals.KWD.overdue, 0);
  assert.equal(p.totals.KWD.overdue_unknown, 1000);
  assert.equal(p.totals.KWD.not_yet_due, 500.125);
  assert.equal(p.undated.length, 1);
  // No currency: counted in the base currency and disclosed.
  assert.equal(p.assumed_currency_rows, 1);
  assert.equal(p.totals.SGD.overdue, 1000);
});

test('dates: unambiguous forms are read; ambiguous or impossible ones are not guessed', () => {
  const iso = (t) => (t == null ? null : new Date(t).toISOString().slice(0, 10));
  assert.equal(iso(dayOf('2026-11-01')), '2026-11-01');
  assert.equal(iso(dayOf('2026-11-01 10:00:00')), '2026-11-01');
  assert.equal(iso(dayOf('4-Mar-2026')), '2026-03-04');
  assert.equal(iso(dayOf('4 March 2026')), '2026-03-04');
  assert.equal(dayOf('03/04/2026'), null);
  assert.equal(dayOf('2026-02-30'), null);
  assert.equal(dayOf('31-Feb-2026'), null);
});

test('localized statuses: proposed for review, applied only when confirmed', () => {
  const review = reviewStatuses(['Offen', 'Bezahlt', 'Storniert', 'Pending', '未払い', 'ملغاة', 'Mystery']);
  const by = Object.fromEntries(review.map((r) => [r.status, r]));
  assert.equal(by.Pending.needs_review, false);
  assert.equal(by.Offen.needs_review, true);
  assert.equal(by.Offen.suggestion, 'open');
  assert.equal(by.Storniert.suggestion, 'void');
  assert.equal(by['未払い'].suggestion, 'open');
  assert.equal(by['ملغاة'].suggestion, 'void');
  assert.equal(by.Mystery.suggestion, null);
  // A suggestion is not a mapping: unconfirmed words stay unknown.
  assert.equal(canonicalStatus('Storniert'), null);
  assert.equal(canonicalStatus('storniert', { Storniert: 'void' }), 'void');
  assert.equal(canonicalStatus('Mystery', { Mystery: 'banana' }), null);
});

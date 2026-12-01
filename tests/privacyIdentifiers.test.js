// FILE: tests/privacyIdentifiers.test.js
// Redaction of sensitive identifiers (lib/privacy/identifiers.js): what must
// be hidden, and what must be left alone so amounts, dates and invoice
// numbers stay readable.

const test = require('node:test');
const assert = require('node:assert/strict');
const { redactText, redactDeep, maskPhone, sensitiveHeader } = require('../lib/privacy/identifiers');

test('identifiers inside free text are hidden', () => {
  const out = redactText('call owner.fixture@example.invalid or +91 98765 43210, GSTIN 27AAPFC7314K1Z5, PAN AAPFC7314K, IFSC HDFC0001234, Aadhaar 2345 6789 0123');
  for (const raw of ['owner.fixture@example.invalid', '98765 43210', '27AAPFC7314K1Z5', 'AAPFC7314K', 'HDFC0001234', '2345 6789 0123']) {
    assert.ok(!out.includes(raw), `${raw} still visible in: ${out}`);
  }
  assert.match(out, /\[email hidden\]/);
  assert.match(out, /\[GSTIN hidden\]/);
});

test('phone numbers in common Indian formats are hidden', () => {
  for (const p of ['9876543210', '98765-43210', '+919876543210', '+91-98765 43210', '09876543210']) {
    assert.ok(!/\d{5}/.test(redactText(`ph ${p} end`)), p);
  }
});

test('amounts, dates, invoice numbers and system ids are left alone', () => {
  for (const s of ['1,20,000.50', '2026-04-03', '03/04/2026', 'INV-2026-0042', 'SL/26-27/101', '460000001000', '12500.00', 'Supply of goods']) {
    assert.equal(redactText(s), s);
  }
});

test('identifier-only columns are recognised by header', () => {
  for (const h of ['Email', 'E-mail ID', 'GST Identification Number (GSTIN)', 'GSTIN', 'PAN No', 'Billing Address', 'Bank Account Number', 'A/C No', 'IFSC', 'Aadhaar']) {
    assert.equal(sensitiveHeader(h), true, h);
  }
  for (const h of ['Customer Name', 'Invoice Number', 'Amount', 'Due Date', 'Status', 'Pending Amount', "Party's Name"]) {
    assert.equal(sensitiveHeader(h), false, h);
  }
});

test('phones keep only their last 4 digits; deep redaction reaches nested strings', () => {
  assert.equal(maskPhone('+91 98200 10007'), '••••••0007');
  assert.equal(maskPhone(null), null);
  const out = redactDeep({ a: ['x owner@a.invalid'], b: { c: 'GSTIN 27AAPFC7314K1Z5' }, n: 5 });
  assert.equal(JSON.stringify(out).includes('owner@a.invalid'), false);
  assert.equal(JSON.stringify(out).includes('27AAPFC7314K1Z5'), false);
  assert.equal(out.n, 5);
});

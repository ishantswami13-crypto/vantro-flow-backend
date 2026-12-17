// Deep Core role safety: a sales-order file is never silently read as
// purchase orders (or the reverse) when the evidence is thin or contradicts
// itself, and an unsafe amount or date is asked about, not guessed.
// SYNTHETIC files only. Run: node lib/domain/semantics/roleSafety.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { readLedgerFile } = require('../decisions/ledgerImport');
const { discover } = require('./discover');
const M = require('./model');
const { run } = require('./pipeline');
const { materialize, withoutUniformDrCr } = require('./materialize');
const { profileColumn } = require('./profile');

let passed = 0;
function check(name, fn) { fn(); passed += 1; console.log(`ok ${name}`); }
const csv = (name, text) => { const r = readLedgerFile(Buffer.from(text), name); return { name, headers: r.headers, rows: r.rows }; };
const role = (d, name) => d.tables.find((t) => t.name === name);
const steward = { id: 's', tenantId: 't', roles: ['data_steward'] };

// A small distributor, unrelated to the demo dataset.
const ITEMS = `Code,Description,Stock,List Price
BRG-6204,Ball Bearing 6204,120,"185.00"
BLT-A42,V Belt A42,60,"240.00"
OIL-20L,Gear Oil 20 litre,15,"3,900.00"
`;
const PO = `PO No,Supplier,Code,Ordered,Received,Expected,Cost
PO-901,Bharat Bearings,BRG-6204,200,0,2026-12-20,"150.00"
PO-902,Bharat Bearings,BLT-A42,100,40,2026-12-18,"190.00"
PO-903,Lube India,OIL-20L,30,0,2026-12-22,"3,200.00"
`;
const SO = `SO No,Customer,Code,Qty,Pending,Rate,Delivery
SO-1101,Ravi Motors,BRG-6204,50,50,"185.00",2026-12-19
SO-1102,Kiran Tractors,OIL-20L,10,10,"3,900.00",2026-12-21
SO-1103,Ravi Motors,BLT-A42,20,20,"240.00",2026-12-17
`;
const base = () => [csv('items.csv', ITEMS), csv('po-open.csv', PO), csv('so-open.csv', SO)];
const asOfDay = '2026-12-08';

check('control: clean files are read as purchase and sales lines', () => {
  const d = discover(base(), { asOfDay });
  assert.equal(role(d, 'po-open.csv').role, 'purchase_lines');
  assert.equal(role(d, 'so-open.csv').role, 'orders');
});

// ── Dr/Cr suffixes, signed and unsigned amounts ─────────────────────────
check('Dr/Cr: profile reads the magnitude and counts the sides', () => {
  const p = profileColumn('Rate', ['185.00 Dr', '3,900.00 Dr', '240.00 Cr']);
  assert.equal(p.numericShare, 1);
  assert.equal(p.drCount, 2);
  assert.equal(p.crCount, 1);
  assert.equal(p.max, 3900);
});
check('Dr suffix on the sales rate: role still sales, rate asks a person', () => {
  const so = SO.replace(/"([\d,]+\.\d\d)"/g, '"$1 Dr"');
  const d = discover([csv('items.csv', ITEMS), csv('po-open.csv', PO), csv('so-open.csv', so)], { asOfDay });
  const t = role(d, 'so-open.csv');
  assert.equal(t.role, 'orders');
  assert.equal(t.fields.unit_price.status, 'NEEDS_CONFIRMATION');
  assert.ok(t.fields.unit_price.evidence.some((e) => e.kind === 'CONVENTION'));
});
check('uniform Dr column is read without the suffix only after the mapping allows it', () => {
  const raw = csv('x.csv', 'Ref,Rate\nA,"185.00 Dr"\nB,"240.00 Dr"\n');
  const out = withoutUniformDrCr(raw, { unit_price: 'Rate' });
  assert.deepEqual(out.stripped, ['Rate']);
  assert.equal(out.raw.rows[0][1], '185.00');
  assert.equal(withoutUniformDrCr(raw, {}).stripped.length, 0, 'an unmapped column is left alone');
});
check('mixed Dr and Cr in a price column: flagged, and the suffixed rows are refused, not signed by guess', () => {
  const so = SO.replace('"185.00"', '"185.00 Dr"').replace('"240.00"', '"240.00 Cr"');
  const tables = [csv('items.csv', ITEMS), csv('po-open.csv', PO), csv('so-open.csv', so)];
  const d = discover(tables, { asOfDay });
  const f = role(d, 'so-open.csv').fields.unit_price;
  assert.equal(f.status, 'NEEDS_CONFIRMATION');
  assert.match(f.evidence.find((e) => e.kind === 'CONVENTION').text, /mixes Dr \(1\) and Cr \(1\)/);
  const model = M.createModel(d, { tenantId: 't' });
  for (const q of M.questions(model)) M.answer(model, q.assertionId, { decision: 'CONFIRM' }, steward);
  const rec = materialize(model, tables, { strict: true, asOfDay });
  const prices = rec.orders.map((o) => Number(o.price));
  assert.ok(!prices.includes(240) && !prices.includes(-240), 'the Cr row never becomes a price');
  assert.ok(rec.rejected.filter((r) => r.table === 'so-open.csv').length >= 2, 'both suffixed rows refused with a reason');
});
check('signed amounts: a negative rate is refused per row, the rest import', () => {
  const so = SO.replace('"240.00"', '-240');
  const tables = [csv('items.csv', ITEMS), csv('po-open.csv', PO), csv('so-open.csv', so)];
  const d = discover(tables, { asOfDay });
  assert.equal(role(d, 'so-open.csv').role, 'orders');
  const model = M.createModel(d, { tenantId: 't' });
  for (const q of M.questions(model)) M.answer(model, q.assertionId, { decision: 'CONFIRM' }, steward);
  const rec = materialize(model, tables, { strict: true, asOfDay });
  assert.equal(rec.orders.length, 2);
  assert.ok(rec.rejected.some((r) => r.table === 'so-open.csv'));
});

// ── Identifiers versus descriptions ─────────────────────────────────────
check('item descriptions instead of codes: the sales file is asked about, never accepted as purchases', () => {
  const so = SO.replace(/BRG-6204/g, 'Ball Bearing 6204').replace(/OIL-20L/g, 'Gear Oil 20 litre').replace(/BLT-A42/g, 'V Belt A42').replace('Code', 'Name of Item');
  const d = discover([csv('items.csv', ITEMS), csv('po-open.csv', PO), csv('so-open.csv', so)], { asOfDay });
  const t = role(d, 'so-open.csv');
  assert.notEqual(t.role === 'purchase_lines' && t.roleStatus === 'ACCEPTED', true);
  assert.equal(role(d, 'po-open.csv').role, 'purchase_lines');
});

// ── Ambiguous and conflicting document evidence ─────────────────────────
check('ambiguous: two voucher files with the same neutral headers are both questions', () => {
  const a = 'Vch No,Party,Code,Qty,Rate,Date\nV1,Alpha Traders,BRG-6204,5,"185.00",2026-12-20\nV2,Beta Co,BLT-A42,4,"240.00",2026-12-21\nV3,Gamma Ltd,OIL-20L,2,"3,900.00",2026-12-22\n';
  const b = a.replace(/V(\d)/g, 'W$1').replace('"185.00"', '"150.00"').replace('"240.00"', '"190.00"').replace('"3,900.00"', '"3,200.00"');
  const d = discover([csv('items.csv', ITEMS), csv('vouchers-a.csv', a), csv('vouchers-b.csv', b)], { asOfDay });
  for (const n of ['vouchers-a.csv', 'vouchers-b.csv']) {
    const t = role(d, n);
    if (t.role === 'orders' || t.role === 'purchase_lines') assert.equal(t.roleStatus, 'NEEDS_CONFIRMATION', `${n} read as ${t.role} without a person`);
  }
});
check('conflicting: a file named like purchase orders but with sales headers is never accepted as purchases', () => {
  const d = discover([csv('items.csv', ITEMS), csv('purchase-orders.csv', SO), csv('so-open.csv', PO)], { asOfDay });
  for (const t of d.tables) {
    const hdr = t.name === 'purchase-orders.csv' ? 'sales' : 'purchase';
    if (hdr === 'sales' && t.role === 'purchase_lines') assert.equal(t.roleStatus, 'NEEDS_CONFIRMATION');
    if (hdr === 'purchase' && t.role === 'orders') assert.equal(t.roleStatus, 'NEEDS_CONFIRMATION');
  }
});
check('exclusivity is not evidence: a file pushed into the leftover role is a question', () => {
  // Both files look like purchases; only one can be. The other must not be
  // ACCEPTED as sales just because purchases was taken.
  const po2 = PO.replace(/PO-9/g, 'PO-8');
  const d = discover([csv('items.csv', ITEMS), csv('po-a.csv', PO), csv('po-b.csv', po2)], { asOfDay });
  const sales = d.tables.filter((t) => t.role === 'orders');
  for (const t of sales) assert.equal(t.roleStatus, 'NEEDS_CONFIRMATION');
});

// ── Incorrect human confirmations ───────────────────────────────────────
check('a click-through cannot confirm a contradicted role; an override needs a reason', () => {
  const d = discover([csv('items.csv', ITEMS), csv('po-a.csv', PO), csv('po-b.csv', PO.replace(/PO-9/g, 'PO-8'))], { asOfDay });
  const model = M.createModel(d, { tenantId: 't' });
  const contradicted = M.questions(model).find((q) => q.evidence.some((e) => e.kind === 'CONFLICT'));
  assert.ok(contradicted, 'the leftover file carries the contradiction');
  assert.throws(() => M.answer(model, contradicted.assertionId, { decision: 'CONFIRM' }, steward), (e) => e.code === 'CONTRADICTED');
  assert.throws(() => M.answer(model, contradicted.assertionId, { decision: 'CONFIRM', override: true }, steward), (e) => e.code === 'CONTRADICTED');
  const ok = M.answer(model, contradicted.assertionId, { decision: 'CONFIRM', override: true, reason: 'owner checked the file' }, steward);
  assert.equal(ok.status, 'CONFIRMED');
});
check('pipeline abstains when the only answers offered are contradicted click-throughs', () => {
  const tables = [csv('items.csv', ITEMS), csv('po-a.csv', PO), csv('po-b.csv', PO.replace(/PO-9/g, 'PO-8'))];
  const res = run({ tenantId: 't', tables, asOfDay, people: { steward, maker: { id: 'm', tenantId: 't', roles: ['operations'] }, checker: { id: 'c', tenantId: 't', roles: ['owner'] } }, answerQuestion: () => ({ decision: 'CONFIRM' }) });
  const s2 = res.trace.steps.find((s) => s.n === 2);
  assert.ok(s2.refusedAnswers.length >= 1);
  assert.equal(s2.imported.orders, 0, 'no purchase file became sales orders');
});

// ── Currency and date ambiguity ─────────────────────────────────────────
check('date ambiguity: day/month cannot be told apart, so the order is a question', () => {
  const so = SO.replace('2026-12-19', '03/04/2027').replace('2026-12-21', '05/06/2027').replace('2026-12-17', '07/08/2027');
  const d = discover([csv('items.csv', ITEMS), csv('po-open.csv', PO), csv('so-open.csv', so)], { asOfDay });
  const model = M.createModel(d, { tenantId: 't' });
  assert.ok(M.questions(model).some((q) => q.assertionId.startsWith('dateOrder:so-open.csv')));
});
check('currency ambiguity: a bare "$" price is not taken as rupees or dollars', () => {
  const so = SO.replace(/"([\d,]+\.\d\d)"/g, '"$$$1"');
  const tables = [csv('items.csv', ITEMS), csv('po-open.csv', PO), csv('so-open.csv', so)];
  const d = discover(tables, { asOfDay });
  const model = M.createModel(d, { tenantId: 't' });
  for (const q of M.questions(model)) M.answer(model, q.assertionId, { decision: 'CONFIRM' }, steward);
  const rec = materialize(model, tables, { strict: true, currency: 'INR', asOfDay });
  const so2 = rec.orders.filter((o) => o._table === 'so-open.csv');
  assert.ok(so2.every((o) => o.currency !== 'INR' || o.price == null), 'no "$" amount silently booked as INR');
});

// ── Mixed conventions across files, and the Apex variants ───────────────
check('mixed conventions: Dr suffixes in sales, plain amounts in purchases, roles both right', () => {
  const so = SO.replace(/"([\d,]+\.\d\d)"/g, '"$1 Dr"');
  const d = discover([csv('items.csv', ITEMS), csv('po-open.csv', PO), csv('so-open.csv', so)], { asOfDay });
  assert.equal(role(d, 'po-open.csv').role, 'purchase_lines');
  assert.equal(role(d, 'so-open.csv').role, 'orders');
});

const DS = path.join(path.dirname(new URL(import.meta.url).pathname), '../../../bench/deep-core/datasets/apex-tally');
const apex = (fn) => ['1-apex-stock-summary.csv', '2-apex-kit-bom.csv', '3-apex-po-outstanding.csv', '4-apex-so-outstanding.csv'].map((f) => csv(f, fn(f, fs.readFileSync(path.join(DS, f), 'utf8'))));
const VARIANTS = {
  baseline: (f, t) => t,
  itemByName: (f, t) => (f.startsWith('4') ? t.replace(/MTR-5HP/g, 'Motor 5HP 3-phase').replace(/PMP-SET/g, 'Pump Set 5HP (assembled)').replace(/VLV-50/g, 'Gate Valve 50mm').replace('Item Code', 'Name of Item') : t),
  drCrSuffix: (f, t) => (f.startsWith('4') ? t.replace(/"([\d,]+\.\d\d)"/g, '"$1 Dr"').replace(/,(15000|62000|24900)\b/g, ',$1 Dr') : t),
  swappedNames: (f, t) => t,
};
check('Apex variants: the SO file is never read as purchases, the PO file never as sales', () => {
  for (const [name, fn] of Object.entries(VARIANTS)) {
    let tables = apex(fn);
    if (name === 'swappedNames') tables = tables.map((t) => ({ ...t, name: t.name.replace('po-outstanding', 'TMP').replace('so-outstanding', 'po-outstanding').replace('TMP', 'so-outstanding') }));
    const d = discover(tables, { asOfDay });
    for (const t of d.tables) {
      const headers = tables.find((x) => x.name === t.name).headers;
      const sales = headers.includes('SO No');
      const purchase = headers.includes('PO No');
      if (sales) assert.ok(!(t.role === 'purchase_lines'), `${name}: sales file read as purchases`);
      if (purchase) assert.ok(!(t.role === 'orders'), `${name}: purchase file read as sales`);
    }
  }
});

check('a line-number column (1, 2) is never read as the quantity still to deliver', () => {
  // Meridian-style SO file where one order has a second line: "Ln" holds 1 and 2,
  // always below Qty. Before the fix it was ACCEPTED as the open quantity, so every
  // order counted 1 or 2 units, with no question asked.
  const so = csv('so.csv', `SO,Ln,Party,Item Code,Qty,Rate,Due
SO-101,1,Kiran Electricals,LED-40W,100,"1,250.50",2026-11-25
SO-102,1,Pioneer Builders,LED-40W,100,"1,250.50",2026-11-29
SO-102,2,Pioneer Builders,LED-40W,50,"1,250.50",2026-12-10
SO-103,1,Sai Contractors,KIT-OFF,5,"15,000.00",2026-11-30
SO-104,1,Metro Mall,CBL-25,40,"15.00",2026-12-09
`);
  const items = csv('items.csv', 'Item Code,Name,Stock\nLED-40W,LED Panel 40W,60\nKIT-OFF,Office Lighting Kit,2\nCBL-25,Cable 2.5mm,500\n');
  const d = discover([items, so]);
  const f = role(d, 'so.csv').fields;
  assert.ok(!f.outstanding_quantity || f.outstanding_quantity.header !== 'Ln' || f.outstanding_quantity.status !== 'ACCEPTED', JSON.stringify(f.outstanding_quantity));
  assert.equal(f.quantity.header, 'Qty');
});

check('a count that is never above the quantity (boxes) is asked about, not read as the open quantity', () => {
  // "Boxes" 2..12 is below Qty on every row, like an open quantity would be. Without
  // its name it may be a proposal for a person, never ACCEPTED on its own.
  const so = csv('so.csv', `SO,Party,Item Code,Qty,Boxes,Rate,Due
SO-101,Kiran Electricals,LED-40W,100,10,"1,250.50",2026-11-25
SO-102,Pioneer Builders,LED-40W,150,12,"1,250.50",2026-11-29
SO-103,Sai Contractors,KIT-OFF,5,2,"15,000.00",2026-11-30
SO-104,Metro Mall,CBL-25,40,4,"15.00",2026-12-09
SO-105,Metro Mall,CBL-25,64,8,"15.00",2026-12-12
`);
  const items = csv('items.csv', 'Item Code,Name,Stock\nLED-40W,LED Panel 40W,60\nKIT-OFF,Office Lighting Kit,2\nCBL-25,Cable 2.5mm,500\n');
  const f = role(discover([items, so]), 'so.csv').fields;
  assert.equal(f.quantity.header, 'Qty');
  assert.ok(!f.outstanding_quantity || f.outstanding_quantity.status !== 'ACCEPTED', JSON.stringify(f.outstanding_quantity));
  // With its name, the open quantity is still read without a question.
  const named = csv('so.csv', `SO,Party,Item Code,Qty,Open Qty,Rate,Due
SO-101,Kiran Electricals,LED-40W,100,10,"1,250.50",2026-11-25
SO-102,Pioneer Builders,LED-40W,150,12,"1,250.50",2026-11-29
SO-103,Sai Contractors,KIT-OFF,5,2,"15,000.00",2026-11-30
SO-104,Metro Mall,CBL-25,40,4,"15.00",2026-12-09
`);
  const g = role(discover([items, named]), 'so.csv').fields;
  assert.deepEqual([g.outstanding_quantity.header, g.outstanding_quantity.status], ['Open Qty', 'ACCEPTED']);
});

check('a price list of whole numbers is not an identifier: an order "Rate" among those prices is read as the price, not a reference', () => {
  const items = ['Item Code,Description,Stock,Sale Rate', ...Array.from({ length: 12 }, (_, i) => `ITM-${i},Item ${i},${i * 3},${100 + i * 7}`)].join('\n');
  const sos = ['SO,Party,Item Code,Qty,Rate,Due', ...Array.from({ length: 12 }, (_, i) => `SO-${i},Customer ${i % 4},ITM-${i},${5 + i},${100 + i * 7},2026-12-${String(10 + i).padStart(2, '0')}`)].join('\n');
  const d = discover([csv('items.csv', items), csv('orders.csv', sos)], { asOfDay: '2026-12-01' });
  assert.ok(!d.relationships.some((r) => r.from.header === 'Rate'), JSON.stringify(d.relationships));
  assert.ok(!role(d, 'items.csv').keys.includes('Sale Rate'));
  assert.equal(role(d, 'orders.csv').fields.unit_price && role(d, 'orders.csv').fields.unit_price.header, 'Rate');
});
console.log(`\n${passed} passed`);

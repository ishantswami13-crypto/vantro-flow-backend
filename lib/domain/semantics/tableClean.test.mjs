// Rows that are not data: repeated page headers and total rows.
// Run: node lib/domain/semantics/tableClean.test.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { dropNonDataRows, isRepeatedHeader, isTotalRow, excelSerialDates, perUnitNumbers, nilAsZero } = require('./tableClean');

let passed = 0;
function check(name, fn) { fn(); passed += 1; console.log(`ok ${name}`); }

const headers = ['SO', 'Ln', 'Party', 'Item Code', 'Qty', 'Rate', 'Due'];
try {
  check('a repeated header and a grand total are dropped and named; data rows stay in order', () => {
    const rows = [
      ['SO-1', '1', 'Kiran', 'LED', '10', '1,250.50', '2026-11-21'],
      [' SO ', 'Ln', 'Party', 'Item Code', 'Qty', 'Rate', 'Due'],
      ['SO-2', '1', 'Pioneer', 'LED', '150', '1,250.50', '2026-11-29'],
      ['Grand Total', '', '', '', '160', '2,01,330.00', ''],
    ];
    const r = dropNonDataRows({ headers, rows });
    assert.deepEqual(r.rows.map((x) => x[0]), ['SO-1', 'SO-2']);
    assert.deepEqual(r.dropped, [{ kind: 'REPEATED_HEADER', label: null, after: 'SO-1' }, { kind: 'TOTAL', label: 'Grand Total', after: 'SO-2' }]);
  });
  check('total labels in Chinese and with units or Dr/Cr are recognised', () => {
    assert.ok(isTotalRow(['合計', '', '', '', '12 Nos', 'NT$ 3,450,000', '']));
    assert.ok(isTotalRow(['', 'Sub-Total:', '', '', '', '12,500.00 Dr', '']));
    assert.ok(isTotalRow(['總計', '', '', '', '', '(1,200.00)', '']));
  });
  check('real data that merely mentions a total is kept', () => {
    assert.ok(!isTotalRow(['SO-9', '1', 'Total Solutions Pvt Ltd', 'LED', '5', '100', '2026-12-01']), 'a customer named Total ...');
    assert.ok(!isTotalRow(['Total Station', '', '', '', '1', '100', '']), 'an item called Total Station');
    assert.ok(!isTotalRow(['Total', 'Kiran', '', '', '10', '', '']), 'a second text cell: not a plain total row');
    assert.ok(!isRepeatedHeader(headers, ['SO', 'Ln', '', '', '', '', '']), 'two matching cells are not enough');
    assert.ok(!isRepeatedHeader(headers, ['SO', 'Ln', 'Party', 'LED', '10', '5', '2026-11-01']), 'three of seven filled cells: under 80%');
  });
  check('spreadsheet day numbers in a date column become dates; amounts named "due" do not', () => {
    const h = ['PO', 'ETA', 'Amount Due', 'Note'];
    const r = excelSerialDates({ headers: h, rows: [['PO-1', '46353', '46353', 'x'], ['PO-2', '46358', '41000', 'y'], ['PO-3', '', '50000', 'z']] });
    assert.deepEqual(r.rows.map((x) => x[1]), ['2026-11-27', '2026-12-02', '']);
    assert.deepEqual(r.rows.map((x) => x[2]), ['46353', '41000', '50000'], 'Amount Due is money');
    assert.deepEqual(r.converted, [{ header: 'ETA', example: '46353 = 2026-11-27' }]);
    const mixed = excelSerialDates({ headers: ['SO', 'Due'], rows: [['S1', '46353'], ['S2', '2026-12-01'], ['S3', '12345']] });
    assert.deepEqual(mixed.converted, [], 'under 90% day numbers: left for the normal date checks');
  });
  check('prices written with their unit read as the number, only where most of the column is written so', () => {
    const r = perUnitNumbers({ headers: ['SO', 'Rate', 'Note'], rows: [['S1', '1,250.50/pcs', 'per pc'], ['S2', '₹480 per pc', '2/box'], ['S3', '15000', 'ok']] });
    assert.deepEqual(r.rows.map((x) => x[1]), ['1,250.50', '₹480', '15000']);
    assert.deepEqual(r.rows.map((x) => x[2]), ['per pc', '2/box', 'ok'], 'one cell in three is not "most of the column"');
    assert.deepEqual(r.converted, [{ header: 'Rate', example: '1,250.50/pcs' }]);
  });
  check('"Nil" in a number column reads as 0; a text column that says nil is left alone', () => {
    const r = nilAsZero({ headers: ['Item', 'Closing Qty', 'Remark'], rows: [['A', '120', 'nil'], ['B', 'Nil', 'ok'], ['C', '(20)', 'none'], ['D', '-', '']] });
    assert.deepEqual(r.rows.map((x) => x[1]), ['120', '0', '(20)', '-']);
    assert.deepEqual(r.rows.map((x) => x[2]), ['nil', 'ok', 'none', ''], 'Remark has words other than nil');
    assert.deepEqual(r.converted, [{ header: 'Closing Qty', example: 'Nil', count: 1 }]);
    assert.deepEqual(nilAsZero({ headers: ['Q'], rows: [['Nil'], ['NIL']] }).converted, [], 'a column of only Nil is not known to be a number');
  });
  console.log(`\n${passed} passed`);
} catch (e) { console.error(e); process.exitCode = 1; }

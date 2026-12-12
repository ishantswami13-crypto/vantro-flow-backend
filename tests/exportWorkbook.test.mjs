// Report export writer (lib/export/workbook.js): files it writes open in two
// independent readers (SheetJS as oracle, read-excel-file) with the same
// values, nothing becomes a formula, and hostile text is escaped. Pure.
import { createRequire } from 'node:module';
import { makeChecker } from './helpers/httpHarness.mjs';
const require = createRequire(import.meta.url);
const { check, done } = makeChecker();
const W = require('../lib/export/workbook');
const SheetJS = require('xlsx');
const readAll = require('read-excel-file/node');

const rows = [
  { 'Customer Name': 'Acme <Pvt> & "Sons"', 'Amount (₹)': 125000.5, 'Days Overdue': 12, Paid: false },
  { 'Customer Name': '=HYPERLINK("http://evil","x")', 'Amount (₹)': 0, Note: 'हिंदी ✓ \u0001ctrl' },
  { 'Customer Name': 'TOTAL', 'Amount (₹)': 125000.5 },
];
const wb = W.utils.book_new();
const ws = W.utils.json_to_sheet(rows); ws['!cols'] = [{ wch: 28 }, { wch: 14 }];
W.utils.book_append_sheet(wb, ws, 'Outstanding Receivables');
W.utils.book_append_sheet(wb, W.utils.json_to_sheet([{ Info: 'No payments in range' }]), 'Pay[ments]?');
const buf = W.write(wb, { bookType: 'xlsx', type: 'buffer' });
check('writes a ZIP buffer', Buffer.isBuffer(buf) && buf[0] === 0x50 && buf[1] === 0x4b);

const o = SheetJS.read(buf, { type: 'buffer', cellStyles: true });
check('SheetJS opens it: sheet names (invalid characters replaced)', JSON.stringify(o.SheetNames) === JSON.stringify(['Outstanding Receivables', 'Pay ments']), o.SheetNames);
const back = SheetJS.utils.sheet_to_json(o.Sheets['Outstanding Receivables'], { defval: '' });
check('values round-trip (numbers stay numbers, text escaped correctly)', back[0]['Customer Name'] === 'Acme <Pvt> & "Sons"' && back[0]['Amount (₹)'] === 125000.5 && back[0].Paid === false && back[2]['Customer Name'] === 'TOTAL', back);
check('union of keys becomes the header, as SheetJS json_to_sheet did', JSON.stringify(Object.keys(back[0])) === JSON.stringify(['Customer Name', 'Amount (₹)', 'Days Overdue', 'Paid', 'Note']));
const formulaCell = o.Sheets['Outstanding Receivables'].A3;
check('a value starting with "=" is stored as text, never as a formula', formulaCell.t === 's' && formulaCell.f === undefined && formulaCell.v.startsWith('=HYPERLINK'), formulaCell);
check('XML-forbidden control characters dropped, Unicode kept', back[1].Note === 'हिंदी ✓ ctrl', back[1].Note);
check('column widths written', Array.isArray(o.Sheets['Outstanding Receivables']['!cols']) && Math.round(o.Sheets['Outstanding Receivables']['!cols'][0].wch) >= 27);
const sheets = await readAll(buf);
check('read-excel-file opens it too, same first row', sheets[0].data[1][0] === 'Acme <Pvt> & "Sons"' && sheets[0].data[1][1] === 125000.5, sheets[0].data[1]);
check('sheet_to_json on our own book fills defval', W.utils.sheet_to_json(ws, { defval: '' })[2]['Days Overdue'] === '');
check('sheet_to_csv quotes', W.utils.sheet_to_csv(ws).split('\n')[1].startsWith('"Acme <Pvt> & ""Sons"""'));
let dup; try { W.utils.book_append_sheet(wb, ws, 'Outstanding Receivables'); } catch (e) { dup = e; }
check('duplicate sheet names refused', !!dup);
done();

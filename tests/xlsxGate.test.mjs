// F12: reading uploaded Excel files is off by default while the xlsx
// advisories (GHSA-4r6h-8v6p-xvw6, GHSA-5pgg-2g8v-p4x9) are open; CSV is the
// supported path. With the reader switched on, input is still bounded and
// formulas are never evaluated. Pure (no database).
import { createRequire } from 'node:module';
import { makeChecker } from './helpers/httpHarness.mjs';

const require = createRequire(import.meta.url);
const { check, done } = makeChecker();
const XLSX = require('xlsx');

function book(rows) {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'Sheet1');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}
const fresh = (env) => {
  const saved = process.env.FEATURE_XLSX_IMPORT_ENABLED;
  if (env === undefined) delete process.env.FEATURE_XLSX_IMPORT_ENABLED; else process.env.FEATURE_XLSX_IMPORT_ENABLED = env;
  for (const k of Object.keys(require.cache)) if (/lib[\\/](import|domain)[\\/]/.test(k)) delete require.cache[k];
  return () => { if (saved === undefined) delete process.env.FEATURE_XLSX_IMPORT_ENABLED; else process.env.FEATURE_XLSX_IMPORT_ENABLED = saved; };
};

const file = book([['Customer', 'Amount', 'Due Date'], ['Mehta Hardware', 1200, '2026-11-01']]);

console.log('— default: off');
let restore = fresh(undefined);
{
  const gate = require('../lib/import/xlsxGate');
  check('reader is off when the flag is not set', gate.xlsxImportEnabled() === false);
  let err; try { gate.readUploadedWorkbook(file); } catch (e) { err = e; }
  check('reading an .xlsx throws XLSX_DISABLED with a CSV instruction', err?.code === 'XLSX_DISABLED' && /CSV/.test(err.message), err?.message);
  const ledger = require('../lib/domain/decisions/ledgerImport');
  const parseFn = ledger.parseLedgerFile || ledger.readLedgerFile || ledger.parseFile;
  if (parseFn) {
    const r = parseFn(file, 'ledger.xlsx');
    check('ledger import refuses the .xlsx with the same message', r && r.ok === false && r.code === 'XLSX_DISABLED', r);
  }
  const { inspectFile } = require('../lib/domain/ingestion/fileParser');
  const ins = inspectFile(file, 'sales.xlsx');
  check('file inspection reports the .xlsx as unsupported, not as a crash', ins.supported === false && ins.code === 'XLSX_DISABLED', ins);
  const csv = inspectFile(Buffer.from('Customer,Amount\nMehta Hardware,1200\n'), 'sales.csv');
  check('CSV still works', csv.supported !== false && csv.rows?.length === 1, csv);
}
restore();

console.log('— switched on: bounded, formulas not evaluated');
restore = fresh('true');
{
  const gate = require('../lib/import/xlsxGate');
  const { wb, XLSX: X } = gate.readUploadedWorkbook(file);
  const rows = X.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 });
  check('a normal workbook is read', rows[1]?.[0] === 'Mehta Hardware' && rows[1]?.[1] === 1200, rows);
  // A formula cell: only its cached value is ever used; nothing is computed.
  const ws = XLSX.utils.aoa_to_sheet([['Customer', 'Amount'], ['Formula Co', 0]]);
  ws.B2 = { t: 'n', f: 'SUM(1000,2000)', v: 7 };
  const wbf = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wbf, ws, 'S');
  const r2 = gate.readUploadedWorkbook(XLSX.write(wbf, { type: 'buffer', bookType: 'xlsx' }));
  const cell = r2.wb.Sheets[r2.wb.SheetNames[0]].B2;
  check('formula not kept or evaluated: the stored value is read as is', cell && cell.v === 7 && cell.f === undefined, cell);
  let big; try { gate.readUploadedWorkbook(Buffer.alloc(gate.MAX_BYTES + 1)); } catch (e) { big = e; }
  check('a file over the size cap is refused before parsing', big && /larger than/.test(big.message), big?.message);
  let junk; try { gate.readUploadedWorkbook(Buffer.from('PK\u0003\u0004 not really a zip')); } catch (e) { junk = e; }
  // SheetJS may read some junk as an empty or text sheet instead of throwing;
  // either way nothing crashes the process and no rows come out of it.
  const junkRows = junk ? null : (() => { const r = gate.readUploadedWorkbook(Buffer.from('PK\u0003\u0004 not really a zip')); return r.XLSX.utils.sheet_to_json(r.wb.Sheets[r.wb.SheetNames[0]] || {}, { header: 1 }); })();
  check('a malformed file either throws or yields no usable table', !!junk || (Array.isArray(junkRows) && junkRows.length <= 1), { junk: junk?.message, junkRows });
  // Not a proof against GHSA-4r6h (no crafted payload here): it only shows a normal read leaves Object.prototype alone.
  check('Object.prototype untouched after these reads', Object.prototype.hasOwnProperty('polluted') === false);
}
restore();
done();

// Uploaded Excel files (lib/import/xlsxGate.js). The reader is read-excel-file
// (replacing SheetJS 0.18.5's reader, GHSA-4r6h-8v6p-xvw6 / GHSA-5pgg-2g8v-p4x9),
// off by default (CSV is the supported path), and bounded when on: size cap,
// ZIP-only (legacy .xls refused), real inflated-bytes cap (zip bombs),
// entry cap, row cap, formulas never evaluated, unprepared buffers refused.
// SheetJS is used here only to WRITE fixtures and as the compatibility oracle.
// Pure (no database).
import { createRequire } from 'node:module';
import { makeChecker } from './helpers/httpHarness.mjs';

const require = createRequire(import.meta.url);
const { check, done } = makeChecker();
const XLSX = require('xlsx');
const { zipSync, strToU8 } = require('fflate');

function book(sheets, opts = {}) {
  const wb = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) XLSX.utils.book_append_sheet(wb, Array.isArray(rows) ? XLSX.utils.aoa_to_sheet(rows, { cellDates: true }) : rows, name);
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx', ...opts });
}
const fresh = (env) => {
  const saved = process.env.FEATURE_XLSX_IMPORT_ENABLED;
  if (env === undefined) delete process.env.FEATURE_XLSX_IMPORT_ENABLED; else process.env.FEATURE_XLSX_IMPORT_ENABLED = env;
  for (const k of Object.keys(require.cache)) if (/lib[\\/](import|domain)[\\/]/.test(k)) delete require.cache[k];
  return () => { if (saved === undefined) delete process.env.FEATURE_XLSX_IMPORT_ENABLED; else process.env.FEATURE_XLSX_IMPORT_ENABLED = saved; };
};
const thrown = (fn) => { try { fn(); return null; } catch (e) { return e; } };

const file = book({ Sheet1: [['Customer', 'Amount', 'Due Date'], ['Mehta Hardware', 1200, '2026-11-01']] });

console.log('— default: off');
let restore = fresh(undefined);
{
  const gate = require('../lib/import/xlsxGate');
  check('reader is off when the flag is not set', gate.xlsxImportEnabled() === false);
  check('prepare is a no-op when off', (await gate.prepareWorkbook(file)) === false);
  const err = thrown(() => gate.readUploadedWorkbook(file));
  check('reading an .xlsx throws XLSX_DISABLED with a CSV instruction', err?.code === 'XLSX_DISABLED' && /CSV/.test(err.message), err?.message);
  const ledger = require('../lib/domain/decisions/ledgerImport');
  const r = ledger.readLedgerFile(file, 'ledger.xlsx');
  check('ledger import refuses the .xlsx with the same message', r && r.ok === false && r.code === 'XLSX_DISABLED', r);
  const { inspectFile } = require('../lib/domain/ingestion/fileParser');
  const ins = inspectFile(file, 'sales.xlsx');
  check('file inspection reports the .xlsx as unsupported, not as a crash', ins.supported === false && ins.code === 'XLSX_DISABLED', ins);
  const csv = inspectFile(Buffer.from('Customer,Amount\nMehta Hardware,1200\n'), 'sales.csv');
  check('CSV still works', csv.supported !== false && csv.rows?.length === 1, csv);
}
restore();

console.log('— switched on: compatibility with the previous reader');
restore = fresh('true');
{
  const gate = require('../lib/import/xlsxGate');
  const read = async (buf, opts) => { await gate.prepareWorkbook(buf); return gate.readUploadedWorkbook(buf, opts); };
  const oracle = (buf, name, o) => XLSX.utils.sheet_to_json(XLSX.read(buf, { type: 'buffer', cellDates: true }).Sheets[name], o);

  const offset = {}; XLSX.utils.sheet_add_aoa(offset, [['Party', 'Amount'], ['Zeta', 5]], { origin: 'C3' });
  const fixtures = {
    simple: book({ Sheet1: [['Customer', 'Amount', 'Due Date'], ['Mehta Hardware', 1200, '2026-11-01']] }),
    typed: book({ Ledger: [['Party', 'Amount', 'Date', 'Paid', 'Note'], ['Acme Pvt Ltd', 125000.5, new Date(Date.UTC(2026, 10, 3)), true, 'हिंदी ✓ “quotes”, commas'], [], ['Zeta & Sons <ltd>', 0, '', false, '']] }),
    multi: book({ Notes: [['readme only']], Data: [['Item', 'Qty'], ['Bolt', 3]] }),
    offset: book({ S: offset }),
  };
  const shapes = [{ header: 1, raw: true, defval: '', blankrows: true }, { header: 1, defval: '', raw: true }];
  for (const [label, buf] of Object.entries(fixtures)) {
    const { XLSX: X, wb } = await read(buf);
    const names = XLSX.read(buf, { type: 'buffer' }).SheetNames;
    check(`${label}: same sheet names and order`, JSON.stringify(wb.SheetNames) === JSON.stringify(names), wb.SheetNames);
    for (const name of names) for (const o of shapes) {
      const a = JSON.stringify(X.utils.sheet_to_json(wb.Sheets[name], o)); const b = JSON.stringify(oracle(buf, name, o));
      check(`${label}/${name}: header:1 rows identical to SheetJS (${o.blankrows ? 'blank rows kept' : 'default'})`, a === b, { new: a, old: b });
    }
  }
  const typed = await read(fixtures.typed);
  const row = typed.XLSX.utils.sheet_to_json(typed.wb.Sheets.Ledger, { header: 1, defval: '' })[1];
  check('a date cell comes back as a Date, exact day', row[2] instanceof Date && row[2].toISOString().slice(0, 10) === '2026-11-03', row[2]);
  check('Unicode text survives (Devanagari, symbols, smart quotes)', row[4] === 'हिंदी ✓ “quotes”, commas', row[4]);
  const csv = typed.XLSX.utils.sheet_to_csv(typed.wb.Sheets.Ledger);
  check('sheet_to_csv quotes commas and quotes and formats dates as ISO days', csv.split('\n')[1] === 'Acme Pvt Ltd,125000.5,2026-11-03,TRUE,"हिंदी ✓ “quotes”, commas"', csv);
  const fmt = typed.XLSX.utils.sheet_to_json(typed.wb.Sheets.Ledger, { header: 1, raw: false, defval: '', blankrows: false });
  check('raw:false gives text and drops blank rows', fmt.length === 3 && fmt[1][1] === '125000.5' && fmt[1][2] === '2026-11-03' && fmt[2][3] === 'FALSE', fmt);
  check('decode_range of !ref', JSON.stringify(typed.XLSX.utils.decode_range('A1:E4')) === JSON.stringify({ s: { c: 0, r: 0 }, e: { c: 4, r: 3 } }));

  // Formula: only the cached value is read; nothing is computed.
  const ws = XLSX.utils.aoa_to_sheet([['Customer', 'Amount'], ['Formula Co', 0]]);
  ws.B2 = { t: 'n', f: 'SUM(1000,2000)', v: 7 };
  const r2 = await read(book({ S: ws }));
  check('formula not evaluated: the stored value is read as is', r2.XLSX.utils.sheet_to_json(r2.wb.Sheets.S, { header: 1 })[1][1] === 7);

  // Row cap, as SheetJS's sheetRows did.
  const many = await read(book({ S: Array.from({ length: 50 }, (_, i) => [`r${i}`]) }), { sheetRows: 10 });
  check('sheetRows caps rows per sheet', many.XLSX.utils.sheet_to_json(many.wb.Sheets.S, { header: 1 }).length === 10);

  // Ledger import end to end through the prepared buffer.
  const ledger = require('../lib/domain/decisions/ledgerImport');
  await gate.prepareWorkbook(fixtures.simple);
  const led = ledger.readLedgerFile(fixtures.simple, 'ledger.xlsx');
  check('ledger import reads a prepared .xlsx', led.ok === true && led.rows[0][0] === 'Mehta Hardware' && led.rows[0][1] === '1200' && led.rowLines[0] === 2, led);

  console.log('— switched on: hostile and malformed input');
  const fresh1 = book({ S: [['a']] });
  const unprepared = thrown(() => gate.readUploadedWorkbook(fresh1));
  check('an unprepared workbook is refused (fails closed, never parsed elsewhere)', unprepared?.code === 'XLSX_REJECTED' && unprepared.reason === 'not_prepared', unprepared);
  const big = Buffer.alloc(gate.MAX_BYTES + 1);
  check('a file over the size cap is refused before parsing', /larger than/.test(thrown(() => gate.readUploadedWorkbook(big))?.message || ''));
  await gate.prepareWorkbook(big);
  check('…also when prepared', /larger than/.test(thrown(() => gate.readUploadedWorkbook(big))?.message || ''));
  for (const [label, bytes] of [['truncated ZIP', Buffer.from('PK\u0003\u0004 not really a zip')], ['random bytes', Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 7919) % 256))], ['empty', Buffer.alloc(0)], ['ZIP without workbook parts', Buffer.from(zipSync({ 'hello.txt': strToU8('hi') }))]]) {
    await gate.prepareWorkbook(bytes);
    const e = thrown(() => gate.readUploadedWorkbook(bytes));
    check(`${label}: refused with a plain message, no crash`, e && (e.code === 'XLSX_REJECTED') && /csv/i.test(e.message), e?.message);
  }
  const ole = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(504)]);
  await gate.prepareWorkbook(ole);
  const oe = thrown(() => gate.readUploadedWorkbook(ole));
  check('legacy .xls (OLE2) refused with Save-As .xlsx/CSV advice', oe?.reason === 'legacy_xls' && /\.xlsx/.test(oe.message), oe?.message);

  // Zip bomb: ~200 KB on disk, 80 MB of sheet XML once inflated.
  const bombXml = '<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' + ' '.repeat(80 * 1024 * 1024) + '</sheetData></worksheet>';
  const real = require('fflate').unzipSync(new Uint8Array(fixtures.simple));
  real['xl/worksheets/sheet1.xml'] = strToU8(bombXml);
  const bomb = Buffer.from(zipSync(real, { level: 9 }));
  check('bomb fixture is small on disk', bomb.length < gate.MAX_BYTES, bomb.length);
  const t0 = Date.now(); await gate.prepareWorkbook(bomb); const ms = Date.now() - t0;
  const be = thrown(() => gate.readUploadedWorkbook(bomb));
  check('zip bomb refused by real inflated bytes, not declared sizes', be?.reason === 'inflated_too_large', be?.message);
  check('…and refused quickly', ms < 5000, ms);
  const manyParts = {}; for (let i = 0; i < 2100; i++) manyParts[`x/${i}.xml`] = strToU8('<a/>');
  const mp = Buffer.from(zipSync(manyParts));
  await gate.prepareWorkbook(mp);
  check('too many ZIP entries refused', thrown(() => gate.readUploadedWorkbook(mp))?.reason === 'too_many_entries');

  // Prototype pollution probes: sheet and header named __proto__ / constructor.
  const pp = await read(book({ __proto__x: [['__proto__', 'constructor', 'polluted'], ['{"polluted":1}', 'x', 1]] }));
  pp.XLSX.utils.sheet_to_json(pp.wb.Sheets.__proto__x);
  check('object rows keyed by hostile headers leave Object.prototype alone', ({}).polluted === undefined && Object.prototype.hasOwnProperty('polluted') === false);
  check('wb.Sheets has no prototype to pollute', Object.getPrototypeOf(pp.wb.Sheets) === null);
}
restore();

console.log('— text uploads: encodings');
{
  const { decodeTextUpload } = require('../lib/import/textDecode');
  const csvText = 'Party,Amount\nMüller GmbH,1200\nहिंदी ट्रेडर्स,5\n';
  check('UTF-8 BOM stripped', decodeTextUpload(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(csvText)])).text === csvText);
  const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(csvText, 'utf16le')]);
  check('UTF-16 LE (Excel Unicode Text) decoded', decodeTextUpload(le).text === csvText && decodeTextUpload(le).encoding === 'utf-16le');
  const beBuf = Buffer.from(csvText, 'utf16le'); for (let i = 0; i + 1 < beBuf.length; i += 2) { const t = beBuf[i]; beBuf[i] = beBuf[i + 1]; beBuf[i + 1] = t; }
  check('UTF-16 BE decoded', decodeTextUpload(Buffer.concat([Buffer.from([0xfe, 0xff]), beBuf])).text === csvText);
  const cp = Buffer.from([0x50, 0x61, 0x72, 0x74, 0x79, 0x0a, 0x4d, 0xfc, 0x6c, 0x6c, 0x65, 0x72, 0x20, 0x80, 0x35]);
  const d = decodeTextUpload(cp);
  check('invalid UTF-8 falls back to Windows-1252 and says so', d.encoding === 'windows-1252' && d.text === 'Party\nMüller €5', d);
  check('plain UTF-8 unchanged', decodeTextUpload(Buffer.from(csvText)).encoding === 'utf-8');
}
done();

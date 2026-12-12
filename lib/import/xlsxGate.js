'use strict';
// Reading uploaded Excel files goes through here.
//
// Ascension (Dec 2026): the reader is read-excel-file (MIT, maintained on npm,
// 0 advisories at adoption) instead of SheetJS xlsx 0.18.5, whose reader has
// two open advisories (GHSA-4r6h-8v6p-xvw6 prototype pollution,
// GHSA-5pgg-2g8v-p4x9 ReDoS) and whose fixed releases are not on npm.
// SheetJS is still used to WRITE our own report exports (both advisories are
// in its reader; it never parses uploaded bytes any more).
//
// The reader stays behind FEATURE_XLSX_IMPORT_ENABLED (default OFF) until the
// founder turns it on; CSV remains the supported default path.
//
// Every upload is bounded before the reader sees it:
//   - compressed size cap (XLSX_IMPORT_MAX_BYTES, default 5 MB)
//   - must be a ZIP (.xlsx); legacy .xls (OLE2) is refused with a clear message
//   - the ZIP is inflated once with a hard cap on total decompressed bytes
//     (XLSX_IMPORT_MAX_INFLATED_BYTES, default 60 MB) and on entry count, so a
//     zip bomb is stopped by bytes actually produced, not by declared sizes
//   - formulas are never evaluated (cached values only)
//   - row cap per sheet (sheetRows, default 20001)
//
// The reader is asynchronous; the import code that consumes a workbook is
// synchronous (and shared with demos and benchmarks that read CSV). So reading
// is two steps:
//   1. `await prepareWorkbook(buffer)` (or the prepareUpload middleware right
//      after multer) parses the workbook once and keeps the result, or the
//      refusal, in a WeakMap keyed by that Buffer. Non-spreadsheet bytes (CSV)
//      are left alone.
//   2. readUploadedWorkbook(buffer) stays synchronous and returns { XLSX, wb }
//      in the subset of the SheetJS shape callers use (wb.SheetNames,
//      wb.Sheets[name]['!ref'], XLSX.utils.sheet_to_json / sheet_to_csv /
//      decode_range). A workbook that was never prepared is refused (fails
//      closed), it is never parsed by another library.

const MAX_BYTES = Number(process.env.XLSX_IMPORT_MAX_BYTES || 5 * 1024 * 1024);
const MAX_INFLATED = Number(process.env.XLSX_IMPORT_MAX_INFLATED_BYTES || 60 * 1024 * 1024);
const MAX_ENTRIES = 2000;
const DEFAULT_SHEET_ROWS = 20001;

const XLSX_DISABLED_MESSAGE = 'Excel files are switched off in this build. In Excel or Google Sheets choose File > Save As (or Download) > CSV UTF-8, then upload the .csv file.';
const XLS_LEGACY_MESSAGE = 'This is an older Excel .xls file, which Starlane does not read. In Excel choose File > Save As > Excel Workbook (.xlsx) or CSV UTF-8, then upload that file.';

class XlsxDisabledError extends Error {
  constructor() { super(XLSX_DISABLED_MESSAGE); this.code = 'XLSX_DISABLED'; }
}
class XlsxRejectedError extends Error {
  constructor(message, reason) { super(message); this.code = 'XLSX_REJECTED'; this.reason = reason; }
}

function xlsxImportEnabled() {
  return String(process.env.FEATURE_XLSX_IMPORT_ENABLED || '').toLowerCase() === 'true';
}

const isZip = (b) => b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;
const isOle2 = (b) => b.length >= 8 && b.readUInt32BE(0) === 0xd0cf11e0 && b.readUInt32BE(4) === 0xa1b11ae1;

/** Inflate every entry once, counting real output bytes; throws past the caps. */
function checkInflatedSize(buffer, maxInflated = MAX_INFLATED) {
  const { Unzip, UnzipInflate } = require('fflate');
  let total = 0; let entries = 0; let failure = null;
  const uz = new Unzip();
  uz.register(UnzipInflate);
  uz.onfile = (f) => {
    entries += 1;
    if (entries > MAX_ENTRIES) { failure = failure || new XlsxRejectedError('This workbook has too many internal parts to be a normal spreadsheet.', 'too_many_entries'); return; }
    f.ondata = (err, chunk) => {
      if (failure) return;
      if (err) { failure = new XlsxRejectedError('Could not read this file. Save it as .csv and try again.', 'corrupt'); return; }
      total += chunk ? chunk.length : 0;
      if (total > maxInflated) { failure = new XlsxRejectedError(`This workbook expands to more than ${Math.round(maxInflated / 1024 / 1024)} MB of data. Split it or save it as .csv.`, 'inflated_too_large'); f.terminate(); }
    };
    f.start();
  };
  try { uz.push(new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.length), true); } catch (e) {
    if (!failure) failure = new XlsxRejectedError('Could not read this file. Save it as .csv and try again.', 'corrupt');
  }
  if (failure) throw failure;
  return { inflatedBytes: total, entries };
}

function colName(n) { let s = ''; n += 1; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }
function colIndex(letters) { let n = 0; for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; }

function decode_cell(a) { const m = /^([A-Z]+)(\d+)$/.exec(String(a).toUpperCase()); if (!m) throw new Error('bad cell'); return { c: colIndex(m[1]), r: Number(m[2]) - 1 }; }
function decode_range(ref) { const [a, b] = String(ref).split(':'); const s = decode_cell(a); return { s, e: b ? decode_cell(b) : { ...s } }; }

const pad = (n) => String(n).padStart(2, '0');
function formatCell(v) {
  if (v == null) return v;
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return '';
    const d = `${v.getUTCFullYear()}-${pad(v.getUTCMonth() + 1)}-${pad(v.getUTCDate())}`;
    return (v.getUTCHours() || v.getUTCMinutes() || v.getUTCSeconds()) ? `${d} ${pad(v.getUTCHours())}:${pad(v.getUTCMinutes())}:${pad(v.getUTCSeconds())}` : d;
  }
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  return String(v);
}
const isBlank = (row) => !row || row.every((v) => v == null || v === '');

/** SheetJS-compatible subset: header:1 only (the only form callers use for uploads). */
function sheet_to_json(ws, opts = {}) {
  const rows = ws && ws._rows ? ws._rows : [];
  const hasDefval = Object.prototype.hasOwnProperty.call(opts, 'defval');
  const raw = opts.raw !== false;
  const blankrows = opts.blankrows === undefined ? opts.header === 1 : !!opts.blankrows;
  if (opts.header !== 1) {
    // Object rows keyed by the first row, as SheetJS does by default.
    const [head = [], ...body] = rows;
    const keys = head.map((h, i) => (h == null || h === '' ? `__EMPTY${i ? `_${i}` : ''}` : String(h)));
    return body.filter((r) => !isBlank(r)).map((r) => {
      const o = {};
      keys.forEach((k, i) => { let v = r[i]; if (!raw) v = formatCell(v); if (v == null) { if (hasDefval) o[k] = opts.defval; } else o[k] = v; });
      return o;
    });
  }
  const out = [];
  for (const r of rows) {
    if (!blankrows && isBlank(r)) continue;
    out.push(r.map((v) => { const x = raw ? v : formatCell(v); return x == null ? (hasDefval ? opts.defval : undefined) : x; }));
  }
  return out;
}

function csvField(v) {
  const s = v == null ? '' : formatCell(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function sheet_to_csv(ws) {
  const rows = ws && ws._rows ? ws._rows : [];
  return rows.map((r) => r.map(csvField).join(',')).join('\n');
}

const utils = Object.freeze({ sheet_to_json, sheet_to_csv, decode_range, decode_cell });

async function parseWorkbook(buffer, opts = {}) {
  if (buffer.length > MAX_BYTES) throw new Error(`file is larger than ${Math.round(MAX_BYTES / 1024 / 1024)} MB`);
  if (isOle2(buffer)) throw new XlsxRejectedError(XLS_LEGACY_MESSAGE, 'legacy_xls');
  if (!isZip(buffer)) throw new XlsxRejectedError('Could not read this file. Save it as .csv and try again.', 'not_xlsx');
  checkInflatedSize(buffer, opts.maxInflatedBytes || MAX_INFLATED);
  const readAll = require('read-excel-file/node');
  let sheets;
  try { sheets = await readAll(buffer); } catch (e) {
    throw new XlsxRejectedError('Could not read this file. Save it as .csv and try again.', 'corrupt');
  }
  const wb = { SheetNames: [], Sheets: Object.create(null) };
  for (const s of sheets || []) {
    const name = String(s.sheet);
    const data = Array.isArray(s.data) ? s.data.slice(0, DEFAULT_SHEET_ROWS) : [];
    const width = data.reduce((m, r) => Math.max(m, r.length), 0);
    const rows = data.map((r) => { const row = r.slice(); while (row.length < width) row.push(null); return row; });
    wb.SheetNames.push(name);
    wb.Sheets[name] = { _rows: rows, '!ref': rows.length && width ? `A1:${colName(width - 1)}${rows.length}` : undefined };
  }
  return { XLSX: { utils }, wb };
}

const prepared = new WeakMap(); // Buffer -> { ok, value } | { ok: false, error }

/**
 * Parse a workbook once and remember the outcome for readUploadedWorkbook.
 * Never throws for bad input (the refusal is stored and raised on read).
 * Does nothing when the reader is off or the bytes are not a workbook.
 */
async function prepareWorkbook(buffer, opts = {}) {
  if (!xlsxImportEnabled() || !Buffer.isBuffer(buffer)) return false;
  if (!isZip(buffer) && !isOle2(buffer) && buffer.length <= MAX_BYTES) return false;
  if (prepared.has(buffer)) return true;
  try { prepared.set(buffer, { ok: true, value: await parseWorkbook(buffer, opts) }); } catch (error) { prepared.set(buffer, { ok: false, error }); }
  return true;
}

/** Express middleware: prepare req.file.buffer (after multer). */
function prepareUpload() {
  return (req, res, next) => {
    const b = req && req.file && req.file.buffer;
    if (!b) return next();
    prepareWorkbook(b).then(() => next(), next);
  };
}

/**
 * Read an uploaded workbook (synchronous; see prepareWorkbook). Throws
 * XlsxDisabledError when the reader is switched off, XlsxRejectedError for
 * refused or unprepared input, and a plain Error when the file is too large.
 * opts.sheetRows caps rows per sheet as SheetJS's option did.
 */
function readUploadedWorkbook(buffer, opts = {}) {
  if (!xlsxImportEnabled()) throw new XlsxDisabledError();
  if (!Buffer.isBuffer(buffer)) throw new Error('not a file');
  if (buffer.length > MAX_BYTES) throw new Error(`file is larger than ${Math.round(MAX_BYTES / 1024 / 1024)} MB`);
  const hit = prepared.get(buffer);
  if (!hit) {
    if (isOle2(buffer)) throw new XlsxRejectedError(XLS_LEGACY_MESSAGE, 'legacy_xls');
    throw new XlsxRejectedError('Could not read this file. Save it as .csv and try again.', isZip(buffer) ? 'not_prepared' : 'not_xlsx');
  }
  if (!hit.ok) throw hit.error;
  const limit = Number(opts.sheetRows) > 0 ? Number(opts.sheetRows) : DEFAULT_SHEET_ROWS;
  const { wb } = hit.value;
  const out = { SheetNames: wb.SheetNames.slice(), Sheets: Object.create(null) };
  for (const name of wb.SheetNames) {
    const rows = wb.Sheets[name]._rows.slice(0, limit);
    const width = rows.reduce((m, r) => Math.max(m, r.length), 0);
    out.Sheets[name] = { _rows: rows, '!ref': rows.length && width ? `A1:${colName(width - 1)}${rows.length}` : undefined };
  }
  return { XLSX: { utils }, wb: out };
}

const isXlsxDisabled = (err) => !!err && err.code === 'XLSX_DISABLED';
const isXlsxRejected = (err) => !!err && err.code === 'XLSX_REJECTED';

module.exports = { readUploadedWorkbook, prepareWorkbook, prepareUpload, xlsxImportEnabled, XlsxDisabledError, XlsxRejectedError, isXlsxDisabled, isXlsxRejected, checkInflatedSize, XLSX_DISABLED_MESSAGE, XLS_LEGACY_MESSAGE, MAX_BYTES, MAX_INFLATED, utils };

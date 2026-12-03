'use strict';
// Reading uploaded Excel files goes through here.
//
// The xlsx package on npm (SheetJS 0.18.5) has two open advisories when it
// reads a crafted file: GHSA-4r6h-8v6p-xvw6 (prototype pollution, fixed in
// 0.19.3) and GHSA-5pgg-2g8v-p4x9 (ReDoS, fixed in 0.20.2). The fixed versions
// are published only on cdn.sheetjs.com, not on npm. Until that upgrade is
// made (see docs/research/operation-singularity/SECURITY_FINDINGS.md, F12),
// parsing an uploaded .xlsx/.xls is OFF unless FEATURE_XLSX_IMPORT_ENABLED=true,
// and CSV is the supported path. Writing our own export files is not affected
// (both advisories are in the reader).
//
// When switched on, the input is still bounded: a size cap and a row cap, and
// formulas are never evaluated (cellFormula: false).

const MAX_BYTES = Number(process.env.XLSX_IMPORT_MAX_BYTES || 5 * 1024 * 1024);

const XLSX_DISABLED_MESSAGE = 'Excel files are switched off in this build while a spreadsheet-library security fix is pending. In Excel or Google Sheets choose File > Save As (or Download) > CSV UTF-8, then upload the .csv file.';

class XlsxDisabledError extends Error {
  constructor() { super(XLSX_DISABLED_MESSAGE); this.code = 'XLSX_DISABLED'; }
}

function xlsxImportEnabled() {
  return String(process.env.FEATURE_XLSX_IMPORT_ENABLED || '').toLowerCase() === 'true';
}

/**
 * Parse an uploaded workbook. Throws XlsxDisabledError when the reader is
 * switched off, and a plain Error when the file is too large.
 */
function readUploadedWorkbook(buffer, opts = {}) {
  if (!xlsxImportEnabled()) throw new XlsxDisabledError();
  if (!Buffer.isBuffer(buffer)) throw new Error('not a file');
  if (buffer.length > MAX_BYTES) throw new Error(`file is larger than ${Math.round(MAX_BYTES / 1024 / 1024)} MB`);
  const XLSX = require('xlsx');
  const wb = XLSX.read(buffer, { type: 'buffer', cellFormula: false, cellHTML: false, sheetRows: 20001, ...opts });
  return { XLSX, wb };
}

const isXlsxDisabled = (err) => !!err && err.code === 'XLSX_DISABLED';

module.exports = { readUploadedWorkbook, xlsxImportEnabled, XlsxDisabledError, isXlsxDisabled, XLSX_DISABLED_MESSAGE, MAX_BYTES };

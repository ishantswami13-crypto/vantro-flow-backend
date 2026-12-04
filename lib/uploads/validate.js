'use strict';
// Quarantine checks for an uploaded file (Aegis IV). Pure functions.
// Nothing outside this module reads a file until it passes.

const crypto = require('crypto');

// purpose -> allowed types, size cap. Excel stays off while the xlsx parser
// advisory is open (no fixed version): .xlsx/.xls are refused here too.
const PURPOSES = Object.freeze({
  import: { maxBytes: 25 * 1024 * 1024, types: { csv: { ext: ['.csv', '.txt'], mime: ['text/csv', 'text/plain', 'application/csv', 'application/vnd.ms-excel'] } } },
  document: { maxBytes: 15 * 1024 * 1024, types: {
    pdf: { ext: ['.pdf'], mime: ['application/pdf'] },
    png: { ext: ['.png'], mime: ['image/png'] },
    jpeg: { ext: ['.jpg', '.jpeg'], mime: ['image/jpeg'] },
  } },
});

const CSV_MAX_LINES = 200000;
const CSV_MAX_LINE = 64 * 1024;

function extOf(name) { const m = /(\.[A-Za-z0-9]{1,8})$/.exec(String(name || '')); return m ? m[1].toLowerCase() : ''; }

/** The type a request may upload, or a refusal reason. */
function allowedType(purpose, fileName, contentType) {
  const p = PURPOSES[purpose];
  if (!p) return { error: 'unknown_purpose' };
  const ext = extOf(fileName);
  if (['.xlsx', '.xls', '.xlsm'].includes(ext)) return { error: 'excel_disabled' };
  for (const [type, spec] of Object.entries(p.types)) {
    if (spec.ext.includes(ext) && spec.mime.includes(String(contentType || '').toLowerCase())) return { type, maxBytes: p.maxBytes };
  }
  return { error: 'type_not_allowed' };
}

function sniff(buf) {
  const h = (n) => buf.subarray(0, n).toString('hex');
  if (buf.length >= 5 && buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  if (h(8) === '89504e470d0a1a0a') return 'png';
  if (h(3) === 'ffd8ff') return 'jpeg';
  if (h(4) === '504b0304' || h(4) === '504b0506') return 'zip';
  if (h(2) === '1f8b') return 'gzip';
  if (h(4) === '28b52ffd' || h(3) === '425a68' || h(6) === '377abcaf271c' || h(4) === '52617221') return 'archive';
  if (h(8) === 'd0cf11e0a1b11ae1') return 'ole'; // old Office (.xls)
  if (h(2) === '4d5a' || h(4) === '7f454c46') return 'executable';
  return 'unknown';
}

function checkCsv(buf) {
  if (buf.includes(0)) return 'binary_content';
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { return 'not_utf8'; }
  let lines = 0; let start = 0;
  for (let i = 0; i <= text.length; i++) {
    if (i === text.length || text.charCodeAt(i) === 10) {
      if (i - start > CSV_MAX_LINE) return 'line_too_long';
      lines++; start = i + 1;
      if (lines > CSV_MAX_LINES) return 'too_many_rows';
    }
  }
  return null;
}

/**
 * Validates bytes against what was declared at intent time.
 * Returns { ok: true, detectedType } or { ok: false, reason }.
 * Compressed and archive formats are refused outright, so nothing is ever
 * decompressed here.
 */
function inspect(buf, { type, declaredSize, declaredSha256 }) {
  if (!Buffer.isBuffer(buf)) return { ok: false, reason: 'missing' };
  if (buf.length !== Number(declaredSize)) return { ok: false, reason: 'size_mismatch' };
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  if (sha !== declaredSha256) return { ok: false, reason: 'integrity_mismatch' };
  const found = sniff(buf);
  if (['zip', 'gzip', 'archive', 'ole', 'executable'].includes(found)) return { ok: false, reason: `refused_${found}` };
  if (type === 'csv') {
    if (found !== 'unknown') return { ok: false, reason: 'content_type_mismatch' };
    const bad = checkCsv(buf);
    return bad ? { ok: false, reason: bad } : { ok: true, detectedType: 'csv' };
  }
  if (found !== type) return { ok: false, reason: 'content_type_mismatch' };
  if (type === 'pdf' && !buf.subarray(Math.max(0, buf.length - 1024)).toString('latin1').includes('%%EOF')) return { ok: false, reason: 'pdf_truncated' };
  return { ok: true, detectedType: type };
}

module.exports = { PURPOSES, allowedType, inspect, sniff, extOf };

'use strict';
// Report exports: a tiny .xlsx WRITER for our own rows, replacing SheetJS
// (whose package carries unfixed reader advisories and is no longer updated
// on npm). It implements only what /api/reports/export uses, in the SheetJS
// call shape: utils.book_new / json_to_sheet / book_append_sheet /
// sheet_to_json / sheet_to_csv, and write(wb, { type: 'buffer' }).
//
// Cells: finite numbers as numbers, booleans as booleans, everything else as
// inline strings. Nothing is ever written as a formula (a value starting with
// "=" stays text), and characters XML 1.0 forbids are dropped.
// Zipped with fflate (already used by the upload reader).

const { zipSync, strToU8 } = require('fflate');

const XML_BAD = /[^\u0009\u000A\u000D -퟿-�\u{10000}-\u{10FFFF}]/gu;
const esc = (v) => String(v).replace(XML_BAD, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function colName(n) { let s = ''; n += 1; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }

function headersOf(rows) {
  const seen = new Set(); const out = [];
  for (const r of rows) for (const k of Object.keys(r || {})) if (!seen.has(k)) { seen.add(k); out.push(k); }
  return out;
}

const book_new = () => ({ SheetNames: [], Sheets: Object.create(null) });
const json_to_sheet = (rows) => ({ _json: (rows || []).map((r) => ({ ...r })) });
function book_append_sheet(wb, ws, name) {
  let n = String(name || `Sheet${wb.SheetNames.length + 1}`).replace(/[\[\]:*?/\\]/g, ' ').slice(0, 31).trim() || `Sheet${wb.SheetNames.length + 1}`;
  if (wb.SheetNames.includes(n)) throw new Error(`Sheet "${n}" already exists`);
  wb.SheetNames.push(n); wb.Sheets[n] = ws;
}
function sheet_to_json(ws, opts = {}) {
  const rows = ws && ws._json ? ws._json : [];
  const heads = headersOf(rows);
  const has = Object.prototype.hasOwnProperty.call(opts, 'defval');
  return rows.map((r) => { const o = {}; for (const h of heads) { const v = r[h]; if (v === undefined || v === null) { if (has) o[h] = opts.defval; } else o[h] = v; } return o; });
}
function sheet_to_csv(ws) {
  const rows = ws && ws._json ? ws._json : [];
  const heads = headersOf(rows);
  const q = (v) => { const s = v == null ? '' : String(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [heads.map(q).join(','), ...rows.map((r) => heads.map((h) => q(r[h])).join(','))].join('\n');
}

function cellXml(ref, v) {
  if (v === undefined || v === null || v === '') return '';
  if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}"><v>${v}</v></c>`;
  if (typeof v === 'boolean') return `<c r="${ref}" t="b"><v>${v ? 1 : 0}</v></c>`;
  const s = v instanceof Date ? (Number.isNaN(v.getTime()) ? '' : v.toISOString()) : String(v);
  return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${esc(s)}</t></is></c>`;
}

function sheetXml(ws) {
  const rows = ws && ws._json ? ws._json : [];
  const heads = headersOf(rows);
  const lines = [heads, ...rows.map((r) => heads.map((h) => r[h]))];
  const body = lines.map((vals, i) => `<row r="${i + 1}">${vals.map((v, c) => cellXml(`${colName(c)}${i + 1}`, v)).join('')}</row>`).join('');
  const widths = Array.isArray(ws && ws['!cols']) ? ws['!cols'] : [];
  const cols = widths.length ? `<cols>${widths.map((w, i) => (w && Number(w.wch) > 0 ? `<col min="${i + 1}" max="${i + 1}" width="${Math.min(255, Number(w.wch) + 1)}" customWidth="1"/>` : '')).join('')}</cols>` : '';
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${cols}<sheetData>${heads.length ? body : ''}</sheetData></worksheet>`;
}

function write(wb, opts = {}) {
  if (opts.type && opts.type !== 'buffer') throw new Error('only type "buffer" is supported');
  if (!wb.SheetNames.length) throw new Error('workbook has no sheets');
  const ns = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const files = {
    '[Content_Types].xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${wb.SheetNames.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`,
    '_rels/.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${ns}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${ns}"><sheets>${wb.SheetNames.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${wb.SheetNames.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${ns}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${wb.SheetNames.length + 1}" Type="${ns}/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs></styleSheet>',
  };
  wb.SheetNames.forEach((n, i) => { files[`xl/worksheets/sheet${i + 1}.xml`] = sheetXml(wb.Sheets[n]); });
  const zipped = zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])), { level: 6 });
  return Buffer.from(zipped.buffer, zipped.byteOffset, zipped.length);
}

module.exports = { utils: Object.freeze({ book_new, json_to_sheet, book_append_sheet, sheet_to_json, sheet_to_csv }), write };

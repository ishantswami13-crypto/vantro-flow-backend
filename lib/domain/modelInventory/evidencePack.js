'use strict';
// lib/domain/modelInventory/evidencePack.js — the evidence report with every
// file behind it, each under the exhibit number that the report prints.

const XLSX = require('xlsx');

/** Rows of the evidence → [{ no, file, for: [{ paragraph, claim }] }], numbered in the order in which the report names them. */
function exhibits(rows) {
  const by = new Map();
  for (const r of rows) {
    if (r.state === 'Not applicable' || !r.proof) continue;
    for (const { claim, model, files } of [...r.proof.files.map((f) => ({ claim: 'Whole company', files: [f] })), ...r.proof.items]) for (const f of files) {
      if (!by.has(f.id)) by.set(f.id, { no: by.size + 1, file: f, for: [] });
      by.get(f.id).for.push({ paragraph: r.paragraph, ask: r.ask, claim: `${model ? `${model.name}. ` : ''}${claim}` });
    }
  }
  return [...by.values()];
}
const label = (no) => `Exhibit ${String(no).padStart(3, '0')}`;

/** list: from exhibits(), each with `path`, the place in the zip. → Buffer */
function indexSheet({ organisation, today, list }) {
  const wb = XLSX.utils.book_new(), rows = list.flatMap((x) => x.for.map((w) => [label(x.no), w.paragraph, w.ask, w.claim.slice(0, 32000), x.file.file_name, x.path, x.file.added_by, String(x.file.created_at instanceof Date ? x.file.created_at.toISOString() : x.file.created_at).slice(0, 10), x.file.sha256]));
  const ws = XLSX.utils.aoa_to_sheet([['Exhibit', 'Paragraph', 'What it asks', 'What the file stands behind', 'File', 'Place in this folder', 'Added by', 'Added on', 'Fingerprint (SHA-256)'], ...rows]);
  ws['!cols'] = [12, 12, 50, 70, 40, 50, 24, 12, 66].map((wch) => ({ wch })); if (rows.length) ws['!autofilter'] = { ref: ws['!ref'] };
  XLSX.utils.book_append_sheet(wb, ws, 'Exhibits');
  wb.Props = { Title: `Exhibits, ${organisation}, ${today}` };
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

module.exports = { exhibits, label, indexSheet };

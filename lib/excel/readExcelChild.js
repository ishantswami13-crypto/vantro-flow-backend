'use strict';
// Runs as its own process, started by readExcel.js. The xlsx package is only
// ever given an uploaded file in here.
const XLSX = require('xlsx');

process.once('message', ({ bytes, read, rows, csv, firstOnly, errors }) => {
  const wb = XLSX.read(Buffer.from(bytes), { ...read, type: 'buffer' });
  const names = firstOnly ? wb.SheetNames.slice(0, 1) : wb.SheetNames;
  // A cell with an Excel error, such as #N/A, reads as empty unless its text is put in its place.
  if (errors) for (const name of names) for (const at of Object.keys(wb.Sheets[name])) { const c = wb.Sheets[name][at]; if (c?.t === 'e') wb.Sheets[name][at] = { t: 's', v: c.w || XLSX.SSF.format('General', c.v) || '#N/A' }; }
  const hidden = new Set((wb.Workbook?.Sheets || []).filter((s) => s.Hidden).map((s) => s.name));
  process.send({
    names: wb.SheetNames,
    date1904: !!wb.Workbook?.WBProps?.date1904,
    sheets: names.map((name) => ({ name, hidden: hidden.has(name), rows: csv ? XLSX.utils.sheet_to_csv(wb.Sheets[name]) : XLSX.utils.sheet_to_json(wb.Sheets[name], { ...rows, header: 1 }) })),
  });
});

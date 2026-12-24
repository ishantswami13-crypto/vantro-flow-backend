'use strict';
// Runs as its own process, started by readExcel.js. The xlsx package is only
// ever given an uploaded file in here.
const XLSX = require('xlsx');

process.once('message', ({ bytes, read, rows, csv, firstOnly }) => {
  const wb = XLSX.read(Buffer.from(bytes), { ...read, type: 'buffer' });
  const names = firstOnly ? wb.SheetNames.slice(0, 1) : wb.SheetNames;
  process.send({
    names: wb.SheetNames,
    date1904: !!wb.Workbook?.WBProps?.date1904,
    sheets: names.map((name) => ({ name, rows: csv ? XLSX.utils.sheet_to_csv(wb.Sheets[name]) : XLSX.utils.sheet_to_json(wb.Sheets[name], { ...rows, header: 1 }) })),
  });
});

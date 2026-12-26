// FILE: tests/readExcel.test.js
// Uploaded Excel files are read in a process that cannot hurt the server.
// Run: node --test tests/readExcel.test.js   (no database needed)

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const XLSX = require('xlsx');
const { readExcel, unpackedSize } = require('../lib/excel/readExcel');

const ROOT = path.join(__dirname, '..');
const book = (bookType = 'xlsx') => {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Name', 'Amount', 'Due'], ['Asha', 1200.5, new Date(Date.UTC(2026, 0, 31, 12))]]), 'One');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['x']]), 'Two');
  return XLSX.write(wb, { type: 'buffer', bookType });
};
const evilChild = (t, code) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'excel-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'c.js'), code);
  return path.join(dir, 'c.js');
};

test('rows, dates and CSV text come back the same as before, from .xlsx and old .xls', async () => {
  for (const type of ['xlsx', 'biff8']) {
    const b = await readExcel(book(type), { read: { cellDates: true }, rows: { raw: true, defval: '' } });
    assert.deepEqual([b.names, b.sheets[0].rows[1].slice(0, 2)], [['One', 'Two'], ['Asha', 1200.5]], type);
    assert.ok(b.sheets[0].rows[1][2] instanceof Date, type);
  }
  const one = await readExcel(book(), { csv: true, firstOnly: true });
  assert.equal(one.sheets.length, 1);
  assert.match(one.sheets[0].rows, /^Name,Amount,Due\nAsha,1200.5,/);
});

test('a file that changes prototypes changes only its own process, which has no secrets', async (t) => {
  process.env.READ_EXCEL_TEST_SECRET = 'hidden';
  t.after(() => { delete process.env.READ_EXCEL_TEST_SECRET; });
  const r = await readExcel(book(), { child: evilChild(t, `Object.prototype.polluted = 'yes'; process.send({ inside: ({}).polluted, env: Object.keys(process.env) });`) });
  assert.deepEqual([r.inside, r.env.filter((k) => !/^NODE_CHANNEL/.test(k)), ({}).polluted], ['yes', [], undefined]);
});

test('the process that opens the file cannot connect to anything', async (t) => {
  const r = await readExcel(book(), { child: evilChild(t, `require('net').connect(443, '203.0.113.1').on('error', (e) => process.send({ code: e.code }));`) });
  assert.equal(r.code, 'EOFFLINE');
});

test('a file that never finishes is stopped, and the server keeps working meanwhile', async (t) => {
  let ticks = 0;
  const timer = setInterval(() => { ticks++; }, 20);
  t.after(() => clearInterval(timer));
  await assert.rejects(readExcel(book(), { timeMs: 400, child: evilChild(t, 'for (;;) {}') }), /too long/);
  assert.ok(ticks > 5, `${ticks} ticks`);
  await assert.rejects(readExcel(book(), { child: evilChild(t, 'const a = []; for (;;) a.push(new Array(1e6).fill({}));') }), /could not be read/);
  assert.equal((await Promise.all(Array.from({ length: 6 }, () => readExcel(book())))).length, 6, 'the queue is free again');
});

test('a small file that unpacks into a huge one is refused before it is opened', async () => {
  const b = book();
  const at = b.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  assert.ok(unpackedSize(b) > 0 && unpackedSize(b) < 1e6);
  b.writeUInt32LE(900 * 1024 * 1024, at + 24);
  await assert.rejects(readExcel(b), /too big/);
  await assert.rejects(readExcel(Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(200, 7)])), /could not be read/);
});

test('nothing else in the server opens an Excel file', () => {
  const files = ['server.js'];
  const walk = (d) => { for (const e of fs.readdirSync(path.join(ROOT, d), { withFileTypes: true })) { if (e.isDirectory()) walk(`${d}/${e.name}`); else if (/\.(js|mjs)$/.test(e.name)) files.push(`${d}/${e.name}`); } };
  walk('lib');
  assert.deepEqual(files.filter((f) => /XLSX\.read(File)?\(/.test(fs.readFileSync(path.join(ROOT, f), 'utf8'))), ['lib/excel/readExcelChild.js']);
});

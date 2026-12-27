'use strict';
// lib/excel/readExcel.js — the only door for an uploaded Excel file.
//
// npm's newest xlsx has two known weaknesses with no fix there: a crafted file
// can change JavaScript's shared prototypes (GHSA-4r6h-8v6p-xvw6) or keep the
// parser busy for a very long time (GHSA-5pgg-2g8v-p4x9). So the file is read
// in a separate process with its own prototypes, no environment variables, no
// connections, a memory limit and a time limit. (A worker thread is not enough:
// it did not keep to its memory limit.) Only plain rows come back.

const path = require('path');
const { fork } = require('child_process');

const TIME_MS = 20_000, MEMORY_MB = 512, MAX_UNPACKED = 200 * 1024 * 1024, AT_ONCE = 2;
// The child has no reason to call anyone, so it is not able to, online or offline.
const NO_NETWORK = path.join(__dirname, '../offline/egressGuard.js');
let running = 0;
const waiting = [];
const unreadable = () => new Error('This Excel file could not be read.');

/** The size a zip says it unpacks to. An .xlsx is a zip; an old .xls is not, and counts as 0. */
function unpackedSize(buf) {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (buf[0] !== 0x50 || buf[1] !== 0x4b || end < 0 || end + 22 > buf.length) return 0;
  let at = buf.readUInt32LE(end + 16), sum = 0;
  while (at + 46 <= buf.length && buf.readUInt32LE(at) === 0x02014b50) {
    sum += buf.readUInt32LE(at + 24);
    at += 46 + buf.readUInt16LE(at + 28) + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
  }
  return sum;
}

function runChild(job, timeMs, file) {
  return new Promise((resolve, reject) => {
    const child = fork(file, [], { env: {}, execArgv: ['--require', NO_NETWORK, `--max-old-space-size=${MEMORY_MB}`], serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    const timer = setTimeout(() => done(reject, new Error('This Excel file took too long to read.')), timeMs);
    function done(settle, value) { clearTimeout(timer); child.kill('SIGKILL'); settle(value); }
    child.once('message', (m) => done(resolve, m));
    child.once('error', () => done(reject, unreadable()));
    child.once('exit', () => done(reject, unreadable()));
    child.send(job, (err) => { if (err) done(reject, unreadable()); });
  });
}

/**
 * Reads an Excel buffer into { names, date1904, sheets: [{ name, rows }] }.
 * `read` and `rows` are options for XLSX.read and sheet_to_json. `csv` gives
 * each sheet as CSV text instead, `firstOnly` stops after the first sheet, and
 * `errors` keeps the text of a cell with an Excel error, such as #N/A.
 * Throws a plain sentence when the file is broken, too big or too slow.
 */
async function readExcel(buffer, { read = {}, rows = {}, csv = false, firstOnly = false, errors = false, timeMs = TIME_MS, child = path.join(__dirname, 'readExcelChild.js') } = {}) {
  if (unpackedSize(buffer) > MAX_UNPACKED) throw new Error('This Excel file is too big once it is unpacked.');
  if (running >= AT_ONCE) await new Promise((go) => { waiting.push(go); }); else running++;
  try {
    return await runChild({ bytes: new Uint8Array(buffer), read, rows, csv, firstOnly, errors }, timeMs, child);
  } finally {
    const next = waiting.shift();
    if (next) next(); else running--;
  }
}

module.exports = { readExcel, unpackedSize };

'use strict';
// One deep test in its own thread. See index.js.
const { parentPort, workerData: d } = require('worker_threads');

const files = Object.fromEntries(Object.entries(d.files).map(([k, v]) => [k, Array.isArray(v) ? v.map((b) => Buffer.from(b)) : Buffer.from(v)]));
const mod = require(`./${d.file}`);
parentPort.postMessage(d.action === 'look' ? mod.look(files, d.options) : d.action === 'affected' ? mod.affectedCsv(files, d.options) : mod.run(files, d.options));

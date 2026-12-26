// FILE: tests/modelInventory.backups.test.js
// What the app says about the daily backup of an offline Halvor, and who may ask
// for one. The making and testing itself is in deploy/offline/bin/halvor.js.
//
// Run: node --test tests/modelInventory.backups.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { addBackupRoutes } = require('../lib/routes/modelBackups');
const { needed } = require('../lib/domain/modelInventory/access');

class Refused extends Error { constructor(status, message) { super(message); this.status = status; } }
const safely = (fn) => async (req, res) => { try { await fn(req, res); } catch (e) { res.status(e.status || 500).json({ error: e.message }); } };

test('the daily backup, as the app shows it', async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'halvor-backups-')), app = express(), hosted = express();
  addBackupRoutes(app, { safely, Refused, folder });
  addBackupRoutes(hosted, { safely, Refused, folder: undefined });
  const servers = await Promise.all([app, hosted].map((a) => new Promise((r) => { const s = a.listen(0, '127.0.0.1', () => r(s)); })));
  const ask = async (i, method = 'GET') => { const r = await fetch(`http://127.0.0.1:${servers[i].address().port}/backups`, { method }); return { status: r.status, body: r.status === 404 ? null : await r.json() }; };
  try {
    assert.equal((await ask(1)).status, 404, 'not there on the hosted service');
    assert.deepEqual((await ask(0)).body, { at: null, ok: false, error: null, good: null, kept: 0, running: false });
    const good = { at: '2026-12-25T20:40:00.000Z', file: 'halvor-2026-12-26-021000.dump', bytes: 5e6, tables: 90, rows: 12000, secret: 'x' };
    fs.writeFileSync(path.join(folder, 'status.json'), JSON.stringify({ ok: false, at: '2026-12-26T20:40:00.000Z', error: 'There is not enough free space.', good, kept: [good.file] }));
    let r = (await ask(0)).body;
    assert.deepEqual([r.ok, r.error, r.good.rows, r.good.secret, r.kept, r.running], [false, 'There is not enough free space.', 12000, undefined, 1, false]);
    r = await ask(0, 'POST');
    assert.deepEqual([r.status, r.body.running, fs.existsSync(path.join(folder, 'asked'))], [202, true, true]);
    fs.rmSync(folder, { recursive: true });
    assert.equal((await ask(0, 'POST')).status, 503);
  } finally { for (const s of servers) s.close(); fs.rmSync(folder, { recursive: true, force: true }); }
  assert.deepEqual([needed('GET', '/backups', {}), needed('POST', '/backups', {})], ['Viewer', 'Admin']);
});

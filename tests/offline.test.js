'use strict';
// The offline build (deploy/offline): nothing leaves the machine, and what
// needs the outside world is absent rather than broken.
// Run: node tests/offline.test.js   (no database needed)

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

// The guard patches Node itself, so it is tried in a process of its own.
function guarded(body) {
  const r = spawnSync(process.execPath, ['--require', './lib/offline/egressGuard.js', '-e', `(async()=>{${body}})().catch(e=>{console.error(e);process.exit(1)})`], { cwd: ROOT, encoding: 'utf8', timeout: 20000 });
  assert.strictEqual(r.status, 0, r.stderr);
  return r;
}

test('outside connections are refused by every route Node offers, and logged', () => {
  const r = guarded(`
    const assert = require('assert'), net = require('net'), http = require('http'), https = require('https'), dgram = require('dgram');
    const code = (start) => new Promise((ok) => { const s = start(); s.on('error', (e) => ok(e.code)); s.on('connect', () => ok('CONNECTED')); s.on('response', () => ok('CONNECTED')); });
    assert.strictEqual(await fetch('https://example.com').catch((e) => e.cause.code), 'EOFFLINE');
    assert.strictEqual(await code(() => http.get('http://example.com/x')), 'EOFFLINE');
    assert.strictEqual(await code(() => https.get('https://example.com/x')), 'EOFFLINE');
    assert.strictEqual(await code(() => net.connect(443, '1.1.1.1')), 'EOFFLINE');
    assert.strictEqual(await code(() => net.connect({ host: '10.0.0.5', port: 5432 })), 'EOFFLINE');
    assert.strictEqual(await code(() => net.connect(443, '2606:4700:4700::1111')), 'EOFFLINE');
    assert.strictEqual(await code(() => new net.Socket().connect(443, '127.0.0.1.example.com')), 'EOFFLINE');
    assert.strictEqual(await new Promise((ok) => dgram.createSocket('udp4').send('x', 53, '8.8.8.8', (e) => ok(e.code))), 'EOFFLINE');
    process.exit(0);`);
  assert.match(r.stderr, /\[offline\] refused outbound connection to example\.com:443/);
});

test('the database and the app on this machine still answer', () => guarded(`
  const assert = require('assert'), http = require('http'), fs = require('fs'), os = require('os'), path = require('path');
  const s = http.createServer((q, r) => r.end('ok')); await new Promise((ok) => s.listen(0, '127.0.0.1', ok));
  for (const h of ['127.0.0.1', 'localhost']) assert.strictEqual(await (await fetch('http://' + h + ':' + s.address().port)).text(), 'ok');
  const sock = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hv')), 's');
  const u = http.createServer((q, r) => r.end('ok')); await new Promise((ok) => u.listen(sock, ok));
  assert.strictEqual(await new Promise((ok) => http.get({ socketPath: sock, path: '/' }, (r) => ok(r.statusCode))), 200);
  process.exit(0);`));

test('routes that need the outside answer at once, however the path is written', () => {
  const { offlineRoutes } = require('../lib/offline/mode');
  const hit = (p) => { let out = 'next'; offlineRoutes({ path: p }, { status: (c) => ({ json: (b) => { out = `${c} ${b.code}`; } }) }, () => {}); return out; };
  for (const p of ['/api/outreach', '/api/outreach/providers', '/API/Outreach/', '/api//outreach', '/api/ai-chat', '/api/auth/oauth/google']) assert.strictEqual(hit(p), '404 NOT_IN_OFFLINE_BUILD', p);
  for (const p of ['/api/auth/signup', '/api/auth/forgot-password/', '/Api/Auth/Reset-Password']) assert.strictEqual(hit(p), '403 ADMIN_MANAGED', p);
  for (const p of ['/api/auth/login', '/api/auth/change-password', '/api/model-inventory', '/api/ai-actions', '/api/payments/recent']) assert.strictEqual(hit(p), 'next', p);
});

test('nothing that sends or fetches is offered offline, and a normal build is unchanged', () => {
  const read = (offline) => JSON.parse(spawnSync(process.execPath, ['-e', `
    const c = require('./lib/domain/workflows/customWorkflows'), r = require('./lib/connectors/registry');
    console.log(JSON.stringify({ t: c.TRIGGERS.map((x) => x.type), a: c.ACTIONS.map((x) => x.key), n: c.TEMPLATES.length, s: r.listManifests().map((x) => x.id), g: r.getManifest('gmail') }))`],
  { cwd: ROOT, encoding: 'utf8', env: { ...process.env, HALVOR_OFFLINE: offline } }).stdout);
  const off = read('true'), on = read('');
  assert.deepStrictEqual(off.a, ['notify_owner', 'create_task']);
  assert.deepStrictEqual(off.t, ['manual', 'schedule', 'invoice_overdue']);
  assert.deepStrictEqual(off.s, ['file_import']);
  assert.strictEqual(off.g, null);
  assert.ok(on.a.includes('send_email') && on.t.includes('email_received') && on.s.includes('gmail') && on.n > off.n);
});

test('the stand-ins for removed files export everything the real ones do', () => {
  const stubs = path.join(ROOT, 'deploy/offline/stubs');
  const files = fs.readdirSync(stubs, { recursive: true }).filter((f) => f.endsWith('.js'));
  assert.ok(files.length >= 2);
  // gmailInbox also exports helpers only its own tests use.
  const testOnly = new Set(['toEvent', 'tenantsListeningForEmail', 'BODY_LIMIT']);
  for (const f of files) {
    const real = Object.keys(require(path.join(ROOT, f))).filter((k) => !testOnly.has(k)).sort();
    assert.deepStrictEqual(Object.keys(require(path.join(stubs, f))).sort(), real, f);
  }
});

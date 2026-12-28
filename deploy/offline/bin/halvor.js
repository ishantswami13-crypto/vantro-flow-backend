#!/usr/bin/env node
'use strict';
// halvor — everything the offline container does, in one file.
//
//   halvor start             database, migrations, API and app (the default)
//   halvor gateway           the only part with a network: browsers -> `start`
//   halvor create-user       add an account; the password is asked for, or read from stdin
//   halvor reset-password    set a new password for an account
//   halvor turn-off-code     for someone who lost both their phone and their recovery codes
//   halvor list-users
//   halvor backup            write a database backup to stdout
//   halvor restore           replace the database with a backup read from stdin, or with a
//                            daily one: --from halvor-2026-12-26-0210.dump
//   halvor backups           list the daily backups and whether each one was tested, and
//                            the copies made just before a restore
//   halvor check             prove this container cannot reach anything outside
//   halvor health            exit 0 when the app and its database answer
//
// `start` runs with no network at all, so it cannot be published on a port.
// It listens on a Unix socket in a volume it shares with `gateway`, which runs
// separately, holds no data and no secrets, and only passes requests along.

const { spawn, spawnSync, execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const https = require('https');
const net = require('net');
const path = require('path');

const APP = '/app';
const DATA = '/data';
const PG_DATA = `${DATA}/postgres`;
const RESTORE_FILE = `${DATA}/restore.dump`;
const SECRETS = `${DATA}/secrets.json`;
const BACKUPS = `${DATA}/backups`;
const SOCKET = '/run/halvor/halvor.sock';
const PG_BIN = `/usr/lib/postgresql/${process.env.PG_MAJOR}/bin`;
const PG_SOCKETS = '/tmp';
const API = { host: '127.0.0.1', port: 3001 };
const WEB = { host: '127.0.0.1', port: 3000 };
const GUARD = `${APP}/backend/lib/offline/egressGuard.js`;

const log = (msg) => console.log(`[halvor] ${msg}`);
const die = (msg) => { console.error(`[halvor] ${msg}`); process.exit(1); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── Settings ────────────────────────────────────────────────────────────

// Made on first start and kept with the data, so nothing secret is in the image.
function secrets({ create = false } = {}) {
  const keep = (s) => { fs.writeFileSync(`${SECRETS}.new`, JSON.stringify(s), { mode: 0o600 }); fs.renameSync(`${SECRETS}.new`, SECRETS); return s; };
  if (fs.existsSync(SECRETS)) {
    const s = JSON.parse(fs.readFileSync(SECRETS, 'utf8'));
    // Data from before files were signed gets its own secret for that, once.
    return s.sign || !create ? s : keep({ ...s, sign: crypto.randomBytes(48).toString('hex') });
  }
  if (!create) die('Halvor has not been started on this data yet.');
  const s = { db: crypto.randomBytes(24).toString('hex'), jwt: crypto.randomBytes(48).toString('hex'), links: crypto.randomBytes(48).toString('hex'), sign: crypto.randomBytes(48).toString('hex') };
  // Written whole or not at all: half a secrets file would lock the owner out.
  return keep(s);
}

// The complete environment of every Halvor process. Built here from nothing, so
// a provider key or feature flag set on the container by mistake has no effect.
function environment(s) {
  return {
    PATH: process.env.PATH,
    HOME: '/tmp',
    TZ: process.env.TZ || 'Asia/Kolkata',
    NODE_ENV: 'production',
    NODE_OPTIONS: `--require ${GUARD}`,
    HALVOR_OFFLINE: 'true',
    NEXT_TELEMETRY_DISABLED: '1',
    DATABASE_URL: `postgresql://halvor:${s.db}@127.0.0.1:5432/halvor`,
    PGSSLMODE: 'disable', // the database is in this container, on loopback only
    JWT_SECRET: s.jwt,
    PASSWORD_MIN_LENGTH: '12',
    ACCESS_TOKEN_HOURS: '12', // a session ends after this, on the server too
    PUBLIC_LINK_SECRET: s.links,
    ...(s.sign ? { SIGNING_SECRET: s.sign } : {}),
    ENABLE_AUTH_COOKIES: 'true',
    COOKIE_AUTH_SAMESITE: 'Strict',
    COOKIE_AUTH_SECURE: process.env.HALVOR_HTTPS === 'true' ? 'true' : 'false',
    FEATURE_MODEL_INVENTORY_ENABLED: 'true',
    FEATURE_EXTERNAL_MESSAGE_SENDING_ENABLED: 'false',
    FEATURE_AUTH_OTP_SENDING_ENABLED: 'false',
    HALVOR_BACKUPS: BACKUPS, // where the app reads how the daily backup went
  };
}

// ── start ───────────────────────────────────────────────────────────────

const children = new Map(); // name -> process, in start order
let stopping = false;

function run(name, cmd, args, opts) {
  const child = spawn(cmd, args, { stdio: ['ignore', 'inherit', 'inherit'], ...opts });
  children.set(name, child);
  child.on('exit', (code, signal) => {
    children.delete(name);
    if (!stopping) { console.error(`[halvor] ${name} stopped (${signal || code}); shutting down so the container restarts`); stop(1); }
  });
  return child;
}

async function stop(code) {
  if (stopping) return;
  stopping = true;
  // Newest first, so the database is the last to go and nothing is cut off mid-write.
  for (const [name, child] of [...children].reverse()) {
    const gone = new Promise((r) => child.once('exit', r));
    child.kill(name === 'database' ? 'SIGINT' : 'SIGTERM'); // SIGINT = Postgres "fast" shutdown
    await Promise.race([gone, sleep(name === 'database' ? 60000 : 12000)]);
  }
  process.exit(code);
}

const psql = (args, opts = {}) => execFileSync(`${PG_BIN}/psql`, ['-h', PG_SOCKETS, '-U', 'halvor', '-v', 'ON_ERROR_STOP=1', '-X', ...args], { encoding: 'utf8', ...opts });

async function startDatabase(s) {
  if (!fs.existsSync(`${PG_DATA}/PG_VERSION`)) {
    log('Creating the database');
    const pw = '/tmp/.pw';
    fs.writeFileSync(pw, s.db, { mode: 0o600 });
    // initdb clears up after itself if it fails, so a retry starts clean.
    const r = spawnSync(`${PG_BIN}/initdb`, ['-D', PG_DATA, '-U', 'halvor', '--pwfile', pw, '--auth-host=scram-sha-256', '--auth-local=trust', '-E', 'UTF8', '--locale=C.UTF-8'], { encoding: 'utf8' });
    fs.rmSync(pw);
    if (r.status !== 0) die(`could not create the database: ${r.stderr}`);
  }
  const have = fs.readFileSync(`${PG_DATA}/PG_VERSION`, 'utf8').trim();
  if (have !== process.env.PG_MAJOR) die(`this data was written by PostgreSQL ${have} and this image has ${process.env.PG_MAJOR}. Back up with the old image and restore with this one.`);

  run('database', `${PG_BIN}/postgres`, ['-D', PG_DATA, '-c', 'listen_addresses=127.0.0.1', '-c', `unix_socket_directories=${PG_SOCKETS}`, '-c', 'log_min_messages=warning', '-c', 'log_checkpoints=off']);
  // `starting up` can take minutes after a power cut on a large database.
  for (let i = 0; ; i++) {
    if (spawnSync(`${PG_BIN}/pg_isready`, ['-h', PG_SOCKETS, '-U', 'halvor', '-d', 'postgres', '-q']).status === 0) break;
    if (i > 600) die('the database did not start');
    await sleep(500);
  }
  if (!psql(['-d', 'postgres', '-Atc', "SELECT 1 FROM pg_database WHERE datname = 'halvor'"]).trim()) psql(['-d', 'postgres', '-qc', 'CREATE DATABASE halvor']);
}

// A restore is staged by `halvor restore` and applied here, before the app has a
// connection. The old database goes only once the new one is complete, and a copy
// of it is kept among the backups, for the day the wrong file was restored.
function keepOld() {
  const has = (sql) => { try { return psql(['-d', 'halvor', '-Atc', sql], { stdio: ['ignore', 'pipe', 'ignore'] }).trim() === 't'; } catch { return false; } };
  if (!has("SELECT to_regclass('users') IS NOT NULL") || !has('SELECT EXISTS (SELECT 1 FROM users)')) return null;
  fs.mkdirSync(BACKUPS, { recursive: true, mode: 0o700 });
  const file = `before-restore-${stampOf(new Date())}.dump`, part = `${BACKUPS}/${file}.part`;
  const r = spawnSync(`${PG_BIN}/pg_dump`, ['-h', PG_SOCKETS, '-U', 'halvor', '-d', 'halvor', '-Fc', '-f', part], { encoding: 'utf8' });
  if (r.status !== 0) { fs.rmSync(part, { force: true }); throw new Error(r.stderr); }
  fs.chmodSync(part, 0o600);
  fs.renameSync(part, `${BACKUPS}/${file}`);
  for (const f of fs.readdirSync(BACKUPS).filter((x) => BEFORE.test(x)).sort().slice(0, -KEEP_BEFORE)) fs.rmSync(`${BACKUPS}/${f}`);
  return file;
}
function applyRestore() {
  if (!fs.existsSync(RESTORE_FILE)) return;
  log('Restoring the backup');
  psql(['-d', 'postgres', '-qc', 'DROP DATABASE IF EXISTS halvor_restore'], { stdio: ['ignore', 'pipe', 'ignore'] });
  psql(['-d', 'postgres', '-qc', 'CREATE DATABASE halvor_restore']);
  const r = spawnSync(`${PG_BIN}/pg_restore`, ['-h', PG_SOCKETS, '-U', 'halvor', '-d', 'halvor_restore', '--no-owner', '--exit-on-error', RESTORE_FILE], { encoding: 'utf8' });
  if (r.status !== 0) {
    fs.renameSync(RESTORE_FILE, `${RESTORE_FILE}.failed`);
    psql(['-d', 'postgres', '-qc', 'DROP DATABASE halvor_restore']);
    console.error(`[halvor] The backup could not be restored, so the database was left as it was: ${r.stderr}`);
    return;
  }
  try {
    const old = keepOld();
    if (old) log(`What was here before is kept as ${old}. To go back to it: halvor restore --from ${old}, then restart`);
    psql(['-d', 'postgres', '-qc', 'DROP DATABASE halvor']);
  } catch (e) {
    // It cannot be copied, perhaps because it is damaged or the disk is full. It is put aside, not thrown away.
    console.error(`[halvor] The data from before could not be copied, so it stays in the database halvor_before: ${e.message}`);
    psql(['-d', 'postgres', '-qc', 'DROP DATABASE IF EXISTS halvor_before', '-c', 'ALTER DATABASE halvor RENAME TO halvor_before'], { stdio: ['ignore', 'pipe', 'ignore'] });
  }
  psql(['-d', 'postgres', '-qc', 'ALTER DATABASE halvor_restore RENAME TO halvor']);
  fs.rmSync(RESTORE_FILE);
  log('Restored');
}

// /backend/* is the API, everything else is the app: one address for the
// browser, so no cross-site cookies and no second port to open.
function route(req, res) {
  if (req.url === '/backend/first-account') return firstAccount(req, res);
  const api = req.url === '/backend' || req.url.startsWith('/backend/');
  pass(req, res, { ...(api ? API : WEB), path: api ? req.url.slice('/backend'.length) || '/' : req.url, headers: req.headers });
}

// Halvor on one person's own PC (HALVOR_ONE_PC) lets that person make the first
// account on the sign-in page. A server never does: there, whoever reached it
// first on the network would own the inventory. Once an account exists this only
// says so. Other websites open in the same browser are kept out by the address,
// which a page cannot fake, and by the JSON type, which it may not send here.
async function firstAccount(req, res) {
  const send = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
  const pc = process.env.HALVOR_ONE_PC === 'true';
  const own = ['localhost:8080', '127.0.0.1:8080'].includes(req.headers.host) && (!req.headers.origin || req.headers.origin === `http://${req.headers.host}`);
  if (pc && !own) return send(403, { error: 'Open Halvor on the computer it is installed on.' });
  try {
    if (req.method === 'GET') return send(200, { pc, open: pc && !(await withDb(anyAccount)) });
    if (!pc || req.method !== 'POST' || !/^application\/json\b/.test(req.headers['content-type'] || '')) return send(404, { error: 'Not found.' });
    let text = '';
    for await (const part of req) { text += part; if (text.length > 4000) return send(413, { error: 'That is too long.' }); }
    let b;
    try { b = JSON.parse(text) || {}; } catch { return send(400, { error: 'That did not arrive in one piece. Try again.' }); }
    const email = String(b.email || '').trim().toLowerCase(), company = String(b.company || '').trim(), password = String(b.password || '');
    if (!EMAIL.test(email) || email.length > 254) return send(400, { error: 'Enter a valid email address.' });
    if (!company || company.length > 200) return send(400, { error: 'Enter your company name.' });
    const bad = weak(password, [email, company]);
    if (bad) return send(400, { error: bad });
    const hash = await hashOf(password);
    const made = await withDb(async (c) => {
      await c.query('BEGIN');
      await c.query('LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE'); // two windows cannot both be first
      const first = !(await anyAccount(c));
      if (first) await addUser(c, email, company, hash);
      await c.query('COMMIT');
      return first;
    });
    return made ? send(201, { made: true }) : send(409, { error: 'Halvor already has an account. Sign in with it.' });
  } catch (e) {
    console.error('[halvor] first account:', e.message);
    return send(500, { error: 'That did not work. Close Halvor, open it and try again.' });
  }
}

function pass(req, res, target) {
  const up = http.request({ ...target, method: req.method }, (r) => {
    // The app writes redirects with its own loopback address; the browser needs only the path.
    if (r.headers.location) r.headers.location = r.headers.location.replace(/^https?:\/\/(localhost|127\.0\.0\.1):3000(?=\/)/, '');
    res.writeHead(r.statusCode, r.headers);
    r.pipe(res);
    r.on('error', () => res.destroy());
  });
  up.on('error', () => {
    if (res.headersSent) return res.destroy();
    res.writeHead(502, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ error: 'Halvor is starting. Try again in a moment.' }));
  });
  res.on('close', () => up.destroy());
  req.pipe(up);
}

async function start() {
  process.on('SIGTERM', () => stop(0));
  process.on('SIGINT', () => stop(0));
  const s = secrets({ create: true });
  const env = environment(s);
  await startDatabase(s);
  applyRestore();

  log('Updating the database');
  const m = spawnSync(process.execPath, ['scripts/migrate.js'], { cwd: `${APP}/backend`, env, encoding: 'utf8' });
  if (m.status !== 0) { console.error(m.stdout, m.stderr); return stop(1); }

  // Sessions from before the 12 hours held on the server keep to them from now on.
  await withDb((c) => c.query(`UPDATE auth_sessions SET expires_at = created_at + interval '12 hours' WHERE client = 'web' AND revoked_at IS NULL AND expires_at > created_at + interval '12 hours'`));
  run('api', process.execPath, ['server.js'], { cwd: `${APP}/backend`, env: { ...env, PORT: String(API.port) } });
  run('web', process.execPath, ['server.js'], { cwd: `${APP}/frontend`, env: { ...env, PORT: String(WEB.port), HOSTNAME: WEB.host } });

  fs.rmSync(SOCKET, { force: true }); // left behind by a container that was killed
  http.createServer(route).listen(SOCKET, async () => {
    while (!(await healthy()) && !stopping) await sleep(500);
    if (!stopping) { log('Ready'); dailyBackups(); }
  });
}

// ── gateway ─────────────────────────────────────────────────────────────

function gateway() {
  require(GUARD); // it only ever answers; it has no reason to call anyone
  const cert = '/tls/tls.crt', key = '/tls/tls.key';
  const wantTls = process.env.HALVOR_HTTPS === 'true';
  if (wantTls && !(fs.existsSync(cert) && fs.existsSync(key))) die('HALVOR_HTTPS=true needs tls/tls.crt and tls/tls.key.');
  // Open to the network without a certificate, every password would cross it in the clear.
  if (!wantTls && !/^(127\.\d+\.\d+\.\d+|localhost|::1|\[::1\]|)$/.test((process.env.HALVOR_BIND || '').trim())) die('HALVOR_BIND opens Halvor to your network, and that needs HTTPS. Put a certificate in tls/ and set HALVOR_HTTPS=true.');
  const handler = (req, res) => {
    // Replaced, never appended to: rate limits count by this address.
    const headers = { ...req.headers, 'x-forwarded-for': req.socket.remoteAddress, 'x-forwarded-proto': wantTls ? 'https' : 'http' };
    pass(req, res, { socketPath: SOCKET, path: req.url, headers });
  };
  const server = wantTls ? https.createServer({ cert: fs.readFileSync(cert), key: fs.readFileSync(key), minVersion: 'TLSv1.2' }, handler) : http.createServer(handler);
  server.listen(8080, () => log(`Gateway listening (${wantTls ? 'https' : 'http'})`));
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => process.exit(0));
}

// ── Administration ──────────────────────────────────────────────────────

const flag = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined; };

async function readPassword() {
  if (!process.stdin.isTTY) return fs.readFileSync(0, 'utf8').replace(/\r?\n$/, '');
  const ask = (q) => new Promise((resolve) => {
    process.stdout.write(q);
    let v = '';
    const onData = (buf) => {
      for (const c of buf.toString('utf8')) {
        if (c === '\r' || c === '\n') { process.stdin.setRawMode(false); process.stdin.pause(); process.stdin.off('data', onData); process.stdout.write('\n'); return resolve(v); }
        if (c === '\u0003') process.exit(130);
        v = c === '\u007f' ? v.slice(0, -1) : v + c;
      }
    };
    process.stdin.setRawMode(true); process.stdin.resume(); process.stdin.on('data', onData);
  });
  const first = await ask('Password: ');
  if ((await ask('Again: ')) !== first) die('The two passwords are not the same.');
  return first;
}

async function withDb(fn, name = 'halvor') {
  const { Client } = require(`${APP}/backend/node_modules/pg`);
  const c = new Client({ connectionString: environment(secrets()).DATABASE_URL.replace(/halvor$/, name) });
  // Inside `start` a lost database must not end the process from here.
  await c.connect().catch((e) => { if ((process.argv[2] || 'start') === 'start') throw e; die('The database is not running. Start Halvor first.'); });
  try { return await fn(c); } finally { await c.end(); }
}

const EMAIL = /^[^\s@]+@[^\s@]+$/;
const hashOf = (pw) => require(`${APP}/backend/node_modules/bcryptjs`).hash(pw, 12);
// `other`: somebody else typed the password, so its owner chooses a new one before opening the inventory.
const addUser = (c, email, company, hash, other = false) => c.query(`INSERT INTO users (email, phone, business_name, password_hash, plan, created_at, password_from_other) VALUES ($1, '', $2, $3, 'free', now(), $4)`, [email, company, hash, other]);
// A demo lender that someone has open is a row in users too, and nobody's account.
const accounts = async (c) => (await c.query("SELECT email, business_name, created_at FROM users WHERE email NOT LIKE '%@demo.halvor.invalid' ORDER BY created_at")).rows;
const anyAccount = async (c) => (await accounts(c)).length > 0;

const weak = (pw, about) => { process.env.PASSWORD_MIN_LENGTH = '12'; return require(`${APP}/backend/lib/auth/passwordRule`).passwordProblem(pw, about); };
async function hashed(about) {
  const pw = await readPassword(), bad = weak(pw, about);
  if (bad) die(bad);
  return hashOf(pw);
}

async function createUser() {
  const email = (flag('email') || '').trim().toLowerCase();
  const company = (flag('company') || '').trim();
  if (!EMAIL.test(email) || !company) die('Usage: halvor create-user --email someone@company --company "Company name"');
  await withDb(async (c) => {
    if ((await c.query('SELECT 1 FROM users WHERE lower(email) = $1', [email])).rowCount) die(`${email} already has an account.`);
    // The first account is made by its owner. Every later one is made for somebody else.
    await addUser(c, email, company, await hashed([email, company]), await anyAccount(c));
  });
  log(`Account created for ${email}`);
}

/** One line in the sign-in log for something done with a command on this machine. */
async function onServer(c, email, what) {
  if (!(await c.query(`SELECT to_regclass('mi_sign_log') AS t`)).rows[0].t) return;
  await c.query(`INSERT INTO mi_sign_log (user_id, person_id, email, what, detail) SELECT COALESCE((SELECT m.user_id FROM mi_members m WHERE m.member_id = u.id), u.id), u.id, lower(u.email), $2, 'With a command on the server' FROM users u WHERE lower(u.email) = $1`, [email, what]);
}

async function resetPassword() {
  const email = (flag('email') || '').trim().toLowerCase();
  if (!email) die('Usage: halvor reset-password --email someone@company');
  await withDb(async (c) => {
    if (!(await c.query('SELECT 1 FROM users WHERE lower(email) = $1', [email])).rowCount) die(`No account for ${email}.`);
    await c.query('UPDATE users SET password_hash = $1, password_from_other = $3 WHERE lower(email) = $2', [await hashed([email]), email, !process.argv.includes('--own')]);
    // Whoever was signed in with the old password is signed out within 15 seconds.
    await c.query('UPDATE auth_sessions SET revoked_at = now() WHERE revoked_at IS NULL AND user_id IN (SELECT id FROM users WHERE lower(email) = $1)', [email]);
    // The Admin sees it on the Team page, also when somebody else ran the command.
    await onServer(c, email, 'password_reset');
  });
  log(`Password changed for ${email}`);
}

function turnOffCode() {
  const email = (flag('email') || '').trim();
  if (!email) die('Usage: halvor turn-off-code --email someone@company');
  const r = spawnSync(process.execPath, ['scripts/two-step-off.js', email], { cwd: `${APP}/backend`, env: environment(secrets()), stdio: 'inherit' });
  process.exit(r.status ?? 1);
}

async function listUsers() {
  for (const u of await withDb(accounts)) console.log(`${u.email}\t${u.business_name}\t${u.created_at.toISOString().slice(0, 10)}`);
}

function backup() {
  if (process.stdout.isTTY) die('Send the backup to a file: docker compose exec -T halvor halvor backup > halvor.dump');
  const r = spawnSync(`${PG_BIN}/pg_dump`, ['-h', PG_SOCKETS, '-U', 'halvor', '-d', 'halvor', '-Fc'], { stdio: ['ignore', 'inherit', 'inherit'] });
  process.exit(r.status ?? 1);
}

function restore() {
  const daily = flag('from');
  if (daily) {
    if (!(NAME.test(daily) || BEFORE.test(daily)) || !fs.existsSync(`${BACKUPS}/${daily}`)) die('That is not one of the backups kept here. See them with: halvor backups');
    fs.copyFileSync(`${BACKUPS}/${daily}`, `${RESTORE_FILE}.part`);
    fs.renameSync(`${RESTORE_FILE}.part`, RESTORE_FILE);
    return log('Backup accepted. Restart Halvor to restore it: docker compose restart halvor');
  }
  if (process.stdin.isTTY) die('Send the backup in: docker compose exec -T halvor halvor restore < halvor.dump');
  const part = `${RESTORE_FILE}.part`;
  const out = fs.createWriteStream(part, { mode: 0o600 });
  process.stdin.pipe(out).on('finish', () => {
    // Read the table of contents, so a wrong or cut-off file is caught now.
    const r = spawnSync(`${PG_BIN}/pg_restore`, ['--list', part], { encoding: 'utf8' });
    if (r.status !== 0) { fs.rmSync(part); die(`That is not a Halvor backup: ${r.stderr.trim()}`); }
    fs.renameSync(part, RESTORE_FILE);
    log('Backup accepted. Restart Halvor to restore it: docker compose restart halvor');
  });
  return undefined;
}

// ── Daily backups ───────────────────────────────────────────────────────
//
// Once a day, and when an Admin asks for it in Settings: a copy of the whole
// database, which is then put back into an empty one and counted. A backup that
// nobody ever restored is a hope, so an untested or failed one says so.

const KEEP = { days: 7, weeks: 5, months: 12 }, KEEP_BEFORE = 3, DAY = 24 * 3600e3, STATUS = `${BACKUPS}/status.json`, ASKED = `${BACKUPS}/asked`, TEST_DB = 'halvor_backup_test';
const NAME = /^halvor-\d{4}-\d{2}-\d{2}-\d{6}\.dump$/, BEFORE = /^before-restore-\d{4}-\d{2}-\d{2}-\d{6}\.dump$/;
const stampOf = (d) => new Date(d - d.getTimezoneOffset() * 60e3).toISOString().replace(/[T:]/g, (x) => (x === 'T' ? '-' : '')).slice(0, 17);
/**
 * Which backups stay: the last 7, and the newest of each of the last 5 weeks
 * and 12 months, so that a mistake found late can still be undone.
 */
function staying(names) {
  const all = names.filter((f) => NAME.test(f)).sort().reverse(), keep = new Set(all.slice(0, KEEP.days));
  const newest = (key, n) => { const seen = new Set(); for (const f of all) { const k = key(f); if (!seen.has(k)) { if (seen.size === n) break; seen.add(k); keep.add(f); } } };
  newest((f) => { const d = Date.parse(f.slice(7, 17)) / DAY; return Math.floor((d + 3) / 7); }, KEEP.weeks); // day 0 was a Thursday, so weeks start on Monday
  newest((f) => f.slice(7, 14), KEEP.months);
  return all.filter((f) => keep.has(f));
}
const readStatus = () => { try { return JSON.parse(fs.readFileSync(STATUS, 'utf8')); } catch { return {}; } };
const writeStatus = (x) => { fs.writeFileSync(`${STATUS}.new`, JSON.stringify(x), { mode: 0o600 }); fs.renameSync(`${STATUS}.new`, STATUS); };
const said = (cmd, args) => new Promise((resolve, reject) => {
  const child = spawn(`${PG_BIN}/${cmd}`, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  let err = '';
  child.stderr.on('data', (d) => { if (err.length < 2000) err += d; });
  child.on('error', reject);
  child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd}: ${err.trim() || code}`))));
});
/** { table: rows } of one database. */
async function countRows(c) {
  const { rows } = await c.query("SELECT quote_ident(schemaname) || '.' || quote_ident(tablename) AS t FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema') ORDER BY 1");
  const out = {};
  for (const { t } of rows) out[t] = Number((await c.query(`SELECT count(*) AS n FROM ${t}`)).rows[0].n);
  return out;
}

async function backupOnce() {
  const started = new Date(), stamp = stampOf(started);
  const file = `halvor-${stamp}.dump`, part = `${BACKUPS}/${file}.part`;
  try {
    // The dump and the count look at the same moment, however much is typed meanwhile.
    const was = await withDb(async (c) => {
      const size = Number((await c.query('SELECT pg_database_size(current_database()) AS n')).rows[0].n), disk = fs.statfsSync(DATA);
      if (disk.bavail * disk.bsize < size * 2 + 200e6) throw Object.assign(new Error('There is not enough free space on the disk for a backup and its test.'), { plain: true });
      await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const { id } = (await c.query('SELECT pg_export_snapshot() AS id')).rows[0], counts = await countRows(c);
      await said('pg_dump', ['-h', PG_SOCKETS, '-U', 'halvor', '-d', 'halvor', '-Fc', '--snapshot', id, '-f', part]);
      await c.query('COMMIT');
      return counts;
    });
    fs.chmodSync(part, 0o600);
    await withDb(async (c) => { await c.query(`DROP DATABASE IF EXISTS ${TEST_DB}`); await c.query(`CREATE DATABASE ${TEST_DB}`); });
    let now;
    try {
      await said('pg_restore', ['-h', PG_SOCKETS, '-U', 'halvor', '-d', TEST_DB, '--no-owner', '--exit-on-error', part]);
      now = await withDb(countRows, TEST_DB);
    } finally { await withDb((c) => c.query(`DROP DATABASE IF EXISTS ${TEST_DB}`)); }
    const off = Object.keys({ ...was, ...now }).filter((t) => was[t] !== now[t]);
    if (off.length) throw Object.assign(new Error(`Put back into an empty database, ${off.length} ${off.length === 1 ? 'table does' : 'tables do'} not hold the same number of rows.`), { plain: true });
    fs.renameSync(part, `${BACKUPS}/${file}`);
    const good = { at: started.toISOString(), file, bytes: fs.statSync(`${BACKUPS}/${file}`).size, tables: Object.keys(was).length, rows: Object.values(was).reduce((a, b) => a + b, 0) };
    // Only after a new one is proved good does an old one go.
    const kept = staying(fs.readdirSync(BACKUPS));
    for (const f of fs.readdirSync(BACKUPS)) if (NAME.test(f) && !kept.includes(f)) fs.rmSync(`${BACKUPS}/${f}`);
    writeStatus({ ok: true, at: good.at, good, kept });
    log(`Daily backup made and tested: ${file}`);
  } catch (e) {
    fs.rmSync(part, { force: true });
    console.error('[halvor] daily backup:', e.message);
    const { good = null, kept = [] } = readStatus();
    writeStatus({ ok: false, at: started.toISOString(), error: e.plain ? e.message : 'The backup or its test failed. The log of Halvor says why.', good, kept });
  }
}

async function dailyBackups() {
  fs.mkdirSync(BACKUPS, { recursive: true, mode: 0o700 });
  for (const f of fs.readdirSync(BACKUPS)) if (f.endsWith('.part')) fs.rmSync(`${BACKUPS}/${f}`); // cut off by a restart
  while (!stopping) {
    const last = readStatus(), age = Date.now() - Date.parse(last.at || 0), asked = fs.existsSync(ASKED);
    // A computer that is off at night makes it when it is on. One that failed is tried again within the hour.
    if (asked || !(age < (last.ok ? DAY : 3600e3))) {
      if (await withDb(anyAccount).catch(() => false)) await backupOnce();
      fs.rmSync(ASKED, { force: true });
    }
    await sleep(asked ? 1000 : 3000);
  }
}

function listBackups() {
  const s = readStatus();
  if (fs.existsSync(BACKUPS)) for (const f of fs.readdirSync(BACKUPS).filter((x) => BEFORE.test(x)).sort().reverse()) console.log(`${f}\tmade just before a restore`);
  if (!s.at) return log('No daily backup yet. The first one is made soon after the first account.');
  for (const f of s.kept || []) console.log(`${f}\ttested`);
  if (!s.ok) console.log(`The last one, ${s.at}, failed: ${s.error}`);
  return undefined;
}

// ── Checks ──────────────────────────────────────────────────────────────

function healthy() {
  const get = (p) => new Promise((resolve) => {
    const req = http.get({ socketPath: SOCKET, path: p, timeout: 4000 }, (r) => { let b = ''; r.on('data', (d) => { b += d; }); r.on('end', () => resolve({ status: r.statusCode, body: b })); });
    req.on('error', () => resolve({ status: 0 }));
    req.on('timeout', () => req.destroy());
  });
  return Promise.all([get('/backend/api/version'), get('/login')])
    // The API answers from the database here: `applied` is read from its migration ledger.
    .then(([api, web]) => api.status === 200 && /"upToDate":true/.test(api.body) && web.status === 200);
}

async function check() {
  let bad = 0;
  const say = (ok, what) => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`); };
  const nics = fs.readdirSync('/sys/class/net').filter((n) => n !== 'lo' && fs.readFileSync(`/sys/class/net/${n}/operstate`, 'utf8').trim() !== 'down');
  say(nics.length === 0, `No network interface besides loopback${nics.length ? ` (found ${nics.join(', ')})` : ''}`);
  const tryConnect = (host, port) => new Promise((resolve) => {
    const s = net.connect({ host, port, timeout: 3000 });
    s.on('connect', () => { s.destroy(); resolve(true); });
    s.on('timeout', () => { s.destroy(); resolve(false); });
    s.on('error', () => resolve(false));
  });
  for (const [host, port] of [['1.1.1.1', 443], ['8.8.8.8', 53], ['api.anthropic.com', 443], ['gmail.googleapis.com', 443]]) say(!(await tryConnect(host, port)), `Cannot reach ${host}:${port}`);
  // The same again from inside Halvor, where the second lock is loaded.
  const guard = spawnSync(process.execPath, ['--require', GUARD, '-e', "fetch('https://example.com').then(()=>process.exit(1),e=>process.exit(e.cause&&e.cause.code==='EOFFLINE'?0:2))"], { stdio: 'ignore' });
  say(guard.status === 0, 'Halvor itself refuses outside connections, network or not');
  const mail = spawnSync('grep', ['-rlE', 'gmail\\.googleapis\\.com|api\\.resend\\.com', `${APP}/backend/lib`, `${APP}/backend/server.js`, `${APP}/frontend`, '--include=*.js'], { encoding: 'utf8' });
  say(mail.status === 1, `No email-sending code in the image${mail.stdout ? `: ${mail.stdout.trim()}` : ''}`);
  process.exit(bad ? 1 : 0);
}

const commands = {
  start, gateway, backup, backups: listBackups, restore, check,
  'create-user': createUser, 'reset-password': resetPassword, 'turn-off-code': turnOffCode, 'list-users': listUsers,
  health: async () => process.exit((await healthy()) ? 0 : 1),
};
if (require.main === module) {
  const command = commands[process.argv[2] || 'start'];
  if (!command) die(`Unknown command. Use one of: ${Object.keys(commands).join(', ')}`);
  Promise.resolve(command()).catch((e) => die(e.stack || e.message));
}
module.exports = { staying };

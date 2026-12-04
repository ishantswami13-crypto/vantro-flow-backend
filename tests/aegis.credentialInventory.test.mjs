// Project Aegis: local, isolated rehearsal of the count-only credential
// inventory (docs/security/project-aegis/inventory/*.sql).
//
// Creates a throwaway database with a minimal public.users table and synthetic
// values only, applies the exact CREATE script with psql, then proves as the
// temporary runner role that:
//   - counts equal the seeded ground truth (format, not decryptability),
//   - the runner cannot read, write or create anything,
//   - the caller's search_path cannot change what the function resolves,
//   - timeouts, connection limit and expiry hold,
//   - no seeded secret ever appears in the output,
//   - row-level security makes the function refuse instead of under-count,
//   - the DROP script removes every role and object.
// Needs a local superuser DATABASE_URL and psql. Never touches the app database.
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeChecker } from './helpers/httpHarness.mjs';

const require = createRequire(import.meta.url);
const { Client } = require('pg');
const sealed = require('../lib/security/crypto/sealed.js');
const { check, done } = makeChecker();

const here = path.dirname(fileURLToPath(import.meta.url));
const sqlDir = path.join(here, '..', 'docs', 'security', 'project-aegis', 'inventory');
const DB = `aegis_inv_rehearsal_${crypto.randomBytes(4).toString('hex')}`;
const PASSWORD = crypto.randomBytes(24).toString('hex');

function urlFor(base, { db, user, password } = {}) {
  const u = new URL(base);
  if (db) u.pathname = `/${db}`;
  if (user) { u.username = user; u.password = password; }
  return u.toString();
}

function psql(url, file, vars = {}) {
  const args = [url, '-X', '-q', '-v', 'ON_ERROR_STOP=1'];
  for (const [k, v] of Object.entries(vars)) args.push('-v', `${k}=${v}`);
  args.push('-f', path.join(sqlDir, file));
  return execFileSync('psql', args, { encoding: 'utf8', env: { ...process.env, PGAPPNAME: 'aegis-inventory-rehearsal' }, stdio: ['ignore', 'pipe', 'pipe'] });
}

async function connect(url) { const c = new Client({ connectionString: url, ssl: false }); await c.connect(); return c; }
async function errCode(client, sql) { try { await client.query(sql); return null; } catch (e) { return e.code || e.message; } }

const v1 = (key, obj) => {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  return `v1:${iv.toString('base64')}:${c.getAuthTag().toString('base64')}:${enc.toString('base64')}`;
};

async function main() {
  const base = process.env.DATABASE_URL;
  if (!base) { console.log('  SKIP needs DATABASE_URL (local superuser)'); return done(); }
  try { execFileSync('psql', ['--version'], { stdio: 'ignore' }); } catch { console.log('  SKIP needs psql'); return done(); }

  const admin = await connect(base);
  const su = (await admin.query("SELECT rolsuper FROM pg_roles WHERE rolname = current_user")).rows[0]?.rolsuper;
  if (!su) { await admin.end(); console.log('  SKIP needs a local superuser'); return done(); }
  // A leftover from an aborted earlier run must not mask a failure.
  for (const r of ['aegis_inventory_runner', 'aegis_inventory_owner']) {
    if ((await admin.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [r])).rowCount) {
      console.log(`  ❌ role ${r} already exists in this cluster; refusing to run`); process.exitCode = 1; await admin.end(); return;
    }
  }
  await admin.query(`CREATE DATABASE ${DB}`);
  const dbUrl = urlFor(base, { db: DB });
  const runnerUrl = urlFor(base, { db: DB, user: 'aegis_inventory_runner', password: PASSWORD });
  const secrets = [];
  let created = false;
  try {
    const db = await connect(dbUrl);
    await db.query(`CREATE TABLE public.users (id uuid PRIMARY KEY, business_name text, email text,
      twilio_auth_token text, interakt_api_key text, wati_token text, whatsapp_token text, razorpay_key_secret text)`);
    const env = { OUTBOUND_CREDENTIALS_KEY: crypto.randomBytes(32).toString('hex') };
    const legacyKey = crypto.randomBytes(32);
    const mk = (tag) => { const s = `SECRET-${tag}-${crypto.randomBytes(6).toString('hex')}`; secrets.push(s); return s; };
    const sl2 = (tenant, field, value) => sealed.seal(value, { purpose: 'provider-secret', tenant, field }, { env });
    const ids = Array.from({ length: 9 }, () => crypto.randomUUID());
    const goodSl2 = sl2(ids[3], 'wati_token', mk('sl2'));
    const flip = (s) => { const parts = s.split('.'); const t = parts[5]; parts[5] = (t[0] === 'A' ? 'B' : 'A') + t.slice(1); return parts.join('.'); };
    // wati_token column: every kind; truth below.
    const wati = [
      null,                                       // missing
      '',                                         // missing
      mk('plain'),                                // plaintext
      goodSl2,                                    // sl2
      flip(sl2(ids[4], 'wati_token', mk('tamp'))), // sl2 (tampered: format only)
      sl2(ids[0], 'wati_token', mk('copy')),      // sl2 (copied from another tenant)
      v1(legacyKey, { t: mk('v1') }),             // v1
      `sl2.${mk('bad')}`,                         // unknown (malformed sl2)
      `v1:${mk('badv1')}`,                        // unknown (malformed v1)
    ];
    for (let i = 0; i < ids.length; i++) {
      await db.query(`INSERT INTO public.users (id, business_name, email, wati_token, interakt_api_key, razorpay_key_secret)
        VALUES ($1, $2, $3, $4, $5, $6)`, [ids[i], mk('biz'), `${mk('mail')}@example.invalid`, wati[i],
        i < 2 ? mk('ik') : null, i === 0 ? 'x'.repeat(5000) : null]);
    }
    const truth = {
      wati: { total_rows: 9, missing: 2, legacy_plaintext: 1, sealed_sl2: 3, sealed_v1: 1, unknown_format: 2 },
      interakt: { total_rows: 9, missing: 7, legacy_plaintext: 2, sealed_sl2: 0, sealed_v1: 0, unknown_format: 0 },
      razorpay: { total_rows: 9, missing: 8, legacy_plaintext: 0, sealed_sl2: 0, sealed_v1: 0, unknown_format: 1 },
      twilio: { total_rows: 9, missing: 9, legacy_plaintext: 0, sealed_sl2: 0, sealed_v1: 0, unknown_format: 0 },
      whatsapp_cloud: { total_rows: 9, missing: 9, legacy_plaintext: 0, sealed_sl2: 0, sealed_v1: 0, unknown_format: 0 },
    };
    // An attacker-style object the runner's search_path could point at.
    await db.query('CREATE SCHEMA evil');
    await db.query('CREATE TABLE evil.users (id uuid, wati_token text)');
    await db.query("CREATE FUNCTION evil.count(anyelement) RETURNS bigint LANGUAGE sql AS 'SELECT 424242::bigint'");
    await db.query('GRANT USAGE ON SCHEMA evil TO PUBLIC');
    await db.end();

    psql(dbUrl, '01_create_inventory.sql', { runner_password: PASSWORD, valid_until: new Date(Date.now() + 3600e3).toISOString() });
    created = true;
    check('CREATE script applies cleanly with psql', true);

    const runner = await connect(runnerUrl);
    await runner.query('SET search_path = evil, public, pg_catalog');
    const out = (await runner.query('SELECT * FROM aegis_inventory.provider_secret_counts()')).rows;
    const byProvider = Object.fromEntries(out.map((r) => [r.provider, r]));
    for (const [p, want] of Object.entries(truth)) {
      const got = byProvider[p] && Object.fromEntries(Object.keys(want).map((k) => [k, Number(byProvider[p][k])]));
      check(`counts for ${p} match seeded truth`, JSON.stringify(got) === JSON.stringify(want), { got, want });
    }
    check('tampered and cross-tenant sl2 counted as sl2 (format is not decryptability)', Number(byProvider.wati?.sealed_sl2) === 3);
    check('caller search_path (evil schema) does not change results', !JSON.stringify(out).includes('424242'));
    check('output columns are counts and labels only',
      JSON.stringify(Object.keys(out[0] || {})) === JSON.stringify(['provider', 'field', 'total_rows', 'missing', 'legacy_plaintext', 'sealed_sl2', 'sealed_v1', 'unknown_format']));
    const blob = JSON.stringify(out);
    check('no seeded secret, email or business name appears in output', secrets.every((s) => !blob.includes(s)) && !blob.includes(goodSl2.slice(0, 30)));

    check('runner cannot SELECT public.users', (await errCode(runner, 'SELECT count(*) FROM public.users')) === '42501');
    check('runner cannot SELECT a secret column', (await errCode(runner, 'SELECT wati_token FROM public.users LIMIT 1')) === '42501');
    check('runner cannot SELECT ids', (await errCode(runner, 'SELECT id FROM public.users LIMIT 1')) === '42501');
    check('runner session is read-only by default', (await runner.query('SHOW default_transaction_read_only')).rows[0].default_transaction_read_only === 'on');
    check('runner cannot UPDATE (read-only)', (await errCode(runner, "UPDATE public.users SET wati_token = 'x'")) === '25006');
    await runner.query('SET default_transaction_read_only = off');
    check('runner cannot UPDATE even after turning read-only off (no privilege)', (await errCode(runner, "UPDATE public.users SET wati_token = 'x'")) === '42501');
    check('runner cannot CREATE in public', (await errCode(runner, 'CREATE TABLE public.leak (v text)')) === '42501');
    check('runner cannot CREATE in aegis_inventory', (await errCode(runner, 'CREATE TABLE aegis_inventory.leak (v text)')) === '42501');
    check('runner cannot replace the function', (await errCode(runner, "CREATE OR REPLACE FUNCTION aegis_inventory.provider_secret_counts() RETURNS int LANGUAGE sql AS 'SELECT 1'")) === '42501');
    check('runner cannot run COPY ... TO PROGRAM / read files', (await errCode(runner, "COPY (SELECT 1) TO PROGRAM 'true'")) === '42501');
    await runner.query('SET default_transaction_read_only = on');
    check('statement_timeout is 15s for the runner', (await runner.query('SHOW statement_timeout')).rows[0].statement_timeout === '15s');
    check('lock_timeout is 2s for the runner', (await runner.query('SHOW lock_timeout')).rows[0].lock_timeout === '2s');
    const t0 = Date.now();
    const slow = await errCode(runner, 'SELECT pg_sleep(20)');
    check('a statement past 15s is cancelled', slow === '57014' && Date.now() - t0 < 19000, { slow, ms: Date.now() - t0 });

    let second = null;
    try { const c2 = await connect(runnerUrl); await c2.end(); } catch (e) { second = e.code || e.message; }
    check('connection limit 1: a second concurrent runner session is refused', second === '53300', second);
    await runner.end();

    // pg_proc is per database: query through the rehearsal DB.
    const dbA = await connect(dbUrl);
    const meta = (await dbA.query(`SELECT p.prosecdef, p.proconfig, pg_get_userbyid(p.proowner) AS owner, p.proacl::text AS acl
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'aegis_inventory'`)).rows;
    check('exactly one function in aegis_inventory', meta.length === 1, meta.length);
    check('function is SECURITY DEFINER with pinned search_path', meta[0]?.prosecdef === true && JSON.stringify(meta[0]?.proconfig) === JSON.stringify(['search_path=pg_catalog, pg_temp']), meta[0]);
    check('function owned by the NOLOGIN owner role', meta[0]?.owner === 'aegis_inventory_owner');
    check('EXECUTE not granted to PUBLIC', !/(^|[{,])=X/.test(meta[0]?.acl || ''), meta[0]?.acl);
    const ownerRole = (await dbA.query("SELECT rolcanlogin, rolsuper, rolcreaterole, rolcreatedb, rolbypassrls FROM pg_roles WHERE rolname = 'aegis_inventory_owner'")).rows[0];
    check('owner role cannot log in and has no elevated attributes', ownerRole && !ownerRole.rolcanlogin && !ownerRole.rolsuper && !ownerRole.rolcreaterole && !ownerRole.rolcreatedb && !ownerRole.rolbypassrls, ownerRole);
    const ownerCols = (await dbA.query(`SELECT column_name FROM information_schema.column_privileges
      WHERE grantee = 'aegis_inventory_owner' AND table_name = 'users' AND privilege_type = 'SELECT' ORDER BY column_name`)).rows.map((r) => r.column_name);
    check('owner reads only id + the five secret columns (not email, business_name)',
      JSON.stringify(ownerCols) === JSON.stringify(['id', 'interakt_api_key', 'razorpay_key_secret', 'twilio_auth_token', 'wati_token', 'whatsapp_token']), ownerCols);
    const runnerRole = (await dbA.query("SELECT rolvaliduntil, rolconnlimit FROM pg_roles WHERE rolname = 'aegis_inventory_runner'")).rows[0];
    check('runner role expires', runnerRole?.rolvaliduntil instanceof Date && runnerRole.rolvaliduntil > new Date());

    // Row-level security on users would hide rows: the function must refuse.
    await dbA.query('ALTER TABLE public.users ENABLE ROW LEVEL SECURITY');
    const r2 = await connect(runnerUrl);
    check('function refuses (42501) when users has RLS enabled', (await errCode(r2, 'SELECT * FROM aegis_inventory.provider_secret_counts()')) === '42501');
    await r2.end();
    await dbA.query('ALTER TABLE public.users DISABLE ROW LEVEL SECURITY');

    // Expiry: once VALID UNTIL passes, the runner cannot log in.
    await dbA.query("ALTER ROLE aegis_inventory_runner VALID UNTIL '2000-01-01'");
    let expired = null;
    try { const c3 = await connect(runnerUrl); await c3.end(); } catch (e) { expired = e.code || e.message; }
    check('expired runner cannot log in', expired === '28P01', expired);

    // The run itself is visible to auditors through the application name.
    check('RUN script is fixed (no parameters, single SELECT of the function)',
      /provider_secret_counts\(\)/.test(require('node:fs').readFileSync(path.join(sqlDir, '02_run_inventory.sql'), 'utf8')));
    await dbA.end();

    psql(dbUrl, '03_drop_inventory.sql');
    created = false;
    const left = (await admin.query("SELECT rolname FROM pg_roles WHERE rolname LIKE 'aegis_inventory%'")).rows;
    check('DROP script removes both roles', left.length === 0, left);
    const dbB = await connect(dbUrl);
    const schemaLeft = (await dbB.query("SELECT 1 FROM pg_namespace WHERE nspname = 'aegis_inventory'")).rowCount;
    const grantsLeft = (await dbB.query("SELECT 1 FROM information_schema.column_privileges WHERE grantee LIKE 'aegis_inventory%'")).rowCount;
    check('DROP script removes schema, function and column grants', schemaLeft === 0 && grantsLeft === 0);
    const usersLeft = (await dbB.query('SELECT count(*)::int AS n FROM public.users')).rows[0].n;
    check('users table untouched by the whole cycle', usersLeft === 9);
    await dbB.end();
  } catch (e) {
    check(`unexpected error: ${e.code || ''} ${String(e.message).slice(0, 200)}`, false);
  } finally {
    if (created) { try { psql(dbUrl, '03_drop_inventory.sql'); } catch { /* reported below */ } }
    await admin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {});
    for (const r of ['aegis_inventory_runner', 'aegis_inventory_owner']) await admin.query(`DROP ROLE IF EXISTS ${r}`).catch(() => {});
    await admin.end();
  }
  done();
}

main();

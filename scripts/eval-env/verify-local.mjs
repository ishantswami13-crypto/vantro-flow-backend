#!/usr/bin/env node
// Titan Phase 6: verify the LOCAL evaluation-environment candidate.
//  1. the read-only role can read only what it needs and cannot write;
//  2. backup (pg_dump) and restore into a disposable database reproduce the
//     immutable workspace versions exactly;
//  3. deleting an organization in the disposable copy leaves no intelligence
//     rows behind (deletion verification).
// Local Postgres only; synthetic data only. Never prints credentials.
//   ADMIN_DATABASE_URL=... STARLANE_EI_DATABASE_URL=$(cat .starlane-eval/ei-reader.url) node scripts/eval-env/verify-local.mjs
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { assertLocal, READ_TABLES } from './setup-local.mjs';
const require = createRequire(import.meta.url);
const { Client } = require('pg');

const admin = process.env.ADMIN_DATABASE_URL; const reader = process.env.STARLANE_EI_DATABASE_URL;
if (!admin || !reader) { console.error('Set ADMIN_DATABASE_URL and STARLANE_EI_DATABASE_URL (both LOCAL).'); process.exit(2); }
assertLocal(admin); assertLocal(reader);
const results = []; let failed = 0;
const check = (name, okv, detail) => { results.push({ name, ok: !!okv }); if (!okv) failed++; console.log(`${okv ? 'PASS' : 'FAIL'}  ${name}${!okv && detail ? `  (${detail})` : ''}`); };
const refuses = async (c, sql) => { try { await c.query(sql); return false; } catch (e) { return e.code || true; } };
const bin = (n) => { for (const d of ['/usr/lib/postgresql/16/bin', '/usr/bin', '']) { try { const p = d ? `${d}/${n}` : n; execFileSync(p, ['--version'], { stdio: 'ignore' }); return p; } catch { /* next */ } } return n; };

// ── 1. read-only role ──
const r = new Client({ connectionString: reader, ssl: false }); await r.connect();
const who = (await r.query('SELECT current_user, current_setting(\'default_transaction_read_only\') AS ro, current_setting(\'statement_timeout\') AS st')).rows[0];
check('connected as the dedicated reader role, read-only by default, 5 s statement timeout', who.current_user === 'starlane_ei_reader' && who.ro === 'on' && who.st === '5s', JSON.stringify(who));
for (const t of READ_TABLES) check(`can SELECT ${t}`, (await refuses(r, `SELECT 1 FROM ${t} LIMIT 1`)) === false);
check('cannot read users (credentials, emails): permission denied', (await refuses(r, 'SELECT email FROM users LIMIT 1')) === '42501');
const other = (await r.query("SELECT tablename AS table_name FROM pg_tables WHERE schemaname = 'public'")).rows.map((x) => x.table_name).filter((t) => !READ_TABLES.includes(t));
let denied = 0; for (const t of other) if ((await refuses(r, `SELECT 1 FROM public."${t}" LIMIT 1`)) === '42501') denied++;
check(`every other table is permission-denied (${denied}/${other.length})`, other.length > 0 && denied === other.length);
check('cannot INSERT into workspace versions', await refuses(r, "INSERT INTO intelligence_workspace_versions (organization_id, version, state, digest) VALUES ('00000000-0000-0000-0000-000000000000', 1, '{}', 'x')"));
check('cannot UPDATE workspaces', await refuses(r, 'UPDATE intelligence_workspaces SET records = records'));
check('cannot DELETE memberships', await refuses(r, 'DELETE FROM organization_members'));
await r.query('SET default_transaction_read_only = off').catch(() => {});
check('turning read-only off in the session still cannot write (no grant)', await refuses(r, 'UPDATE organization_members SET role = role'));
check('cannot CREATE TABLE', await refuses(r, 'CREATE TABLE eval_probe (x int)'));
check('cannot create a role or escalate', await refuses(r, 'CREATE ROLE x LOGIN'));
check('a long query is stopped by statement_timeout', (await refuses(r, 'SELECT pg_sleep(6)')) === '57014');
await r.end();

// Tenant boundary: bind the reader to one organization and confirm it sees nothing else.
{
  const a0 = new Client({ connectionString: admin, ssl: false }); await a0.connect();
  const orgs = (await a0.query('SELECT organization_id FROM intelligence_workspaces ORDER BY created_at LIMIT 2')).rows.map((x) => x.organization_id);
  if (orgs.length === 2) {
    await a0.query(`ALTER ROLE starlane_ei_reader SET starlane.eval_org = '${orgs[0]}'`);
    const rb = new Client({ connectionString: reader, ssl: false }); await rb.connect();
    const seen = (await rb.query('SELECT DISTINCT organization_id FROM intelligence_workspace_versions')).rows.map((x) => x.organization_id);
    const mem = (await rb.query('SELECT count(*)::int AS n FROM organization_members WHERE organization_id = $1', [orgs[1]])).rows[0].n;
    await rb.query("SET starlane.eval_org = ''").catch(() => {});
    const afterReset = (await rb.query('SELECT DISTINCT organization_id FROM intelligence_workspace_versions')).rows.length;
    await rb.end();
    await a0.query('ALTER ROLE starlane_ei_reader RESET starlane.eval_org');
    check('bound to one organization, the reader sees only its versions and none of another org\'s members', seen.length === 1 && seen[0] === orgs[0] && mem === 0, JSON.stringify({ seen: seen.length, mem }));
    check('KNOWN LIMIT: the binding is a session setting; the reader can clear it in its own session (use one database per client for a hard boundary)', afterReset >= 1);
  } else check('tenant-boundary check needs two workspaces in the source DB', false);
  await a0.end();
}

// ── 2. backup and restore into a disposable database ──
const a = new Client({ connectionString: admin, ssl: false }); await a.connect();
const srcDb = new URL(admin).pathname.slice(1);
const tmpDb = `starlane_restore_${Date.now()}`;
const sig = async (c) => (await c.query("SELECT count(*)::int AS n, coalesce(md5(string_agg(organization_id::text || ':' || version || ':' || digest || ':' || md5(state::text), ',' ORDER BY organization_id, version)), '') AS h FROM intelligence_workspace_versions")).rows[0];
const before = await sig(a);
const dump = `/tmp/${tmpDb}.dump`;
const env = { ...process.env, PGSSLMODE: 'disable' };
const t0 = Date.now();
execFileSync(bin('pg_dump'), ['-Fc', '-f', dump, admin], { env, stdio: 'ignore' });
await a.query(`CREATE DATABASE ${tmpDb}`);
const tmpUrl = new URL(admin); tmpUrl.pathname = `/${tmpDb}`;
execFileSync(bin('pg_restore'), ['--no-owner', '-d', tmpUrl.toString(), dump], { env, stdio: 'ignore' });
const rc = new Client({ connectionString: tmpUrl.toString(), ssl: false }); await rc.connect();
const after = await sig(rc);
check(`backup + restore reproduce every workspace version exactly (${before.n} versions, ${Date.now() - t0} ms)`, before.n > 0 && before.n === after.n && before.h === after.h, `${before.n}/${after.n}`);
check('restored copy keeps the immutability trigger (UPDATE of a version refused)', await refuses(rc, 'UPDATE intelligence_workspace_versions SET digest = digest || \'x\''));

// ── 3. deletion verification in the disposable copy ──
const org = (await rc.query('SELECT organization_id FROM intelligence_workspaces ORDER BY created_at LIMIT 1')).rows[0];
if (org) {
  const id = org.organization_id;
  const count = async () => (await rc.query(`SELECT (SELECT count(*) FROM intelligence_workspaces WHERE organization_id = $1)::int + (SELECT count(*) FROM intelligence_workspace_versions WHERE organization_id = $1)::int + (SELECT count(*) FROM intelligence_space_bindings WHERE organization_id = $1)::int + (SELECT count(*) FROM organization_members WHERE organization_id = $1)::int AS n`, [id])).rows[0].n;
  const had = await count();
  check('a direct DELETE of a workspace version is refused (only the organization deletion removes it)', await refuses(rc, `DELETE FROM intelligence_workspace_versions WHERE organization_id = '${id}'`));
  await rc.query('DELETE FROM organizations WHERE id = $1', [id]);
  check(`deleting the organization leaves 0 intelligence, Space or membership rows (had ${had})`, had > 0 && (await count()) === 0);
} else check('deletion verification needs at least one workspace in the source DB', false);
await rc.end();
await a.query(`DROP DATABASE ${tmpDb}`); await a.end();
try { execFileSync('rm', ['-f', dump]); } catch { /* ignore */ }
console.log(`\n${results.length - failed}/${results.length} checks passed${failed ? ' — FAILURES above' : ''}`);
process.exit(failed ? 1 : 0);

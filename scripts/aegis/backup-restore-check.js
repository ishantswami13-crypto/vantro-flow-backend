#!/usr/bin/env node
'use strict';
// scripts/aegis/backup-restore-check.js: prove a STAGING database can be
// backed up and restored, and that the restore is complete and still locked
// down. Never for production: refuses the production Supabase project.
//
//   SOURCE_DATABASE_URL=<staging>  RESTORE_DATABASE_URL=<empty scratch db>
//   node scripts/aegis/backup-restore-check.js [--dump-file path]
//
// Steps: pg_dump (custom format) of the source -> pg_restore into the scratch
// database -> compare table list, RLS flags, policy count, function count and
// per-table row counts (numbers only; no row is printed) -> print PASS/FAIL.
// The dump stays on the machine that ran it; delete it afterwards.
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Client } = require('pg');
const { PLATFORM_COMPAT_SQL } = require('../migrate');

const PRODUCTION_REFS = ['alepdpyqesevldobjxbo'];

function refuseProduction(url, label) {
  const s = String(url || '');
  for (const ref of PRODUCTION_REFS) if (s.includes(ref)) throw new Error(`${label} points at the production project; this check is for staging only.`);
}

async function inventory(url) {
  const c = new Client({ connectionString: url });
  await c.connect();
  try {
    await c.query('BEGIN READ ONLY');
    const tables = (await c.query(`SELECT c.relname, c.relrowsecurity AS rls FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r','p') ORDER BY 1`)).rows;
    const counts = {};
    for (const t of tables) counts[t.relname] = Number((await c.query(`SELECT count(*)::bigint AS n FROM public.${c.escapeIdentifier(t.relname)}`)).rows[0].n);
    const policies = Number((await c.query(`SELECT count(*) AS n FROM pg_policies WHERE schemaname = 'public'`)).rows[0].n);
    const functions = Number((await c.query(`SELECT count(*) AS n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public'
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')`)).rows[0].n);
    await c.query('ROLLBACK');
    return { tables: Object.fromEntries(tables.map((t) => [t.relname, t.rls])), counts, policies, functions };
  } finally { await c.end(); }
}

// A public-schema dump carries neither extensions nor roles. Create, in the
// scratch target only, the extensions the source uses (in the same schema) and the API
// roles its grants and policies name (NOLOGIN, no privileges of their own).
async function prepareTarget(src, dst) {
  const s = new Client({ connectionString: src }); await s.connect();
  let exts; let roles;
  try {
    // Supabase installs most extensions in an "extensions" schema; recreate
    // each in the schema the source has it in (plpgsql is built in).
    exts = (await s.query(`SELECT e.extname, n.nspname FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
      WHERE e.extname IN ('pgcrypto','pg_trgm','uuid-ossp','citext','btree_gin','btree_gist','unaccent','vector','pg_stat_statements')`)).rows;
    roles = (await s.query(`SELECT DISTINCT r.rolname FROM pg_roles r WHERE r.rolname IN ('anon','authenticated','service_role','starlane_app','authenticator')`)).rows.map((r) => r.rolname);
  } finally { await s.end(); }
  const d = new Client({ connectionString: dst }); await d.connect();
  try {
    // The same Supabase compatibility shims migrate.js creates on plain
    // Postgres (auth.uid/role/jwt, API roles), so policies that name them restore.
    await d.query(PLATFORM_COMPAT_SQL);
    for (const r of roles) await d.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${r}') THEN CREATE ROLE ${d.escapeIdentifier(r)} NOLOGIN; END IF; END $$`);
    for (const e of exts) {
      await d.query(`CREATE SCHEMA IF NOT EXISTS ${d.escapeIdentifier(e.nspname)}`);
      try { await d.query(`CREATE EXTENSION IF NOT EXISTS ${d.escapeIdentifier(e.extname)} WITH SCHEMA ${d.escapeIdentifier(e.nspname)}`); }
      catch (err) { console.log(`note: extension ${e.extname} not available on the restore target (${err.message})`); }
    }
  } finally { await d.end(); }
}

function compare(src, dst) {
  const out = [];
  const add = (name, ok, detail) => out.push({ name, ok, detail });
  const missing = Object.keys(src.tables).filter((t) => !(t in dst.tables));
  add('every table restored', missing.length === 0, missing.length ? `missing: ${missing.slice(0, 10).join(', ')}` : `${Object.keys(src.tables).length} tables`);
  const rlsLost = Object.keys(src.tables).filter((t) => src.tables[t] && dst.tables[t] === false);
  add('RLS flags preserved', rlsLost.length === 0, rlsLost.length ? `lost on: ${rlsLost.join(', ')}` : 'all preserved');
  add('policies preserved', src.policies === dst.policies, `${src.policies} -> ${dst.policies}`);
  add('functions preserved', src.functions === dst.functions, `${src.functions} -> ${dst.functions}`);
  const diff = Object.keys(src.counts).filter((t) => src.counts[t] !== dst.counts[t]);
  const rows = Object.values(src.counts).reduce((a, b) => a + b, 0);
  add('row counts match on every table', diff.length === 0, diff.length ? `differ: ${diff.slice(0, 10).join(', ')}` : `${rows} rows`);
  return out;
}

async function main() {
  const src = process.env.SOURCE_DATABASE_URL; const dst = process.env.RESTORE_DATABASE_URL;
  if (!src || !dst) { console.error('Set SOURCE_DATABASE_URL (staging) and RESTORE_DATABASE_URL (empty scratch database).'); process.exit(2); }
  refuseProduction(src, 'SOURCE_DATABASE_URL'); refuseProduction(dst, 'RESTORE_DATABASE_URL');
  if (src === dst) throw new Error('source and restore target are the same database');
  const i = process.argv.indexOf('--dump-file');
  const dump = i > 0 ? process.argv[i + 1] : path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'restore-')), 'staging.dump');
  const t0 = Date.now();
  let r = spawnSync('pg_dump', ['--format=custom', '--schema=public', '--file', dump, '--dbname', src], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`pg_dump failed: ${(r.stderr || '').replace(/postgres(ql)?:\/\/\S+/g, '<url>').slice(-500)}`);
  const dumpMs = Date.now() - t0;
  await prepareTarget(src, dst);
  // Restore everything except the CREATE SCHEMA public entry (the target
  // already has the schema, with the extensions in it).
  const list = spawnSync('pg_restore', ['--list', dump], { encoding: 'utf8' });
  if (list.status !== 0) throw new Error('pg_restore --list failed');
  const listFile = `${dump}.list`;
  fs.writeFileSync(listFile, list.stdout.split('\n').filter((l) => !/ SCHEMA - public /.test(l)).join('\n'));
  r = spawnSync('pg_restore', ['--no-owner', '--exit-on-error', '--use-list', listFile, '--dbname', dst, dump], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`pg_restore failed: ${(r.stderr || '').replace(/postgres(ql)?:\/\/\S+/g, '<url>').slice(-500)}`);
  const restoreMs = Date.now() - t0 - dumpMs;
  const checks = compare(await inventory(src), await inventory(dst));
  console.log(`dump ${Math.round(fs.statSync(dump).size / 1024)} KiB in ${dumpMs} ms; restore in ${restoreMs} ms`);
  for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}  (${c.detail})`);
  console.log(`Dump file: ${dump} (delete it when done)`);
  process.exit(checks.every((c) => c.ok) ? 0 : 1);
}

if (require.main === module) main().catch((e) => { console.error(`backup-restore-check: ${e.message}`); process.exit(1); });
module.exports = { compare, refuseProduction, inventory };

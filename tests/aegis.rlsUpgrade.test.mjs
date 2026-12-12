// Ascension: a table created after migration 101 (deny-by-default RLS) must
// not stay RLS-off. On an upgraded database the runner applies late-arriving
// lower-numbered files (081_intelligence_workspaces) after 101; migration 103
// sweeps them. This checks the sweep on a probe table created after all
// migrations, and that the Starlane intelligence tables are covered.
// Local test database only.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { makeChecker } from './helpers/httpHarness.mjs';

const require = createRequire(import.meta.url);
const { Pool } = require('pg');
const { buildSanitizedPgConfig } = require('../lib/db/pgConfig');
const { check, done } = makeChecker();

if (!process.env.DATABASE_URL) { console.log('SKIP needs DATABASE_URL'); process.exit(0); }
require('../lib/db/testDatabaseGuard').assertTestDatabase(process.env.DATABASE_URL);
const pool = new Pool({ ...buildSanitizedPgConfig(process.env.DATABASE_URL), max: 1 });
const rls = async (t) => (await pool.query('SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass($1)', [`public.${t}`])).rows[0]?.relrowsecurity;
try {
  const applied = (await pool.query(`SELECT filename FROM starlane_migrations WHERE filename IN ('migrations/101_rls_deny_by_default.sql','migrations/103_rls_sweep_late_tables.sql')`).catch(() => ({ rows: [] }))).rows.map((r) => r.filename);
  if (applied.length < 2) { console.log('SKIP migrations 101/103 not applied'); process.exit(0); }
  for (const t of ['intelligence_workspaces', 'intelligence_workspace_versions', 'intelligence_space_bindings']) check(`${t} has RLS on`, (await rls(t)) === true);

  const probe = `rls_upgrade_probe_${process.pid}`;
  await pool.query(`CREATE TABLE public.${probe} (id int)`);
  try {
    check('a table created after the migrations starts RLS-off (the upgrade hazard)', (await rls(probe)) === false);
    const sql = fs.readFileSync(path.join(process.cwd(), 'migrations/103_rls_sweep_late_tables.sql'), 'utf8');
    await pool.query(sql);
    check('migration 103 turns RLS on for it', (await rls(probe)) === true);
    await pool.query(sql);
    check('103 is idempotent (second run succeeds, still on)', (await rls(probe)) === true);
    const forced = (await pool.query('SELECT relforcerowsecurity FROM pg_class WHERE oid = to_regclass($1)', [`public.${probe}`])).rows[0].relforcerowsecurity;
    check('not FORCE: the owning backend role keeps access, as with 101', forced === false);
  } finally { await pool.query(`DROP TABLE IF EXISTS public.${probe}`); }
} finally { await pool.end(); }
done();

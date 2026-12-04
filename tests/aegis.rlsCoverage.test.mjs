// Project Aegis IV: row-level security covers every table (migration 101).
// A table added later without RLS, or a privilege handed back to Supabase's
// anon / authenticated roles, fails here before it reaches a database that
// the Supabase REST API can read. Local database only.
import { createRequire } from 'node:module';
import { makeChecker } from './helpers/httpHarness.mjs';

const require = createRequire(import.meta.url);
const { Pool } = require('pg');
const { buildSanitizedPgConfig } = require('../lib/db/pgConfig');
const { check, done } = makeChecker();

if (!process.env.DATABASE_URL) { console.log('SKIP needs DATABASE_URL'); process.exit(0); }
require('../lib/db/testDatabaseGuard').assertTestDatabase(process.env.DATABASE_URL);
const pool = new Pool({ ...buildSanitizedPgConfig(process.env.DATABASE_URL), max: 1 });
try {
  const applied = (await pool.query(`SELECT 1 FROM starlane_migrations WHERE filename = 'migrations/101_rls_deny_by_default.sql'`).catch(() => ({ rows: [] }))).rows.length;
  if (!applied) { console.log('SKIP migration 101 not applied'); process.exit(0); }

  const off = (await pool.query(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relrowsecurity ORDER BY 1`)).rows.map((r) => r.relname);
  check('every public table has RLS on', off.length === 0, off);

  const sensitive = ['users', 'password_reset_tokens', 'web_sessions', 'auth_sessions', 'bank_accounts', 'invoices', 'upload_objects'];
  const present = (await pool.query(`SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname = ANY($1)`, [sensitive])).rows.map((r) => r.relname);
  check('the sensitive tables are among them', present.length >= 5, present);

  for (const role of ['anon', 'authenticated']) {
    const exists = (await pool.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role])).rows.length;
    if (!exists) { console.log(`  (no ${role} role: plain Postgres)`); continue; }
    const grants = (await pool.query(`SELECT table_name, privilege_type FROM information_schema.role_table_grants
      WHERE grantee = $1 AND table_schema = 'public'`, [role])).rows;
    check(`${role} holds no privilege on any public table`, grants.length === 0, grants.slice(0, 5));
    const defaults = (await pool.query(`SELECT 1 FROM pg_default_acl d JOIN pg_namespace n ON n.oid = d.defaclnamespace
      WHERE n.nspname = 'public' AND d.defaclacl::text LIKE '%' || $1 || '=%'`, [role])).rows.length;
    check(`${role} gets nothing on tables created later (default privileges)`, defaults === 0);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      let switched = true;
      try { await client.query(`SET LOCAL ROLE ${role}`); } catch { switched = false; }
      if (!switched) console.log(`  (cannot switch to ${role} as this user: read check skipped)`);
      else {
        let err = null;
        try { await client.query('SELECT 1 FROM users LIMIT 1'); } catch (e) { err = e; }
        check(`${role} cannot read users (REST API path closed)`, err && err.code === '42501', err && err.message);
      }
      await client.query('ROLLBACK').catch(() => {});
    } finally { client.release(); }
  }

  // Functions: PUBLIC holds EXECUTE by default and anon inherits it.
  const rpc = (await pool.query(`SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.prokind IN ('f', 'p')
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
      AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') AND has_function_privilege('anon', p.oid, 'EXECUTE')`)).rows.map((r) => r.proname);
  check('no application function is callable by anon (RPC path closed)', rpc.length === 0, rpc);
  const definer = (await pool.query(`SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.prosecdef AND (p.proconfig IS NULL OR NOT EXISTS (SELECT 1 FROM unnest(p.proconfig) c WHERE c LIKE 'search_path=%'))`)).rows.map((r) => r.proname);
  check('every SECURITY DEFINER function pins its search_path', definer.length === 0, definer);
  const views = (await pool.query(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('v', 'm') AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')
      AND has_table_privilege('anon', c.oid, 'SELECT')`)).rows.map((r) => r.relname);
  check('no view is readable by anon (views skip the caller\'s RLS)', views.length === 0, views);

  // Runtime roles, with synthetic rows only (needs a role that may switch).
  const asRole = async (role, fn) => {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      try { await c.query(`SET LOCAL ROLE ${role}`); } catch { await c.query('ROLLBACK'); return { skipped: true }; }
      try { return { value: await fn(c) }; } catch (e) { return { error: e }; } finally { await c.query('ROLLBACK').catch(() => {}); }
    } finally { c.release(); }
  };
  const tenants = [(await pool.query('SELECT gen_random_uuid() AS id')).rows[0].id, (await pool.query('SELECT gen_random_uuid() AS id')).rows[0].id];
  const synthetic = async (c) => {
    for (const t of tenants) {
      await c.query(`INSERT INTO users (id, email, password_hash, business_name, created_at) VALUES ($1, $2, 'x', 'RLS probe', NOW())`, [t, `rls-probe-${t.slice(0, 8)}@test.starlane.invalid`]);
      await c.query(`INSERT INTO invoices (user_id, customer_name) VALUES ($1, 'Synthetic RLS probe customer')`, [t]);
    }
  };
  try {
    await synthetic(pool);
    const sr = await asRole('service_role', async (c) => (await c.query('SELECT count(*)::int AS n FROM users WHERE id = ANY($1)', [tenants])).rows[0].n);
    if (sr.skipped) console.log('  (cannot switch to service_role: skipped)');
    else if (sr.error && sr.error.code === '42501') console.log('  (service_role has no table grants on this plain Postgres; Supabase grants them)');
    else check('service_role (server key) still reads through RLS', sr.value === 2, sr.error && sr.error.message);
    const app = await asRole('starlane_app', async (c) => {
      await c.query(`SELECT set_config('app.user_id', $1, true)`, [tenants[0]]);
      const own = (await c.query('SELECT count(*)::int AS n FROM invoices WHERE user_id = $1', [tenants[0]])).rows[0].n;
      const other = (await c.query('SELECT count(*)::int AS n FROM invoices WHERE user_id = $1', [tenants[1]])).rows[0].n;
      let usersDenied = false; try { await c.query('SELECT 1 FROM users LIMIT 1'); } catch (e) { usersDenied = e.code === '42501'; }
      return { own, other, usersDenied };
    });
    if (!app.skipped && !app.error) {
      check('tenant role: its own invoices visible, another tenant\'s not (095 policy active)', app.value.own === 1 && app.value.other === 0, app.value);
      check('tenant role: cannot read users at all', app.value.usersDenied === true, app.value);
    }
  } finally {
    await pool.query('DELETE FROM invoices WHERE user_id = ANY($1)', [tenants]);
    await pool.query('DELETE FROM users WHERE id = ANY($1)', [tenants]);
  }

  // The tenant role from migration 095 keeps exactly its intended reach.
  const tenant = (await pool.query(`SELECT 1 FROM pg_roles WHERE rolname = 'starlane_app'`)).rows.length;
  if (tenant) {
    const pol = (await pool.query(`SELECT tablename FROM pg_policies WHERE schemaname = 'public' AND 'starlane_app' = ANY(roles)`)).rows.map((r) => r.tablename);
    const granted = (await pool.query(`SELECT DISTINCT table_name FROM information_schema.role_table_grants WHERE grantee = 'starlane_app' AND table_schema = 'public'`)).rows.map((r) => r.table_name);
    const unpoliced = granted.filter((t) => !pol.includes(t));
    check('every table the tenant role can touch has a policy for it', unpoliced.length === 0, unpoliced);
  }
} finally {
  await pool.end();
}
done();

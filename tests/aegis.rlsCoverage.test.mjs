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

#!/usr/bin/env node
// Titan Phase 6: LOCAL candidate of the isolated evaluation environment.
// Creates a least-privilege, read-only Postgres role for the intelligence
// reader (MCP server / evaluation reads) on a LOCAL database only.
//
//   ADMIN_DATABASE_URL=postgres://postgres:...@127.0.0.1:5432/starlane_eval [EVAL_ORG_ID=<uuid>] node scripts/eval-env/setup-local.mjs
// With EVAL_ORG_ID the reader is bound to that one organization by row-level security.
//
// The generated password is written to a file readable only by you
// (default ./.starlane-eval/ei-reader.url, mode 600) and never printed.
// Refuses any host other than loopback and NODE_ENV=production.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { Client } = require('pg');

export const READER = 'starlane_ei_reader';
// Exactly what the intelligence reader needs (orgWorkspaces.open, spaceFor, membership check).
export const READ_TABLES = ['intelligence_workspaces', 'intelligence_workspace_versions', 'organization_members', 'intelligence_space_bindings', 'platform_team_members', 'platform_teams'];

export function assertLocal(url) {
  if (process.env.NODE_ENV === 'production') throw new Error('refused: NODE_ENV=production');
  const u = new URL(url);
  if (!['127.0.0.1', 'localhost', '::1'].includes(u.hostname)) throw new Error('refused: this script only touches a LOCAL Postgres (127.0.0.1/localhost)');
  return u;
}

export async function setup(adminUrl, outFile, orgId = null) {
  const u = assertLocal(adminUrl);
  const c = new Client({ connectionString: adminUrl, ssl: false });
  await c.connect();
  try {
    const pw = crypto.randomBytes(24).toString('base64url');
    // Each MCP session holds up to 2 connections: the limit caps concurrent agent sessions.
    const connLimit = Math.max(2, Math.min(64, Number(process.env.EVAL_READER_CONNECTION_LIMIT) || 8));
    const exists = (await c.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [READER])).rowCount > 0;
    const lit = (s) => `'${s.replace(/'/g, "''")}'`;
    await c.query(`${exists ? 'ALTER' : 'CREATE'} ROLE ${READER} LOGIN PASSWORD ${lit(pw)} NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS CONNECTION LIMIT ${connLimit}`);
    await c.query(`ALTER ROLE ${READER} SET default_transaction_read_only = on`);
    await c.query(`ALTER ROLE ${READER} SET statement_timeout = '5s'`);
    await c.query(`ALTER ROLE ${READER} SET idle_in_transaction_session_timeout = '10s'`);
    const db = u.pathname.slice(1);
    await c.query(`REVOKE ALL ON DATABASE "${db}" FROM ${READER}`);
    await c.query(`GRANT CONNECT ON DATABASE "${db}" TO ${READER}`);
    await c.query(`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${READER}`);
    await c.query(`GRANT USAGE ON SCHEMA public TO ${READER}`);
    for (const t of READ_TABLES) await c.query(`GRANT SELECT ON public.${t} TO ${READER}`);
    // Tenant boundary in the database itself: the reader sees only rows of the
    // organization it is bound to (EVAL_ORG_ID), or of this isolated database
    // when unbound. Policies apply TO the reader only; the app's own role is
    // unaffected (table owners bypass RLS unless FORCE is set).
    if (orgId && !/^[0-9a-f-]{36}$/i.test(orgId)) throw new Error('EVAL_ORG_ID must be a uuid');
    await c.query(`ALTER ROLE ${READER} ${orgId ? `SET starlane.eval_org = ${lit(orgId)}` : 'RESET starlane.eval_org'}`);
    for (const t of READ_TABLES) {
      await c.query(`ALTER TABLE public.${t} ENABLE ROW LEVEL SECURITY`);
      await c.query(`DROP POLICY IF EXISTS starlane_ei_reader_scope ON public.${t}`);
      await c.query(`CREATE POLICY starlane_ei_reader_scope ON public.${t} FOR SELECT TO ${READER} USING (coalesce(current_setting('starlane.eval_org', true), '') = '' OR organization_id::text = current_setting('starlane.eval_org', true))`);
    }
    const ru = new URL(adminUrl); ru.username = READER; ru.password = pw;
    fs.mkdirSync(path.dirname(outFile), { recursive: true, mode: 0o700 });
    fs.writeFileSync(outFile, `${ru.toString()}\n`, { mode: 0o600 });
    return { role: READER, tables: READ_TABLES, urlFile: outFile };
  } finally { await c.end(); }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const admin = process.env.ADMIN_DATABASE_URL;
  if (!admin) { console.error('Set ADMIN_DATABASE_URL to a LOCAL Postgres admin URL.'); process.exit(2); }
  const out = process.env.STARLANE_EVAL_URL_FILE || path.resolve('.starlane-eval/ei-reader.url');
  setup(admin, out, process.env.EVAL_ORG_ID || null).then((r) => { console.log(`read-only role ${r.role} ready; SELECT on: ${r.tables.join(', ')}`); console.log(`connection URL written to ${r.urlFile} (mode 600, not printed)`); console.log('Use it as STARLANE_EI_DATABASE_URL for the MCP server.'); })
    .catch((e) => { console.error(e.message); process.exit(1); });
}

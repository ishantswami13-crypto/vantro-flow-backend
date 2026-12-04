-- Project Aegis IV: row-level security on every table, deny by default.
--
-- Why: 81 of 203 public tables (users with password hashes,
-- password_reset_tokens, bank accounts, invoices…) had RLS off. On Supabase
-- the anon and authenticated roles get table privileges in public by default,
-- so anyone holding the project's anon key (a public-grade key by design)
-- could read them through the REST API. Nothing in Starlane uses those roles:
-- the browser talks only to this backend, and the backend connects as the
-- table owner or the service role, both of which bypass RLS. Enabling RLS
-- with no new policies therefore changes nothing for the product and closes
-- the REST path completely.
--
-- What it does (idempotent, no table rewrite, brief lock per table):
--   1. ENABLE ROW LEVEL SECURITY on each public table that lacks it. Not
--      FORCE: the owner keeps access, as today.
--   2. Where Supabase's anon / authenticated roles exist, revoke their
--      privileges on public tables, sequences and functions, now and for
--      objects created later by the migrating role.
--   3. Revoke the default PUBLIC EXECUTE on application functions (see below).
-- Existing policies (migration 006 and later) are left as they are.
-- Rollback: ALTER TABLE … DISABLE ROW LEVEL SECURITY for the tables listed by
-- the ledger query in docs/security/project-aegis/RLS.md (not needed for the
-- backend to work; listed for completeness).

DO $$
DECLARE
  t regclass;
BEGIN
  FOR t IN
    SELECT c.oid::regclass
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relrowsecurity
  LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;

DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', r);
      EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', r);
      EXECUTE format('REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM %I', r);
    END IF;
  END LOOP;
END $$;

-- 3. Functions: Postgres grants EXECUTE to PUBLIC by default, and anon /
--    authenticated inherit PUBLIC, so revoking from those roles alone leaves
--    every application function callable as an RPC through the Data API.
--    Revoke from PUBLIC on application functions (not extension functions),
--    keep the owner, and grant back to the server roles that use them.
--    Trigger functions are unaffected: Postgres does not check EXECUTE when a
--    trigger fires.
DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.prokind IN ('f', 'p')
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    -- 095 keeps this one owner-only; do not widen it.
    CONTINUE WHEN f::text LIKE 'starlane_lock_down_table(%';
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'starlane_app') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO starlane_app', f);
    END IF;
  END LOOP;
  -- Functions created later: not executable by PUBLIC unless granted.
  ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
END $$;

-- Ascension: RLS sweep for tables created after migration 101.
--
-- Why: the migration runner orders files by name. On a database that already
-- ran 101 (deny-by-default RLS) and is then upgraded with the Starlane
-- intelligence stack, 081_intelligence_workspaces runs AFTER 101 and its
-- three tables (intelligence_workspaces, intelligence_workspace_versions,
-- intelligence_space_bindings) were left with RLS off. Found by the
-- Ascension upgrade rehearsal (#105 schema -> integrated release candidate).
-- On a fresh database 081 runs before 101, so nothing changes there.
--
-- This repeats 101's three idempotent steps for whatever was created since:
-- enable RLS (not FORCE) on public tables lacking it, revoke Supabase anon /
-- authenticated privileges, and revoke PUBLIC EXECUTE on application
-- functions. It is safe to run any number of times.
-- Rule for future migrations: a migration numbered below 101 that is added
-- later must be followed by a sweep like this one (tests/aegis.rlsUpgrade).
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

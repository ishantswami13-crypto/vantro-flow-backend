-- SMALLEST SAFE CONTAINMENT for a confirmed Data API exposure.
-- NOT APPLIED. Needs the founder's explicit authorization for production.
--
-- Effect: the anon and authenticated API roles lose every privilege on the
-- public schema (tables, sequences, functions), now and for objects created
-- later. Nothing else changes: no RLS toggles, no data touched, service_role
-- and the table owner (DATABASE_URL) keep working.
--
-- PRECONDITION (must be checked first, see PRODUCTION_EXPOSURE.md §3): the
-- backend's Supabase key is the service-role key. If production runs on the
-- anon key, this would break every supabase-js call: switch the Railway
-- variable to the service-role key first (or deploy e52d67a, which prefers
-- SUPABASE_SERVICE_ROLE_KEY when both are set).
--
-- Rollback: run containment-rollback-snapshot.sql BEFORE this file and keep
-- its output; it is the exact set of GRANT statements to restore. Seconds;
-- no lock beyond a catalog update.
-- Default privileges are per creating role: on Supabase, objects created by
-- supabase_admin carry their own defaults. Run the FOR ROLE lines below as a
-- role that may alter them (the SQL editor's postgres role can for postgres;
-- supabase_admin defaults are reported by the assessment, section 9).
BEGIN;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM anon, authenticated;
-- Verify inside the transaction before committing: both must return 0.
SELECT count(*) AS anon_table_grants FROM information_schema.role_table_grants WHERE table_schema = 'public' AND grantee IN ('anon', 'authenticated');
SELECT count(*) AS anon_readable_users FROM (SELECT has_table_privilege('anon', 'public.users', 'SELECT') AS x) s WHERE x;
COMMIT;

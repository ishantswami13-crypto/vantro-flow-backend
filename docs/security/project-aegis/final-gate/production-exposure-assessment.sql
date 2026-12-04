-- Project Aegis final gate: production exposure assessment (READ ONLY).
-- Prints permission METADATA only: table names, flags, counts. It never
-- selects a row from an application table, so no hash, token, customer
-- record or secret can appear in its output. Safe to paste back.
-- Run in the Supabase SQL editor of project alepdpyqesevldobjxbo, or with
-- psql as any role that can read the catalogs. Wrapped in a read-only
-- transaction: any accidental write would fail.
BEGIN READ ONLY;

-- 1. Which schemas the Data API (PostgREST) serves, and whether it is on.
SELECT '1_data_api_schemas' AS section, r.rolname,
       (SELECT string_agg(c, '; ') FROM unnest(r.rolconfig) c WHERE c LIKE 'pgrst.%') AS pgrst_settings
FROM pg_roles r WHERE r.rolname = 'authenticator';

-- 2. RLS coverage of public tables.
SELECT '2_rls_coverage' AS section,
       count(*) FILTER (WHERE c.relrowsecurity) AS rls_on,
       count(*) FILTER (WHERE NOT c.relrowsecurity) AS rls_off,
       count(*) AS tables
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p');

-- 3. THE EXPOSURE SET: tables a public API role can SELECT with RLS off.
--    (A non-empty result means anyone holding the anon key can read them.)
SELECT '3_readable_by_public_role_without_rls' AS section, g.grantee, c.relname AS table_name
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN information_schema.role_table_grants g ON g.table_schema = n.nspname AND g.table_name = c.relname
WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relrowsecurity
  AND g.grantee IN ('anon', 'authenticated', 'PUBLIC') AND g.privilege_type = 'SELECT'
ORDER BY 2, 3;

-- 4. Same for writes (INSERT/UPDATE/DELETE/TRUNCATE) without RLS.
SELECT '4_writable_by_public_role_without_rls' AS section, g.grantee, g.privilege_type, count(*) AS tables
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN information_schema.role_table_grants g ON g.table_schema = n.nspname AND g.table_name = c.relname
WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relrowsecurity
  AND g.grantee IN ('anon', 'authenticated', 'PUBLIC') AND g.privilege_type <> 'SELECT'
GROUP BY 2, 3 ORDER BY 2, 3;

-- 5. Policies that let a public role through unconditionally.
SELECT '5_open_policies' AS section, tablename, policyname, roles::text, cmd, qual
FROM pg_policies
WHERE schemaname = 'public' AND (qual = 'true' OR with_check = 'true')
  AND (roles && ARRAY['anon', 'authenticated', 'public']::name[]);

-- 6. Views readable by public roles (views ignore the caller's RLS unless security_invoker).
SELECT '6_views_readable_by_public_role' AS section, c.relname AS view_name,
       coalesce(array_to_string(c.reloptions, ','), '') AS options
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind IN ('v', 'm')
  AND (has_table_privilege('anon', c.oid, 'SELECT') OR has_table_privilege('authenticated', c.oid, 'SELECT'));

-- 7. Application functions callable as RPC by anon, SECURITY DEFINER first.
--    Functions that belong to extensions (pgcrypto, pg_trgm...) are pure
--    helpers that read no table; they are counted separately in 7b.
SELECT '7_app_rpc_callable_by_anon' AS section, p.proname, p.prosecdef AS security_definer,
       coalesce(array_to_string(p.proconfig, ','), '') AS settings
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND has_function_privilege('anon', p.oid, 'EXECUTE')
  AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
ORDER BY p.prosecdef DESC, p.proname;
SELECT '7b_extension_functions_callable_by_anon' AS section, e.extname, count(*) AS functions
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
JOIN pg_depend d ON d.objid = p.oid AND d.deptype = 'e' JOIN pg_extension e ON e.oid = d.refobjid
WHERE n.nspname = 'public' AND has_function_privilege('anon', p.oid, 'EXECUTE')
GROUP BY e.extname ORDER BY 2;

-- 8. Column-level grants to public roles (bypass table-level revokes).
SELECT '8_column_grants' AS section, grantee, table_name, count(*) AS columns
FROM information_schema.column_privileges
WHERE table_schema = 'public' AND grantee IN ('anon', 'authenticated')
GROUP BY 2, 3 HAVING count(*) > 0 ORDER BY 2, 3 LIMIT 50;

-- 9. Default privileges: what public roles get on tables created later.
SELECT '9_default_privileges' AS section, pg_get_userbyid(d.defaclrole) AS for_objects_created_by,
       d.defaclobjtype AS object_type, d.defaclacl::text AS acl
FROM pg_default_acl d JOIN pg_namespace n ON n.oid = d.defaclnamespace
WHERE n.nspname = 'public';

-- 10. Role attributes.
SELECT '10_roles' AS section, rolname, rolsuper, rolbypassrls, rolcanlogin
FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role', 'postgres', 'authenticator', 'starlane_app')
ORDER BY 2;

-- 11. Which migrations are recorded (by file name only). Either ledger may be
--     absent; a missing table must not abort the remaining sections, so each
--     query runs only if its table exists (query_to_xml with a guard).
SELECT '11_migration_ledger' AS section,
  CASE WHEN to_regclass('public.starlane_migrations') IS NULL THEN 'starlane_migrations: absent'
       ELSE query_to_xml($q$SELECT count(*) AS applied,
              bool_or(filename LIKE '%006_cortex_rls%') AS has_006,
              bool_or(filename LIKE '%095_data_layer_rls%') AS has_095,
              bool_or(filename LIKE '%101_rls_deny_by_default%') AS has_101,
              max(filename) AS highest_file
            FROM public.starlane_migrations$q$, false, true, '')::text END AS starlane_ledger,
  CASE WHEN to_regclass('public.schema_migrations') IS NULL THEN 'schema_migrations: absent'
       ELSE query_to_xml($q$SELECT count(*) AS rows FROM public.schema_migrations$q$, false, true, '')::text END AS other_ledger;

-- 12. Storage buckets: public flag only (no object names).
SELECT '12_storage_buckets' AS section,
  CASE WHEN to_regclass('storage.buckets') IS NULL THEN 'storage.buckets: absent'
       ELSE query_to_xml($q$SELECT name, public FROM storage.buckets ORDER BY name$q$, false, true, '')::text END AS buckets;

-- 13. Storage object policies that admit public roles (who can list/read files).
SELECT '13_storage_policies_for_public_roles' AS section, tablename, policyname, roles::text, cmd, qual
FROM pg_policies
WHERE schemaname = 'storage' AND (roles && ARRAY['anon', 'authenticated', 'public']::name[]);

-- 14. Schema usage and sequence grants for public roles.
SELECT '14_schema_usage' AS section, r.rolname,
       has_schema_privilege(r.rolname, 'public', 'USAGE') AS public_usage
FROM pg_roles r WHERE r.rolname IN ('anon', 'authenticated');
SELECT '14_sequences_usable_by_public_role' AS section, count(*) AS sequences
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind = 'S'
  AND (has_sequence_privilege('anon', c.oid, 'USAGE') OR has_sequence_privilege('authenticated', c.oid, 'USAGE'));

-- 15. Totals for the summary line.
SELECT '15_summary' AS section,
  (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r','p') AND NOT c.relrowsecurity
      AND (has_table_privilege('anon', c.oid, 'SELECT'))) AS tables_anon_can_read_without_rls,
  (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r','p') AND NOT c.relrowsecurity
      AND (has_table_privilege('anon', c.oid, 'INSERT') OR has_table_privilege('anon', c.oid, 'UPDATE') OR has_table_privilege('anon', c.oid, 'DELETE'))) AS tables_anon_can_write_without_rls,
  (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND has_function_privilege('anon', p.oid, 'EXECUTE')
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')) AS app_functions_anon_can_call,
  (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('v','m') AND has_table_privilege('anon', c.oid, 'SELECT')) AS views_anon_can_read;

ROLLBACK;

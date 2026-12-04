-- Run BEFORE containment-revoke-public-roles.sql, READ ONLY. Its output is
-- the exact rollback: GRANT statements that restore every privilege anon and
-- authenticated hold in the public schema today. Save the output; do not run
-- it unless rolling back. Metadata only: no table row is read.
BEGIN READ ONLY;
SELECT format('GRANT %s ON TABLE %I.%I TO %I;', string_agg(privilege_type, ', ' ORDER BY privilege_type), table_schema, table_name, grantee) AS rollback_sql
FROM information_schema.role_table_grants
WHERE table_schema = 'public' AND grantee IN ('anon', 'authenticated')
GROUP BY table_schema, table_name, grantee
UNION ALL
SELECT format('GRANT %s ON SEQUENCE public.%I TO %I;', a.privilege_type, c.relname, r.rolname)
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
CROSS JOIN LATERAL aclexplode(c.relacl) a JOIN pg_roles r ON r.oid = a.grantee
WHERE n.nspname = 'public' AND c.relkind = 'S' AND r.rolname IN ('anon', 'authenticated')
UNION ALL
SELECT format('GRANT EXECUTE ON FUNCTION %s TO %I;', p.oid::regprocedure, r.rolname)
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
CROSS JOIN LATERAL aclexplode(p.proacl) a JOIN pg_roles r ON r.oid = a.grantee
WHERE n.nspname = 'public' AND a.privilege_type = 'EXECUTE' AND r.rolname IN ('anon', 'authenticated')
UNION ALL
SELECT format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT %s ON %s TO %I;',
              pg_get_userbyid(d.defaclrole), a.privilege_type,
              CASE d.defaclobjtype WHEN 'r' THEN 'TABLES' WHEN 'S' THEN 'SEQUENCES' WHEN 'f' THEN 'FUNCTIONS' ELSE 'TYPES' END, r.rolname)
FROM pg_default_acl d JOIN pg_namespace n ON n.oid = d.defaclnamespace
CROSS JOIN LATERAL aclexplode(d.defaclacl) a JOIN pg_roles r ON r.oid = a.grantee
WHERE n.nspname = 'public' AND r.rolname IN ('anon', 'authenticated');
ROLLBACK;

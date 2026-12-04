# Row-level security: status and plan (Aegis IV)

## Finding
81 of 203 public tables had RLS off, including `users` (password hashes),
`password_reset_tokens` (live reset codes), `web_sessions`, `bank_accounts`,
`invoices`. On Supabase the `anon` and `authenticated` roles receive table
privileges in `public` by default, so the project's anon key (public-grade by
design) would read them through the REST API. No Starlane component uses those
roles: the browser talks only to the backend, and the backend connects as the
table owner (`DATABASE_URL`) or the service role, which bypass RLS.

Whether production is exposed today is **UNKNOWN**: it needs a read of the
production grants (Supabase access not granted). Treat as exposed until shown.

## Fix: migration 101 (deny by default)
- Enables RLS on every public table that lacks it (no FORCE: owners keep access).
- Revokes `anon` / `authenticated` privileges on public tables, sequences and
  functions, now and by default for later objects.
- Activates the tenant read policies migration 095 had prepared for
  `invoices`, `customers`, `suppliers`, `products` (for the `starlane_app` role only).

## Evidence
- Fresh database, every table owned by `app_owner` (NOSUPERUSER, NOBYPASSRLS),
  migrations 001→101 applied: 201/201 tables with RLS; `anon`/`authenticated`
  get `permission denied` (42501) on `users` and `password_reset_tokens`.
- Full backend suite run as that owner: 140/140 after updating one assertion in
  `dbBaseline` (it asserted RLS never changes; it now asserts RLS is never
  turned off and is on everywhere after migrate).
- `tests/aegis.rlsCoverage.test.mjs` guards it: any table without RLS, any
  privilege back to `anon`/`authenticated`, or any table the tenant role can
  touch without a policy fails CI.

## Migration 006
Applied automatically by `scripts/migrate.js` (it is in `migrations/`). Its
`auth.uid()` policies never match a Starlane token, so for the backend they are
inert and for `anon` they deny. 101 supersedes its intent; nothing to undo.

## Not done (post-launch)
Per-tenant policies on every table for the application's own connection
(`SET LOCAL ROLE starlane_app` + `app.user_id`, as 095 does for the data layer)
means routing every query through `withTenant()`. That is a refactor of
server.js, not a migration; today tenant isolation for those routes rests on
`user_id = req.user.id` in each query plus the cross-tenant test suites.

## Production procedure (needs approval)
1. Read-only: `SELECT relname FROM pg_class … WHERE NOT relrowsecurity` and
   `information_schema.role_table_grants WHERE grantee IN ('anon','authenticated')`.
2. Apply 101 on staging; run `npm test` and the browser job against staging.
3. Apply 101 in production (`node scripts/migrate.js`), brief lock per table,
   no rewrite. Rollback: `ALTER TABLE … DISABLE ROW LEVEL SECURITY` for the
   tables from step 1 (not needed for the backend to work).

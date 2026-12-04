# Production database exposure: assessment (Aegis final gate)

## Classification today: **Unverified because access is unavailable**
With what can be checked without access, it is a **potential exposure**, not
a confirmed one, and there is **no evidence of a breach**. Missing RLS is a
weakness, not proof that anyone read anything.

| Question | Answer | Evidence |
|---|---|---|
| Production database provider / project | Supabase, project `alepdpyqesevldobjxbo` | named as the production ref in 4 repository scripts (e.g. `scripts/apply-rls-supabase.js`) |
| Does the browser app use the Data API? | No | frontend has never imported `@supabase/supabase-js` (full git history) |
| Does the backend use the Data API? | **Yes**: about 40 modules call `supabase.from(...)` through the Data API | `lib/config/supabaseClient.js` |
| Was a Supabase key ever committed? | No (legacy JWT keys and `sb_publishable_`/`sb_secret_` keys, both repos, all history) | history scan, role/ref only |
| Is the live site shipping a key? | Not checked (this environment cannot reach vercel.app) | — |
| RLS / grants in production | **Unknown** | needs read-only access |
| Which key the production backend uses | **Unknown**, and it matters: `SUPABASE_KEY` was read before the service-role key, and the staging setup script put the **anon** key there | `scripts/create-supabase-staging.js:279` |

Exploitation needs the project's anon (publishable) key. It is designed to be
public-grade but Starlane never published it, as far as the repositories show.
If production's backend runs on that key, the key also sits in Railway
variables and server memory only.

## 1. Read-only assessment (metadata only)
`production-exposure-assessment.sql`: runs in a READ ONLY transaction and
prints permission metadata: exposed schemas, RLS coverage, **the exact set of
tables anon/authenticated can read without RLS**, write grants, open policies,
views, RPC-callable functions, column grants, default privileges, role
attributes, migration ledger, storage bucket public flags. It never selects a
row from an application table. Output is safe to paste.

Also in the Supabase dashboard (read only): Advisors > Security (lints
`rls_disabled_in_public`, `policy_exists_rls_disabled`,
`security_definer_view`), and Logs > API with a filter on requests made with
the anon role, to see whether anyone has used the REST API on these tables.

## 2. Decision table once the output exists
| Section 3 result (tables readable by anon without RLS) | API logs show anon reads of them | Classification | Action |
|---|---|---|---|
| empty | — | Protected by existing configuration | apply 101 in the normal release |
| non-empty | none | Potential exposure (open, unused) | containment now, 101 in the release |
| non-empty | yes, not from Starlane | **Confirmed exposure** | escalate, containment now, incident steps below |

## 3. Before any containment: which key does the backend use?
Run `railway run -e production node scripts/aegis/env-fingerprint.js`. It
prints `serverKeyRole` (from the key's public claims) and never a value.
- `service_role`: containment is safe as written.
- `anon`: production depends on anon's access. First set the Railway
  variable to the service-role key (or deploy e52d67a, which prefers
  `SUPABASE_SERVICE_ROLE_KEY`), verify the app, then contain.

## 4. Containment (smallest safe action)
`containment-revoke-public-roles.sql`: revokes anon/authenticated privileges
in `public` only. No RLS change, no data change, reversible in seconds.
**Disabling the Data API is not safe today**: the backend itself uses it.

## 5. If exposure is confirmed (incident steps)
1. Preserve evidence first: export API/Postgres logs for the window, the
   assessment output, and the Railway deploy history (read only).
2. Contain (§4). Then apply 101 (RLS everywhere) after staging.
3. Rotate: the Supabase anon key (Settings > API, new publishable key) and,
   if `password_reset_tokens` was readable, expire open reset codes (they
   live 15 minutes, so this is mostly moot).
4. Sessions: run the prepared web sign-out (`scripts/aegis/web-signout-migration.js`),
   needs separate approval.
5. Passwords: hashes are bcrypt; if `users` reads are confirmed, force a
   password reset for affected accounts.
6. Customer notification: decide with counsel against India's DPDP Act
   2023 and contracts. Notify only what the logs show.

## 6. Access requested (minimum)
- **Supabase**: the Supabase connector in **read-only mode, scoped to
  project `alepdpyqesevldobjxbo`** (`read_only=true`, `project_ref`), or
  the founder runs `production-exposure-assessment.sql` in the SQL editor
  and shares the output. No keys in chat.
- **Railway**: the founder runs `env-fingerprint.js` in staging and
  production (two commands above) and shares the two outputs.

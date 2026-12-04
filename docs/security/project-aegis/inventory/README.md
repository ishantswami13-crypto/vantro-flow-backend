# Count-only credential inventory — production execution plan (FOR FOUNDER REVIEW)

Status: **designed + locally rehearsed (37/37, `tests/aegis.credentialInventory.test.mjs`)**.
Nothing here has been run against staging or production. No production role or
function exists. Running it needs separate founder approval.

## What it answers

For each provider column on `public.users` (twilio, interakt, wati,
whatsapp_cloud, razorpay): how many rows are `missing`, `legacy_plaintext`,
`sealed_sl2`, `sealed_v1`, `unknown_format`. Nothing else leaves the database:
no ids, no values, no prefixes, no lengths, no emails, no business names.

**Format is not decryptability.** A tampered or cross-tenant-copied `sl2` value
is still counted as `sealed_sl2` (proven in the rehearsal). Whether values open
with the current key is only answered by the keyed dry run
(`scripts/seal-provider-secrets.js` without `--apply`), which is a separate
approval because it needs the key.

## Controls (each one has a rehearsal assertion)

| Control | How |
|---|---|
| No raw access | Runner has no table privileges; only EXECUTE on one function |
| Least privilege definer | Owner is NOLOGIN, no SUPERUSER/CREATEROLE/CREATEDB/BYPASSRLS, SELECT on 6 columns only (not email, business_name) |
| No arbitrary SQL | Function has no arguments, no dynamic SQL, every object schema-qualified |
| Fixed search path | `SET search_path = pg_catalog, pg_temp` on the function; caller's search_path pointed at a hostile schema has no effect |
| Read-only | Runner default read-only; even if the runner turns that off, writes fail on privileges |
| Timeouts | statement 15 s, lock 2 s, idle-in-transaction 30 s (role settings) |
| One session | CONNECTION LIMIT 1 |
| Expiry | VALID UNTIL (set to the planned window end); expired login refused |
| No silent under-count | Function refuses with 42501 if RLS is enabled on users |
| Auditable | `PGAPPNAME=aegis-credential-inventory`; output is the fixed counts table; Postgres logs show the login and statement |
| Removal | `03_drop_inventory.sql` removes function, schema, grants, both roles (rehearsed) |

### SECURITY DEFINER risks reviewed

- Search-path hijack: pinned; all calls qualified (`pg_catalog.count`, `pg_catalog.length`).
- Privilege escalation through the owner: owner has no login and only column SELECT.
- Data exfiltration through arguments or errors: no arguments; the only error raised is fixed text.
- Leaking via timing/size: output is per-column counts; acceptable at this granularity.
- Residual: the database administrator running 01/03 can already read everything; this plan does not reduce that trust, it only avoids anyone *using* it.

## Exact production procedure (needs approval; one window, about 15 minutes)

Preconditions: a fresh Supabase backup/PITR point exists; the founder has approved
this document; the runner password is generated on the operator's machine and never pasted into chat or git.

```bash
# 0. Record the plan in the change log (who, when, why).
export ADMIN_DATABASE_URL=...           # Supabase admin connection, operator's machine only
RUNNER_PW="$(openssl rand -hex 24)"
VALID_UNTIL="$(date -u -d '+2 hours' '+%Y-%m-%d %H:%M:%S+00')"

# 1. Create (single transaction; aborts cleanly on any error).
psql "$ADMIN_DATABASE_URL" -X -v ON_ERROR_STOP=1 -v runner_password="$RUNNER_PW" \
     -v valid_until="$VALID_UNTIL" -f 01_create_inventory.sql

# 2. Run as the runner (counts only).
PGAPPNAME=aegis-credential-inventory psql "postgresql://aegis_inventory_runner:${RUNNER_PW}@<host>:5432/postgres?sslmode=require" \
     -X -v ON_ERROR_STOP=1 -f 02_run_inventory.sql | tee inventory-$(date -u +%Y%m%dT%H%M%SZ).txt

# 3. Drop immediately, even if step 2 failed.
psql "$ADMIN_DATABASE_URL" -X -v ON_ERROR_STOP=1 -f 03_drop_inventory.sql
unset RUNNER_PW ADMIN_DATABASE_URL

# 4. Verify removal.
psql "$ADMIN_DATABASE_URL" -Atc "SELECT count(*) FROM pg_roles WHERE rolname LIKE 'aegis_inventory%'"   # expect 0
```

Supabase notes: if the connection pooler (port 6543, transaction mode) is used,
role-level settings may not apply; use the direct connection (5432). If `public.users`
gets RLS later (migration 006), the function refuses; it would then need an owner
with BYPASSRLS, which is a separate decision.

Rollback: step 3 is the rollback. The scripts never write to `public.users`.

## Founder decision

Approve or decline running steps 1–4 on production in a named window. The output
(counts table) goes into `EVIDENCE_LEDGER.md`.

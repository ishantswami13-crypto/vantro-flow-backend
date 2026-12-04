-- Project Aegis — count-only provider credential inventory (CREATE).
-- Status: locally rehearsed only. NOT applied to staging or production.
-- Run as a database administrator with psql:
--   psql "$ADMIN_DATABASE_URL" -v ON_ERROR_STOP=1 \
--        -v runner_password="$(openssl rand -hex 24)" -v valid_until='2026-12-11 00:00:00+00' \
--        -f 01_create_inventory.sql
--
-- Design:
--   aegis_inventory_owner  NOLOGIN. Owns the function. Its only table
--                          privilege is SELECT on six columns of public.users.
--   aegis_inventory_runner LOGIN, expires (VALID UNTIL), one connection, no
--                          table privileges at all, read-only, 15 s statement
--                          and 2 s lock timeouts. May only EXECUTE the function.
--   aegis_inventory.provider_secret_counts()
--                          SECURITY DEFINER, no arguments, no dynamic SQL,
--                          search_path pinned to pg_catalog, every object
--                          schema-qualified. Returns counts only.
-- Format classification is NOT proof of decryptability: a tampered or
-- copied sl2 value is still counted as sl2. Decryptability is verified only by
-- the keyed dry run (scripts/seal-provider-secrets.js, separate approval).

BEGIN;

CREATE ROLE aegis_inventory_owner NOLOGIN NOINHERIT;
CREATE ROLE aegis_inventory_runner LOGIN NOINHERIT CONNECTION LIMIT 1
  PASSWORD :'runner_password' VALID UNTIL :'valid_until';

CREATE SCHEMA aegis_inventory AUTHORIZATION aegis_inventory_owner;
REVOKE ALL ON SCHEMA aegis_inventory FROM PUBLIC;

GRANT USAGE ON SCHEMA public TO aegis_inventory_owner;
GRANT SELECT (id, twilio_auth_token, interakt_api_key, wati_token, whatsapp_token, razorpay_key_secret)
  ON TABLE public.users TO aegis_inventory_owner;

CREATE FUNCTION aegis_inventory.provider_secret_counts()
RETURNS TABLE (provider text, field text, total_rows bigint, missing bigint, legacy_plaintext bigint,
               sealed_sl2 bigint, sealed_v1 bigint, unknown_format bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  -- Row-level security would make the counts silently low: refuse instead.
  IF (SELECT c.relrowsecurity FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname = 'users') THEN
    RAISE EXCEPTION 'public.users has row-level security enabled; counts would be incomplete' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  WITH v AS (
    SELECT f.provider, f.field, f.val
      FROM public.users u
      CROSS JOIN LATERAL (VALUES
        ('twilio',         'twilio_auth_token',   u.twilio_auth_token),
        ('interakt',       'interakt_api_key',    u.interakt_api_key),
        ('wati',           'wati_token',          u.wati_token),
        ('whatsapp_cloud', 'whatsapp_token',      u.whatsapp_token),
        ('razorpay',       'razorpay_key_secret', u.razorpay_key_secret)
      ) AS f(provider, field, val)
  ), k AS (
    SELECT v.provider, v.field,
      CASE
        WHEN v.val IS NULL OR v.val = '' THEN 'missing'
        WHEN v.val ~ '^sl2\.[0-9a-f]{16}\.A256GCM\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]*\.[A-Za-z0-9_-]{22}$' THEN 'sl2'
        WHEN v.val ~ '^v1:[A-Za-z0-9+/]{16}:[A-Za-z0-9+/]{22}==:[A-Za-z0-9+/]*=*$' THEN 'v1'
        WHEN v.val LIKE 'sl2.%' OR v.val LIKE 'v1:%' OR pg_catalog.length(v.val) > 4096 THEN 'unknown'
        ELSE 'plaintext'
      END AS kind
    FROM v
  )
  SELECT k.provider, k.field, pg_catalog.count(*),
         pg_catalog.count(*) FILTER (WHERE k.kind = 'missing'),
         pg_catalog.count(*) FILTER (WHERE k.kind = 'plaintext'),
         pg_catalog.count(*) FILTER (WHERE k.kind = 'sl2'),
         pg_catalog.count(*) FILTER (WHERE k.kind = 'v1'),
         pg_catalog.count(*) FILTER (WHERE k.kind = 'unknown')
    FROM k GROUP BY k.provider, k.field ORDER BY k.provider;
END;
$fn$;

ALTER FUNCTION aegis_inventory.provider_secret_counts() OWNER TO aegis_inventory_owner;
REVOKE ALL ON FUNCTION aegis_inventory.provider_secret_counts() FROM PUBLIC;
GRANT USAGE ON SCHEMA aegis_inventory TO aegis_inventory_runner;
GRANT EXECUTE ON FUNCTION aegis_inventory.provider_secret_counts() TO aegis_inventory_runner;

ALTER ROLE aegis_inventory_runner SET default_transaction_read_only = on;
ALTER ROLE aegis_inventory_runner SET statement_timeout = '15s';
ALTER ROLE aegis_inventory_runner SET lock_timeout = '2s';
ALTER ROLE aegis_inventory_runner SET idle_in_transaction_session_timeout = '30s';
ALTER ROLE aegis_inventory_runner SET search_path = pg_catalog;

COMMIT;

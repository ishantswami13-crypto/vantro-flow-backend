-- Project Aegis — remove the inventory function and both roles after the run.
--   psql "$ADMIN_DATABASE_URL" -v ON_ERROR_STOP=1 -f 03_drop_inventory.sql
BEGIN;
REVOKE ALL ON FUNCTION aegis_inventory.provider_secret_counts() FROM aegis_inventory_runner;
DROP FUNCTION aegis_inventory.provider_secret_counts();
DROP SCHEMA aegis_inventory;
REVOKE SELECT (id, twilio_auth_token, interakt_api_key, wati_token, whatsapp_token, razorpay_key_secret) ON TABLE public.users FROM aegis_inventory_owner;
REVOKE USAGE ON SCHEMA public FROM aegis_inventory_owner;
DROP ROLE aegis_inventory_runner;
DROP ROLE aegis_inventory_owner;
COMMIT;

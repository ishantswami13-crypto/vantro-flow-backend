-- Project Aegis — run the count-only inventory (as aegis_inventory_runner).
--   PGAPPNAME=aegis-credential-inventory psql "postgres://aegis_inventory_runner@HOST/DB" -v ON_ERROR_STOP=1 -f 02_run_inventory.sql
-- The output is counts only. Keep it with the change record (who ran it, when, which database).
SELECT pg_catalog.now() AS run_at, pg_catalog.current_user AS run_as, pg_catalog.current_database() AS db;
SELECT * FROM aegis_inventory.provider_secret_counts();

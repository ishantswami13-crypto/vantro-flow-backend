-- 113_values_and_customer_data.sql — a sixth deep test, for
-- values that a model gave, held against the true ones; and one more answer about
-- a model. Needs 111 and 112. No row is changed.
-- To undo: put the check of 111 back, and drop the column.

ALTER TABLE mi_deep_tests DROP CONSTRAINT IF EXISTS mi_deep_tests_kind_check;
ALTER TABLE mi_deep_tests ADD CONSTRAINT mi_deep_tests_kind_check CHECK (kind IN ('replay', 'weak-spots', 'retest', 'provisions', 'answers', 'values'));
-- Which data about a customer a model uses, and the consent for it.
ALTER TABLE mi_models ADD COLUMN IF NOT EXISTS personal_data TEXT;

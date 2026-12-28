-- 112_used_for_and_acts_alone.sql — two more answers about a model: the
-- products and partners it works for, and whether it can act or use other
-- systems by itself. An AI that acts needs limits (RBI guidance, paragraph
-- 54(ii)), whatever type it was given. Needs 080. No row is changed.
-- To undo: drop the two columns.

ALTER TABLE mi_models ADD COLUMN IF NOT EXISTS used_for TEXT;
ALTER TABLE mi_models ADD COLUMN IF NOT EXISTS acts_alone TEXT;

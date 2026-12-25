-- 088: days off that a review's working days leave out, such as a state's
-- public holidays. A list of dates as text. Needs 085. Additive only.

ALTER TABLE mi_reviews ADD COLUMN IF NOT EXISTS days_off JSONB NOT NULL DEFAULT '[]'::jsonb;

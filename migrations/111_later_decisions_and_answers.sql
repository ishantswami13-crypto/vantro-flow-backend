-- 111_later_decisions_and_answers.sql — three things that come after the first
-- line: the committee's decision on a model that was approved before it met,
-- a new severity or an escalation of an incident, and the deep test of answers
-- that a person marked. Needs 102, 104 and 110. No row is changed.
-- To undo: put the three CHECKs and the index back as in 102, 104 and 110, and
-- drop the three columns. Lines that use the new values must go first.

ALTER TABLE mi_go_live DROP CONSTRAINT IF EXISTS mi_go_live_step_check;
ALTER TABLE mi_go_live ADD CONSTRAINT mi_go_live_step_check CHECK (step IN ('Asked', 'Approved', 'Refused', 'Ended', 'Committee'));

-- No defaults: old lines stay as they are, so their fingerprints in the chain still match.
ALTER TABLE mi_incident_steps ADD COLUMN IF NOT EXISTS severity TEXT CHECK (severity IN ('High', 'Medium', 'Low'));
ALTER TABLE mi_incident_steps ADD COLUMN IF NOT EXISTS told TEXT;
ALTER TABLE mi_incident_steps ADD COLUMN IF NOT EXISTS step_at TEXT CHECK (step_at ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
ALTER TABLE mi_incident_steps DROP CONSTRAINT IF EXISTS mi_incident_steps_kind_check;
ALTER TABLE mi_incident_steps ADD CONSTRAINT mi_incident_steps_kind_check CHECK (kind IN ('Update', 'Escalated', 'Stopped', 'Closed'));
DROP INDEX IF EXISTS uq_mi_incident_steps_once;
-- The same name as before, so that the check of an older database still finds what 102 made.
CREATE UNIQUE INDEX IF NOT EXISTS uq_mi_incident_steps_once ON mi_incident_steps(incident_id, kind) WHERE kind IN ('Stopped', 'Closed');

ALTER TABLE mi_deep_tests DROP CONSTRAINT IF EXISTS mi_deep_tests_kind_check;
ALTER TABLE mi_deep_tests ADD CONSTRAINT mi_deep_tests_kind_check CHECK (kind IN ('replay', 'weak-spots', 'retest', 'provisions', 'answers'));

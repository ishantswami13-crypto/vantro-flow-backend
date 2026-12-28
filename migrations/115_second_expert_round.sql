-- 115_second_expert_round.sql — who signed in and what they downloaded, a
-- password that somebody else chose, six more things to write down about a model
-- (what it is built on, where customer data goes, how to leave a vendor, who was
-- trained, its finished document and its approved file), and what happens to a
-- complaint after the first answer.
-- Needs 083, 102, 105, 111 and 114. No row is changed.
-- To undo: drop mi_sign_log and the new columns, and put the CHECKs back as in 114.
-- Lines that use the new values must go first.

-- One line for each sign-in, each failed try and each file that was taken out. Lines are only added.
-- user_id: the inventory the person worked in at that moment, as in every other table here.
-- person_id has no foreign key: a line stays after the account of the person is gone.
CREATE TABLE IF NOT EXISTS mi_sign_log (
  id          BIGSERIAL PRIMARY KEY,
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  person_id   UUID,
  email       TEXT,
  what        TEXT NOT NULL CHECK (what IN ('signed_in', 'wrong_password', 'wrong_code', 'signed_out', 'password_changed', 'password_reset', 'code_on', 'code_off', 'file_downloaded')),
  detail      TEXT,
  ip          TEXT,
  device      TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mi_sign_log_user ON mi_sign_log(user_id, id DESC);
DROP TRIGGER IF EXISTS trg_mi_sign_log_no_rewrite ON mi_sign_log;
CREATE TRIGGER trg_mi_sign_log_no_rewrite BEFORE UPDATE ON mi_sign_log FOR EACH ROW EXECUTE FUNCTION mi_no_rewrite();

-- True while the password is one that somebody else chose for this person.
ALTER TABLE users ADD COLUMN IF NOT EXISTS password_from_other BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE mi_claims DROP CONSTRAINT IF EXISTS mi_claims_claim_check;
ALTER TABLE mi_claims ADD CONSTRAINT mi_claims_claim_check CHECK (claim IN ('contract', 'notice', 'fallback', 'agent', 'reasons', 'switch_off', 'stress', 'explain', 'retired', 'built_on', 'data_place', 'exit_plan', 'training', 'document', 'approved_file'));
ALTER TABLE mi_proofs DROP CONSTRAINT IF EXISTS mi_proofs_about_check;
ALTER TABLE mi_proofs ADD CONSTRAINT mi_proofs_about_check CHECK (about IN ('validation', 'finding', 'incident', 'drill', 'contract', 'notice', 'fallback', 'go_live', 'gap', 'agent', 'reasons', 'policy', 'stress', 'explain', 'retired', 'built_on', 'data_place', 'exit_plan', 'training', 'document', 'approved_file'));

-- No defaults: old lines stay as they are, so their fingerprints in the chain still match.
ALTER TABLE mi_incidents ADD COLUMN IF NOT EXISTS model_version TEXT;
ALTER TABLE mi_incident_steps DROP CONSTRAINT IF EXISTS mi_incident_steps_kind_check;
ALTER TABLE mi_incident_steps ADD CONSTRAINT mi_incident_steps_kind_check CHECK (kind IN ('Update', 'Escalated', 'Stopped', 'Closed', 'Money', 'Answered', 'Ombudsman', 'Mistake'));
ALTER TABLE mi_incident_steps ADD COLUMN IF NOT EXISTS outcome TEXT;
ALTER TABLE mi_incident_steps ADD COLUMN IF NOT EXISTS reference TEXT;
ALTER TABLE mi_incident_steps ADD COLUMN IF NOT EXISTS due_on DATE;
ALTER TABLE mi_incident_steps ADD COLUMN IF NOT EXISTS from_insurer NUMERIC(16,2) CHECK (from_insurer >= 0);

-- 114_expert_round.sql — more about what happened: three more things to write
-- down about a model (a stress test, how far its results can be explained, and
-- taking it out of use), the money and the answer behind an incident, a change
-- that was made before it was approved, and what a tier decision was about.
-- Needs 102, 105, 106, 111 and 113. No row is changed.
-- To undo: put the CHECKs back as in 105, 106 and 111, and drop the columns. Lines
-- that use the new values must go first.

-- No defaults: old lines stay as they are, so their fingerprints in the chain still match.
ALTER TABLE mi_claims DROP CONSTRAINT IF EXISTS mi_claims_claim_check;
ALTER TABLE mi_claims ADD CONSTRAINT mi_claims_claim_check CHECK (claim IN ('contract', 'notice', 'fallback', 'agent', 'reasons', 'switch_off', 'stress', 'explain', 'retired'));
ALTER TABLE mi_proofs DROP CONSTRAINT IF EXISTS mi_proofs_about_check;
ALTER TABLE mi_proofs ADD CONSTRAINT mi_proofs_about_check CHECK (about IN ('validation', 'finding', 'incident', 'drill', 'contract', 'notice', 'fallback', 'go_live', 'gap', 'agent', 'reasons', 'policy', 'stress', 'explain', 'retired'));
-- The version of the model that the answer is about.
ALTER TABLE mi_claims ADD COLUMN IF NOT EXISTS model_version TEXT;

ALTER TABLE mi_incidents ADD COLUMN IF NOT EXISTS complaint_no TEXT;
ALTER TABLE mi_incidents ADD COLUMN IF NOT EXISTS reply_due_on DATE;
ALTER TABLE mi_incident_steps DROP CONSTRAINT IF EXISTS mi_incident_steps_kind_check;
ALTER TABLE mi_incident_steps ADD CONSTRAINT mi_incident_steps_kind_check CHECK (kind IN ('Update', 'Escalated', 'Stopped', 'Closed', 'Money', 'Answered', 'Mistake'));
ALTER TABLE mi_incident_steps ADD COLUMN IF NOT EXISTS loss NUMERIC(16,2) CHECK (loss >= 0);
ALTER TABLE mi_incident_steps ADD COLUMN IF NOT EXISTS recovered NUMERIC(16,2) CHECK (recovered >= 0);
ALTER TABLE mi_incident_steps ADD COLUMN IF NOT EXISTS loss_type TEXT;
ALTER TABLE mi_incident_steps ADD COLUMN IF NOT EXISTS risk_ref TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS uq_mi_incident_steps_mistake ON mi_incident_steps(incident_id) WHERE kind = 'Mistake';

-- The day an urgent change was made, when that was before anyone could approve it.
ALTER TABLE mi_changes ADD COLUMN IF NOT EXISTS already_on DATE;

-- What the model was used for when its tier was decided.
ALTER TABLE mi_tier_decisions ADD COLUMN IF NOT EXISTS about JSONB;

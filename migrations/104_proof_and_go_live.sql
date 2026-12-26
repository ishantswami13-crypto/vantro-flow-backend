-- 104_proof_and_go_live.sql — proof files, the detail behind each yes, and
-- approval before a model goes live. Needs 103. Additive only.
-- To undo: drop mi_proof_files, mi_proof_withdrawals, mi_proofs, mi_claims and
-- mi_go_live, and run the mi_ledger_tables() statement of 103 again.

-- One line per file. Lines are only added. The fingerprint is part of the
-- tamper-evident chain, so a file that was swapped can be told from the original.
CREATE TABLE IF NOT EXISTS mi_proofs (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  model_id       UUID REFERENCES mi_models(id) ON DELETE CASCADE,
  gap_key        TEXT,
  about          TEXT NOT NULL CHECK (about IN ('validation', 'finding', 'incident', 'drill', 'contract', 'notice', 'fallback', 'go_live', 'gap')),
  ref_id         UUID,
  file_name      TEXT NOT NULL,
  file_type      TEXT NOT NULL,
  size           INTEGER NOT NULL CHECK (size > 0),
  sha256         TEXT NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  note           TEXT,
  added_by       TEXT NOT NULL,
  account_email  TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK ((about = 'gap') = (gap_key IS NOT NULL) AND (about = 'gap') = (model_id IS NULL)),
  CHECK ((about IN ('validation', 'finding', 'incident', 'drill')) = (ref_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_mi_proofs_model ON mi_proofs(user_id, model_id, created_at DESC);

-- The file itself, apart from its line, so that lists and reports never read it.
CREATE TABLE IF NOT EXISTS mi_proof_files (
  proof_id  UUID PRIMARY KEY REFERENCES mi_proofs(id) ON DELETE CASCADE,
  user_id   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  bytes     BYTEA NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mi_proof_files_user ON mi_proof_files(user_id);
DROP TRIGGER IF EXISTS trg_mi_proof_files_no_rewrite ON mi_proof_files;
CREATE TRIGGER trg_mi_proof_files_no_rewrite BEFORE UPDATE ON mi_proof_files FOR EACH ROW EXECUTE FUNCTION mi_no_rewrite();

-- A file attached by mistake. The bytes go; the line, its fingerprint and the reason stay.
CREATE TABLE IF NOT EXISTS mi_proof_withdrawals (
  id             BIGSERIAL PRIMARY KEY,
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  proof_id       UUID NOT NULL UNIQUE REFERENCES mi_proofs(id) ON DELETE CASCADE,
  reason         TEXT NOT NULL,
  taken_by       TEXT NOT NULL,
  account_email  TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mi_proof_withdrawals_user ON mi_proof_withdrawals(user_id);

-- What stands behind a yes: clause numbers, the words customers see, who runs
-- the fallback. The newest line of each kind counts; older ones stay.
CREATE TABLE IF NOT EXISTS mi_claims (
  id             BIGSERIAL PRIMARY KEY,
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  model_id       UUID NOT NULL REFERENCES mi_models(id) ON DELETE CASCADE,
  claim          TEXT NOT NULL CHECK (claim IN ('contract', 'notice', 'fallback')),
  detail         JSONB NOT NULL,
  said_by        TEXT NOT NULL,
  account_email  TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mi_claims_model ON mi_claims(user_id, model_id, claim, id DESC);

-- Asked, approved, refused, or ended because the model left live use.
CREATE TABLE IF NOT EXISTS mi_go_live (
  id             BIGSERIAL PRIMARY KEY,
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  model_id       UUID NOT NULL REFERENCES mi_models(id) ON DELETE CASCADE,
  step           TEXT NOT NULL CHECK (step IN ('Asked', 'Approved', 'Refused', 'Ended')),
  to_status      TEXT CHECK (to_status IN ('Live', 'Live with exception')),
  ends_on        DATE,
  reason         TEXT,
  done_by        TEXT,
  still_open     JSONB,
  account_email  TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (step = 'Ended' OR (done_by IS NOT NULL AND to_status IS NOT NULL AND reason IS NOT NULL)),
  CHECK (step <> 'Approved' OR (to_status = 'Live with exception') = (ends_on IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_mi_go_live_model ON mi_go_live(user_id, model_id, id);

CREATE OR REPLACE FUNCTION mi_ledger_tables() RETURNS TEXT[] LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY['mi_tier_decisions', 'mi_events', 'mi_switch_actions', 'mi_switch_tests', 'mi_model_versions', 'mi_lifecycle_versions', 'mi_report_sections',
               'mi_ai_drafts', 'mi_ai_draft_decisions', 'mi_ai_switch', 'mi_suggestions', 'mi_suggestion_decisions', 'mi_readiness', 'mi_review_finals', 'mi_fairness', 'mi_challenges', 'mi_overrides',
               'mi_incidents', 'mi_incident_steps', 'mi_drills', 'mi_drill_steps', 'mi_proofs', 'mi_proof_withdrawals', 'mi_claims', 'mi_go_live']
$$;
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['mi_proofs', 'mi_proof_withdrawals', 'mi_claims', 'mi_go_live'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%s_no_rewrite ON %I', t, t);
    EXECUTE format('CREATE TRIGGER trg_%s_no_rewrite BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION mi_no_rewrite()', t, t);
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%s_ledger ON %I', t, t);
    EXECUTE format('CREATE TRIGGER trg_%s_ledger AFTER INSERT ON %I FOR EACH ROW EXECUTE FUNCTION mi_ledger_trigger()', t, t);
  END LOOP;
END $$;

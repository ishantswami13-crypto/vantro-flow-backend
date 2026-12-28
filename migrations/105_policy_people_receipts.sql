-- 105_policy_people_receipts.sql — what an approval covered, a receipt for every
-- import, the Board's policy, "is this a model?" answers, sign-off of who has
-- access, and people who left the team. Needs 104. Additive only.
-- To undo: drop the five tables below and the column mi_go_live.record, put the
-- CHECKs of mi_proofs and mi_claims back as in 104, and run the
-- mi_ledger_tables() statement of 104 again.

-- What the model was on the day someone asked or approved. No default: old lines
-- stay as they are, so their fingerprints in the chain still match.
ALTER TABLE mi_go_live ADD COLUMN IF NOT EXISTS record JSONB;

-- One line per saved import: which file, what it added, changed and left out.
CREATE TABLE IF NOT EXISTS mi_imports (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  file_name      TEXT NOT NULL,
  sha256         TEXT NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  counts         JSONB NOT NULL,
  detail         JSONB NOT NULL,
  account_email  TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mi_imports_user ON mi_imports(user_id, created_at DESC);

-- The model risk policy the Board approved. The newest line is the one in force.
CREATE TABLE IF NOT EXISTS mi_policies (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  version        TEXT NOT NULL,
  approved_on    DATE NOT NULL,
  approved_by    TEXT NOT NULL,
  minute_no      TEXT NOT NULL,
  review_on      DATE,
  settings       JSONB NOT NULL,
  note           TEXT,
  added_by       TEXT NOT NULL,
  account_email  TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mi_policies_user ON mi_policies(user_id, created_at DESC);

-- The questions behind "a model or a fixed rule", with the answer they led to.
CREATE TABLE IF NOT EXISTS mi_kind_checks (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  model_id       UUID NOT NULL REFERENCES mi_models(id) ON DELETE CASCADE,
  answers        JSONB NOT NULL,
  suggested      TEXT NOT NULL CHECK (suggested IN ('Model', 'Rule', 'Unsure')),
  chosen         TEXT NOT NULL CHECK (chosen IN ('Model', 'Rule', 'Unsure')),
  reason         TEXT NOT NULL,
  decided_by     TEXT NOT NULL,
  account_email  TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mi_kind_checks_model ON mi_kind_checks(user_id, model_id, created_at DESC);

-- Who had access on the day someone went through the list and signed it off.
CREATE TABLE IF NOT EXISTS mi_access_reviews (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  people         JSONB NOT NULL,
  note           TEXT,
  signed_by      TEXT NOT NULL,
  account_email  TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mi_access_reviews_user ON mi_access_reviews(user_id, created_at DESC);

-- Someone who was taken off a team is told so, instead of being moved without a
-- word into an empty inventory of their own. One line per person, gone when they
-- join a team again or choose to start their own list.
CREATE TABLE IF NOT EXISTS mi_former_members (
  member_id   UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  removed_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mi_former_members_user ON mi_former_members(user_id);

-- Two more details behind a yes: what an AI agent may do, and how a person is
-- given the reasons for a refusal. One more thing a file can be about: a policy.
ALTER TABLE mi_claims DROP CONSTRAINT IF EXISTS mi_claims_claim_check;
ALTER TABLE mi_claims ADD CONSTRAINT mi_claims_claim_check CHECK (claim IN ('contract', 'notice', 'fallback', 'agent', 'reasons'));
ALTER TABLE mi_proofs DROP CONSTRAINT IF EXISTS mi_proofs_about_check;
ALTER TABLE mi_proofs ADD CONSTRAINT mi_proofs_about_check CHECK (about IN ('validation', 'finding', 'incident', 'drill', 'contract', 'notice', 'fallback', 'go_live', 'gap', 'agent', 'reasons', 'policy'));
ALTER TABLE mi_proofs DROP CONSTRAINT IF EXISTS mi_proofs_check;
ALTER TABLE mi_proofs ADD CONSTRAINT mi_proofs_check CHECK ((about = 'gap') = (gap_key IS NOT NULL) AND (about IN ('gap', 'policy')) = (model_id IS NULL));
ALTER TABLE mi_proofs DROP CONSTRAINT IF EXISTS mi_proofs_check1;
ALTER TABLE mi_proofs ADD CONSTRAINT mi_proofs_check1 CHECK ((about IN ('validation', 'finding', 'incident', 'drill', 'policy')) = (ref_id IS NOT NULL));

CREATE OR REPLACE FUNCTION mi_ledger_tables() RETURNS TEXT[] LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY['mi_tier_decisions', 'mi_events', 'mi_switch_actions', 'mi_switch_tests', 'mi_model_versions', 'mi_lifecycle_versions', 'mi_report_sections',
               'mi_ai_drafts', 'mi_ai_draft_decisions', 'mi_ai_switch', 'mi_suggestions', 'mi_suggestion_decisions', 'mi_readiness', 'mi_review_finals', 'mi_fairness', 'mi_challenges', 'mi_overrides',
               'mi_incidents', 'mi_incident_steps', 'mi_drills', 'mi_drill_steps', 'mi_proofs', 'mi_proof_withdrawals', 'mi_claims', 'mi_go_live',
               'mi_imports', 'mi_policies', 'mi_kind_checks', 'mi_access_reviews']
$$;
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['mi_imports', 'mi_policies', 'mi_kind_checks', 'mi_access_reviews'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%s_no_rewrite ON %I', t, t);
    EXECUTE format('CREATE TRIGGER trg_%s_no_rewrite BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION mi_no_rewrite()', t, t);
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%s_ledger ON %I', t, t);
    EXECUTE format('CREATE TRIGGER trg_%s_ledger AFTER INSERT ON %I FOR EACH ROW EXECUTE FUNCTION mi_ledger_trigger()', t, t);
  END LOOP;
END $$;

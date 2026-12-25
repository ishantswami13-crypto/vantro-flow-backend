-- 100_second_score_tests.sql — a model's score next to a second score, on the
-- same loans of the lender. Needs 089. Additive only.
-- (090 to 099 are used by other open branches.)

-- Results only. The rows of the uploaded file are never stored. A line is never
-- edited, so it joins the tamper check directly.
CREATE TABLE IF NOT EXISTS mi_challenges (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  model_id       UUID NOT NULL REFERENCES mi_models(id) ON DELETE CASCADE,
  other          TEXT NOT NULL,
  label          TEXT NOT NULL,
  data_to        DATE NOT NULL,
  least_gap      NUMERIC NOT NULL CHECK (least_gap > 0 AND least_gap <= 1),
  result         JSONB NOT NULL,
  state          TEXT NOT NULL CHECK (state IN ('Within', 'Watch', 'Over')),
  file_sha256    TEXT NOT NULL,
  run_by         TEXT NOT NULL,
  account_email  TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mi_challenges_model ON mi_challenges(user_id, model_id, created_at DESC);

CREATE OR REPLACE FUNCTION mi_ledger_tables() RETURNS TEXT[] LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY['mi_tier_decisions', 'mi_events', 'mi_switch_actions', 'mi_switch_tests', 'mi_model_versions', 'mi_lifecycle_versions', 'mi_report_sections',
               'mi_ai_drafts', 'mi_ai_draft_decisions', 'mi_ai_switch', 'mi_suggestions', 'mi_suggestion_decisions', 'mi_readiness', 'mi_review_finals', 'mi_fairness', 'mi_challenges']
$$;
DROP TRIGGER IF EXISTS trg_mi_challenges_no_rewrite ON mi_challenges;
CREATE TRIGGER trg_mi_challenges_no_rewrite BEFORE UPDATE ON mi_challenges FOR EACH ROW EXECUTE FUNCTION mi_no_rewrite();
DROP TRIGGER IF EXISTS trg_mi_challenges_ledger ON mi_challenges;
CREATE TRIGGER trg_mi_challenges_ledger AFTER INSERT ON mi_challenges FOR EACH ROW EXECUTE FUNCTION mi_ledger_trigger();

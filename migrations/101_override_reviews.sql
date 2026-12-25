-- 101_override_reviews.sql — how often people decided against a model.
-- Needs 100. Additive only.

-- Counts only. The rows of the uploaded file are never stored. A line is never
-- edited, so it joins the tamper check directly.
CREATE TABLE IF NOT EXISTS mi_overrides (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  model_id       UUID NOT NULL REFERENCES mi_models(id) ON DELETE CASCADE,
  label          TEXT NOT NULL,
  data_to        DATE NOT NULL,
  most           NUMERIC NOT NULL CHECK (most > 0 AND most <= 1),
  result         JSONB NOT NULL,
  state          TEXT NOT NULL CHECK (state IN ('Within', 'Watch', 'Over')),
  file_sha256    TEXT NOT NULL,
  run_by         TEXT NOT NULL,
  account_email  TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mi_overrides_model ON mi_overrides(user_id, model_id, created_at DESC);

CREATE OR REPLACE FUNCTION mi_ledger_tables() RETURNS TEXT[] LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY['mi_tier_decisions', 'mi_events', 'mi_switch_actions', 'mi_switch_tests', 'mi_model_versions', 'mi_lifecycle_versions', 'mi_report_sections',
               'mi_ai_drafts', 'mi_ai_draft_decisions', 'mi_ai_switch', 'mi_suggestions', 'mi_suggestion_decisions', 'mi_readiness', 'mi_review_finals', 'mi_fairness', 'mi_challenges', 'mi_overrides']
$$;
DROP TRIGGER IF EXISTS trg_mi_overrides_no_rewrite ON mi_overrides;
CREATE TRIGGER trg_mi_overrides_no_rewrite BEFORE UPDATE ON mi_overrides FOR EACH ROW EXECUTE FUNCTION mi_no_rewrite();
DROP TRIGGER IF EXISTS trg_mi_overrides_ledger ON mi_overrides;
CREATE TRIGGER trg_mi_overrides_ledger AFTER INSERT ON mi_overrides FOR EACH ROW EXECUTE FUNCTION mi_ledger_trigger();

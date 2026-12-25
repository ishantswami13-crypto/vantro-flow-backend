-- 089_fairness_and_vendors.sql — tests for unequal treatment of customer
-- groups, and what each vendor or partner behind a model has sent us.
-- Needs 088. Additive only.

-- Counts and rates per group only. The rows of the uploaded file are never
-- stored. A line is never edited, so it joins the tamper check directly.
CREATE TABLE IF NOT EXISTS mi_fairness (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  model_id       UUID NOT NULL REFERENCES mi_models(id) ON DELETE CASCADE,
  attribute      TEXT NOT NULL,
  label          TEXT NOT NULL,
  data_to        DATE NOT NULL,
  least_ratio    NUMERIC NOT NULL CHECK (least_ratio > 0 AND least_ratio <= 1),
  result         JSONB NOT NULL,
  state          TEXT NOT NULL CHECK (state IN ('Within', 'Watch', 'Over')),
  file_sha256    TEXT NOT NULL,
  run_by         TEXT NOT NULL,
  account_email  TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mi_fairness_model ON mi_fairness(user_id, model_id, created_at DESC);

-- One company behind one or more models. `covers` holds, in lower case, each
-- way its name is written in the inventory. Every change is a line in mi_events.
CREATE TABLE IF NOT EXISTS mi_vendors (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  role        TEXT NOT NULL,
  covers      TEXT[] NOT NULL DEFAULT '{}',
  contact     TEXT,
  note        TEXT,
  items       JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_mi_vendors_name ON mi_vendors(user_id, lower(name));

CREATE OR REPLACE FUNCTION mi_ledger_tables() RETURNS TEXT[] LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY['mi_tier_decisions', 'mi_events', 'mi_switch_actions', 'mi_switch_tests', 'mi_model_versions', 'mi_lifecycle_versions', 'mi_report_sections',
               'mi_ai_drafts', 'mi_ai_draft_decisions', 'mi_ai_switch', 'mi_suggestions', 'mi_suggestion_decisions', 'mi_readiness', 'mi_review_finals', 'mi_fairness']
$$;
DROP TRIGGER IF EXISTS trg_mi_fairness_no_rewrite ON mi_fairness;
CREATE TRIGGER trg_mi_fairness_no_rewrite BEFORE UPDATE ON mi_fairness FOR EACH ROW EXECUTE FUNCTION mi_no_rewrite();
DROP TRIGGER IF EXISTS trg_mi_fairness_ledger ON mi_fairness;
CREATE TRIGGER trg_mi_fairness_ledger AFTER INSERT ON mi_fairness FOR EACH ROW EXECUTE FUNCTION mi_ledger_trigger();

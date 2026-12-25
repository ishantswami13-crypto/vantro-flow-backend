-- 085: the full readiness review: documents, people, sampled models and a
-- judgement on every RBI requirement, checked by a second person and then
-- closed. Needs 083. Additive only.

CREATE TABLE IF NOT EXISTS mi_reviews (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  company       TEXT NOT NULL,
  lead          TEXT NOT NULL,
  started_on    DATE NOT NULL,
  due_on        DATE NOT NULL,
  conclusion    TEXT,
  stage         TEXT NOT NULL DEFAULT 'Open' CHECK (stage IN ('Open', 'Checking', 'Final')),
  sent_email    TEXT,
  sent_back     TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (due_on >= started_on)
);
CREATE INDEX IF NOT EXISTS idx_mi_reviews_user ON mi_reviews(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS mi_review_items (
  review_id      UUID NOT NULL REFERENCES mi_reviews(id) ON DELETE CASCADE,
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind           TEXT NOT NULL CHECK (kind IN ('requirement', 'document', 'person', 'sample')),
  item_key       TEXT NOT NULL,
  body           JSONB NOT NULL,
  account_email  TEXT,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (review_id, kind, item_key)
);
CREATE INDEX IF NOT EXISTS idx_mi_review_items_user ON mi_review_items(user_id);

-- Everything the final report says, as it stood when it was closed.
CREATE TABLE IF NOT EXISTS mi_review_finals (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  review_id      UUID NOT NULL UNIQUE REFERENCES mi_reviews(id) ON DELETE CASCADE,
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  snapshot       JSONB NOT NULL,
  checked_by     TEXT NOT NULL,
  account_email  TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mi_review_finals_user ON mi_review_finals(user_id, created_at DESC);

DROP TRIGGER IF EXISTS trg_mi_review_finals_no_rewrite ON mi_review_finals;
CREATE TRIGGER trg_mi_review_finals_no_rewrite BEFORE UPDATE ON mi_review_finals FOR EACH ROW EXECUTE FUNCTION mi_no_rewrite();

-- Final reports join the history chain of 083.
CREATE OR REPLACE FUNCTION mi_ledger_tables() RETURNS TEXT[] LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY['mi_tier_decisions', 'mi_events', 'mi_switch_actions', 'mi_switch_tests', 'mi_model_versions', 'mi_lifecycle_versions', 'mi_report_sections',
               'mi_ai_drafts', 'mi_ai_draft_decisions', 'mi_ai_switch', 'mi_suggestions', 'mi_suggestion_decisions', 'mi_readiness', 'mi_review_finals']
$$;
DROP TRIGGER IF EXISTS trg_mi_review_finals_ledger ON mi_review_finals;
CREATE TRIGGER trg_mi_review_finals_ledger AFTER INSERT ON mi_review_finals FOR EACH ROW EXECUTE FUNCTION mi_ledger_trigger();

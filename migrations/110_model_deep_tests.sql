-- 110_model_deep_tests.sql — approved points tables, and the four deep tests:
-- score replay, weak spots, vendor re-test and provisions. Needs 103. Additive only.
-- (104 to 109 are left free for other open branches.)

-- A points table is never edited. A correction is a new line, and every test
-- keeps the line it was run against.
CREATE TABLE IF NOT EXISTS mi_scorecards (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  model_id       UUID NOT NULL REFERENCES mi_models(id) ON DELETE CASCADE,
  version        TEXT NOT NULL,
  card           JSONB NOT NULL,
  approved_by    TEXT NOT NULL,
  approved_on    DATE NOT NULL,
  note           TEXT,
  file_sha256    TEXT NOT NULL,
  account_email  TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mi_scorecards_model ON mi_scorecards(user_id, model_id, created_at DESC);

-- Results only. No row of an uploaded file and no loan number is ever stored.
CREATE TABLE IF NOT EXISTS mi_deep_tests (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  model_id       UUID NOT NULL REFERENCES mi_models(id) ON DELETE CASCADE,
  kind           TEXT NOT NULL CHECK (kind IN ('replay', 'weak-spots', 'retest', 'provisions')),
  label          TEXT NOT NULL,
  data_to        DATE NOT NULL,
  scorecard_id   UUID REFERENCES mi_scorecards(id) ON DELETE CASCADE,
  settings       JSONB NOT NULL,
  result         JSONB NOT NULL,
  state          TEXT NOT NULL CHECK (state IN ('Within', 'Watch', 'Over', 'Cannot tell')),
  files          JSONB NOT NULL,
  run_by         TEXT NOT NULL,
  account_email  TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (kind <> 'replay' OR scorecard_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_mi_deep_tests_model ON mi_deep_tests(user_id, model_id, created_at DESC);

-- The list is added to as it stands, so a table that another migration put in stays in.
DO $$
DECLARE t TEXT; l TEXT[] := mi_ledger_tables();
BEGIN
  FOREACH t IN ARRAY ARRAY['mi_scorecards', 'mi_deep_tests'] LOOP
    IF NOT t = ANY(l) THEN l := l || t; END IF;
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%s_no_rewrite ON %I', t, t);
    EXECUTE format('CREATE TRIGGER trg_%s_no_rewrite BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION mi_no_rewrite()', t, t);
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%s_ledger ON %I', t, t);
    EXECUTE format('CREATE TRIGGER trg_%s_ledger AFTER INSERT ON %I FOR EACH ROW EXECUTE FUNCTION mi_ledger_trigger()', t, t);
  END LOOP;
  EXECUTE format('CREATE OR REPLACE FUNCTION mi_ledger_tables() RETURNS TEXT[] LANGUAGE sql IMMUTABLE AS %L', format('SELECT %L::text[]', l));
END $$;

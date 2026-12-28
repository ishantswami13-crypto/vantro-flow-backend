-- 117_limit_decisions.sql — what is decided when a limit of the company is
-- passed: bring it back, or accept it until a day, with who does what by when
-- (RBI guidance, paragraph 14). A line is never changed: a new decision is a
-- new line, and the newest one counts. Needs 080.
-- No row is changed. To undo: drop mi_limit_decisions.
CREATE TABLE IF NOT EXISTS mi_limit_decisions (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  limit_key      TEXT NOT NULL,
  -- For the limit on one vendor: which vendor it was about.
  vendor         TEXT,
  -- How it stood when it was decided, as shares of the live models.
  was_now        NUMERIC NOT NULL,
  was_limit      NUMERIC NOT NULL,
  decision       TEXT NOT NULL CHECK (decision IN ('Bring it back', 'Accept it until then')),
  plan           TEXT NOT NULL,
  owner          TEXT NOT NULL,
  due_on         DATE NOT NULL,
  decided_by     TEXT NOT NULL,
  decided_on     DATE NOT NULL,
  minute_no      TEXT,
  account_email  TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mi_limit_decisions ON mi_limit_decisions(user_id, limit_key, created_at DESC);
DROP TRIGGER IF EXISTS trg_mi_limit_decisions_no_rewrite ON mi_limit_decisions;
CREATE TRIGGER trg_mi_limit_decisions_no_rewrite BEFORE UPDATE ON mi_limit_decisions FOR EACH ROW EXECUTE FUNCTION mi_no_rewrite();

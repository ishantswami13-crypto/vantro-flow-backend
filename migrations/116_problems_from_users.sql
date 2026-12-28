-- 116_problems_from_users.sql — somebody who works with a model says that
-- something is wrong with it, also with read-only access. A person who may
-- change the inventory answers: it is an incident, or it is not, and why.
-- Needs 080 and 102. No row is changed. To undo: drop mi_problems.
CREATE TABLE IF NOT EXISTS mi_problems (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  model_id       UUID NOT NULL REFERENCES mi_models(id) ON DELETE CASCADE,
  what           TEXT NOT NULL,
  seen_on        DATE NOT NULL,
  example        TEXT,
  reported_by    TEXT NOT NULL,
  account_email  TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  outcome        TEXT CHECK (outcome IN ('Incident', 'No incident')),
  answer         TEXT,
  incident_id    UUID REFERENCES mi_incidents(id) ON DELETE SET NULL,
  answered_by    TEXT,
  answered_email TEXT,
  answered_at    TIMESTAMPTZ,
  CHECK ((outcome IS NULL) = (answered_at IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_mi_problems_model ON mi_problems(user_id, model_id, created_at DESC);

-- What was reported stays as it was written, and an answer is given once.
CREATE OR REPLACE FUNCTION mi_problem_once() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.what, NEW.seen_on, NEW.example, NEW.reported_by, NEW.account_email, NEW.created_at, NEW.user_id, NEW.model_id) IS DISTINCT FROM (OLD.what, OLD.seen_on, OLD.example, OLD.reported_by, OLD.account_email, OLD.created_at, OLD.user_id, OLD.model_id)
     OR (OLD.outcome IS NOT NULL AND (NEW.outcome, NEW.answer, NEW.answered_by, NEW.answered_email, NEW.answered_at) IS DISTINCT FROM (OLD.outcome, OLD.answer, OLD.answered_by, OLD.answered_email, OLD.answered_at)) THEN
    RAISE EXCEPTION 'A reported problem and its answer cannot be changed' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_mi_problems_once ON mi_problems;
CREATE TRIGGER trg_mi_problems_once BEFORE UPDATE ON mi_problems FOR EACH ROW EXECUTE FUNCTION mi_problem_once();

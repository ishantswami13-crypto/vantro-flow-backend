-- 103_switch_off_drills.sql — a switch-off drill, timed from start to stop.
-- Needs 102. Additive only.

-- Lines are only added, and the clock is the server's own (created_at), so the
-- minutes in a record are the minutes that passed.
CREATE TABLE IF NOT EXISTS mi_drills (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  model_id        UUID NOT NULL REFERENCES mi_models(id) ON DELETE CASCADE,
  place           TEXT NOT NULL CHECK (place IN ('Test system', 'Live system')),
  target_minutes  INTEGER CHECK (target_minutes BETWEEN 1 AND 10080),
  started_by      TEXT NOT NULL,
  account_email   TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mi_drills_model ON mi_drills(user_id, model_id, created_at DESC);

CREATE TABLE IF NOT EXISTS mi_drill_steps (
  id               BIGSERIAL PRIMARY KEY,
  user_id          UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  drill_id         UUID NOT NULL REFERENCES mi_drills(id) ON DELETE CASCADE,
  kind             TEXT NOT NULL CHECK (kind IN ('Note', 'Stopped', 'Finished', 'Cancelled')),
  note             TEXT,
  stopped          BOOLEAN,
  nothing_calls    BOOLEAN,
  fallback_worked  BOOLEAN,
  result           TEXT CHECK (result IN ('Pass', 'Fail', 'Partly')),
  done_by          TEXT,
  account_email    TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (kind <> 'Note' OR note IS NOT NULL),
  CHECK (kind <> 'Finished' OR (result IS NOT NULL AND done_by IS NOT NULL AND stopped IS NOT NULL AND nothing_calls IS NOT NULL AND fallback_worked IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_mi_drill_steps_drill ON mi_drill_steps(user_id, drill_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_mi_drill_steps_stopped ON mi_drill_steps(drill_id) WHERE kind = 'Stopped';
CREATE UNIQUE INDEX IF NOT EXISTS uq_mi_drill_steps_ended ON mi_drill_steps(drill_id) WHERE kind IN ('Finished', 'Cancelled');

CREATE OR REPLACE FUNCTION mi_ledger_tables() RETURNS TEXT[] LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY['mi_tier_decisions', 'mi_events', 'mi_switch_actions', 'mi_switch_tests', 'mi_model_versions', 'mi_lifecycle_versions', 'mi_report_sections',
               'mi_ai_drafts', 'mi_ai_draft_decisions', 'mi_ai_switch', 'mi_suggestions', 'mi_suggestion_decisions', 'mi_readiness', 'mi_review_finals', 'mi_fairness', 'mi_challenges', 'mi_overrides',
               'mi_incidents', 'mi_incident_steps', 'mi_drills', 'mi_drill_steps']
$$;
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['mi_drills', 'mi_drill_steps'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%s_no_rewrite ON %I', t, t);
    EXECUTE format('CREATE TRIGGER trg_%s_no_rewrite BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION mi_no_rewrite()', t, t);
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%s_ledger ON %I', t, t);
    EXECUTE format('CREATE TRIGGER trg_%s_ledger AFTER INSERT ON %I FOR EACH ROW EXECUTE FUNCTION mi_ledger_trigger()', t, t);
  END LOOP;
END $$;

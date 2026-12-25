-- 102_model_incidents.sql — what went wrong with a model: who was affected,
-- the cause and what was put right. Needs 101. Additive only.

-- Lines are only added. A correction or a new step is a line in
-- mi_incident_steps, so both tables join the tamper check directly.
CREATE TABLE IF NOT EXISTS mi_incidents (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  model_id       UUID NOT NULL REFERENCES mi_models(id) ON DELETE CASCADE,
  kind           TEXT NOT NULL CHECK (kind IN ('Stopped working', 'Wrong results', 'Misuse or attack', 'Customer complaint', 'Near miss')),
  severity       TEXT NOT NULL CHECK (severity IN ('High', 'Medium', 'Low')),
  title          TEXT NOT NULL,
  detail         TEXT,
  happened_on    DATE NOT NULL,
  noticed_on     DATE NOT NULL,
  customers      INTEGER CHECK (customers >= 0),
  reported_by    TEXT NOT NULL,
  account_email  TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (noticed_on >= happened_on)
);
CREATE INDEX IF NOT EXISTS idx_mi_incidents_model ON mi_incidents(user_id, model_id, created_at DESC);

CREATE TABLE IF NOT EXISTS mi_incident_steps (
  id             BIGSERIAL PRIMARY KEY,
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  incident_id    UUID NOT NULL REFERENCES mi_incidents(id) ON DELETE CASCADE,
  kind           TEXT NOT NULL CHECK (kind IN ('Update', 'Stopped', 'Closed')),
  step_on        DATE NOT NULL,
  note           TEXT,
  customers      INTEGER CHECK (customers >= 0),
  cause          TEXT,
  put_right      TEXT,
  done_by        TEXT NOT NULL,
  account_email  TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (kind <> 'Closed' OR (cause IS NOT NULL AND put_right IS NOT NULL)),
  CHECK (kind = 'Closed' OR note IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_mi_incident_steps_incident ON mi_incident_steps(user_id, incident_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_mi_incident_steps_once ON mi_incident_steps(incident_id, kind) WHERE kind <> 'Update';

CREATE OR REPLACE FUNCTION mi_ledger_tables() RETURNS TEXT[] LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY['mi_tier_decisions', 'mi_events', 'mi_switch_actions', 'mi_switch_tests', 'mi_model_versions', 'mi_lifecycle_versions', 'mi_report_sections',
               'mi_ai_drafts', 'mi_ai_draft_decisions', 'mi_ai_switch', 'mi_suggestions', 'mi_suggestion_decisions', 'mi_readiness', 'mi_review_finals', 'mi_fairness', 'mi_challenges', 'mi_overrides',
               'mi_incidents', 'mi_incident_steps']
$$;
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['mi_incidents', 'mi_incident_steps'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%s_no_rewrite ON %I', t, t);
    EXECUTE format('CREATE TRIGGER trg_%s_no_rewrite BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION mi_no_rewrite()', t, t);
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%s_ledger ON %I', t, t);
    EXECUTE format('CREATE TRIGGER trg_%s_ledger AFTER INSERT ON %I FOR EACH ROW EXECUTE FUNCTION mi_ledger_trigger()', t, t);
  END LOOP;
END $$;

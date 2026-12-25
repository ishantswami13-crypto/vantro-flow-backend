-- 082_model_lifecycle.sql — what happens to a model after it is listed:
-- validations, findings, changes, performance checks, and written validation
-- reports with optional help from a local AI model. Needs 081. Additive only.

-- One finished validation. Only the report to the committee is filled in later.
CREATE TABLE IF NOT EXISTS mi_validations (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  model_id       UUID NOT NULL REFERENCES mi_models(id) ON DELETE CASCADE,
  reason         TEXT NOT NULL CHECK (reason IN ('Before going live', 'Periodic', 'After a change', 'Something looked wrong')),
  version        TEXT,
  finished_on    DATE NOT NULL,
  validator      TEXT NOT NULL,
  independent    BOOLEAN NOT NULL,
  outcome        TEXT NOT NULL CHECK (outcome IN ('Fit for use', 'Fit with conditions', 'Not fit for use')),
  summary        TEXT NOT NULL,
  evidence       TEXT,
  reported_on    DATE,
  reported_to    TEXT,
  account_email  TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mi_validations_model ON mi_validations(user_id, model_id, finished_on DESC);

CREATE TABLE IF NOT EXISTS mi_findings (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  model_id       UUID NOT NULL REFERENCES mi_models(id) ON DELETE CASCADE,
  validation_id  UUID REFERENCES mi_validations(id) ON DELETE CASCADE,
  source         TEXT NOT NULL CHECK (source IN ('Validation', 'Performance check', 'Audit', 'Incident', 'Near miss', 'Complaint')),
  severity       TEXT NOT NULL CHECK (severity IN ('High', 'Medium', 'Low')),
  title          TEXT NOT NULL,
  detail         TEXT,
  raised_on      DATE NOT NULL,
  raised_by      TEXT NOT NULL,
  owner          TEXT,
  due_on         DATE,
  status         TEXT NOT NULL DEFAULT 'Open' CHECK (status IN ('Open', 'Fixed', 'Risk accepted')),
  closed_on      DATE,
  closed_by      TEXT,
  closing_note   TEXT,
  account_email  TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (status = 'Open' OR (closed_on IS NOT NULL AND closed_by IS NOT NULL AND closing_note IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_mi_findings_model ON mi_findings(user_id, model_id);

CREATE TABLE IF NOT EXISTS mi_changes (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  model_id         UUID NOT NULL REFERENCES mi_models(id) ON DELETE CASCADE,
  size             TEXT NOT NULL CHECK (size IN ('Small', 'Big')),
  what             TEXT NOT NULL,
  why              TEXT NOT NULL,
  asked_by         TEXT NOT NULL,
  asked_on         DATE NOT NULL,
  status           TEXT NOT NULL DEFAULT 'Asked' CHECK (status IN ('Asked', 'Approved', 'Refused', 'Made', 'Dropped')),
  decided_by       TEXT,
  decided_on       DATE,
  decision_reason  TEXT,
  made_on          DATE,
  made_by          TEXT,
  version_before   TEXT,
  version_after    TEXT,
  account_email    TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mi_changes_model ON mi_changes(user_id, model_id);

-- Results only. The rows of the uploaded file are never stored.
CREATE TABLE IF NOT EXISTS mi_checks (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  model_id       UUID NOT NULL REFERENCES mi_models(id) ON DELETE CASCADE,
  is_reference   BOOLEAN NOT NULL DEFAULT FALSE,
  reference_id   UUID REFERENCES mi_checks(id) ON DELETE CASCADE,
  label          TEXT NOT NULL,
  data_to        DATE NOT NULL,
  higher_is_safer BOOLEAN NOT NULL,
  limits         JSONB NOT NULL,
  result         JSONB NOT NULL,
  state          TEXT NOT NULL CHECK (state IN ('Reference', 'Within', 'Watch', 'Over')),
  file_sha256    TEXT NOT NULL,
  run_by         TEXT NOT NULL,
  account_email  TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mi_checks_model ON mi_checks(user_id, model_id, created_at DESC);

-- The state of each of the rows above after every change, written by triggers.
CREATE TABLE IF NOT EXISTS mi_lifecycle_versions (
  id          BIGSERIAL PRIMARY KEY,
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  model_id    UUID NOT NULL,
  kind        TEXT NOT NULL,
  row_id      UUID NOT NULL,
  row_data    JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mi_lifecycle_versions_row ON mi_lifecycle_versions(user_id, row_id, id DESC);

CREATE OR REPLACE FUNCTION mi_keep_lifecycle_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO mi_lifecycle_versions (user_id, model_id, kind, row_id, row_data) VALUES (NEW.user_id, NEW.model_id, TG_TABLE_NAME, NEW.id, to_jsonb(NEW));
  RETURN NEW;
END $$;

-- A finished validation is a record. The one thing that may be added, once, is
-- when and to whom it was reported.
CREATE OR REPLACE FUNCTION mi_validation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.reported_on IS NOT NULL OR (to_jsonb(NEW) - 'reported_on' - 'reported_to') IS DISTINCT FROM (to_jsonb(OLD) - 'reported_on' - 'reported_to') THEN
    RAISE EXCEPTION 'mi_validations lines cannot be changed; add a new one';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_mi_validations_guard ON mi_validations;
CREATE TRIGGER trg_mi_validations_guard BEFORE UPDATE ON mi_validations FOR EACH ROW EXECUTE FUNCTION mi_validation_guard();

-- The written report of a validation, section by section. The newest line of a
-- section is the one that counts. draft_id says that a local AI model wrote
-- the first draft.
CREATE TABLE IF NOT EXISTS mi_ai_drafts (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  validation_id  UUID NOT NULL REFERENCES mi_validations(id) ON DELETE CASCADE,
  section        TEXT NOT NULL,
  model_name     TEXT NOT NULL,
  facts          JSONB NOT NULL,
  body           TEXT NOT NULL,
  odd_numbers    TEXT[] NOT NULL DEFAULT '{}',
  asked_by       TEXT NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mi_ai_drafts_validation ON mi_ai_drafts(user_id, validation_id);
CREATE TABLE IF NOT EXISTS mi_ai_draft_decisions (
  draft_id    UUID PRIMARY KEY REFERENCES mi_ai_drafts(id) ON DELETE CASCADE,
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  accepted    BOOLEAN NOT NULL,
  decided_by  TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS mi_report_sections (
  id             BIGSERIAL PRIMARY KEY,
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  validation_id  UUID NOT NULL REFERENCES mi_validations(id) ON DELETE CASCADE,
  section        TEXT NOT NULL,
  body           TEXT NOT NULL,
  written_by     TEXT NOT NULL,
  draft_id       UUID REFERENCES mi_ai_drafts(id) ON DELETE CASCADE,
  account_email  TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mi_report_sections_validation ON mi_report_sections(user_id, validation_id, section, id DESC);

-- The off switch for AI drafting. No line means off.
CREATE TABLE IF NOT EXISTS mi_ai_switch (
  id             BIGSERIAL PRIMARY KEY,
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  is_on          BOOLEAN NOT NULL,
  decided_by     TEXT NOT NULL,
  reason         TEXT NOT NULL,
  account_email  TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mi_ai_switch_user ON mi_ai_switch(user_id, id DESC);

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['mi_validations', 'mi_findings', 'mi_changes', 'mi_checks'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%s_keep_version ON %I', t, t);
    EXECUTE format('CREATE TRIGGER trg_%s_keep_version AFTER INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION mi_keep_lifecycle_version()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['mi_checks', 'mi_lifecycle_versions', 'mi_ai_drafts', 'mi_ai_draft_decisions', 'mi_report_sections', 'mi_ai_switch'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%s_no_rewrite ON %I', t, t);
    EXECUTE format('CREATE TRIGGER trg_%s_no_rewrite BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION mi_no_rewrite()', t, t);
  END LOOP;
END $$;

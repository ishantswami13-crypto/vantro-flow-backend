-- 080_model_inventory.sql — Model inventory for regulated lenders (NBFC pilot).
--
-- One list of every model a lender relies on, its risk tier with who approved
-- it and why, switch-off tests, and a tracker of the RBI model risk guidance.
-- Follows /model-inventory-template.xlsx (lib/domain/modelInventory).
--
-- Additive only. Every row carries user_id and every route scopes by the
-- verified JWT's user id. Numbers 072 to 079 are used by other open branches.

CREATE TABLE IF NOT EXISTS mi_models (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  model_ref          TEXT NOT NULL CHECK (length(btrim(model_ref)) BETWEEN 1 AND 40),
  name               TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  version            TEXT,
  kind               TEXT CHECK (kind IS NULL OR kind IN ('Model', 'Rule', 'Unsure')),
  kind_reason        TEXT,
  status             TEXT NOT NULL DEFAULT 'To confirm' CHECK (status IN ('Proposed', 'In validation', 'Live', 'Live with exception', 'Suspended', 'Decommissioned', 'To confirm')),
  business_area      TEXT,
  intended_use       TEXT,
  model_type         TEXT,
  source             TEXT,
  vendor             TEXT,
  vendor_contract    TEXT,
  customer_facing    TEXT,
  customers_told     TEXT,
  owner              TEXT,
  developer          TEXT,
  validator          TEXT,
  approver           TEXT,
  commissioned_on    DATE,
  last_validated_on  DATE,
  exception_ends_on  DATE,
  decommissioned_on  DATE,
  inputs_from        TEXT,
  feeds_into         TEXT,
  fallback           TEXT,
  switch_off_by      TEXT,
  past_findings      TEXT,
  scores             SMALLINT[] CHECK (scores IS NULL OR array_length(scores, 1) = 11),
  scored_by          TEXT,
  scored_on          DATE,
  score_note         TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_mi_models_ref ON mi_models(user_id, lower(btrim(model_ref)));

-- One line each time a person approves or changes a tier. Never edited.
CREATE TABLE IF NOT EXISTS mi_tier_decisions (
  id             BIGSERIAL PRIMARY KEY,
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  model_id       UUID NOT NULL REFERENCES mi_models(id) ON DELETE CASCADE,
  action         TEXT NOT NULL CHECK (action IN ('Approved', 'Changed', 'Imported')),
  scores         SMALLINT[] NOT NULL,
  score          SMALLINT NOT NULL CHECK (score BETWEEN 0 AND 100),
  calc_tier      TEXT NOT NULL CHECK (calc_tier IN ('High', 'Medium', 'Low')),
  tier_before    TEXT CHECK (tier_before IS NULL OR tier_before IN ('High', 'Medium', 'Low')),
  tier_after     TEXT NOT NULL CHECK (tier_after IN ('High', 'Medium', 'Low')),
  reason         TEXT NOT NULL CHECK (length(btrim(reason)) > 0),
  decided_by     TEXT NOT NULL CHECK (length(btrim(decided_by)) > 0),
  decided_on     DATE NOT NULL,
  account_email  TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mi_tier_decisions_model ON mi_tier_decisions(user_id, model_id, id DESC);

CREATE TABLE IF NOT EXISTS mi_switch_tests (
  id              BIGSERIAL PRIMARY KEY,
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  model_id        UUID NOT NULL REFERENCES mi_models(id) ON DELETE CASCADE,
  tested_on       DATE NOT NULL,
  how             TEXT,
  stopped         BOOLEAN,
  nothing_calls   BOOLEAN,
  fallback_worked BOOLEAN,
  minutes_to_stop NUMERIC(8, 1) CHECK (minutes_to_stop IS NULL OR minutes_to_stop >= 0),
  tested_by       TEXT NOT NULL,
  result          TEXT NOT NULL CHECK (result IN ('Pass', 'Fail', 'Partly')),
  notes           TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mi_switch_tests_model ON mi_switch_tests(user_id, model_id, tested_on DESC);

-- What changed, when, from which sign-in. No foreign key to the model, so the
-- line outlives an entry that was added by mistake and deleted.
CREATE TABLE IF NOT EXISTS mi_events (
  id             BIGSERIAL PRIMARY KEY,
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  model_id       UUID,
  model_ref      TEXT,
  kind           TEXT NOT NULL,
  detail         JSONB NOT NULL DEFAULT '{}'::jsonb,
  account_email  TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mi_events_model ON mi_events(user_id, model_id, id DESC);

-- The lender's answers. The requirements themselves are in catalog.js.
CREATE TABLE IF NOT EXISTS mi_gaps (
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  gap_key     TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'Not started' CHECK (status IN ('Not started', 'In progress', 'Done', 'Not applicable')),
  owner       TEXT,
  due_on      DATE,
  missing     TEXT,
  evidence    TEXT,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, gap_key)
);

CREATE TABLE IF NOT EXISTS mi_settings (
  user_id     UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  settings    JSONB NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- History lines cannot be rewritten. Deleting stays possible so that removing
-- an account removes its data.
CREATE OR REPLACE FUNCTION mi_no_rewrite() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% lines cannot be changed; add a new one', TG_TABLE_NAME;
END $$;
DROP TRIGGER IF EXISTS trg_mi_tier_decisions_no_rewrite ON mi_tier_decisions;
CREATE TRIGGER trg_mi_tier_decisions_no_rewrite BEFORE UPDATE ON mi_tier_decisions FOR EACH ROW EXECUTE FUNCTION mi_no_rewrite();
DROP TRIGGER IF EXISTS trg_mi_events_no_rewrite ON mi_events;
CREATE TRIGGER trg_mi_events_no_rewrite BEFORE UPDATE ON mi_events FOR EACH ROW EXECUTE FUNCTION mi_no_rewrite();

COMMENT ON TABLE mi_models IS 'Model inventory for regulated lenders. Tenant key is user_id.';

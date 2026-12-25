-- 081_model_inventory_history_switch.sql — history that can be replayed, and
-- switching a model off. Needs 080. Additive only.
--
-- mi_model_versions is written by a trigger, so no route (or later code) can
-- change a model without leaving the version it replaced behind.

CREATE TABLE IF NOT EXISTS mi_model_versions (
  id          BIGSERIAL PRIMARY KEY,
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  model_id    UUID NOT NULL,
  deleted     BOOLEAN NOT NULL DEFAULT FALSE,
  row_data    JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mi_model_versions_model ON mi_model_versions(user_id, model_id, id DESC);

CREATE OR REPLACE FUNCTION mi_keep_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- When the whole account is being removed its user row is already gone, and its history goes too.
    INSERT INTO mi_model_versions (user_id, model_id, deleted, row_data)
      SELECT OLD.user_id, OLD.id, TRUE, to_jsonb(OLD) WHERE EXISTS (SELECT 1 FROM users WHERE id = OLD.user_id);
    RETURN OLD;
  END IF;
  INSERT INTO mi_model_versions (user_id, model_id, row_data) VALUES (NEW.user_id, NEW.id, to_jsonb(NEW));
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_mi_models_keep_version ON mi_models;
CREATE TRIGGER trg_mi_models_keep_version AFTER INSERT OR UPDATE OR DELETE ON mi_models FOR EACH ROW EXECUTE FUNCTION mi_keep_version();

-- Models that were there before this migration: their history starts now.
INSERT INTO mi_model_versions (user_id, model_id, row_data)
  SELECT m.user_id, m.id, to_jsonb(m) FROM mi_models m
   WHERE NOT EXISTS (SELECT 1 FROM mi_model_versions v WHERE v.model_id = m.id);

-- off: someone asked for it. confirmed: a person checked that it stopped.
-- on: back in use. The latest line is the state now.
CREATE TABLE IF NOT EXISTS mi_switch_actions (
  id             BIGSERIAL PRIMARY KEY,
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  model_id       UUID NOT NULL REFERENCES mi_models(id) ON DELETE CASCADE,
  action         TEXT NOT NULL CHECK (action IN ('off', 'confirmed', 'on')),
  drill          BOOLEAN NOT NULL DEFAULT FALSE,
  decided_by     TEXT NOT NULL CHECK (length(btrim(decided_by)) > 0),
  reason         TEXT NOT NULL CHECK (length(btrim(reason)) > 0),
  account_email  TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mi_switch_actions_model ON mi_switch_actions(user_id, model_id, id DESC);

-- A model whose calls pass through Halvor. Only the hash of its key is kept.
CREATE TABLE IF NOT EXISTS mi_gateways (
  model_id      UUID PRIMARY KEY REFERENCES mi_models(id) ON DELETE CASCADE,
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  url           TEXT NOT NULL,
  fallback_url  TEXT,
  key_hash      TEXT NOT NULL,
  key_hint      TEXT NOT NULL,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- How many calls were let through or stopped, per hour. No content is kept.
CREATE TABLE IF NOT EXISTS mi_gateway_counts (
  model_id  UUID NOT NULL REFERENCES mi_models(id) ON DELETE CASCADE,
  user_id   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  hour      TIMESTAMPTZ NOT NULL,
  outcome   TEXT NOT NULL CHECK (outcome IN ('passed', 'blocked', 'fallback')),
  n         BIGINT NOT NULL DEFAULT 0,
  last_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (model_id, hour, outcome)
);

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['mi_model_versions', 'mi_switch_actions', 'mi_switch_tests'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%s_no_rewrite ON %I', t, t);
    EXECUTE format('CREATE TRIGGER trg_%s_no_rewrite BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION mi_no_rewrite()', t, t);
  END LOOP;
END $$;

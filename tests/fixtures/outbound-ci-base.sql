-- tests/fixtures/outbound-ci-base.sql
-- The one pre-existing table migration 062 depends on (users), reduced to
-- the columns the outbound tests write. CI only: an empty throwaway
-- Postgres gets this, then 062 twice. Never applied to a real database.
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE TABLE IF NOT EXISTS users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email         TEXT UNIQUE NOT NULL,
  business_name TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- From migration 052: createTenant() in tests/helpers opens a session for its tenant.
CREATE TABLE IF NOT EXISTS auth_sessions (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id     UUID NOT NULL,
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  refresh_hash  TEXT NOT NULL UNIQUE,
  client        TEXT NOT NULL CHECK (client IN ('desktop', 'mobile', 'web', 'cli')),
  platform      TEXT,
  device_name   TEXT,
  app_version   TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at    TIMESTAMPTZ NOT NULL,
  revoked_at    TIMESTAMPTZ,
  replaced_by   UUID
);

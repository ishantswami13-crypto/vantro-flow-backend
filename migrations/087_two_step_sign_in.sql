-- 087: a second step at sign-in: a code from an authenticator app, with
-- one-time recovery codes (lib/auth/twoStep.js). Until this is applied, sign-in
-- works as before and nobody can turn the second step on. Needs 083.
-- Additive only.

-- One line per account that started or finished turning it on. The secret is
-- encrypted with a key that is not in the database.
CREATE TABLE IF NOT EXISTS user_two_step (
  user_id       UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  secret        TEXT NOT NULL,
  confirmed_at  TIMESTAMPTZ,
  last_step     BIGINT NOT NULL DEFAULT 0,
  failed        INT NOT NULL DEFAULT 0,
  locked_until  TIMESTAMPTZ,
  started_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE user_two_step ENABLE ROW LEVEL SECURITY;

-- Only a hash of each recovery code is kept.
CREATE TABLE IF NOT EXISTS user_recovery_codes (
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash  TEXT NOT NULL,
  used_at    TIMESTAMPTZ,
  PRIMARY KEY (user_id, code_hash)
);
ALTER TABLE user_recovery_codes ENABLE ROW LEVEL SECURITY;

-- When on, nobody without the second step can open this lender's inventory.
ALTER TABLE mi_account ADD COLUMN IF NOT EXISTS require_two_step BOOLEAN NOT NULL DEFAULT FALSE;

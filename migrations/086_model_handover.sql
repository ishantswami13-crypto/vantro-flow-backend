-- 086: the end of an engagement. When a lender's inventory is deleted, this one
-- line stays as proof: who, when, how much, and the fingerprint of the copy the
-- lender was given. It holds nothing of the inventory itself. Needs 085.
-- Additive only.

CREATE TABLE IF NOT EXISTS mi_erasures (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  company        TEXT NOT NULL,
  erased_by      TEXT NOT NULL,
  elsewhere      TEXT,
  counts         JSONB NOT NULL,
  copy_sha256    TEXT NOT NULL,
  copy_on        DATE NOT NULL,
  seal           JSONB NOT NULL,
  account_email  TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mi_erasures_user ON mi_erasures(user_id, created_at DESC);

DROP TRIGGER IF EXISTS trg_mi_erasures_no_rewrite ON mi_erasures;
CREATE TRIGGER trg_mi_erasures_no_rewrite BEFORE UPDATE ON mi_erasures FOR EACH ROW EXECUTE FUNCTION mi_no_rewrite();

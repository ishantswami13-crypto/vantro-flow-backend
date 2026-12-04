-- Aegis IV: direct signed uploads to private object storage.
--
-- One row per upload. The browser sends the file straight to storage with a
-- short-lived signed URL (never through the web proxy, which keeps its 4 MB
-- limit); the server then validates it in quarantine before anything reads it.
--
-- object_path is built by the server only: tenants/<user_id>/<stage>/<id>.
-- Status: pending -> ready | rejected | expired | deleted.

CREATE TABLE IF NOT EXISTS upload_objects (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose          TEXT NOT NULL CHECK (purpose IN ('import', 'document')),
  status           TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready', 'rejected', 'expired', 'deleted')),
  object_path      TEXT NOT NULL CHECK (object_path ~ '^tenants/[0-9a-f-]{36}/(quarantine|files)/[0-9a-f-]{36}$'),
  file_name        TEXT NOT NULL CHECK (length(file_name) BETWEEN 1 AND 200),
  content_type     TEXT NOT NULL CHECK (length(content_type) <= 100),
  declared_size    BIGINT NOT NULL CHECK (declared_size > 0),
  declared_sha256  TEXT NOT NULL CHECK (declared_sha256 ~ '^[0-9a-f]{64}$'),
  detected_type    TEXT,
  reject_reason    TEXT,
  expires_at       TIMESTAMPTZ NOT NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at     TIMESTAMPTZ,
  deleted_at       TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_upload_objects_user ON upload_objects(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_upload_objects_pending ON upload_objects(expires_at) WHERE status = 'pending';
ALTER TABLE upload_objects ENABLE ROW LEVEL SECURITY;

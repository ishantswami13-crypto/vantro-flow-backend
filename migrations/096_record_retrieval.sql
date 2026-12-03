-- Migration 096: retrieval over the company's own records (RAG).
--
-- NOT APPLIED TO PRODUCTION BY THIS CHANGE. Apply with `npm run db:migrate`
-- against staging first.
--
-- A derived, per-tenant search index of what Starlane already holds:
-- customers, invoices, suppliers, purchases, products, decisions, knowledge
-- and agent outputs, plus documents a person adds. Agents, Ask Starlane and
-- decisions retrieve passages from it and cite the record each passage came
-- from. The source tables are not changed and get no triggers.
--
-- Rows are rebuilt from the source tables (lib/domain/retrieval/indexer.js);
-- only source_type = 'document' rows are original (text a person added).
--
-- Search is word search (tsvector, 'simple' config so Hinglish and party
-- names are not stemmed away) and, only when FEATURE_RECORD_EMBEDDINGS_ENABLED
-- =true and a provider key is set, meaning search on unit-length embeddings
-- stored as REAL[]. REAL[] keeps this working on any Postgres without the
-- pgvector extension; at one tenant's size a scan is fast enough. Vectors
-- from different models are never compared.
--
-- Additive and idempotent. Rollback:
--   DROP TABLE IF EXISTS retrieval_chunks, retrieval_documents, retrieval_index_state;
--   DROP FUNCTION IF EXISTS retrieval_dot(real[], real[]);

CREATE TABLE IF NOT EXISTS retrieval_documents (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_type       TEXT NOT NULL CHECK (source_type IN (
                      'customer', 'invoice', 'supplier', 'purchase', 'product',
                      'decision', 'knowledge', 'agent_output', 'document')),
  source_id         TEXT NOT NULL,
  title             TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  link              TEXT,
  content_sha256    TEXT NOT NULL,
  metadata          JSONB NOT NULL DEFAULT '{}'::jsonb,
  -- Prompt-injection screen of the text. Quarantined documents stay in the
  -- index (so the count is honest) but are never returned to a model.
  safety            JSONB NOT NULL DEFAULT '{}'::jsonb,
  quarantined       BOOLEAN NOT NULL DEFAULT FALSE,
  byte_size         INTEGER NOT NULL DEFAULT 0,
  created_by        TEXT,
  indexed_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, source_type, source_id)
);
CREATE INDEX IF NOT EXISTS idx_retrieval_documents_user ON retrieval_documents (user_id, source_type);
ALTER TABLE retrieval_documents ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS retrieval_chunks (
  id              BIGSERIAL PRIMARY KEY,
  user_id         UUID NOT NULL,
  document_id     UUID NOT NULL REFERENCES retrieval_documents(id) ON DELETE CASCADE,
  ordinal         INTEGER NOT NULL,
  content         TEXT NOT NULL,
  tsv             TSVECTOR GENERATED ALWAYS AS (to_tsvector('simple', content)) STORED,
  embedding       REAL[],
  embedding_model TEXT,
  UNIQUE (document_id, ordinal)
);
CREATE INDEX IF NOT EXISTS idx_retrieval_chunks_tsv ON retrieval_chunks USING GIN (tsv);
CREATE INDEX IF NOT EXISTS idx_retrieval_chunks_user ON retrieval_chunks (user_id, embedding_model);
CREATE INDEX IF NOT EXISTS idx_retrieval_chunks_unembedded ON retrieval_chunks (user_id, id) WHERE embedding IS NULL;
ALTER TABLE retrieval_chunks ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS retrieval_index_state (
  user_id         UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  last_synced_at  TIMESTAMPTZ,
  last_duration_ms INTEGER,
  last_changes    JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_error      TEXT,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE retrieval_index_state ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION retrieval_dot(a REAL[], b REAL[]) RETURNS DOUBLE PRECISION
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT COALESCE(SUM(x::double precision * y::double precision), 0) FROM unnest(a, b) AS t(x, y)
$$;

COMMENT ON TABLE retrieval_documents IS 'Per-tenant retrieval index (RAG) over Starlane records and added documents. Derived except source_type=document.';
COMMENT ON COLUMN retrieval_chunks.embedding IS 'Unit-length embedding from embedding_model; NULL unless FEATURE_RECORD_EMBEDDINGS_ENABLED.';

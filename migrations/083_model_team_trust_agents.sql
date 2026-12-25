-- 083_model_team_trust_agents.sql — people with their own sign-in and rights,
-- a history that shows tampering, suggestions that wait for a person, and the
-- readiness check. Needs 082. Additive only.

-- Another sign-in that works in this account's inventory. A person is in one
-- team at most. The account itself always has every right.
CREATE TABLE IF NOT EXISTS mi_members (
  member_id   UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  access      TEXT NOT NULL CHECK (access IN ('Viewer', 'Editor', 'Approver', 'Admin')),
  joined_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (member_id <> user_id)
);
CREATE INDEX IF NOT EXISTS idx_mi_members_user ON mi_members(user_id);

-- Only the hash of the code is kept.
CREATE TABLE IF NOT EXISTS mi_invites (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email       TEXT NOT NULL,
  access      TEXT NOT NULL CHECK (access IN ('Viewer', 'Editor', 'Approver', 'Admin')),
  code_hash   TEXT NOT NULL UNIQUE,
  expires_at  TIMESTAMPTZ NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mi_invites_user ON mi_invites(user_id);

-- When on, the sign-in that scored a model or asked for a change cannot approve it.
CREATE TABLE IF NOT EXISTS mi_account (
  user_id     UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  two_people  BOOLEAN NOT NULL DEFAULT FALSE
);

-- Set for the entry that Halvor keeps for its own AI.
ALTER TABLE mi_models ADD COLUMN IF NOT EXISTS builtin TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS uq_mi_models_builtin ON mi_models(user_id, builtin) WHERE builtin IS NOT NULL;

-- What a helper proposes. It changes nothing until a person accepts it. No
-- foreign key to the model, so the line outlives an entry deleted as a mistake.
CREATE TABLE IF NOT EXISTS mi_suggestions (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  model_id    UUID NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('field', 'finding')),
  payload     JSONB NOT NULL,
  made_by     TEXT NOT NULL,
  source      JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mi_suggestions_model ON mi_suggestions(user_id, model_id);
CREATE TABLE IF NOT EXISTS mi_suggestion_decisions (
  suggestion_id  UUID PRIMARY KEY REFERENCES mi_suggestions(id) ON DELETE CASCADE,
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  accepted       BOOLEAN NOT NULL,
  decided_by     TEXT NOT NULL,
  account_email  TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS mi_readiness (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  company        TEXT NOT NULL,
  answered_by    TEXT NOT NULL,
  answers        JSONB NOT NULL,
  account_email  TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mi_readiness_user ON mi_readiness(user_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- The chain. Every history line gets an entry that holds the hash of the line
-- and of the entry before it, so changing, removing or slipping in a line later
-- breaks the chain. Someone with full rights over the database could rebuild
-- the whole chain, so the latest seal is also printed on each Board report.
CREATE TABLE IF NOT EXISTS mi_ledger (
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  seq         BIGINT NOT NULL,
  line_table  TEXT NOT NULL,
  line_id     TEXT NOT NULL,
  line_hash   TEXT NOT NULL,
  prev_hash   TEXT NOT NULL,
  hash        TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_mi_ledger_line ON mi_ledger(line_table, line_id);

-- Empty values are left out, so a later migration that adds a column does not
-- change the hash of older lines.
CREATE OR REPLACE FUNCTION mi_line_hash(j JSONB) RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
  SELECT encode(sha256(convert_to(jsonb_strip_nulls(j)::text, 'UTF8')), 'hex')
$$;
CREATE OR REPLACE FUNCTION mi_link_hash(prev TEXT, n BIGINT, t TEXT, i TEXT, h TEXT) RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
  SELECT encode(sha256(convert_to(prev || '|' || n || '|' || t || '|' || i || '|' || h, 'UTF8')), 'hex')
$$;
CREATE OR REPLACE FUNCTION mi_line_id(j JSONB) RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(j->>'id', j->>'draft_id', j->>'suggestion_id')
$$;
-- One writer per account at a time. Routes take it first, so that two of them
-- never hold a model each while waiting for the other's place in the chain.
CREATE OR REPLACE FUNCTION mi_ledger_lock(u UUID) RETURNS void LANGUAGE sql AS $$
  SELECT pg_advisory_xact_lock(hashtextextended('mi_ledger:' || u::text, 0))
$$;

CREATE OR REPLACE FUNCTION mi_ledger_add(u UUID, t TEXT, j JSONB) RETURNS void LANGUAGE plpgsql AS $$
DECLARE n BIGINT; p TEXT; h TEXT := mi_line_hash(j);
BEGIN
  PERFORM mi_ledger_lock(u);
  SELECT seq, hash INTO n, p FROM mi_ledger WHERE user_id = u ORDER BY seq DESC LIMIT 1;
  n := COALESCE(n, 0) + 1; p := COALESCE(p, '');
  INSERT INTO mi_ledger (user_id, seq, line_table, line_id, line_hash, prev_hash, hash) VALUES (u, n, t, mi_line_id(j), h, p, mi_link_hash(p, n, t, mi_line_id(j), h));
END $$;
-- Times inside a line are written out in UTC, whatever the connection uses.
CREATE OR REPLACE FUNCTION mi_ledger_trigger() RETURNS trigger LANGUAGE plpgsql SET timezone = 'UTC' AS $$
BEGIN PERFORM mi_ledger_add(NEW.user_id, TG_TABLE_NAME, to_jsonb(NEW)); RETURN NEW; END $$;

CREATE OR REPLACE FUNCTION mi_ledger_tables() RETURNS TEXT[] LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY['mi_tier_decisions', 'mi_events', 'mi_switch_actions', 'mi_switch_tests', 'mi_model_versions', 'mi_lifecycle_versions', 'mi_report_sections',
               'mi_ai_drafts', 'mi_ai_draft_decisions', 'mi_ai_switch', 'mi_suggestions', 'mi_suggestion_decisions', 'mi_readiness']
$$;

-- What does not add up in one account: an empty result means nothing was found.
CREATE OR REPLACE FUNCTION mi_ledger_problems(u UUID) RETURNS TABLE (problem TEXT, line_table TEXT, line_id TEXT, seq BIGINT) LANGUAGE plpgsql STABLE SET timezone = 'UTC' AS $$
DECLARE t TEXT;
BEGIN
  RETURN QUERY
    SELECT 'chain'::text, l.line_table, l.line_id, l.seq FROM (
      SELECT x.*, lag(x.hash) OVER w AS before_hash, lag(x.seq) OVER w AS before_seq FROM mi_ledger x WHERE x.user_id = u WINDOW w AS (ORDER BY x.seq)) l
     WHERE l.prev_hash <> COALESCE(l.before_hash, '') OR l.seq <> COALESCE(l.before_seq, 0) + 1 OR l.hash <> mi_link_hash(l.prev_hash, l.seq, l.line_table, l.line_id, l.line_hash);
  FOREACH t IN ARRAY mi_ledger_tables() LOOP
    RETURN QUERY EXECUTE format($q$
      WITH now AS (SELECT mi_line_id(to_jsonb(r)) AS i, mi_line_hash(to_jsonb(r)) AS h FROM %1$I r WHERE r.user_id = $1),
           kept AS (SELECT l.line_id AS i, l.line_hash AS h, l.seq AS n FROM mi_ledger l WHERE l.user_id = $1 AND l.line_table = %1$L)
      SELECT CASE WHEN now.i IS NULL THEN 'missing' WHEN kept.i IS NULL THEN 'added' ELSE 'changed' END, %1$L::text, COALESCE(kept.i, now.i), kept.n
        FROM kept FULL JOIN now ON now.i = kept.i WHERE now.i IS NULL OR kept.i IS NULL OR now.h <> kept.h $q$, t) USING u;
  END LOOP;
  -- The records people see today must match the last version in the history.
  RETURN QUERY
    SELECT 'record'::text, 'mi_models'::text, COALESCE(m.id, v.model_id)::text, NULL::bigint
      FROM (SELECT * FROM mi_models WHERE user_id = u) m
      FULL JOIN (SELECT DISTINCT ON (x.model_id) x.model_id, x.deleted, x.row_data FROM mi_model_versions x WHERE x.user_id = u ORDER BY x.model_id, x.id DESC) v ON v.model_id = m.id
     WHERE (m.id IS NULL AND NOT v.deleted) OR (m.id IS NOT NULL AND (v.model_id IS NULL OR v.deleted
        OR jsonb_strip_nulls(to_jsonb(m) - 'created_at' - 'updated_at') <> jsonb_strip_nulls(v.row_data - 'created_at' - 'updated_at')));
  FOREACH t IN ARRAY ARRAY['mi_validations', 'mi_findings', 'mi_changes', 'mi_checks'] LOOP
    RETURN QUERY EXECUTE format($q$
      SELECT 'record'::text, %1$L::text, COALESCE(m.id, v.row_id)::text, NULL::bigint
        FROM (SELECT * FROM %1$I WHERE user_id = $1) m
        FULL JOIN (SELECT DISTINCT ON (x.row_id) x.row_id, x.row_data FROM mi_lifecycle_versions x WHERE x.user_id = $1 AND x.kind = %1$L ORDER BY x.row_id, x.id DESC) v ON v.row_id = m.id
       WHERE m.id IS NULL OR v.row_id IS NULL OR jsonb_strip_nulls(to_jsonb(m) - 'created_at') <> jsonb_strip_nulls(v.row_data - 'created_at') $q$, t) USING u;
  END LOOP;
END $$;

DO $$
DECLARE t TEXT; r RECORD;
BEGIN
  PERFORM set_config('timezone', 'UTC', TRUE);
  FOREACH t IN ARRAY ARRAY['mi_ledger', 'mi_suggestions', 'mi_suggestion_decisions', 'mi_readiness'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%s_no_rewrite ON %I', t, t);
    EXECUTE format('CREATE TRIGGER trg_%s_no_rewrite BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION mi_no_rewrite()', t, t);
  END LOOP;
  FOREACH t IN ARRAY mi_ledger_tables() LOOP
    -- Lines from before this migration join the chain now.
    FOR r IN EXECUTE format('SELECT x.user_id AS u, to_jsonb(x) AS j FROM %1$I x WHERE NOT EXISTS (SELECT 1 FROM mi_ledger l WHERE l.line_table = %1$L AND l.line_id = mi_line_id(to_jsonb(x))) ORDER BY x.created_at', t) LOOP
      PERFORM mi_ledger_add(r.u, t, r.j);
    END LOOP;
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%s_ledger ON %I', t, t);
    EXECUTE format('CREATE TRIGGER trg_%s_ledger AFTER INSERT ON %I FOR EACH ROW EXECUTE FUNCTION mi_ledger_trigger()', t, t);
  END LOOP;
END $$;

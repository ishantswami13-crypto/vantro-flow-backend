-- 081_intelligence_workspaces.sql
-- Prometheus IV (Gate C): persistence for an organization's enterprise
-- intelligence workspace, in the existing Postgres. Additive only.
--
-- What is stored is the person-made state (which exports were imported, the
-- answers to Deep Core's questions including corrections, knowledge, applied
-- business events). The compiled model is rebuilt from it; it is never the
-- source of truth. Every change is a new, immutable version row, so an answer
-- given from version N stays traceable after version N+1 exists.
--
-- Local testing only until reviewed: not applied to staging or production.

CREATE TABLE IF NOT EXISTS intelligence_workspaces (
  organization_id UUID PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  dataset         TEXT NOT NULL DEFAULT 'veyra-synthetic' CHECK (dataset IN ('veyra-synthetic')),
  records         INTEGER NOT NULL DEFAULT 1000 CHECK (records BETWEEN 100 AND 100000),
  current_version INTEGER NOT NULL DEFAULT 0,
  created_by      UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS intelligence_workspace_versions (
  organization_id UUID NOT NULL REFERENCES intelligence_workspaces(organization_id) ON DELETE CASCADE,
  version         INTEGER NOT NULL CHECK (version >= 1),
  state           JSONB NOT NULL,
  digest          TEXT,
  status          TEXT,
  finding_ids     TEXT[] NOT NULL DEFAULT '{}',
  change_kind     TEXT NOT NULL CHECK (change_kind IN ('create', 'import', 'answer', 'knowledge', 'event')),
  note            TEXT NOT NULL,
  created_by      UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (organization_id, version)
);

-- Versions are immutable; the only permitted change is created_by becoming
-- NULL when that user is deleted.
CREATE OR REPLACE FUNCTION intelligence_workspace_versions_immutable() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'intelligence_workspace_versions rows are immutable';
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state OR NEW.digest IS DISTINCT FROM OLD.digest
     OR NEW.version IS DISTINCT FROM OLD.version OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
     OR NEW.finding_ids IS DISTINCT FROM OLD.finding_ids OR NEW.note IS DISTINCT FROM OLD.note
     OR NEW.status IS DISTINCT FROM OLD.status OR NEW.change_kind IS DISTINCT FROM OLD.change_kind
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR (NEW.created_by IS NOT NULL AND NEW.created_by IS DISTINCT FROM OLD.created_by) THEN
    RAISE EXCEPTION 'intelligence_workspace_versions rows are immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_intelligence_workspace_versions_immutable ON intelligence_workspace_versions;
CREATE TRIGGER trg_intelligence_workspace_versions_immutable BEFORE UPDATE ON intelligence_workspace_versions
  FOR EACH ROW EXECUTE FUNCTION intelligence_workspace_versions_immutable();
-- A version row is only removed together with its workspace (ON DELETE CASCADE
-- from organizations); a direct DELETE is refused. Cascades from the parent run
-- as the same statement, so allow them when the parent row is already gone.
CREATE OR REPLACE FUNCTION intelligence_workspace_versions_nodelete() RETURNS trigger AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM intelligence_workspaces w WHERE w.organization_id = OLD.organization_id) THEN
    RAISE EXCEPTION 'intelligence_workspace_versions rows are immutable';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_intelligence_workspace_versions_nodelete ON intelligence_workspace_versions;
CREATE TRIGGER trg_intelligence_workspace_versions_nodelete BEFORE DELETE ON intelligence_workspace_versions
  FOR EACH ROW EXECUTE FUNCTION intelligence_workspace_versions_nodelete();

CREATE INDEX IF NOT EXISTS idx_intelligence_versions_findings ON intelligence_workspace_versions USING GIN (finding_ids);

-- Spaces for intelligence (Prometheus IV): an admin binds a platform team to a
-- record scope (e.g. Region Desk = North). A non-admin member of a bound team
-- sees only records inside the union of their teams' bindings: search,
-- relationships, packets, aggregates, evidence rows and agent runs alike.
-- The binding is resolved on the server at every call; nothing in a request
-- can choose or widen it.
CREATE TABLE IF NOT EXISTS intelligence_space_bindings (
  organization_id UUID NOT NULL,
  team_id         UUID NOT NULL,
  attribute       TEXT NOT NULL CHECK (length(attribute) BETWEEN 1 AND 80),
  "values"        TEXT[] NOT NULL CHECK (cardinality("values") BETWEEN 1 AND 50),
  created_by      UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (organization_id, team_id),
  FOREIGN KEY (organization_id, team_id) REFERENCES platform_teams(organization_id, id) ON DELETE CASCADE
);

-- F14: delegated organization permissions.
--
-- A role gives a member its default permissions (lib/platform/roles.js).
-- Some permissions can also be delegated to one named member without
-- changing their role; today only 'finance.view' (reading the organization's
-- ledger: receivables, supplier bills, accounting and payment apps).
--
-- A grant belongs to a membership: removing the member removes the grant.
-- Revoking keeps the row (revoked_at) so the history stays auditable; the
-- partial unique index allows at most one live grant per member and
-- permission. Every check reads this table at the moment of use, so a
-- revocation takes effect on the next tool call of a running agent.

CREATE TABLE IF NOT EXISTS organization_permission_grants (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL,
  user_id         UUID NOT NULL,
  permission      TEXT NOT NULL CHECK (permission IN ('finance.view')),
  granted_by      UUID REFERENCES users(id) ON DELETE SET NULL,
  granted_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  note            TEXT CHECK (note IS NULL OR length(note) <= 300),
  revoked_by      UUID REFERENCES users(id) ON DELETE SET NULL,
  revoked_at      TIMESTAMPTZ,
  FOREIGN KEY (organization_id, user_id) REFERENCES organization_members(organization_id, user_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_org_permission_grants_live
  ON organization_permission_grants(organization_id, user_id, permission) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_org_permission_grants_org ON organization_permission_grants(organization_id);
ALTER TABLE organization_permission_grants ENABLE ROW LEVEL SECURITY;

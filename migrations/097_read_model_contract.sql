-- 097: the receivables read model follows the shared receivables contract
-- (lib/finance/receivables.js, v2). Adds the figures the contract reports that
-- the SQL version could not: unallocated credits, net position, amounts whose
-- due date is unreadable, and what was left out (duplicates, conflicts,
-- incomplete rows, unrecognised statuses). Additive and idempotent.
ALTER TABLE rm_receivables_tenant
  ADD COLUMN IF NOT EXISTS unallocated_credit  NUMERIC NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS net_outstanding     NUMERIC NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS owed_to_customers   NUMERIC NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS overdue_unknown     NUMERIC NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS contract_version    TEXT;
ALTER TABLE rm_receivables_customer
  ADD COLUMN IF NOT EXISTS unallocated_credit  NUMERIC NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS net_outstanding     NUMERIC NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS overdue_unknown     NUMERIC NOT NULL DEFAULT 0;
ALTER TABLE rm_refresh_state
  ADD COLUMN IF NOT EXISTS exclusions JSONB;

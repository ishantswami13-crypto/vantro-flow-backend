-- Aegis Intelligence: agent execution principal on connector calls.
--
-- An agent run acts as the agent (its id and published version), on behalf
-- of the person who started it. The person's permissions still bound what
-- it may do (checked at every call); the agent's definition bounds it
-- further (tools, knowledge collections and, from this release, the
-- connections it may use: definition.connections).
--
-- agent_id records which agent made a connector call, next to the person it
-- acted for (actor_user_id) and the run (execution_id). No foreign key: the
-- call log outlives a deleted agent, like execution_id.
--
-- Additive only; safe to apply while the previous release runs (its inserts
-- simply leave agent_id empty). Rollback: ALTER TABLE ... DROP COLUMN agent_id.

ALTER TABLE platform_connector_calls ADD COLUMN IF NOT EXISTS agent_id UUID;
CREATE INDEX IF NOT EXISTS idx_platform_connector_calls_agent
  ON platform_connector_calls(organization_id, agent_id, id DESC) WHERE agent_id IS NOT NULL;

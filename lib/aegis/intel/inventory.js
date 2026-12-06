'use strict';
// lib/aegis/intel/inventory.js — one metadata-only inventory of the
// non-human identities a tenant has authorized: Starlane agents, Starlane
// connector identities and (first external integration) GitHub
// fine-grained personal access tokens with access to the organization.
//
// Nothing here ever holds a credential value. Each credential is referenced
// by an opaque handle (cred_…) that only the broker can resolve. The DB
// reader selects named columns and never credentials_enc / secret_enc.
//
// Normalized identity:
//   { id, tenantId, kind, name, owner, status, runsAs, declaredPurpose,
//     criticality, grants:[{resource, level, via}], repositorySelection,
//     tools:[...], reach:[connectionIds], credential:{ handle, type,
//     createdAt, lastRotatedAt, expiresAt, lastUsedAt, expired },
//     usage:{ windowDays, readCalls, writeCalls } | null,
//     provenance:{ system, ref, observedAt } }

const crypto = require('crypto');

const LEVEL_RANK = { none: 0, read: 1, write: 2, admin: 3 };
const handleFor = (tenantId, system, ref) => `cred_${crypto.createHash('sha256').update(`${tenantId}|${system}|${ref}`).digest('hex').slice(0, 24)}`;
const iso = (v) => (v ? new Date(v).toISOString() : null);

function level(v) {
  const s = String(v || '').toLowerCase();
  return s in LEVEL_RANK ? s : 'read';
}

/**
 * GitHub: the documented "list fine-grained personal access tokens with
 * access to organization resources" response (GitHub App installation token
 * with the organization "Personal access tokens" read permission). Field
 * names follow GitHub's REST docs; verify against the live docs before a
 * real integration (this POC runs only against a local mock).
 *
 * annotations: the tenant's own register for each token (purpose,
 * criticality), keyed by token id. GitHub has no such field.
 */
function fromGithubPats(tenantId, org, list, { annotations = {}, observedAt = new Date() } = {}) {
  return (list || []).map((t) => {
    const grants = [];
    for (const [scope, perms] of Object.entries(t.permissions || {})) {
      for (const [name, lvl] of Object.entries(perms || {})) grants.push({ resource: `github:${org}:${scope}.${name}`, level: level(lvl), via: 'token permission' });
    }
    const note = annotations[t.token_id] || annotations[String(t.id)] || {};
    return {
      id: `github_pat:${org}:${t.id}`,
      tenantId, kind: 'github_pat', name: t.token_name || `token ${t.token_id}`,
      owner: t.owner?.login || null, status: t.token_expired ? 'expired' : 'active', runsAs: t.owner?.login ? `human:${t.owner.login}` : null,
      declaredPurpose: note.purpose || null, criticality: note.criticality || 'normal', usedBy: note.usedBy || null,
      grants, repositorySelection: t.repository_selection || null, tools: [], reach: [],
      credential: {
        handle: handleFor(tenantId, 'github', t.id), type: 'github_fine_grained_pat',
        createdAt: iso(t.access_granted_at), lastRotatedAt: iso(t.access_granted_at), // a fine-grained PAT is regenerated as a new grant
        expiresAt: iso(t.token_expires_at), lastUsedAt: iso(t.token_last_used_at), expired: !!t.token_expired,
      },
      usage: null, // GitHub reports last use, not per-permission use
      provenance: { system: 'github', ref: `orgs/${org}/personal-access-tokens#${t.id}`, observedAt: observedAt.toISOString() },
    };
  });
}

/** Starlane connector identity from a platform_app_connections row (no credentials_enc). */
function fromStarlaneConnection(tenantId, row, { lastRotatedAt = null, usage = null, criticality = 'normal', observedAt = new Date() } = {}) {
  const ops = Array.isArray(row.operations) ? row.operations : [];
  const grants = [];
  const scopes = row.auth_config?.scopes || [];
  for (const s of scopes) grants.push({ resource: `connector:${row.id}:scope:${s}`, level: /admin|full|\*|all/i.test(s) ? 'admin' : /write|manage|modify|create|delete|\.all$/i.test(s) ? 'write' : 'read', via: 'oauth scope' });
  const writes = ops.filter((o) => o.risk !== 'read').length;
  grants.push({ resource: `connector:${row.id}:operations`, level: writes ? 'write' : 'read', via: `${ops.length - writes} read / ${writes} write operations` });
  return {
    id: `starlane_connection:${row.id}`, tenantId, kind: 'connector', name: row.name, owner: row.created_by || null,
    status: row.status, runsAs: null, declaredPurpose: row.spec_meta?.readOnly ? 'read_only' : (row.declared_purpose || null), criticality,
    grants, repositorySelection: null, tools: [], reach: [],
    credential: row.auth_type === 'none' ? null : {
      handle: handleFor(tenantId, 'starlane', row.id), type: `connector_${row.auth_type}`,
      createdAt: iso(row.created_at), lastRotatedAt: iso(lastRotatedAt || row.created_at), expiresAt: null,
      lastUsedAt: iso(row.last_used_at), expired: false, present: row.has_credentials !== false,
    },
    usage, provenance: { system: 'starlane', ref: `platform_app_connections#${row.id}`, observedAt: observedAt.toISOString() },
  };
}

/**
 * Starlane agent from a platform_agents row plus its published definition.
 * Since migration 102 a run executes as the agent principal on behalf of
 * the person who started it (engine.principalFor), bounded by both.
 * Connector tools reach the connections in definition.connections; a
 * definition without the field reaches every active connection unless
 * strict scoping is on.
 */
function fromStarlaneAgent(tenantId, row, definition, { activeConnectionIds = [], criticality = 'normal', strictScoping = false, observedAt = new Date() } = {}) {
  const tools = (definition?.tools || []).map((t) => (typeof t === 'string' ? { key: t, requires_approval: false } : t));
  const keys = tools.map((t) => t.key);
  const reachesApps = keys.includes('apps.read') || keys.includes('apps.act');
  const granted = Array.isArray(definition?.connections) ? definition.connections.map(String) : (strictScoping ? [] : null);
  const reachable = granted == null ? activeConnectionIds : activeConnectionIds.filter((id) => granted.includes(String(id)));
  return {
    id: `starlane_agent:${row.id}`, tenantId, kind: 'agent', name: row.name, owner: row.owner_user_id,
    status: row.status, runsAs: definition?.legacy_human_identity ? 'human:requester' : `agent:${row.id}`, onBehalfOf: 'requester', connectionScope: granted == null ? 'all' : 'granted', declaredPurpose: definition?.purpose || row.declared_purpose || null, criticality,
    grants: tools.map((t) => ({ resource: `tool:${t.key}`, level: /act|create|notify|handoff|http_request/.test(t.key) ? 'write' : 'read', via: t.requires_approval ? 'tool grant (approval required)' : 'tool grant' })),
    repositorySelection: null, tools, reach: reachesApps ? reachable.map((id) => `starlane_connection:${id}`) : [],
    credential: null, usage: null,
    provenance: { system: 'starlane', ref: `platform_agents#${row.id}`, observedAt: observedAt.toISOString() },
  };
}

/**
 * Reads the Starlane part of the inventory for one organization from the
 * database. Metadata only: the column lists are explicit.
 */
async function readStarlane(db, orgId, { observedAt = new Date(), usageWindowDays = 30, strictScoping = require('../../platform/engine').strictConnectionScoping() } = {}) {
  const conns = (await db.query(
    `SELECT id, name, source, catalog_key, auth_type, auth_config, status, operations, spec_meta, last_used_at, created_at, created_by,
            (credentials_enc IS NOT NULL) AS has_credentials
       FROM platform_app_connections WHERE organization_id = $1`, [orgId])).rows;
  const rotations = (await db.query(
    `SELECT resource_id, MAX(created_at) AS at FROM platform_audit_events
      WHERE organization_id = $1 AND action = 'connection.credentials_updated' GROUP BY resource_id`, [orgId]).catch(() => ({ rows: [] }))).rows;
  const rotatedAt = new Map(rotations.map((r) => [String(r.resource_id), r.at]));
  const usage = (await db.query(
    `SELECT connection_id, COUNT(*) FILTER (WHERE risk = 'read')::int AS reads, COUNT(*) FILTER (WHERE risk <> 'read')::int AS writes
       FROM platform_connector_calls WHERE organization_id = $1 AND created_at > NOW() - ($2::int * INTERVAL '1 day') GROUP BY connection_id`,
    [orgId, usageWindowDays]).catch(() => ({ rows: [] }))).rows;
  const usageBy = new Map(usage.map((u) => [String(u.connection_id), { windowDays: usageWindowDays, readCalls: u.reads, writeCalls: u.writes }]));
  const agents = (await db.query(
    `SELECT a.id, a.name, a.status, a.owner_user_id, v.definition
       FROM platform_agents a LEFT JOIN platform_agent_versions v ON v.agent_id = a.id AND v.version = a.published_version
      WHERE a.organization_id = $1 AND a.status <> 'archived'`, [orgId])).rows;
  const active = conns.filter((c) => c.status === 'active').map((c) => c.id);
  return [
    ...conns.map((c) => fromStarlaneConnection(orgId, c, { lastRotatedAt: rotatedAt.get(String(c.id)), usage: usageBy.get(String(c.id)) || { windowDays: usageWindowDays, readCalls: 0, writeCalls: 0 }, observedAt })),
    ...agents.map((a) => fromStarlaneAgent(orgId, a, a.definition, { activeConnectionIds: active, strictScoping, observedAt })),
  ];
}

module.exports = { fromGithubPats, fromStarlaneConnection, fromStarlaneAgent, readStarlane, handleFor, LEVEL_RANK };

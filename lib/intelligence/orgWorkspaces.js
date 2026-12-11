'use strict';
// FILE: lib/intelligence/orgWorkspaces.js
// Prometheus IV (Gates B and C): an organization's enterprise intelligence
// workspace, persisted in the existing Postgres (migration 081) and reached
// through the existing platform organization, roles and Agent Studio.
//
//   - The stored state is what people decided (imports, answers including
//     corrections, knowledge, business events). Each change is a new
//     immutable version row; the compiled model is rebuilt from it.
//   - The workspace is bound to the ORGANIZATION (tenant = org_<hash>), never
//     to whoever created it, and every kernel credential is issued per call
//     from the caller's CURRENT membership role. Nothing is cached per
//     person, so a revoked or downgraded member cannot reuse an earlier
//     result or credential.
//   - Exception ids from earlier versions stay traceable: asking about one
//     returns STALE with the version and change that retired it.
//
// Synthetic data only (Veyra, fixed seed). There is no upload path.

const { createSandbox, PRESETS } = require('./sandbox');
const { createGate } = require('./aegis');
const { createKernel } = require('./tools');
const { TOOLS } = require('./contracts');
const { atLeast } = require('../platform/roles');

// Role -> kernel scopes. Viewers see the model but no money; members see
// sales values and receivables; admins also see purchase costs and may
// prepare (never execute) decisions.
function scopesForRole(role) {
  if (!role) return [];
  const s = ['enterprise:read'];
  if (atLeast(role, 'member')) s.push('sales:values', 'receivables:read');
  if (atLeast(role, 'admin')) s.push('purchasing:costs', 'decisions:prepare');
  return s;
}

const cache = new Map(); // organization_id -> { version, sb, retired }
const MAX_CACHED = 50;

function build(orgId, records, state) {
  const sb = createSandbox({ userId: `org:${orgId}`, tenantKey: orgId, records });
  sb.restore(state, 'loaded');
  return sb;
}

async function exists(db) {
  const r = await db.query(`SELECT to_regclass('public.intelligence_workspace_versions') AS t`);
  return !!r.rows[0].t;
}

/** Load the current version (rebuilt from storage, cached by version). */
async function open(db, orgId) {
  const w = await db.query('SELECT organization_id, records, current_version FROM intelligence_workspaces WHERE organization_id = $1', [orgId]);
  const row = w.rows[0];
  if (!row || row.current_version < 1) return null;
  const hit = cache.get(orgId);
  if (hit && hit.version === row.current_version) return hit;
  const v = await db.query('SELECT version, state, digest, note, created_at FROM intelligence_workspace_versions WHERE organization_id = $1 AND version = $2', [orgId, row.current_version]);
  if (!v.rows[0]) return null;
  const sb = build(orgId, row.records, v.rows[0].state);
  const current = sb.revisions() ? sb.revisions().current() : null;
  if ((v.rows[0].digest || null) !== (current ? current.digest : null)) {
    // The rebuild must reproduce the stored digest exactly; otherwise refuse
    // rather than answer from a model nobody approved.
    const err = new Error('The stored workspace could not be rebuilt identically.');
    err.status = 500; err.code = 'WORKSPACE_REBUILD_MISMATCH';
    throw err;
  }
  // Ids retired by earlier versions, for STALE answers.
  const old = await db.query(
    `SELECT v.version, v.digest, n.note, f AS id
       FROM intelligence_workspace_versions v
       CROSS JOIN LATERAL unnest(v.finding_ids) AS f
       LEFT JOIN LATERAL (SELECT note FROM intelligence_workspace_versions x WHERE x.organization_id = v.organization_id AND x.version > v.version ORDER BY x.version LIMIT 1) n ON TRUE
      WHERE v.organization_id = $1 AND v.version < $2`,
    [orgId, row.current_version],
  );
  const retired = new Map();
  for (const r of old.rows) if (!current || !current.findingIds.has(r.id)) retired.set(r.id, { digest: r.digest, note: r.note, version: r.version });
  const entry = { version: row.current_version, sb, retired, note: v.rows[0].note, at: v.rows[0].created_at };
  if (cache.size >= MAX_CACHED) cache.delete(cache.keys().next().value);
  cache.set(orgId, entry);
  return entry;
}

const KINDS = new Set(['create', 'import', 'answer', 'knowledge', 'event']);

/**
 * Apply one change as a new version, serialized per organization by a row
 * lock. The change runs on a fresh rebuild so a refused change never touches
 * the cached copy. Returns { version, result, overview }.
 */
async function mutate(pool, orgId, actorUserId, kind, apply, { records = 1000 } = {}) {
  if (!KINDS.has(kind)) throw new Error('unknown change kind');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (kind === 'create') {
      await client.query(
        `INSERT INTO intelligence_workspaces (organization_id, records, created_by) VALUES ($1, $2, $3) ON CONFLICT (organization_id) DO NOTHING`,
        [orgId, records, actorUserId],
      );
    }
    const w = await client.query('SELECT records, current_version FROM intelligence_workspaces WHERE organization_id = $1 FOR UPDATE', [orgId]);
    if (!w.rows[0]) { const e = new Error('This organization has no intelligence workspace yet.'); e.status = 404; e.code = 'NO_WORKSPACE'; throw e; }
    const { current_version: cur } = w.rows[0];
    if (kind === 'create' && cur > 0) { await client.query('ROLLBACK'); return { version: cur, created: false }; }
    let prevState = {};
    if (cur > 0) prevState = (await client.query('SELECT state FROM intelligence_workspace_versions WHERE organization_id = $1 AND version = $2', [orgId, cur])).rows[0].state;
    const sb = build(orgId, w.rows[0].records, prevState);
    const result = sb.withActor(`user:${actorUserId}`, () => apply(sb));
    const ws = sb.revisions() ? sb.revisions().current() : null;
    const next = cur + 1;
    const note = (sb.overview().history.slice(-1)[0] || {}).note || kind;
    await client.query(
      `INSERT INTO intelligence_workspace_versions (organization_id, version, state, digest, status, finding_ids, change_kind, note, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [orgId, next, JSON.stringify(sb.snapshot()), ws ? ws.digest : null, ws ? ws.status : 'EMPTY', ws ? [...ws.findingIds.keys()] : [], kind, String(note).slice(0, 500), actorUserId],
    );
    await client.query('UPDATE intelligence_workspaces SET current_version = $2, updated_at = NOW() WHERE organization_id = $1', [orgId, next]);
    await client.query(
      `INSERT INTO platform_audit_events (organization_id, actor_user_id, actor_kind, action, resource_type, resource_id, detail)
       VALUES ($1, $2, 'user', $3, 'intelligence_workspace', $4, $5)`,
      [orgId, actorUserId, `intelligence.${kind}`, String(next), JSON.stringify({ version: next, digest: ws ? ws.digest : null, status: ws ? ws.status : 'EMPTY', note: String(note).slice(0, 300) })],
    );
    await client.query('COMMIT');
    cache.delete(orgId);
    return { version: next, result };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * A kernel for one caller, from their current role. principal.on_behalf_of is
 * the person; agent_id names the agent (or 'person' for direct use).
 */
function kernelFor(entry, { role, userId, agentId = null, maxCalls = 50, recordScope = null }) {
  const scopes = scopesForRole(role);
  if (!entry.sb.revisions()) { const e = new Error('Import at least one export into the workspace first.'); e.status = 409; e.code = 'WORKSPACE_EMPTY'; throw e; }
  if (!scopes.length) { const e = new Error('Not a member of this organization.'); e.status = 403; throw e; }
  const gate = createGate({
    principal: {
      agent_id: agentId ? `platform:agent:${agentId}` : 'platform:person', on_behalf_of: `user:${userId}`,
      tenant_id: entry.sb.tenant, scopes, ...(recordScope ? { record_scope: recordScope } : {}),
      budget: { max_calls: maxCalls, max_rows: 50, max_bytes: 64000 },
    },
  });
  const src = { current: () => entry.sb.revisions().current(), retired: (id) => entry.retired.get(id) || entry.sb.revisions().retired(id) };
  return { kernel: createKernel(src, gate), scopes };
}

function summary(entry) {
  if (!entry) return { exists: false };
  const o = entry.sb.overview();
  return {
    exists: true, version: entry.version, digest: o.digest, status: o.status, as_of: o.as_of, company: o.company, synthetic: true,
    library: o.library.map(({ headers, ...l }) => l), files: o.files, questions: o.questions, answers: o.answers,
    knowledge: o.knowledge, events: o.events, last_change: { note: entry.note, at: entry.at },
  };
}

async function versions(db, orgId, limit = 50) {
  const r = await db.query(
    `SELECT version, digest, status, change_kind, note, created_by, created_at, cardinality(finding_ids) AS findings
       FROM intelligence_workspace_versions WHERE organization_id = $1 ORDER BY version DESC LIMIT $2`,
    [orgId, Math.min(Math.max(Number(limit) || 50, 1), 200)],
  );
  return r.rows;
}

function _clearCache() { cache.clear(); }

module.exports = { open, mutate, kernelFor, scopesForRole, summary, versions, exists, TOOLS, PRESETS, _clearCache };

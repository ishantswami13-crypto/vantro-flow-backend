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
  // Version history for proposal and evidence STALE answers (last 200 versions).
  const hv = await db.query(
    `SELECT version, digest, finding_ids, LEAD(note) OVER (ORDER BY version) AS retired_by
       FROM (SELECT version, digest, finding_ids, note FROM intelligence_workspace_versions
              WHERE organization_id = $1 AND version <= $2 ORDER BY version DESC LIMIT 200) x ORDER BY version`,
    [orgId, row.current_version],
  );
  const history = hv.rows.filter((h) => h.digest).map((h) => ({ version: h.version, digest: h.digest, ids: h.finding_ids || [], retired_by: h.version < row.current_version ? h.retired_by : null }));
  const entry = { version: row.current_version, sb, retired, history, note: v.rows[0].note, at: v.rows[0].created_at };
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
  return { kernel: createKernel(sourceOf(entry), gate), scopes };
}

/** The kernel's view of one stored version: current model, version, retired ids, history. */
function sourceOf(entry, { requireEvidenceDigest = false } = {}) {
  return {
    current: () => entry.sb.revisions().current(),
    retired: (id) => entry.retired.get(id) || entry.sb.revisions().retired(id),
    version: () => entry.version,
    versionHistory: () => entry.history || [],
    // Earlier versions loaded by loadHistorical() (rebuilt and digest-checked).
    historical: (digest) => (entry.historical && entry.historical.get(digest)) || null,
    requireEvidenceDigest,
  };
}

/**
 * Titan: rebuild an EARLIER version so that a citation can be resolved
 * against the data it was computed from. Versions are immutable (migration
 * 081 triggers); the rebuild must reproduce the stored digest exactly or it
 * is refused. Loaded into entry.historical (at most 8 per entry).
 */
async function loadHistorical(db, orgId, entry, digest) {
  if (!entry || !digest || typeof digest !== 'string') return null;
  entry.historical = entry.historical || new Map();
  if (entry.historical.has(digest)) return entry.historical.get(digest);
  const h = (entry.history || []).find((x) => x.digest === digest);
  if (!h || h.version === entry.version) return null;
  const w = await db.query('SELECT records FROM intelligence_workspaces WHERE organization_id = $1', [orgId]);
  const v = await db.query('SELECT state, digest FROM intelligence_workspace_versions WHERE organization_id = $1 AND version = $2', [orgId, h.version]);
  if (!w.rows[0] || !v.rows[0] || v.rows[0].digest !== digest) return null;
  const sb = build(orgId, w.rows[0].records, v.rows[0].state);
  const ws = sb.revisions() ? sb.revisions().current() : null;
  if (!ws || ws.digest !== digest) return null; // not reproducible: answer STALE instead
  if (entry.historical.size >= 8) entry.historical.delete(entry.historical.keys().next().value);
  entry.historical.set(digest, ws);
  return ws;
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

/**
 * The record scope (space) for one person, resolved on the server from team
 * membership at every call. Admins and owners see the whole company. A
 * non-admin in one or more bound teams sees the union of those bindings for
 * one attribute; a non-admin in no bound team is not restricted (the
 * organization has not divided its data for them). Returns null or
 * { attribute, values, teams }.
 */
async function spaceFor(db, orgId, userId, role) {
  if (atLeast(role, 'admin')) return null;
  const r = await db.query(
    `SELECT b.team_id, t.name, b.attribute, b."values"
       FROM intelligence_space_bindings b
       JOIN platform_team_members m ON m.team_id = b.team_id AND m.organization_id = b.organization_id
       JOIN platform_teams t ON t.id = b.team_id AND t.organization_id = b.organization_id
      WHERE b.organization_id = $1 AND m.user_id = $2`,
    [orgId, userId],
  ).catch((err) => { if (err.code === '42P01') return { rows: [] }; throw err; });
  if (!r.rows.length) return null;
  const attrs = new Set(r.rows.map((x) => x.attribute));
  if (attrs.size > 1) {
    // Two different attributes cannot be combined safely: see nothing rather than too much.
    return { attribute: '__conflicting_spaces__', values: ['__none__'], teams: r.rows.map((x) => x.name) };
  }
  return { attribute: r.rows[0].attribute, values: [...new Set(r.rows.flatMap((x) => x.values))], teams: r.rows.map((x) => x.name) };
}

async function bindSpace(db, orgId, actorUserId, entry, { teamId, attribute, values }) {
  const ws = entry && entry.sb.revisions() ? entry.sb.revisions().current() : null;
  if (!ws) { const e = new Error('Import the exports first.'); e.status = 409; throw e; }
  const allowed = (ws.recordAttributes || []).map((a) => a.attribute);
  if (!allowed.includes(attribute)) { const e = new Error(`attribute must be one of: ${allowed.join(', ')}`); e.status = 400; throw e; }
  const present = new Set(ws.orderAttr.values());
  const vals = Array.isArray(values) ? [...new Set(values.map(String))] : [];
  if (!vals.length || vals.length > 50 || vals.some((v) => !present.has(v))) { const e = new Error(`values must be among: ${[...present].join(', ')}`); e.status = 400; throw e; }
  const t = await db.query('SELECT 1 FROM platform_teams WHERE organization_id = $1 AND id = $2', [orgId, teamId]);
  if (!t.rows[0]) { const e = new Error('That team was not found in this organization.'); e.status = 404; throw e; }
  await db.query(
    `INSERT INTO intelligence_space_bindings (organization_id, team_id, attribute, "values", created_by) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (organization_id, team_id) DO UPDATE SET attribute = EXCLUDED.attribute, "values" = EXCLUDED."values", created_by = EXCLUDED.created_by, created_at = NOW()`,
    [orgId, teamId, attribute, vals, actorUserId],
  );
  await db.query(
    `INSERT INTO platform_audit_events (organization_id, actor_user_id, actor_kind, action, resource_type, resource_id, detail) VALUES ($1, $2, 'user', 'intelligence.space_bound', 'platform_team', $3, $4)`,
    [orgId, actorUserId, teamId, JSON.stringify({ attribute, values: vals })],
  );
  return { teamId, attribute, values: vals };
}

/** What a Space can be bound to in the current version: attribute and the values present. */
function spaceOptions(entry) {
  const ws = entry && entry.sb.revisions() ? entry.sb.revisions().current() : null;
  if (!ws) return [];
  const values = [...new Set(ws.orderAttr.values())].map(String).sort();
  return (ws.recordAttributes || []).map((a) => ({ attribute: a.attribute, table: a.table, key: a.key, applies: a.applies, values }));
}

async function unbindSpace(db, orgId, actorUserId, teamId) {
  const r = await db.query('DELETE FROM intelligence_space_bindings WHERE organization_id = $1 AND team_id = $2 RETURNING attribute, "values"', [orgId, teamId]);
  if (!r.rows[0]) { const e = new Error('That team has no Space binding.'); e.status = 404; throw e; }
  await db.query(
    `INSERT INTO platform_audit_events (organization_id, actor_user_id, actor_kind, action, resource_type, resource_id, detail) VALUES ($1, $2, 'user', 'intelligence.space_unbound', 'platform_team', $3, $4)`,
    [orgId, actorUserId, teamId, JSON.stringify(r.rows[0])],
  );
  return { teamId, removed: true };
}

async function listSpaces(db, orgId) {
  const r = await db.query(`SELECT b.team_id, t.name AS team, b.attribute, b."values", b.created_at FROM intelligence_space_bindings b JOIN platform_teams t ON t.id = b.team_id WHERE b.organization_id = $1 ORDER BY t.name`, [orgId]).catch(() => ({ rows: [] }));
  return r.rows;
}

// ── Missions ─────────────────────────────────────────────────────────────
// One metric for now: overdue receivables (INR, exact, from the kernel).
const MISSION_METRICS = {
  overdue_receivables: { label: 'overdue receivables', tool: 'enterprise_query', args: { entity: 'invoice', measure: 'sum_overdue' }, read: (r) => r.rows[0] ? { value: r.rows[0].overdue, text: r.rows[0].overdue_text, count: r.rows[0].count } : { value: 0, text: '0.00', count: 0 } },
};
const paise = (text) => BigInt(String(text).replace('.', ''));
const rupees = (p) => { const neg = p < 0n; const a = neg ? -p : p; return `${neg ? '-' : ''}${a / 100n}.${String(a % 100n).padStart(2, '0')}`; };

function measure(entry, role, userId, metric) {
  const M = MISSION_METRICS[metric];
  const { kernel } = kernelFor(entry, { role, userId, maxCalls: 1 });
  const r = kernel.call(M.tool, M.args);
  if (!r.ok) return { visible: false, error: r.error.code };
  const v = M.read(r.result);
  return { visible: true, value_text: v.text, bills: v.count, digest: r.result.workspace_digest, as_of: r.result.as_of, audit_ref: r.result.audit_ref, version: entry.version };
}

async function createMission(pool, orgId, actorUserId, role, { metric = 'overdue_receivables', reduce_pct: pct, days, owner_user_id: ownerId }) {
  if (!MISSION_METRICS[metric]) { const e = new Error('metric must be overdue_receivables'); e.status = 400; throw e; }
  if (!Number.isInteger(pct) || pct < 1 || pct > 100) { const e = new Error('reduce_pct must be a whole number from 1 to 100'); e.status = 400; throw e; }
  if (!Number.isInteger(days) || days < 1 || days > 365) { const e = new Error('days must be a whole number from 1 to 365'); e.status = 400; throw e; }
  const mem = await pool.query('SELECT role FROM organization_members WHERE organization_id = $1 AND user_id = $2', [orgId, ownerId]);
  if (!mem.rows[0]) { const e = new Error('The mission owner must be a member of this organization.'); e.status = 400; throw e; }
  const entry = await open(pool, orgId);
  if (!entry) { const e = new Error('This organization has no intelligence workspace yet.'); e.status = 404; throw e; }
  const base = measure(entry, role, actorUserId, metric);
  if (!base.visible) { const e = new Error(`The baseline could not be measured (${base.error}).`); e.status = 409; throw e; }
  const b = paise(base.value_text);
  const target = b - (b * BigInt(pct)) / 100n;
  const start = new Date().toISOString().slice(0, 10);
  const end = new Date(Date.now() + days * 864e5).toISOString().slice(0, 10);
  const mission = {
    metric, title: `Reduce ${MISSION_METRICS[metric].label} by ${pct}% in ${days} days`, owner_user_id: ownerId, reduce_pct: pct, days, start, end,
    baseline: base, target: { value_text: rupees(target), direction: 'AT_MOST' },
  };
  return mutate(pool, orgId, actorUserId, 'knowledge', (sb) => { sb.addKnowledge({ kind: 'MISSION', trusted_baseline: true, mission }); return mission; });
}

function missionsOf(entry, role, userId, now = new Date()) {
  const ws = entry.sb.overview();
  return ws.knowledge.filter((k) => k.kind === 'MISSION').map((m) => {
    const cur = measure(entry, role, userId, m.metric);
    if (!cur.visible) return { id: m.id, title: m.title, owner_user_id: m.owner_user_id, start: m.start, end: m.end, visible: false, reason: `Your role cannot see ${MISSION_METRICS[m.metric].label} (${cur.error}).` };
    const b = paise(m.baseline.value_text); const c = paise(cur.value_text); const t = paise(m.target.value_text);
    const reduced = b - c;
    const needed = b - t;
    return {
      id: m.id, title: m.title, metric: m.metric, owner_user_id: m.owner_user_id, set_by: m.by, start: m.start, end: m.end,
      days_elapsed: Math.max(0, Math.floor((now - new Date(`${m.start}T00:00:00Z`)) / 864e5)), days_total: m.days,
      baseline: m.baseline, target: m.target, current: cur,
      reduced_text: rupees(reduced), progress_pct: needed > 0n ? Number((reduced * 10000n) / needed) / 100 : null,
      met: c <= t, data_changed_since_baseline: cur.digest !== m.baseline.digest,
      basis: 'Measured by the kernel from the current workspace version (exact paise). Progress moves only when the receivables data changes; time passing alone changes nothing.',
    };
  });
}

function _clearCache() { cache.clear(); }

module.exports = { spaceOptions, unbindSpace, loadHistorical, sourceOf, createMission, missionsOf, MISSION_METRICS, open, mutate, kernelFor, scopesForRole, spaceFor, bindSpace, listSpaces, summary, versions, exists, TOOLS, PRESETS, _clearCache };

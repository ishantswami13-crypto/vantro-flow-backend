'use strict';
// /api/platform/intelligence — Prometheus IV. The organization's persisted
// intelligence workspace, inside the existing platform: same JWT auth, same
// organization context (X-Starlane-Org membership), same role permissions,
// same audit table. Switched off unless FEATURE_ENTERPRISE_INTELLIGENCE_AGENTS_ENABLED.
//
//   GET  /                 workspace summary (viewer)
//   GET  /versions         version history (viewer)
//   POST /                 create from the synthetic Veyra library (admin)
//   POST /import           add one library file -> new version (admin)
//   POST /answers          answer / correct / reject a Deep Core question (admin)
//   POST /knowledge        add contract terms or a note (admin)
//   POST /events           apply a fixed business event (admin)
//   POST /call             call one kernel tool as yourself (viewer; scopes from role)
//
// Nothing here takes an organization, user, tenant or scope from the body.

const express = require('express');
const { requirePermission, actorId } = require('../platform/context');
const ows = require('../intelligence/orgWorkspaces');
const { TOOLS } = require('../intelligence/contracts');

function fail(res, err) {
  const status = err.status && err.status < 500 ? err.status : 500;
  if (status >= 500) console.error('[platform intelligence]', err.code || '', err.message);
  res.status(status).json({ success: false, code: err.code || (status === 404 ? 'NOT_FOUND' : status === 403 ? 'FORBIDDEN' : status >= 500 ? 'INTERNAL' : 'INVALID_REQUEST'), error: status >= 500 ? 'Something went wrong on our side. Try again.' : err.message });
}
const wrap = (fn) => async (req, res) => { try { const out = await fn(req, res); if (!res.headersSent) res.json({ success: true, ...(out || {}) }); } catch (err) { fail(res, err); } };
const bad = (m, status = 400) => { const e = new Error(m); e.status = status; return e; };

function intelligenceRouter({ pool, flags }) {
  const r = express.Router();
  r.use((req, res, next) => (flags('enterprise_intelligence_agents_enabled') ? next() : res.status(404).json({ success: false, code: 'NOT_ENABLED', error: 'Enterprise intelligence is not enabled on this server.' })));

  const current = async (req) => {
    const e = await ows.open(pool, req.org.id);
    if (!e) throw bad('This organization has no intelligence workspace yet.', 404);
    return e;
  };
  const change = (kind, apply) => wrap(async (req) => {
    const out = await ows.mutate(pool, req.org.id, actorId(req), kind, (sb) => apply(sb, req.body || {}));
    const e = await ows.open(pool, req.org.id);
    return { version: out.version, ...(out.result && out.result.retired_ids ? { retired_ids: out.result.retired_ids } : {}), workspace: ows.summary(e) };
  });

  r.get('/', requirePermission('org.view'), wrap(async (req) => ({ workspace: ows.summary(await ows.open(pool, req.org.id)), scopes: ows.scopesForRole(req.org.role) })));
  r.get('/versions', requirePermission('org.view'), wrap(async (req) => ({ versions: await ows.versions(pool, req.org.id, req.query.limit) })));
  r.post('/', requirePermission('org.manage'), wrap(async (req) => {
    const out = await ows.mutate(pool, req.org.id, actorId(req), 'create', () => null, { records: 1000 });
    return { version: out.version, created: out.created !== false, workspace: ows.summary(await ows.open(pool, req.org.id)) };
  }));
  r.post('/import', requirePermission('org.manage'), change('import', (sb, b) => {
    if (typeof b.file !== 'string' || b.file.length > 120) throw bad('file must be a library file id');
    return sb.importFile(b.file);
  }));
  r.post('/answers', requirePermission('org.manage'), change('answer', (sb, b) => {
    if (typeof b.id !== 'string' || b.id.length > 300) throw bad('id must be a question id');
    return sb.answer(b.id, { decision: b.decision, object: b.object, reason: b.reason, override: b.override === true });
  }));
  r.post('/knowledge', requirePermission('org.manage'), change('knowledge', (sb, b) => sb.addKnowledge({ kind: b.kind, text: b.text, penalty_pct_per_week: b.penalty_pct_per_week, cap_pct: b.cap_pct, applies_to: b.applies_to, amount: b.amount, approver_role: b.approver_role })));
  r.post('/events', requirePermission('org.manage'), change('event', (sb, b) => {
    if (typeof b.event !== 'string') throw bad('event must be an event id');
    return sb.applyEvent(b.event);
  }));
  r.get('/spaces', requirePermission('org.view'), wrap(async (req) => ({ spaces: await ows.listSpaces(pool, req.org.id), mine: await ows.spaceFor(pool, req.org.id, actorId(req), req.org.role) })));
  r.put('/spaces/:teamId', requirePermission('teams.manage'), wrap(async (req) => {
    if (!/^[0-9a-f-]{36}$/i.test(req.params.teamId)) throw bad('team id must be a valid id');
    const b = req.body || {};
    if (typeof b.attribute !== 'string') throw bad('attribute is required');
    return { space: await ows.bindSpace(pool, req.org.id, actorId(req), await current(req), { teamId: req.params.teamId, attribute: b.attribute, values: b.values }) };
  }));
  r.post('/call', requirePermission('org.view'), wrap(async (req) => {
    const b = req.body || {};
    if (typeof b.tool !== 'string' || !Object.hasOwn(TOOLS, b.tool)) throw bad('Unknown tool.');
    const args = b.args == null ? {} : b.args;
    if (typeof args !== 'object' || Array.isArray(args)) throw bad('args must be an object');
    const e = await current(req);
    const space = await ows.spaceFor(pool, req.org.id, actorId(req), req.org.role);
    const { kernel, scopes } = ows.kernelFor(e, { role: req.org.role, userId: actorId(req), maxCalls: 1, recordScope: space });
    const t0 = process.hrtime.bigint();
    const out = kernel.call(b.tool, args);
    return { version: e.version, scopes, space: space ? { attribute: space.attribute, values: space.values, teams: space.teams } : null, ms: Number(process.hrtime.bigint() - t0) / 1e6, ...out };
  }));
  return r;
}

module.exports = { intelligenceRouter };

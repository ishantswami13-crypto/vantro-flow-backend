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
const apps = require('../intelligence/apps');

function fail(res, err) {
  const status = err.status && err.status < 500 ? err.status : 500;
  if (status >= 500) console.error('[platform intelligence]', err.code || '', err.message);
  res.status(status).json({ success: false, code: err.code || (status === 404 ? 'NOT_FOUND' : status === 403 ? 'FORBIDDEN' : status >= 500 ? 'INTERNAL' : 'INVALID_REQUEST'), error: status >= 500 ? 'Something went wrong on our side. Try again.' : err.message });
}
const wrap = (fn) => async (req, res) => { try { const out = await fn(req, res); if (!res.headersSent) res.json({ success: true, ...(out || {}) }); } catch (err) { fail(res, err); } };
const bad = (m, status = 400) => { const e = new Error(m); e.status = status; return e; };

// Every change writes a new immutable workspace version (a full state
// snapshot), so changes are budgeted per organization, not only per IP:
// INTELLIGENCE_MUTATIONS_PER_5MIN (default 60). Reads and /call are not
// counted here (the agent gate has its own call budget).
let sharedLimiter = null; // one instance per process (express-rate-limit must not be created per request)
function orgMutationLimiter() {
  if (sharedLimiter) return sharedLimiter;
  const rateLimit = require('express-rate-limit');
  const max = Number(process.env.INTELLIGENCE_MUTATIONS_PER_5MIN || 60);
  sharedLimiter = rateLimit({
    windowMs: 5 * 60 * 1000,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    // Created once per process (above); test harnesses build the router lazily
    // inside a request, which this check would otherwise report.
    validate: { creationStack: false },
    keyGenerator: (req) => `org:${req.org && req.org.id}`,
    skip: (req) => req.method === 'GET' || req.path === '/call',  // DELETE /spaces is a change and is counted
    handler: (req, res) => res.status(429).json({ success: false, code: 'RATE_LIMITED', error: `This organization made more than ${max} intelligence changes in 5 minutes. Wait a few minutes and try again.` }),
  });
  return sharedLimiter;
}

function intelligenceRouter({ pool, flags }) {
  const r = express.Router();
  r.use((req, res, next) => (flags('enterprise_intelligence_agents_enabled') ? next() : res.status(404).json({ success: false, code: 'NOT_ENABLED', error: 'Enterprise intelligence is not enabled on this server.' })));
  r.use(orgMutationLimiter());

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
  r.get('/spaces', requirePermission('org.view'), wrap(async (req) => {
    const e = await ows.open(pool, req.org.id);
    return {
      spaces: await ows.listSpaces(pool, req.org.id),
      mine: await ows.spaceFor(pool, req.org.id, actorId(req), req.org.role),
      options: ows.spaceOptions(e),
      // What a Space is (and is not), so a client never presents it as a company grouping.
      enforcement: 'A Space limits which records a team member\'s intelligence calls can see. Owners and admins are not limited. A member in two Spaces bound to different attributes sees nothing rather than too much.',
    };
  }));
  r.delete('/spaces/:teamId', requirePermission('teams.manage'), wrap(async (req) => {
    if (!/^[0-9a-f-]{36}$/i.test(req.params.teamId)) throw bad('team id must be a valid id');
    return ows.unbindSpace(pool, req.org.id, actorId(req), req.params.teamId);
  }));
  r.put('/spaces/:teamId', requirePermission('teams.manage'), wrap(async (req) => {
    if (!/^[0-9a-f-]{36}$/i.test(req.params.teamId)) throw bad('team id must be a valid id');
    const b = req.body || {};
    if (typeof b.attribute !== 'string') throw bad('attribute is required');
    return { space: await ows.bindSpace(pool, req.org.id, actorId(req), await current(req), { teamId: req.params.teamId, attribute: b.attribute, values: b.values }) };
  }));
  r.get('/missions', requirePermission('org.view'), wrap(async (req) => ({ missions: ows.missionsOf(await current(req), req.org.role, actorId(req)) })));
  r.post('/missions', requirePermission('org.manage'), wrap(async (req) => {
    const b = req.body || {};
    const out = await ows.createMission(pool, req.org.id, actorId(req), req.org.role, { metric: b.metric, reduce_pct: b.reduce_pct, days: b.days, owner_user_id: typeof b.owner_user_id === 'string' && /^[0-9a-f-]{36}$/i.test(b.owner_user_id) ? b.owner_user_id : actorId(req) });
    return { version: out.version, mission: out.result, missions: ows.missionsOf(await current(req), req.org.role, actorId(req)) };
  }));
  // ── App Studio minimum: declarative apps over the kernel ───────────────
  const appsOf = (e) => { const m = new Map(); for (const k of e.sb.overview().knowledge) if (k.kind === 'APP') m.set(k.key, { ...k.definition, version_id: k.id, saved_by: k.by, saved_at: k.at }); return m; };
  const appOr404 = (e, key) => { const a = appsOf(e).get(key); if (!a) throw bad('No app with that key in this organization.', 404); return a; };
  r.get('/apps', requirePermission('org.view'), wrap(async (req) => {
    const e = await current(req);
    return { apps: [...appsOf(e).values()].filter((a) => apps.canView(a, req.org.role)).map((a) => ({ key: a.key, name: a.name, purpose: a.purpose, permissions: a.permissions, saved_by: a.saved_by, saved_at: a.saved_at })), templates: [{ key: apps.SUPPLIER_COMMITMENT_APP.key, name: apps.SUPPLIER_COMMITMENT_APP.name }] };
  }));
  r.post('/apps', requirePermission('org.manage'), wrap(async (req) => {
    const b = req.body || {};
    const def = apps.validateApp(b.template === 'supplier_commitments' ? apps.SUPPLIER_COMMITMENT_APP : b.definition);
    const e = await current(req);
    const prev = appsOf(e).get(def.key);
    if (prev && !apps.canEdit(prev, req.org.role)) throw bad('You cannot edit this app.', 403);
    const out = await ows.mutate(pool, req.org.id, actorId(req), 'knowledge', (sb) => sb.addKnowledge({ kind: 'APP', trusted_definition: true, definition: def }));
    return { version: out.version, app: def, replaced: !!prev };
  }));
  r.get('/apps/:key', requirePermission('org.view'), wrap(async (req) => {
    const e = await current(req);
    const a = appOr404(e, req.params.key);
    if (!apps.canView(a, req.org.role)) throw bad('Your role cannot open this app.', 403);
    return { app: a };
  }));
  r.get('/apps/:key/render', requirePermission('org.view'), wrap(async (req) => {
    const e = await current(req);
    const a = appOr404(e, req.params.key);
    if (!apps.canView(a, req.org.role)) throw bad('Your role cannot open this app.', 403);
    const space = await ows.spaceFor(pool, req.org.id, actorId(req), req.org.role);
    const { kernel, scopes } = ows.kernelFor(e, { role: req.org.role, userId: actorId(req), maxCalls: apps.LIMITS.bindings, recordScope: space });
    const t0 = process.hrtime.bigint();
    const out = apps.renderApp(a, kernel, req.query || {});
    return { app: { key: a.key, name: a.name, purpose: a.purpose, filters: a.filters, forms: a.forms.filter((f) => require('../platform/roles').atLeast(req.org.role, f.role)) }, version: e.version, digest: e.sb.revisions().current().digest, as_of: e.sb.overview().as_of || null, computed_at: new Date().toISOString(), scopes, space, ms: Number(process.hrtime.bigint() - t0) / 1e6, ...out };
  }));
  r.post('/apps/:key/forms/:form', requirePermission('org.view'), wrap(async (req) => {
    const e = await current(req);
    const a = appOr404(e, req.params.key);
    const f = a.forms.find((x) => x.key === req.params.form);
    if (!f) throw bad('No such form.', 404);
    if (!require('../platform/roles').atLeast(req.org.role, f.role)) throw bad('Your role cannot submit this form.', 403);
    const b = req.body || {};
    if (f.action === 'apply_event' && !(f.options || []).includes(b.event)) throw bad('Choose one of the options on the form.');
    const out = await ows.mutate(pool, req.org.id, actorId(req), f.action === 'add_note' ? 'knowledge' : 'event', (sb) => (f.action === 'add_note' ? sb.addKnowledge({ kind: 'NOTE', text: b.text }) : sb.applyEvent(b.event)));
    return { version: out.version, ...(out.result && out.result.retired_ids ? { retired_ids: out.result.retired_ids } : {}) };
  }));
  r.post('/call', requirePermission('org.view'), wrap(async (req) => {
    const b = req.body || {};
    if (typeof b.tool !== 'string' || !Object.hasOwn(TOOLS, b.tool)) throw bad('Unknown tool.');
    const args = b.args == null ? {} : b.args;
    if (typeof args !== 'object' || Array.isArray(args)) throw bad('args must be an object');
    const e = await current(req);
    const space = await ows.spaceFor(pool, req.org.id, actorId(req), req.org.role);
    if (b.tool === 'enterprise_get_evidence' && typeof args.workspace_digest === 'string') await ows.loadHistorical(pool, req.org.id, e, args.workspace_digest); // Titan: cited version
    const { kernel, scopes } = ows.kernelFor(e, { role: req.org.role, userId: actorId(req), maxCalls: 1, recordScope: space });
    const t0 = process.hrtime.bigint();
    const out = kernel.call(b.tool, args);
    return { version: e.version, computed_at: new Date().toISOString(), scopes, space: space ? { attribute: space.attribute, values: space.values, teams: space.teams } : null, ms: Number(process.hrtime.bigint() - t0) / 1e6, ...out };
  }));

  // ── Ascension: freshness of results the client is showing ─────────────
  // ?digests=a,b (workspace digests from earlier results). For each: CURRENT
  // if it is the current version's digest, STALE with the changes made since,
  // or UNKNOWN (not a version of this organization's workspace).
  r.get('/freshness', requirePermission('org.view'), wrap(async (req) => {
    const e = await current(req);
    const digestNow = e.sb.overview().digest;
    const asked = String(req.query.digests || '').split(',').map((d) => d.trim()).filter(Boolean);
    if (asked.length > 20 || asked.some((d) => !/^[0-9a-f]{16}$/.test(d))) throw bad('digests must be up to 20 workspace digests (16 hex characters), comma-separated');
    const hist = await ows.versions(pool, req.org.id, 200); // newest first
    const results = asked.map((d) => {
      if (d === digestNow) return { digest: d, status: 'CURRENT', version: e.version, changes_since: [] };
      const at = hist.findIndex((v) => v.digest === d);
      if (at === -1) return { digest: d, status: 'UNKNOWN', version: null, changes_since: [], note: 'Not one of the last 200 versions of this workspace.' };
      return { digest: d, status: 'STALE', version: hist[at].version, changes_since: hist.slice(0, at).reverse().map((v) => ({ version: v.version, change_kind: v.change_kind, note: v.note, at: v.created_at })) };
    });
    return { current: { version: e.version, digest: digestNow }, checked_at: new Date().toISOString(), results };
  }));

  // ── Ascension: Supplier Commitment findings report (Markdown) ─────────
  r.get('/report', requirePermission('org.view'), async (req, res) => {
    try {
      const e = await current(req);
      const space = await ows.spaceFor(pool, req.org.id, actorId(req), req.org.role);
      const { kernel, scopes } = ows.kernelFor(e, { role: req.org.role, userId: actorId(req), maxCalls: 30, recordScope: space });
      const s = ows.summary(e);
      const out = require('../intelligence/report').supplierCommitmentReport(kernel, { company: s.company, synthetic: s.synthetic, version: e.version, digest: s.digest, as_of: s.as_of, role: req.org.role, scopes, generatedAt: new Date().toISOString(), space });
      if (req.query.format === 'json') return res.json({ success: true, version: e.version, digest: s.digest, exceptions: out.exceptions, calls: out.calls, markdown: out.markdown });
      res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="starlane-supplier-commitments-v${Number(e.version)}-${String(s.digest).replace(/[^0-9a-f]/g, '')}.md"`);
      res.send(out.markdown);
    } catch (err) { fail(res, err); }
  });
  return r;
}

module.exports = { intelligenceRouter };

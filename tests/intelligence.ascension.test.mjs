// Ascension: freshness endpoint, computed_at on every call, and the Supplier
// Commitment findings report (server-composed, caller's scopes). Harness
// copied from platform.intelligence.test.mjs.
// Prometheus IV, Gates B and C: the REAL Agent Studio (platform router +
// engine, migration 072) running the enterprise intelligence tools over an
// organization's workspace PERSISTED in Postgres (migration 081).
//
// Execution method: the deterministic planner (lib/intelligence/plannerRouter.js),
// labelled "no language model", because no model key is set here. It drives
// the same engine, grants, validation, kernel gate, step records and audit as
// a model would. No model was called.
import { createRequire } from 'node:module';
import { makeChecker, openPool, seedUser, deleteUsers } from './helpers/httpHarness.mjs';

const require = createRequire(import.meta.url);
// Agent checks read the server flag (not the injected one), as in production.
process.env.FEATURE_ENTERPRISE_INTELLIGENCE_AGENTS_ENABLED = 'true';
const express = require('express');
const jwt = require('jsonwebtoken');
const { platformRouter } = require('../lib/routes/platform');
const engine = require('../lib/platform/engine');
const ows = require('../lib/intelligence/orgWorkspaces');
const { withDeterministicPlanner, PLANNER_ID } = require('../lib/intelligence/plannerRouter');

const { check, done } = makeChecker();
const pool = openPool();
const ready = await pool.query(`SELECT to_regclass('public.intelligence_workspace_versions') AS a, to_regclass('public.platform_agent_executions') AS b`);
if (!ready.rows[0].a || !ready.rows[0].b) { console.log('SKIP migrations 072/081 not applied'); process.exit(0); }

let flagOn = true;
const flags = (k) => (k === 'enterprise_intelligence_agents_enabled' ? flagOn : false);
const noModel = { health: () => ({ configured: [], preferred: null, providers: [], models: [] }), session: () => { const e = new Error('No AI model is configured'); e.name = 'ModelUnavailableError'; e.code = 'NO_PROVIDER'; throw e; } };
const router = withDeterministicPlanner(noModel);
const deps = () => ({ router, flags });

function testAuth(req, res, next) {
  try { req.user = jwt.verify((req.get('authorization') || '').replace(/^Bearer /, ''), process.env.JWT_SECRET); next(); } catch { res.status(401).json({ error: 'auth' }); }
}
const app = express();
app.use(express.json({ limit: '1mb' }));
app.use('/api/platform', (req, res, next) => platformRouter({ pool, authMiddleware: testAuth, router, flags })(req, res, next));
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}/api/platform`;
async function api(user, method, path, body, org = null) {
  const r = await fetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user.token}`, ...(org ? { 'X-Starlane-Org': org } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let json = {}; try { json = await r.json(); } catch { /* empty */ }
  return { ...json, bodyStatus: json.status, status: r.status };
}
const created = [];
const user = async (l) => { const u = await seedUser(pool, l); created.push(u.id); return u; };
const run = async (u, agentId, mode, org) => {
  const r = await api(u, 'POST', `/agents/${agentId}/${mode === 'test' ? 'test' : 'run'}`, { input: { instruction: 'Which customer commitments are at risk from supplier delays, and what should we do?' } }, org);
  await engine.drain(pool, deps());
  return { queued: r, ex: r.executionId ? (await api(u, 'GET', `/executions/${r.executionId}`, undefined, org)).execution : null };
};


try {
  const owner = await user('asc-owner');
  const viewer = await user('asc-viewer');
  const member = await user('asc-member');
  check('setup org', (await api(owner, 'POST', '/organization/setup', { name: 'Veyra Motion Controls (synthetic)', industry: 'Manufacturing', apps: [] })).status === 200);
  const orgA = (await api(owner, 'GET', '/workspace')).organization.id;
  await api(owner, 'POST', '/members', { email: viewer.email, memberRole: 'viewer' });
  await api(owner, 'POST', '/members', { email: member.email, memberRole: 'member' });
  const c = await api(owner, 'POST', '/intelligence', {});
  for (const f of c.workspace.library) await api(owner, 'POST', '/intelligence/import', { file: f.id });
  let w = (await api(owner, 'GET', '/intelligence')).workspace;
  let guard = 0;
  while (w.questions.length && guard++ < 20) w = (await api(owner, 'POST', '/intelligence/answers', { id: w.questions[0].id, decision: 'CONFIRM' })).workspace;
  check('workspace READY', w.status === 'READY', w.status);

  const det = await api(owner, 'POST', '/intelligence/call', { tool: 'enterprise_detect_exceptions', args: { types: ['COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY'] } });
  check('every call carries version, digest, as_of, computed_at, audit_ref', det.ok && det.version === w.version && det.result.workspace_digest === w.digest && det.result.as_of && !Number.isNaN(Date.parse(det.computed_at)) && /^\d+:[0-9a-f]{12}$/.test(det.result.audit_ref), det);
  const d0 = det.result.workspace_digest;

  const f0 = await api(viewer, 'GET', `/intelligence/freshness?digests=${d0}`, undefined, orgA);
  check('freshness: current digest is CURRENT', f0.status === 200 && f0.results[0].status === 'CURRENT' && f0.current.version === w.version, f0);
  check('freshness: bad digest refused', (await api(viewer, 'GET', '/intelligence/freshness?digests=nothex', undefined, orgA)).status === 400);
  check('freshness: unknown digest is UNKNOWN, not CURRENT', (await api(viewer, 'GET', '/intelligence/freshness?digests=0123456789abcdef', undefined, orgA)).results[0].status === 'UNKNOWN');

  // Report: owner sees money and receivables; viewer gets the same structure with money withheld.
  const rep = await api(owner, 'GET', '/intelligence/report?format=json');
  check('report: generated, with version, digest and an audit row per tool call', rep.status === 200 && rep.digest === d0 && rep.calls.length >= 5 && rep.calls.every((x) => /^\d+:[0-9a-f]{12}$/.test(x.audit_ref)), { status: rep.status, calls: rep.calls });
  const m = rep.markdown || '';
  check('report answers the five questions', ['## 1.', '### 2. Affected orders', '### 3. Revenue exposed', '### 4. Affected customers who already owe money', '### 5. Responses compared'].every((h) => m.includes(h)));
  check('report separates gross exposure from loss, modelled from realised', /not\*\* a financial loss/.test(m) && /not savings that have happened/.test(m));
  check('report copies the tool figure exactly (exception value)', m.includes(`INR ${Number(det.result.exceptions[0].value).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`));
  check('report says the proposal executes nothing and lists policies', /Executes: NOTHING/.test(m) && /Policy VMC-COMMS/.test(m));
  check('report states it is valid for one digest only', m.includes(`valid for digest \`${d0}\` only`));
  const repV = await api(viewer, 'GET', '/intelligence/report?format=json', undefined, orgA);
  const mv = repV.markdown || '';
  check('viewer report: produced, money tools refused and shown as such', repV.status === 200 && repV.calls.some((x) => x.error === 'FORBIDDEN') && /Exposure not available: FORBIDDEN/.test(mv), repV.calls);
  check('viewer report: no receivables figures', !/\| Outstanding \|/.test(mv));
  const repM = await api(member, 'GET', '/intelligence/report?format=json', undefined, orgA);
  check('member report: decision preparation refused (no decisions:prepare), exposure shown', repM.calls.find((x) => x.tool === 'enterprise_prepare_decision')?.error === 'FORBIDDEN' && /Gross order exposure: INR/.test(repM.markdown || ''), repM.calls);
  const raw = await fetch(`${base}/intelligence/report`, { headers: { Authorization: `Bearer ${owner.token}` } });
  check('report download: markdown attachment named with version and digest', raw.status === 200 && /text\/markdown/.test(raw.headers.get('content-type')) && raw.headers.get('content-disposition').includes(`-v${w.version}-${d0}.md`));

  // A business change: the old digest becomes STALE with the change listed.
  const ev = await api(owner, 'POST', '/intelligence/events', { event: 'supplier-delay-plus-6' });
  check('event applied', ev.status === 200 && ev.version === w.version + 1, ev);
  const f1 = await api(viewer, 'GET', `/intelligence/freshness?digests=${d0}`, undefined, orgA);
  check('freshness after change: STALE with the change since', f1.results[0].status === 'STALE' && f1.results[0].version === w.version && f1.results[0].changes_since.length === 1 && f1.results[0].changes_since[0].change_kind === 'event', f1.results[0]);
  check('freshness reports the new current version', f1.current.version === w.version + 1 && f1.current.digest !== d0);
  const rep2 = await api(owner, 'GET', '/intelligence/report?format=json');
  check('re-generated report is bound to the new digest', rep2.digest === f1.current.digest && rep2.markdown.includes(f1.current.digest));
  const other = await user('asc-other');
  await api(other, 'POST', '/organization/setup', { name: 'Other Co', industry: 'Distribution', apps: [] });
  check('another org cannot read this org\'s freshness or report', (await api(other, 'GET', `/intelligence/freshness?digests=${d0}`, undefined, orgA)).status === 403 && (await api(other, 'GET', '/intelligence/report', undefined, orgA)).status === 403);
} catch (err) {
  check('no unexpected error', false, err.stack || err.message);
} finally {
  server.close();
  await pool.query('DELETE FROM organizations WHERE owner_user_id = ANY($1::uuid[])', [created]).catch(() => {});
  await deleteUsers(pool, created);
  await pool.end();
  done();
}

// Ascension: evaluation lifecycle rehearsal. Harness from intelligence.ascension.test.mjs.
import { createRequire } from 'node:module';
import { makeChecker, openPool, seedUser, deleteUsers } from './helpers/httpHarness.mjs';

const require = createRequire(import.meta.url);
// Agent checks read the server flag (not the injected one), as in production.
process.env.FEATURE_ENTERPRISE_INTELLIGENCE_AGENTS_ENABLED = 'true';
const express = require('express');
const jwt = require('jsonwebtoken');
const { platformRouter } = require('../lib/routes/platform');
const engine = require('../lib/platform/engine');
const { withDeterministicPlanner } = require('../lib/intelligence/plannerRouter');
const privacy = require('../lib/platform/security/privacy');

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



// Ascension 10: the evaluation lifecycle end to end on one synthetic
// organization: Create -> Import -> Confirm -> Analyze -> Review -> Update ->
// Export report -> Export data -> Delete, then a verified zero-row check in
// every table that carries the organization id. Synthetic data only.
try {
  const owner = await user('evl-owner');
  const viewer = await user('evl-viewer');
  // 1. Create
  check('create: organization', (await api(owner, 'POST', '/organization/setup', { name: 'Veyra Motion Controls (synthetic eval)', industry: 'Manufacturing', apps: [] })).status === 200);
  const orgA = (await api(owner, 'GET', '/workspace')).organization.id;
  await api(owner, 'POST', '/members', { email: viewer.email, memberRole: 'viewer' });
  const c = await api(owner, 'POST', '/intelligence', {});
  check('create: intelligence workspace', c.status === 200 && Array.isArray(c.workspace.library), c.status);
  // 2. Import (owner only; a viewer is refused)
  check('import: viewer refused', (await api(viewer, 'POST', '/intelligence/import', { file: c.workspace.library[0].id }, orgA)).status === 403);
  for (const f of c.workspace.library) await api(owner, 'POST', '/intelligence/import', { file: f.id });
  let w = (await api(owner, 'GET', '/intelligence')).workspace;
  check('import: Starlane asks before it assumes', w.questions.length > 0, w.questions.length);
  // 3. Confirm
  let guard = 0;
  while (w.questions.length && guard++ < 20) w = (await api(owner, 'POST', '/intelligence/answers', { id: w.questions[0].id, decision: 'CONFIRM' })).workspace;
  check('confirm: workspace READY after a person confirmed each meaning', w.status === 'READY', w.status);
  // 4. Analyze
  const det = await api(owner, 'POST', '/intelligence/call', { tool: 'enterprise_detect_exceptions', args: {} });
  const sup = det.result?.exceptions?.find((e) => /supplier/i.test(e.type) || e.type === 'SUPPLY_DELAY_COMMITMENT_RISK') || det.result?.exceptions?.[0];
  check('analyze: exceptions with evidence and a digest', det.ok && sup && sup.evidence_refs.length > 0 && det.result.workspace_digest === w.digest, det.error);
  // 5. Review: proposal executes nothing, evidence resolves
  const dec = await api(owner, 'POST', '/intelligence/call', { tool: 'enterprise_prepare_decision', args: { exception_id: sup.id } });
  check('review: proposal prepared, not authorised, executes nothing', dec.ok && /NOT_AUTHORISED/.test(dec.result.proposal?.status || dec.result.status || '') , dec.result);
  const ev = await api(owner, 'POST', '/intelligence/call', { tool: 'enterprise_get_evidence', args: { refs: sup.evidence_refs.slice(0, 3), workspace_digest: w.digest } });
  check('review: evidence rows resolve against the same digest', ev.ok && ev.result.rows.length > 0, ev.error);
  // 6. Update: a later export arrives; earlier results go STALE
  const d0 = w.digest;
  const upd = await api(owner, 'POST', '/intelligence/events', { event: 'supplier-delay-plus-6' });
  check('update: new immutable version', upd.status === 200 && upd.version === w.version + 1, upd.status);
  const f = await api(owner, 'GET', `/intelligence/freshness?digests=${d0}`);
  check('update: earlier digest reported STALE with the change', f.results?.[0]?.status === 'STALE', f.results);
  const old = await api(owner, 'POST', '/intelligence/call', { tool: 'enterprise_get_decision', args: { proposal_id: dec.result.proposal?.id || dec.result.id } });
  check('update: the old proposal is not presented as current', !old.ok || /STALE/.test(JSON.stringify(old.result || old.error)), old.result || old.error);
  // 7. Export report
  const rep = await api(owner, 'GET', '/intelligence/report?format=json');
  check('export report: bound to the current digest', rep.status === 200 && rep.digest === f.current.digest && rep.markdown.includes(f.current.digest));
  // 8. Export data (owner) and refusal (viewer)
  const ex = await fetch(`${base}/privacy/export?scope=organization`, { headers: { Authorization: `Bearer ${owner.token}` } });
  check('export data: owner gets an organization export attachment', ex.status === 200 && /attachment/.test(ex.headers.get('content-disposition') || ''));
  check('export data: viewer cannot export the organization', (await fetch(`${base}/privacy/export?scope=organization`, { headers: { Authorization: `Bearer ${viewer.token}`, 'X-Starlane-Org': orgA } })).status === 403);
  // 9. Delete: erasure request (typed email), then the scheduled job
  const cols = await pool.query(`SELECT table_name FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name) WHERE c.table_schema = 'public' AND c.column_name = 'organization_id' AND t.table_type = 'BASE TABLE'`);
  const countRows = async () => { let n = 0; const hit = {}; for (const { table_name: t } of cols.rows) { const r = await pool.query(`SELECT count(*)::int AS n FROM "${t}" WHERE organization_id = $1`, [orgA]); if (r.rows[0].n) { hit[t] = r.rows[0].n; n += r.rows[0].n; } } return { n, hit }; };
  const before = await countRows();
  check('delete: the organization has rows before erasure', before.n > 0, before.hit);
  check('delete: wrong confirmation email refused', (await api(owner, 'POST', '/privacy/erasure', { confirmEmail: 'someone-else@test.starlane.invalid' })).status === 400);
  const er = await api(owner, 'POST', '/privacy/erasure', { confirmEmail: owner.email });
  check('delete: erasure scheduled after a grace period', er.status === 201 && new Date(er.request.scheduled_for) > new Date(), er);
  const notYet = await privacy.runDueErasures(pool, { enabled: true });
  check('delete: nothing runs inside the grace period', !notYet.results.some((x) => x.id === er.request.id));
  const ran = await privacy.runDueErasures(pool, { enabled: true, now: new Date(Date.now() + 400 * 86400000) });
  const mine = ran.results.find((x) => x.id === er.request.id);
  check('delete: erasure ran', mine && mine.ok, mine);
  const after = await countRows();
  // The privacy request rows are the deletion record itself (kind, status,
  // counts, a hash of the email). Everything else must be gone.
  const left = Object.keys(after.hit).filter((t) => t !== 'platform_privacy_requests');
  check(`delete: zero rows for the organization in the other ${cols.rows.length - 1} tables that carry organization_id`, left.length === 0, after.hit);
  const kept = await pool.query('SELECT * FROM platform_privacy_requests WHERE organization_id = $1', [orgA]);
  check('delete: what remains is only the deletion record (no email, no business data)', kept.rows.every((r) => !JSON.stringify(r).includes('@') && !/Veyra|Rohtak/.test(JSON.stringify(r))), kept.rows.map((r) => r.kind));
  check('delete: the owner account is gone', (await pool.query('SELECT 1 FROM users WHERE id = $1', [owner.id])).rowCount === 0);
  check('delete: the viewer account survives (only its membership is removed)', (await pool.query('SELECT 1 FROM users WHERE id = $1', [viewer.id])).rowCount === 1);
  const req = await pool.query('SELECT status, result FROM platform_privacy_requests WHERE id = $1', [er.request.id]);
  check('delete: a deletion record is kept with counts and no personal data', req.rows[0]?.status === 'completed' && !JSON.stringify(req.rows[0].result).includes('@'), req.rows[0]);
} catch (err) {
  check('no unexpected error', false, err.stack || err.message);
} finally {
  server.close();
  await pool.query('DELETE FROM platform_privacy_requests WHERE requested_by = ANY($1::uuid[])', [created]).catch(() => {});
  await pool.query('DELETE FROM organizations WHERE owner_user_id = ANY($1::uuid[])', [created]).catch(() => {});
  await deleteUsers(pool, created);
  await pool.end();
  done();
}

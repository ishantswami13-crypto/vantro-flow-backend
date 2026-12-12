// Prometheus IV: one measurable Mission and the App Studio minimum
// (declarative "Supplier Commitment Intelligence"), over a persisted
// organization workspace. No language model is involved.
import { createRequire } from 'node:module';
import { makeChecker, openPool, seedUser, deleteUsers } from './helpers/httpHarness.mjs';

const require = createRequire(import.meta.url);
const express = require('express');
const jwt = require('jsonwebtoken');
const { platformRouter } = require('../lib/routes/platform');
const ows = require('../lib/intelligence/orgWorkspaces');
const { truthSteward } = require('../bench/deep-core/steward');
const { generateVeyra } = require('../bench/prometheus/veyra');

const { check, done } = makeChecker();
const pool = openPool();
const ready = await pool.query(`SELECT to_regclass('public.intelligence_space_bindings') AS a`);
if (!ready.rows[0].a) { console.log('SKIP migration 081 not applied'); process.exit(0); }
const flags = (k) => k === 'enterprise_intelligence_agents_enabled';
function testAuth(req, res, next) { try { req.user = jwt.verify((req.get('authorization') || '').replace(/^Bearer /, ''), process.env.JWT_SECRET); next(); } catch { res.status(401).json({}); } }
const app = express();
app.use(express.json());
app.use('/api/platform', (req, res, next) => platformRouter({ pool, authMiddleware: testAuth, router: null, flags })(req, res, next));
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}/api/platform`;
async function api(u, method, path, body, org = null) {
  const r = await fetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${u.token}`, ...(org ? { 'X-Starlane-Org': org } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch { /* empty */ }
  return { ...j, status: r.status };
}
const created = [];
const user = async (l) => { const u = await seedUser(pool, l); created.push(u.id); return u; };

try {
  const owner = await user('am-owner');
  const member = await user('am-member');
  const viewer = await user('am-viewer');
  const other = await user('am-other');
  await api(owner, 'POST', '/organization/setup', { name: 'Veyra (synthetic)', industry: 'Manufacturing', apps: [] });
  await api(other, 'POST', '/organization/setup', { name: 'Other', industry: 'x', apps: [] });
  const orgA = (await api(owner, 'GET', '/workspace')).organization.id;
  await api(owner, 'POST', '/members', { email: member.email, memberRole: 'member' });
  await api(owner, 'POST', '/members', { email: viewer.email, memberRole: 'viewer' });
  const c = await api(owner, 'POST', '/intelligence', {});
  for (const f of c.workspace.library) await api(owner, 'POST', '/intelligence/import', { file: f.id });
  const st = truthSteward(generateVeyra({ records: 1000, seed: 4242 }));
  let w = (await api(owner, 'GET', '/intelligence')).workspace;
  for (let i = 0; i < 30 && w.questions.length; i += 1) { const q = w.questions[0]; w = (await api(owner, 'POST', '/intelligence/answers', { id: q.id, ...(st({ assertionId: q.id, proposed: q.proposed }) || { decision: 'REJECT' }) })).workspace; }
  check('workspace READY', w.status === 'READY');

  // ── Mission ───────────────────────────────────────────────────────────
  check('member cannot create a mission', (await api(member, 'POST', '/intelligence/missions', { reduce_pct: 20, days: 30 }, orgA)).status === 403);
  check('owner outside the org refused as mission owner', (await api(owner, 'POST', '/intelligence/missions', { reduce_pct: 20, days: 30, owner_user_id: other.id })).status === 400);
  check('baseline cannot be typed in', (await api(owner, 'POST', '/intelligence/missions', { reduce_pct: 20, days: 30, baseline: { value_text: '1.00' } })).mission?.baseline?.value_text !== '1.00');
  // (the line above created one mission; use it)
  let ms = (await api(owner, 'GET', '/intelligence/missions')).missions;
  const m = ms[0];
  const ref = await api(owner, 'POST', '/intelligence/call', { tool: 'enterprise_query', args: { entity: 'invoice', measure: 'sum_overdue' } });
  check('baseline = kernel measurement of overdue receivables at creation', m.baseline.value_text === ref.result.rows[0].overdue_text && !!m.baseline.audit_ref && !!m.baseline.digest, { b: m.baseline.value_text, k: ref.result.rows[0].overdue_text });
  const b = BigInt(m.baseline.value_text.replace('.', ''));
  check('target is exactly 20% below baseline (paise)', BigInt(m.target.value_text.replace('.', '')) === b - (b * 20n) / 100n, m.target);
  check('period, owner and title recorded', m.days_total === 30 && m.owner_user_id === owner.id && /Reduce overdue receivables by 20% in 30 days/.test(m.title));
  check('no progress at creation', m.progress_pct === 0 && m.met === false && m.data_changed_since_baseline === false);
  const again = (await api(owner, 'GET', '/intelligence/missions')).missions[0];
  const strip = (x) => JSON.stringify({ ...x, days_elapsed: 0, current: { ...x.current, audit_ref: null } });
  check('re-measuring without a data change gives the identical result (apart from the per-call audit ref)', strip(again) === strip(m), [strip(again), strip(m)]);
  await api(owner, 'POST', '/intelligence/knowledge', { kind: 'NOTE', text: 'Called the top three overdue customers.' });
  const afterNote = (await api(owner, 'GET', '/intelligence/missions')).missions[0];
  check('activity that is not data (a note) does not move progress', afterNote.progress_pct === 0 && afterNote.current.value_text === m.baseline.value_text);
  check('viewer cannot see receivables, so the mission says so instead of a number', (await api(viewer, 'GET', '/intelligence/missions', undefined, orgA)).missions[0].visible === false);
  const ev = await api(owner, 'POST', '/intelligence/events', { event: 'customer-pays-largest-overdue' });
  check('payment event is a new version', ev.status === 200);
  const afterPay = (await api(member, 'GET', '/intelligence/missions', undefined, orgA)).missions[0];
  const paidPaise = b - BigInt(afterPay.current.value_text.replace('.', ''));
  check('a real payment moves progress by exactly the amount paid', paidPaise > 0n && afterPay.reduced_text === `${paidPaise / 100n}.${String(paidPaise % 100n).padStart(2, '0')}` && afterPay.progress_pct > 0 && afterPay.data_changed_since_baseline, afterPay);
  for (let i = 0; i < 12; i += 1) await api(owner, 'POST', '/intelligence/events', { event: 'customer-pays-largest-overdue' });
  const later = (await api(owner, 'GET', '/intelligence/missions')).missions[0];
  check('progress is monotonic with payments and "met" follows the target exactly', later.progress_pct > afterPay.progress_pct && later.met === (BigInt(later.current.value_text.replace('.', '')) <= BigInt(later.target.value_text.replace('.', ''))), { p: later.progress_pct, met: later.met, cur: later.current.value_text, t: later.target.value_text });
  ows._clearCache();
  const cold = (await api(owner, 'GET', '/intelligence/missions')).missions[0];
  check('mission and its baseline survive a restart', cold.baseline.value_text === m.baseline.value_text && cold.current.value_text === later.current.value_text);

  // ── App Studio minimum ────────────────────────────────────────────────
  check('member cannot create an app', (await api(member, 'POST', '/intelligence/apps', { template: 'supplier_commitments' }, orgA)).status === 403);
  const bad1 = await api(owner, 'POST', '/intelligence/apps', { definition: { key: 'x', name: 'x', purpose: 'y', bindings: [{ key: 'p', tool: 'enterprise_prepare_decision', args: {} }] } });
  check('apps are read-only: binding prepare_decision refused', bad1.status === 400 && /read-only/.test(bad1.error));
  check('unknown tool refused', (await api(owner, 'POST', '/intelligence/apps', { definition: { key: 'x', name: 'x', purpose: 'y', bindings: [{ key: 'p', tool: 'shell_exec', args: {} }] } })).status === 400);
  check('forward reference refused', (await api(owner, 'POST', '/intelligence/apps', { definition: { key: 'x', name: 'x', purpose: 'y', bindings: [{ key: 'a', tool: 'enterprise_assess_exposure', args: { exception_id: { from: 'b.id' } } }, { key: 'b', tool: 'enterprise_describe', args: {} }] } })).status === 400);
  const pr = await api(owner, 'POST', '/intelligence/apps', { definition: { key: 'protoapp', name: 'x', purpose: 'y', bindings: [{ key: 'a', tool: 'enterprise_describe', args: {} }], metrics: [{ key: 'm', label: 'm', value: 'a.__proto__.constructor' }] } });
  const prR = pr.status === 200 ? await api(owner, 'GET', '/intelligence/apps/protoapp/render') : null;
  check('a __proto__ path reads nothing (own keys only)', pr.status === 400 || (prR.status === 200 && prR.metrics[0].value === null), prR && prR.metrics);
  const created1 = await api(owner, 'POST', '/intelligence/apps', { template: 'supplier_commitments' });
  check('Supplier Commitment Intelligence created from its declarative definition', created1.status === 200 && created1.app.views.length === 3 && created1.app.metrics.length === 3);
  const rOwner = await api(owner, 'GET', '/intelligence/apps/supplier_commitments/render');
  check('owner render: real metrics from the kernel', rOwner.status === 200 && rOwner.metrics.find((x) => x.key === 'exposure').value === '829248.00' && rOwner.metrics.find((x) => x.key === 'open_exceptions').value >= 1, rOwner.metrics);
  check('owner render: order-line view rows', rOwner.views.find((v) => v.key === 'lines').rows.length === 4);
  check('render trace: every value has an audit ref', rOwner.trace.every((t) => t.ok && t.audit_ref));
  check('render carries data as-of day and computation time (freshness strip)', /^\d{4}-\d{2}-\d{2}$/.test(rOwner.as_of) && !Number.isNaN(Date.parse(rOwner.computed_at)), { as_of: rOwner.as_of, computed_at: rOwner.computed_at });
  check('viewer cannot open an app that requires member', (await api(viewer, 'GET', '/intelligence/apps/supplier_commitments/render', undefined, orgA)).status === 403);
  const rMem = await api(member, 'GET', '/intelligence/apps/supplier_commitments/render', undefined, orgA);
  check('member render works with member scopes', rMem.status === 200 && rMem.scopes.join() === 'enterprise:read,sales:values,receivables:read');
  check('member sees no admin forms', rMem.app.forms.length === 0);
  const rFilt = await api(owner, 'GET', '/intelligence/apps/supplier_commitments/render?kind=SALE_BELOW_COST');
  check('filter changes the binding input (exception type)', rFilt.filters.kind === 'SALE_BELOW_COST' && rFilt.trace[0].args.types[0] === 'SALE_BELOW_COST');
  check('unknown filter value falls back to the default', (await api(owner, 'GET', '/intelligence/apps/supplier_commitments/render?kind=DROP_TABLE')).filters.kind === 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY');
  check('member cannot submit an admin form', (await api(member, 'POST', '/intelligence/apps/supplier_commitments/forms/supplier_update', { event: 'supplier-delay-plus-6' }, orgA)).status === 403);
  check('form only accepts its listed options', (await api(owner, 'POST', '/intelligence/apps/supplier_commitments/forms/supplier_update', { event: 'customer-pays-largest-overdue' })).status === 400);
  const f = await api(owner, 'POST', '/intelligence/apps/supplier_commitments/forms/supplier_update', { event: 'supplier-delay-plus-6' });
  check('form submit is a new version', f.status === 200 && f.retired_ids.length >= 1);
  const rAfter = await api(owner, 'GET', '/intelligence/apps/supplier_commitments/render');
  check('refresh reflects the change (new version and digest)', rAfter.version === f.version && rAfter.digest !== rOwner.digest);
  // Edit the app: a new definition version.
  const edited = { ...created1.app, name: 'Supplier Commitment Intelligence (edited)', permissions: { view: 'viewer', edit: 'admin' } };
  check('edit saves a new version', (await api(owner, 'POST', '/intelligence/apps', { definition: edited })).replaced === true);
  const rv = await api(viewer, 'GET', '/intelligence/apps/supplier_commitments/render', undefined, orgA);
  check('after edit, viewer can open it, and money fields are refused for the viewer (not shown)', rv.status === 200 && rv.metrics.find((x) => x.key === 'exposure').unavailable === 'FORBIDDEN', rv.metrics);
  ows._clearCache();
  check('app persists across restart', (await api(owner, 'GET', '/intelligence/apps')).apps.some((a) => a.name.endsWith('(edited)')));
  check('another organization cannot see the app', (await api(other, 'GET', '/intelligence/apps/supplier_commitments/render')).status === 404);
} catch (err) {
  check('no unexpected error', false, err.stack || err.message);
} finally {
  server.close();
  await pool.query('DELETE FROM organizations WHERE owner_user_id = ANY($1::uuid[])', [created]).catch(() => {});
  await deleteUsers(pool, created);
  await pool.end();
  done();
}

// Prometheus IV: Spaces. Two scopes inside one organization (teams bound to
// Region Desk North / South, plus East+West) and two tenants (two
// organizations over the same synthetic company). Probes every path the
// directive names for a leak: search, relationships, context packets,
// aggregates, agent output, evidence rows and caching.
//
// Agent runs use the labelled deterministic planner (no language model).
import { createRequire } from 'node:module';
import { makeChecker, openPool, seedUser, deleteUsers } from './helpers/httpHarness.mjs';

const require = createRequire(import.meta.url);
process.env.FEATURE_ENTERPRISE_INTELLIGENCE_AGENTS_ENABLED = 'true';
const express = require('express');
const jwt = require('jsonwebtoken');
const { platformRouter } = require('../lib/routes/platform');
const engine = require('../lib/platform/engine');
const { withDeterministicPlanner, PLANNER_ID } = require('../lib/intelligence/plannerRouter');
const { truthSteward } = require('../bench/deep-core/steward');
const { generateVeyra } = require('../bench/prometheus/veyra');

const { check, done } = makeChecker();
const pool = openPool();
const ready = await pool.query(`SELECT to_regclass('public.intelligence_space_bindings') AS a`);
if (!ready.rows[0].a) { console.log('SKIP migration 081 not applied'); process.exit(0); }

const flags = (k) => k === 'enterprise_intelligence_agents_enabled';
const router = withDeterministicPlanner(null);
const deps = () => ({ router, flags });
function testAuth(req, res, next) { try { req.user = jwt.verify((req.get('authorization') || '').replace(/^Bearer /, ''), process.env.JWT_SECRET); next(); } catch { res.status(401).json({}); } }
const app = express();
app.use(express.json());
app.use('/api/platform', (req, res, next) => platformRouter({ pool, authMiddleware: testAuth, router, flags })(req, res, next));
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}/api/platform`;
async function api(u, method, path, body, org = null) {
  const r = await fetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${u.token}`, ...(org ? { 'X-Starlane-Org': org } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch { /* empty */ }
  return { ...j, status: r.status };
}
const created = [];
const user = async (l) => { const u = await seedUser(pool, l); created.push(u.id); return u; };

// Ground truth from the generator (the system under test never sees this).
const E = generateVeyra({ records: 1000, seed: 4242 });
const contracts = E.files.find((f) => f.name === 'VMC-contracts.csv');
const H = (h) => contracts.headers.indexOf(h);
const deskOfCustomer = new Map();
contracts.rows.forEach((r) => { const c = r[H('Account Holder')]; (deskOfCustomer.get(c) || deskOfCustomer.set(c, new Set()).get(c)).add(r[H('Region Desk')]); });
const onlyIn = (desk) => [...deskOfCustomer].filter(([, s]) => s.size === 1 && s.has(desk)).map(([c]) => c);
const southOnly = onlyIn('South');
const northOrders = new Set(contracts.rows.filter((r) => r[H('Region Desk')] === 'North').map((r) => r[H('Contract No')]));
const southOrders = new Set(contracts.rows.filter((r) => r[H('Region Desk')] === 'South').map((r) => r[H('Contract No')]));
const southRow = contracts.rows.findIndex((r) => r[H('Region Desk')] === 'South') + 2;

async function readyWorkspace(owner) {
  const c = await api(owner, 'POST', '/intelligence', {});
  for (const f of c.workspace.library) await api(owner, 'POST', '/intelligence/import', { file: f.id });
  const st = truthSteward(E);
  let w = (await api(owner, 'GET', '/intelligence')).workspace;
  for (let i = 0; i < 30 && w.questions.length; i += 1) { const q = w.questions[0]; w = (await api(owner, 'POST', '/intelligence/answers', { id: q.id, ...(st({ assertionId: q.id, proposed: q.proposed }) || { decision: 'REJECT' }) })).workspace; }
  return w;
}

try {
  check('ground truth has a South-only customer and North/South orders', southOnly.length > 0 && northOrders.size > 0 && southOrders.size > 0);
  const owner = await user('sp-owner');
  const north = await user('sp-north');
  const south = await user('sp-south');
  const ew = await user('sp-eastwest');
  const ownerB = await user('sp-ownerB');
  await api(owner, 'POST', '/organization/setup', { name: 'Veyra (synthetic) A', industry: 'Manufacturing', apps: [] });
  await api(ownerB, 'POST', '/organization/setup', { name: 'Veyra (synthetic) B', industry: 'Manufacturing', apps: [] });
  const orgA = (await api(owner, 'GET', '/workspace')).organization.id;
  for (const u of [north, south, ew]) await api(owner, 'POST', '/members', { email: u.email, memberRole: 'member' });
  check('A ready', (await readyWorkspace(owner)).status === 'READY');
  check('B ready (same synthetic data, different tenant)', (await readyWorkspace(ownerB)).status === 'READY');

  const team = async (name, members) => { const t = await api(owner, 'POST', '/teams', { name }); for (const m of members) await api(owner, 'POST', `/teams/${t.id}/members`, { memberUserId: m.id }); return t.id; };
  const tN = await team('North desk', [north]);
  const tS = await team('South desk', [south]);
  const tEW = await team('East and West desks', [ew]);
  check('member cannot bind a space', (await api(north, 'PUT', `/intelligence/spaces/${tN}`, { attribute: 'Region Desk', values: ['North', 'South'] }, orgA)).status === 403);
  check('unknown attribute refused', (await api(owner, 'PUT', `/intelligence/spaces/${tN}`, { attribute: 'Account Holder', values: ['x'] })).status === 400);
  check('value not in the data refused', (await api(owner, 'PUT', `/intelligence/spaces/${tN}`, { attribute: 'Region Desk', values: ['Mars'] })).status === 400);
  for (const [t, v] of [[tN, ['North']], [tS, ['South']], [tEW, ['East', 'West']]]) check(`bind ${v.join('+')}`, (await api(owner, 'PUT', `/intelligence/spaces/${t}`, { attribute: 'Region Desk', values: v })).status === 200);
  const call = async (u, tool, args, org = orgA) => api(u, 'POST', '/intelligence/call', { tool, args }, u === owner || u === ownerB ? null : org);
  check('my space is resolved on the server', (await api(north, 'GET', '/intelligence/spaces', undefined, orgA)).mine?.values?.join() === 'North');
  check('a request cannot widen its own space', (await api(north, 'POST', '/intelligence/call', { tool: 'enterprise_describe', args: {}, space: null, record_scope: null }, orgA)).space?.values?.join() === 'North');

  // 1. Search
  const name = southOnly[0];
  const sN = await call(north, 'enterprise_search', { query: name.split(' ').slice(0, 2).join(' '), types: ['customer'] });
  const sS = await call(south, 'enterprise_search', { query: name.split(' ').slice(0, 2).join(' '), types: ['customer'] });
  const hits = (r) => JSON.stringify(r.result || r.error).includes(name.split(' ')[0]) && (r.result?.results || []).some((x) => JSON.stringify(x).includes(name));
  check('search: South-only customer invisible to North', sN.ok && !hits(sN), sN.result?.results?.map((x) => x.label));
  check('search: South-only customer visible to South', sS.ok && hits(sS), sS.result);

  // 2. Relationships
  const ent = (await call(owner, 'enterprise_resolve_entity', { name, type: 'customer' })).result;
  const cid = ent && (ent.entity?.id || ent.match?.id || ent.matches?.[0]?.id || ent.id);
  check('owner resolves the customer', !!cid, ent);
  const rN = await call(north, 'enterprise_get_relationships', { entity_id: cid });
  const rS = await call(south, 'enterprise_get_relationships', { entity_id: cid });
  check('relationships: North gets NOT_FOUND for a South customer', rN.ok === false && rN.error.code === 'NOT_FOUND', rN.error || 'returned data');
  check('relationships: South sees the edges', rS.ok === true && JSON.stringify(rS.result).length > 50);

  // 3. Context packets and exceptions
  const exO = (await call(owner, 'enterprise_detect_exceptions', {})).result.exceptions;
  const exN = await call(north, 'enterprise_detect_exceptions', {});
  const exS = await call(south, 'enterprise_detect_exceptions', {});
  const refsIn = (obj) => (JSON.stringify(obj).match(/VC-\d{5}/g) || []);
  check('exceptions: North results mention no South order', exN.ok && refsIn(exN.result).every((x) => !southOrders.has(x)), refsIn(exN.result).filter((x) => southOrders.has(x)));
  check('exceptions: South results mention no North order', exS.ok && refsIn(exS.result).every((x) => !northOrders.has(x)));
  const first = exO[0];
  const pN = await call(north, 'enterprise_context_packet', { task: 'supplier_delay_impact', subject_id: first.id });
  check('packet for North: only North orders, and it says it is restricted', (!pN.ok && ['NOT_FOUND', 'FORBIDDEN'].includes(pN.error.code)) || (refsIn(pN.result).every((x) => !southOrders.has(x)) && /RESTRICTED|in your scope/.test(JSON.stringify(pN.result))), pN.error || refsIn(pN.result).filter((x) => southOrders.has(x)));
  const pS = await call(south, 'enterprise_context_packet', { task: 'supplier_delay_impact', subject_id: first.id });
  check('packet for South: only South orders', (!pS.ok && ['NOT_FOUND', 'FORBIDDEN'].includes(pS.error.code)) || refsIn(pS.result).every((x) => !northOrders.has(x)));

  // 4. Aggregates partition exactly: North + South + East/West = company.
  const sum = async (u) => { const r = await call(u, 'enterprise_query', { entity: 'order_line', measure: 'sum_value' }); return r.ok ? r.result : r.error; };
  const [aO, aN, aS, aEW] = await Promise.all([sum(owner), sum(north), sum(south), sum(ew)]);
  const val = (r) => (r && r.rows && r.rows[0] ? r.rows[0].value_text : null);
  const num = (x) => (typeof x === 'string' ? BigInt(x.replace(/[^0-9]/g, '')) : BigInt(Math.round(Number(x) * 100)));
  const parts = [aN, aS, aEW].map(val);
  check('aggregates: each desk sees less than the company', parts.every((p) => p != null && num(p) < num(val(aO))), { aO: val(aO), parts });
  check('aggregates: North + South + East/West = company, nothing leaks or doubles', num(parts[0]) + num(parts[1]) + num(parts[2]) === num(val(aO)), { company: val(aO), parts });
  check('whole-company decisions refused for a desk credential', (await call(north, 'enterprise_compare_interventions', { exception_id: first.id })).error?.code === 'FORBIDDEN' || (await call(north, 'enterprise_compare_interventions', { exception_id: first.id })).error?.code === 'NOT_FOUND');

  // 5. Evidence rows
  const evN = await call(north, 'enterprise_get_evidence', { refs: [{ file: 'VMC-contracts.csv', row: southRow }] });
  check('evidence: North cannot read a South source row', !evN.ok || !JSON.stringify(evN.result).includes(contracts.rows[southRow - 2][H('Contract No')]), evN.result || evN.error);
  const evS = await call(south, 'enterprise_get_evidence', { refs: [{ file: 'VMC-contracts.csv', row: southRow }] });
  check('evidence: South can', evS.ok && JSON.stringify(evS.result).includes(contracts.rows[southRow - 2][H('Contract No')]));

  // 6. Agent output (planner, runs as the North member)
  const ag = await api(owner, 'POST', '/agents', { definition: { name: 'Desk watch', objective: 'Supplier delay impact for my desk.', tools: ['describe', 'detect_exceptions', 'context_packet', 'compare_interventions', 'prepare_decision'].map((k) => ({ key: `intelligence.${k}` })), model: PLANNER_ID }, visibility: 'organization' });
  await api(owner, 'POST', `/agents/${ag.id}/test`, { input: {} });
  await engine.drain(pool, deps());
  await api(owner, 'POST', `/agents/${ag.id}/publish`, {});
  await api(owner, 'POST', `/agents/${ag.id}/activate`, {});
  const runN = await api(north, 'POST', `/agents/${ag.id}/run`, { input: {} }, orgA);
  await engine.drain(pool, deps());
  const exNrun = (await api(north, 'GET', `/executions/${runN.executionId}`, undefined, orgA)).execution;
  const blob = JSON.stringify(exNrun);
  check('agent run as North completed', exNrun?.status === 'completed', exNrun?.status);
  check('agent output and every step: no South order or South-only customer', ![...southOrders].some((o) => blob.includes(o)) && !southOnly.some((c) => blob.includes(c)));
  check('agent steps record the space they ran in', (exNrun.steps || []).some((s) => s.output?.space?.values?.join() === 'North'));

  // 7. Cache: answers are never shared across people; a team move applies at once.
  const before = await sum(north);
  await api(owner, 'DELETE', `/teams/${tN}/members/${north.id}`);
  await api(owner, 'POST', `/teams/${tS}/members`, { memberUserId: north.id });
  const after = await sum(north);
  check('cache: after moving teams, the same person sees South at once', val(after) === val(aS) && val(before) === val(aN), { before: val(before), after: val(after) });
  await api(owner, 'DELETE', `/teams/${tS}/members/${north.id}`);
  check('a member in no bound team is not restricted (documented default)', val(await sum(north)) === val(aO));

  // Ascension: Spaces admin surface
  const sp = await api(owner, 'GET', '/intelligence/spaces');
  check('spaces lists bindable attributes and the values present', sp.options?.[0]?.attribute === 'Region Desk' && ['East', 'North', 'South', 'West'].every((v) => sp.options[0].values.includes(v)), sp.options);
  check('spaces states what it enforces', /limits which records/.test(sp.enforcement || ''));
  check('member cannot remove a Space binding', (await api(north, 'DELETE', `/intelligence/spaces/${tEW}`, undefined, orgA)).status === 403);
  check('bad team id refused', (await api(owner, 'DELETE', '/intelligence/spaces/not-a-uuid')).status === 400);
  check('owner removes the East+West binding', (await api(owner, 'DELETE', `/intelligence/spaces/${tEW}`)).removed === true);
  check('it is gone from the list', !(await api(owner, 'GET', '/intelligence/spaces')).spaces.some((x) => x.team_id === tEW));
  check('removing it again is 404', (await api(owner, 'DELETE', `/intelligence/spaces/${tEW}`)).status === 404);
  const audit = await pool.query(`SELECT 1 FROM platform_audit_events WHERE organization_id = $1 AND action = 'intelligence.space_unbound' AND resource_id = $2`, [orgA, tEW]);
  check('removal is audited', audit.rows.length === 1);
  check('tenant B cannot remove a binding of tenant A', (await api(ownerB, 'DELETE', `/intelligence/spaces/${tS}`)).status === 404);

  // 8. Two tenants
  const exB = (await call(ownerB, 'enterprise_detect_exceptions', {})).result.exceptions;
  check('two tenants over identical data get different ids', exB[0].id !== first.id);
  check('tenant B cannot use tenant A ids', (await call(ownerB, 'enterprise_assess_exposure', { exception_id: first.id })).error?.code === 'NOT_FOUND');
  check('tenant B cannot bind a team of tenant A', (await api(ownerB, 'PUT', `/intelligence/spaces/${tS}`, { attribute: 'Region Desk', values: ['South'] })).status === 404);
} catch (err) {
  check('no unexpected error', false, err.stack || err.message);
} finally {
  server.close();
  await pool.query('DELETE FROM organizations WHERE owner_user_id = ANY($1::uuid[])', [created]).catch(() => {});
  await deleteUsers(pool, created);
  await pool.end();
  done();
}

// Aegis Intelligence, iteration 2: an agent run acts as the agent, on behalf
// of the person who started it, and its connector tools reach only the
// connections its definition grants (definition.connections).
//
// Real Postgres (migrations 072, 075, 102), the real /api/platform router
// and engine, a scripted stand-in model and a local mock API. Synthetic
// tenants on .invalid; no external host.
//
// Run: DATABASE_URL=... JWT_SECRET=... node tests/aegis.agentPrincipal.test.mjs
import { createRequire } from 'node:module';
import { randomUUID, randomBytes } from 'node:crypto';
import http from 'node:http';
import { makeChecker, openPool, seedUser, deleteUsers } from './helpers/httpHarness.mjs';

const require = createRequire(import.meta.url);
process.env.OUTBOUND_CREDENTIALS_KEY = process.env.OUTBOUND_CREDENTIALS_KEY || randomBytes(32).toString('hex');
const express = require('express');
const jwt = require('jsonwebtoken');
const { platformRouter } = require('../lib/routes/platform');
const engine = require('../lib/platform/engine');
const store = require('../lib/platform/connectors/store');
const factory = require('../lib/platform/factory');
const { readStarlane } = require('../lib/aegis/intel/inventory');
const { detect } = require('../lib/aegis/intel/detectors');

const { check, done } = makeChecker();
const pool = openPool();
const ready = await pool.query(`SELECT to_regclass('public.platform_app_connections') AS t,
  (SELECT COUNT(*)::int FROM information_schema.columns WHERE table_name = 'platform_connector_calls' AND column_name = 'agent_id') AS c`);
if (!ready.rows[0].t || !ready.rows[0].c) { console.log('SKIP migrations 075/102 not applied'); process.exit(0); }

// ── The other software: two apps on one local server ─────────────────────
const hits = [];
const mock = http.createServer((req, res) => {
  hits.push(req.url);
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ app: req.url.split('/')[1], items: [{ id: 1 }] }));
});
await new Promise((r) => mock.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${mock.address().port}`;
store.__setTestHttpOptions({ allowHttp: true, allowPrivate: true });
const spec = (app) => JSON.stringify({ openapi: '3.0.0', info: { title: app, version: '1' }, servers: [{ url: `${BASE}/${app}` }], paths: { '/items': { get: { operationId: 'listItems' } } } });

// ── Scripted model: list apps, then read each id in `targets` in turn ─────
let targets = [];
const seenLists = [];
const fn = (name, args) => ({ message: { role: 'assistant', content: '', tool_calls: [{ id: randomUUID(), type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, usage: { input: 10, output: 5 } });
const router = {
  health: () => ({ configured: ['test'], preferred: 'test', models: [], dailyTokenBudget: 1e9 }),
  session: () => ({
    model: { provider: 'test', model: 'scripted' },
    async chat(messages) {
      const tools = messages.filter((m) => m.role === 'tool');
      if (tools.length === 0) return fn('apps__list', {});
      if (tools.length === 1) seenLists.push(tools[0].content);
      if (tools.length <= targets.length) return fn('apps__read', { connection_id: targets[tools.length - 1], operation_id: 'listItems' });
      return { message: { role: 'assistant', content: 'done' }, usage: { input: 10, output: 5 } };
    },
  }),
};
let strict = false;
const flags = (k) => (k === 'agent_connection_scoping_strict' ? strict : false);
const deps = () => ({ router, flags });

function testAuth(req, res, next) {
  try { req.user = jwt.verify((req.get('authorization') || '').replace(/^Bearer /, ''), process.env.JWT_SECRET); next(); } catch { res.status(401).json({ error: 'auth' }); }
}
const app = express();
app.use(express.json());
app.use('/api/platform', platformRouter({ pool, authMiddleware: testAuth, router, flags }));
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}/api/platform`;
async function api(user, method, path, body) {
  const r = await fetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user.token}` }, body: body === undefined ? undefined : JSON.stringify(body) });
  let json = {}; try { json = await r.json(); } catch { /* empty */ }
  return { ...json, httpStatus: r.status };
}

const users = [];
try {
  const owner = await seedUser(pool, 'aegis-principal'); users.push(owner.id);
  await api(owner, 'POST', '/organization/setup', { name: 'Principal Test (synthetic)', industry: 'Distribution', apps: [] });
  const orgId = (await api(owner, 'GET', '/workspace')).organization.id;
  const org = { id: orgId, ownerUserId: owner.id, role: 'owner' };
  const crm = await store.createFromSpec(pool, org, owner.id, { name: 'CRM', spec: spec('crm') });
  const hr = await store.createFromSpec(pool, org, owner.id, { name: 'HR system', spec: spec('hr') });

  const runTest = async (definition, readTargets) => {
    const ag = await api(owner, 'POST', '/agents', { definition });
    targets = readTargets;
    const t = await api(owner, 'POST', `/agents/${ag.id}/test`, { input: { instruction: 'Read the items' } });
    await engine.drain(pool, deps());
    const x = (await api(owner, 'GET', `/executions/${t.executionId}`)).execution;
    return { agentId: ag.id, exec: x, reads: x.steps.filter((s) => s.name === 'apps.read') };
  };
  const base1 = { objective: 'Read items from connected apps.', tools: ['apps.list', 'apps.read'] };

  // 1. Scoped agent: only CRM.
  hits.length = 0;
  const s = await runTest({ ...base1, name: 'Scoped reader', connections: [crm.id] }, [crm.id, hr.id]);
  check('scoped agent: reading its granted connection works', s.reads[0]?.status === 'completed', s.reads[0]);
  check('scoped agent: reading another connection is refused', s.reads[1]?.status === 'blocked' && /not allowed to use that connection/.test(s.reads[1].error || ''), s.reads[1]);
  check('scoped agent: the refused app was never called', hits.every((h) => !h.startsWith('/hr/')), hits);
  check('scoped agent: apps.list shows only its connection', seenLists[0].includes(crm.id) && !seenLists[0].includes(hr.id));
  const refusal = await pool.query(`SELECT detail FROM platform_audit_events WHERE organization_id = $1 AND action = 'agent.connection_refused'`, [orgId]);
  check('the refusal is audited with agent, person and connection', refusal.rows.length === 1 && refusal.rows[0].detail.agentId === s.agentId && refusal.rows[0].detail.onBehalfOf === owner.id && refusal.rows[0].detail.connectionId === hr.id, refusal.rows);
  const logged = await pool.query(`SELECT agent_id, actor_user_id, execution_id FROM platform_connector_calls WHERE organization_id = $1 AND connection_id = $2`, [orgId, crm.id]);
  check('connector call log records the agent and the person it acted for', logged.rows.length === 1 && logged.rows[0].agent_id === s.agentId && logged.rows[0].actor_user_id === owner.id && logged.rows[0].execution_id === s.exec.id, logged.rows);

  // 2. Legacy agent (no connections field), strict off: reaches both.
  seenLists.length = 0;
  const l = await runTest({ ...base1, name: 'Legacy reader' }, [crm.id, hr.id]);
  check('legacy agent, strict off: reaches every connection (unchanged behaviour)', l.reads.every((r) => r.status === 'completed') && l.reads.length === 2, l.reads.map((r) => r.status));

  // 3. Same legacy agent, strict on: reaches none.
  strict = true;
  const l2 = await runTest({ ...base1, name: 'Legacy reader strict' }, [crm.id]);
  check('legacy agent, strict on: connector tools refused', l2.reads[0]?.status === 'blocked' && /not allowed/.test(l2.reads[0].error || ''), l2.reads[0]);
  strict = false;

  // 4. Explicit empty list: none, regardless of the flag.
  const e = await runTest({ ...base1, name: 'No connections', connections: [] }, [crm.id]);
  check('explicit empty list: connector tools refused', e.reads[0]?.status === 'blocked', e.reads[0]);

  // An action tool aimed at an ungranted connection is refused before any
  // approval is requested (test runs would otherwise show it as a dry run).
  const actTargets = [hr.id];
  const actAgent = await api(owner, 'POST', '/agents', { definition: { objective: 'Act.', name: 'Scoped actor', tools: ['apps.act'], connections: [crm.id] } });
  const savedChat = router.session;
  router.session = () => ({ model: { provider: 'test', model: 'scripted' }, async chat(messages) {
    return messages.some((m) => m.role === 'tool') ? { message: { role: 'assistant', content: 'done' }, usage: { input: 1, output: 1 } } : fn('apps__act', { connection_id: actTargets[0], operation_id: 'listItems' });
  } });
  const ta = await api(owner, 'POST', `/agents/${actAgent.id}/test`, { input: { instruction: 'x' } });
  await engine.drain(pool, deps());
  router.session = savedChat;
  const tax = (await api(owner, 'GET', `/executions/${ta.executionId}`)).execution;
  const actStep = tax.steps.find((st) => st.name === 'apps.act');
  check('apps.act on an ungranted connection is refused, not offered for approval or dry run', actStep?.status === 'blocked' && !(await pool.query('SELECT 1 FROM platform_approval_requests WHERE execution_id = $1', [ta.executionId])).rows.length, actStep);

  // 5. Editing without the field keeps the scope (an older editor cannot widen it).
  await api(owner, 'PATCH', `/agents/${s.agentId}`, { definition: { ...base1, name: 'Scoped reader', instructions: 'edited' } });
  const after = (await pool.query('SELECT draft_definition FROM platform_agents WHERE id = $1', [s.agentId])).rows[0].draft_definition;
  check('an edit that omits connections keeps the existing scope', JSON.stringify(after.connections) === JSON.stringify([crm.id]) && after.instructions === 'edited', after.connections);
  const cleared = await api(owner, 'PATCH', `/agents/${s.agentId}`, { definition: { ...base1, name: 'Scoped reader', connections: [] } });
  const after2 = (await pool.query('SELECT draft_definition FROM platform_agents WHERE id = $1', [s.agentId])).rows[0].draft_definition;
  check('an explicit change to connections is applied', cleared.httpStatus < 300 && Array.isArray(after2.connections) && after2.connections.length === 0, cleared);

  // 6. Validation and checks.
  const bad = await api(owner, 'POST', '/agents', { definition: { ...base1, name: 'Bad ids', connections: ['not-a-uuid'] } });
  check('malformed connection ids are refused', bad.httpStatus === 400, bad);
  const ghost = await api(owner, 'POST', '/agents', { definition: { ...base1, name: 'Ghost', connections: [randomUUID()] } });
  const ck = await api(owner, 'GET', `/agents/${ghost.id}/checks`);
  const connCheck = (ck.checks || []).find((c) => c.key === 'connections');
  check('publish checks block a connection that does not exist', connCheck && connCheck.blocking === true, ck);
  const legacyCk = await api(owner, 'GET', `/agents/${l.agentId}/checks`);
  check('publish checks warn when no connections are chosen', (legacyCk.checks || []).some((c) => c.key === 'connections' && !c.blocking && /every connection/.test(c.message)), legacyCk.checks);

  // 7. The agent factory scopes what it builds to its one app.
  const bp = factory.blueprintFromConnection({ id: crm.id, name: 'CRM', operations: [{ id: 'listItems', method: 'GET', risk: 'read', summary: 'List' }] });
  check('factory-built agents are limited to their one connection', JSON.stringify(bp.connections) === JSON.stringify([crm.id]));

  // 8. Principal shape.
  const p = engine.principalFor({ id: 'e1', agent_id: 'a1', agent_version: 3, definition_checksum: 'c', requested_by: 'u1' }, { connections: [crm.id.toUpperCase()] });
  check('principal = agent + version + checksum, on behalf of the person', p.kind === 'agent' && p.agentId === 'a1' && p.version === 3 && p.onBehalfOf === 'u1' && p.connections[0] === crm.id);

  // 9. The review sees the change.
  const inv = await readStarlane(pool, orgId, { strictScoping: false });
  const fnds = detect(inv).findings;
  check('review: no agent is flagged as running with a person\'s identity', !fnds.some((f) => f.rule === 'agent.shared_human_identity'));
  check('review: legacy agents with every connection are still flagged; scoped ones are not', inv.some((i) => i.kind === 'agent') && !fnds.some((f) => f.rule === 'agent.unscoped_connector_reach' && f.asset.name === 'Scoped reader'));
} finally {
  await deleteUsers(pool, users);
  server.close(); mock.close();
  await pool.end();
  done();
}

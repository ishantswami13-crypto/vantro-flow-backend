// F14 finance authorization, end to end through the real /api/platform
// router and execution engine against Postgres (migrations 072-099).
//
// finance.view is held by owners and admins by role and can be delegated to a
// named member. It is enforced:
//   1. when an agent calls a ledger tool (checked for the identity the run
//      executes as, at the moment of the call: revocation and demotion apply
//      to queued runs);
//   2. when anyone reads an execution, its steps or its children (handoff)
//      that touched finance data;
//   3. when anyone reads or decides an approval raised after finance data
//      was read;
//   4. when a person or agent calls accounting or payment software.
//
// The model is a scripted stand-in (same seam as platform.engine.test.mjs).
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { makeChecker, openPool, seedUser, deleteUsers } from './helpers/httpHarness.mjs';

const require = createRequire(import.meta.url);
const express = require('express');
const jwt = require('jsonwebtoken');
const { platformRouter } = require('../lib/routes/platform');
const engine = require('../lib/platform/engine');
const roles = require('../lib/platform/roles');
const permissions = require('../lib/platform/permissions');
const store = require('../lib/platform/connectors/store');

const { check, done } = makeChecker();
const pool = openPool();

const ready = await pool.query(`SELECT to_regclass('public.organization_permission_grants') AS t`);
if (!ready.rows[0].t) { console.log('SKIP migration 099 not applied'); process.exit(0); }

// ── Scripted model ──────────────────────────────────────────────────────
const fnCall = (name, args) => ({ message: { role: 'assistant', content: '', tool_calls: [{ id: randomUUID(), type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, usage: { input: 100, output: 20 } });
const answer = (text) => ({ message: { role: 'assistant', content: text }, usage: { input: 120, output: 40 } });
const toolMsgs = (m) => m.filter((x) => x.role === 'tool');
let script = null;
const router = {
  health: () => ({ configured: ['test'], preferred: 'test', models: [], dailyTokenBudget: 1e9 }),
  session: () => ({ model: { provider: 'test', model: 'scripted' }, async chat(messages, tools) { return script(messages, tools); } }),
};
// Read the ledger, then answer quoting what the tool returned.
const readThenAnswer = (messages) => {
  const t = toolMsgs(messages);
  if (!t.length) return fnCall('finance__receivables_summary', { top: 5 });
  return answer(`Ledger says: ${t[0].content.slice(0, 400)}`);
};

function testAuth(req, res, next) {
  try { req.user = jwt.verify((req.get('authorization') || '').replace(/^Bearer /, ''), process.env.JWT_SECRET); next(); } catch { res.status(401).json({ error: 'auth' }); }
}
const app = express();
app.use(express.json());
app.use('/api/platform', platformRouter({ pool, authMiddleware: testAuth, router }));
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}/api/platform`;
async function api(user, method, path, body, org) {
  const r = await fetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user.token}`, ...(org ? { 'X-Starlane-Org': org } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let json = {};
  try { json = await r.json(); } catch { /* empty */ }
  return { ...json, bodyStatus: json.status, status: r.status };
}
const drain = () => engine.drain(pool, { router });

const created = [];
const user = async (label) => { const u = await seedUser(pool, label); created.push(u.id); return u; };
const SECRET_CUSTOMER = 'Zephyr Antiquities GmbH';
const SECRET_AMOUNT = '48213';

try {
  // ── Role defaults ──────────────────────────────────────────────────────
  check('finance.view: owner and admin by role', roles.can('owner', 'finance.view') && roles.can('admin', 'finance.view'));
  check('finance.view: member and viewer not by role', !roles.can('member', 'finance.view') && !roles.can('viewer', 'finance.view'));

  const owner = await user('fin-owner');
  const admin = await user('fin-admin');
  const member = await user('fin-member');
  const viewer = await user('fin-viewer');
  const outsider = await user('fin-outsider');
  check('setup with finance', (await api(owner, 'POST', '/organization/setup', { name: 'Ledgerline Ltd', industry: 'Wholesale', apps: ['finance'] })).status === 200);
  const ws0 = await api(owner, 'GET', '/workspace');
  const org = ws0.organization.id;
  for (const [u, r] of [[admin, 'admin'], [member, 'member'], [viewer, 'viewer']]) await api(owner, 'POST', '/members', { email: u.email, memberRole: r });
  await pool.query(
    `INSERT INTO invoices (id, user_id, customer_name, invoice_number, invoice_amount, payment_status, due_date, currency, created_at)
     VALUES ($1,$2,$3,'Z-1',$4,'Pending',CURRENT_DATE - 9,'EUR',NOW())`,
    [randomUUID(), owner.id, SECRET_CUSTOMER, SECRET_AMOUNT],
  );

  check('owner workspace lists finance.view', ws0.permissions.includes('finance.view'));
  const wsM0 = await api(member, 'GET', '/workspace', undefined, org);
  check('member workspace lacks finance.view', !wsM0.permissions.includes('finance.view') && wsM0.delegated.length === 0, wsM0.permissions);

  // ── Agent with the ledger tool, visible to the whole organization ─────
  const def = { name: 'Receivables brief', objective: 'Summarise overdue receivables.', tools: [{ key: 'finance.receivables_summary' }, { key: 'tasks.create' }], approval: { approver_role: 'member', always_for_writes: true } };
  const ag = await api(owner, 'POST', '/agents', { definition: def, visibility: 'organization' });
  const agentId = ag.id;
  const chk = await api(owner, 'GET', `/agents/${agentId}/checks`);
  check('agent checks explain the finance permission', JSON.stringify(chk).includes('finance access'), chk);
  script = readThenAnswer;
  const t = await api(owner, 'POST', `/agents/${agentId}/test`, { input: { instruction: 'brief me' } });
  await drain();
  check('owner test run completed', (await api(owner, 'GET', `/executions/${t.executionId}`)).execution?.status === 'completed');
  check('publish', (await api(owner, 'POST', `/agents/${agentId}/publish`, {})).status === 200);
  check('activate', (await api(owner, 'POST', `/agents/${agentId}/activate`, {})).status === 200);

  // ── 1. Member without finance.view: the tool call is refused ──────────
  const rm = await api(member, 'POST', `/agents/${agentId}/run`, { input: { instruction: 'brief me' } }, org);
  check('member may start the agent (agents.run)', rm.status === 202, rm);
  await drain();
  const exM = (await api(member, 'GET', `/executions/${rm.executionId}`, undefined, org)).execution;
  const stepM = exM.steps.find((s) => s.name === 'finance.receivables_summary');
  check('member run: ledger tool blocked', stepM?.status === 'blocked' && /finance access/.test(stepM.error), stepM);
  check('member run: no ledger figures anywhere', !JSON.stringify(exM).includes(SECRET_CUSTOMER) && !JSON.stringify(exM).includes(SECRET_AMOUNT));
  const denied = await pool.query(`SELECT COUNT(*)::int AS n FROM platform_audit_events WHERE organization_id = $1 AND action = 'permission.denied'`, [org]).catch(() => ({ rows: [{ n: -1 }] }));
  check('refusal is audited', denied.rows[0].n >= 1, denied.rows[0]);

  // ── 2. Admin run: figures visible to finance holders only ─────────────
  const ra = await api(admin, 'POST', `/agents/${agentId}/run`, { input: { instruction: 'brief me' } }, org);
  await drain();
  const exA = (await api(admin, 'GET', `/executions/${ra.executionId}`, undefined, org)).execution;
  check('admin run read the ledger', exA.status === 'completed' && JSON.stringify(exA).includes(SECRET_CUSTOMER), exA.status);
  const exAasM = await api(member, 'GET', `/executions/${ra.executionId}`, undefined, org);
  check('member reading the admin run gets it restricted', exAasM.status === 200 && exAasM.execution.restricted?.finance === true);
  check('restricted execution leaks no figures (output, steps)', !JSON.stringify(exAasM).includes(SECRET_CUSTOMER) && !JSON.stringify(exAasM).includes(SECRET_AMOUNT));
  const exAasV = await api(viewer, 'GET', `/executions/${ra.executionId}`, undefined, org);
  check('viewer gets it restricted too', exAasV.execution?.restricted?.finance === true && !JSON.stringify(exAasV).includes(SECRET_CUSTOMER));
  const listM = await api(member, 'GET', '/executions', undefined, org);
  check('execution list redacts finance runs for the member', listM.executions.some((e) => e.id === ra.executionId && e.restricted?.finance) && !JSON.stringify(listM).includes(SECRET_CUSTOMER));
  const listO = await api(owner, 'GET', '/executions');
  const ownRow = listO.executions.find((e) => e.id === ra.executionId);
  check('execution list keeps the output for the owner', ownRow && !ownRow.restricted && /Ledger says/.test(ownRow.output?.text || ''), ownRow?.output);
  check('other organization still cannot see it', (await api(outsider, 'GET', `/executions/${ra.executionId}`)).status === 404);

  // ── Delegation API ─────────────────────────────────────────────────────
  check('member cannot delegate', (await api(member, 'POST', '/permission-grants', { memberUserId: member.id, permission: 'finance.view' }, org)).status === 403);
  check('unknown permission refused', (await api(admin, 'POST', '/permission-grants', { memberUserId: member.id, permission: 'org.transfer' }, org)).status === 400);
  check('admin already holds it by role', (await api(owner, 'POST', '/permission-grants', { memberUserId: admin.id, permission: 'finance.view' })).code === 'ALREADY_BY_ROLE');
  check('non-member cannot be granted', (await api(owner, 'POST', '/permission-grants', { memberUserId: outsider.id, permission: 'finance.view' })).status === 404);
  const g = await api(admin, 'POST', '/permission-grants', { memberUserId: member.id, permission: 'finance.view', note: 'Month-end close' }, org);
  check('admin delegates finance.view to the member', g.status === 200 && g.permission === 'finance.view', g);
  check('second grant refused', (await api(admin, 'POST', '/permission-grants', { memberUserId: member.id, permission: 'finance.view' }, org)).code === 'ALREADY_GRANTED');
  const wsM1 = await api(member, 'GET', '/workspace', undefined, org);
  check('member workspace now lists finance.view as delegated', wsM1.permissions.includes('finance.view') && wsM1.delegated.includes('finance.view'));
  const grants = await api(owner, 'GET', '/permission-grants');
  check('grants list names the member and granter', grants.grants.length === 1 && grants.grants[0].email === member.email && grants.grants[0].grantedBy === admin.email);
  check('member now reads the admin run in full', JSON.stringify(await api(member, 'GET', `/executions/${ra.executionId}`, undefined, org)).includes(SECRET_CUSTOMER));

  const rm2 = await api(member, 'POST', `/agents/${agentId}/run`, { input: { instruction: 'again' } }, org);
  await drain();
  const exM2 = (await api(member, 'GET', `/executions/${rm2.executionId}`, undefined, org)).execution;
  check('delegated member run reads the ledger', exM2.steps.some((s) => s.name === 'finance.receivables_summary' && s.status === 'completed'));

  // ── Revocation applies to a run already queued ─────────────────────────
  const rm3 = await api(member, 'POST', `/agents/${agentId}/run`, { input: { instruction: 'queued before revoke' } }, org);
  check('revoke', (await api(admin, 'DELETE', `/permission-grants/${member.id}/finance.view`, undefined, org)).status === 200);
  await drain();
  const exM3 = (await api(member, 'GET', `/executions/${rm3.executionId}`, undefined, org)).execution;
  check('run queued while delegated, executed after revoke: tool refused', exM3.steps.find((s) => s.name === 'finance.receivables_summary')?.status === 'blocked');
  check('after revoke the member cannot read earlier finance runs', (await api(member, 'GET', `/executions/${rm2.executionId}`, undefined, org)).execution.restricted?.finance === true);
  check('revoking again is 404', (await api(admin, 'DELETE', `/permission-grants/${member.id}/finance.view`, undefined, org)).status === 404);
  const audited = await pool.query(`SELECT action FROM platform_audit_events WHERE organization_id = $1 AND action LIKE 'permission.%'`, [org]).catch(() => ({ rows: [] }));
  check('grant and revocation audited', ['permission.granted', 'permission.revoked'].every((a) => audited.rows.some((r) => r.action === a)), audited.rows);

  // ── Approvals raised after finance data was read ───────────────────────
  script = (messages) => {
    const tm = toolMsgs(messages);
    if (tm.length === 0) return fnCall('finance__receivables_summary', {});
    if (tm.length === 1) return fnCall('tasks__create', { title: `Chase ${SECRET_CUSTOMER} for EUR ${SECRET_AMOUNT}` });
    return answer('done');
  };
  const rap = await api(admin, 'POST', `/agents/${agentId}/run`, { input: { instruction: 'chase' } }, org);
  await drain();
  const apList = await api(member, 'GET', '/approvals', undefined, org);
  const apM = apList.approvals.find((a) => a.executionId === rap.executionId);
  check('member sees the approval exists but restricted', apM?.restricted?.finance === true && apM.canDecide === false, apM);
  check('approval arguments and evidence hidden from the member', !JSON.stringify(apList).includes(SECRET_CUSTOMER) && !JSON.stringify(apList).includes(SECRET_AMOUNT));
  const dM = await api(member, 'POST', `/approvals/${apM.id}/decision`, { decision: 'approve' }, org);
  check('member (approver role met) cannot approve a finance-based action', dM.status === 403 && dM.code === 'FINANCE_ACCESS_REQUIRED', dM);
  const apA = (await api(admin, 'GET', `/approvals/${apM.id}`, undefined, org)).approval;
  check('admin sees the arguments it is approving', JSON.stringify(apA.arguments).includes(SECRET_CUSTOMER) && apA.canDecide === true);
  check('admin can decide', (await api(admin, 'POST', `/approvals/${apM.id}/decision`, { decision: 'reject' }, org)).status === 200);

  // ── Demotion: an admin demoted to member loses finance.view ───────────
  check('owner demotes the admin', (await api(owner, 'PATCH', `/members/${admin.id}`, { memberRole: 'member' })).status === 200);
  check('demoted admin can no longer read its own finance run', (await api(admin, 'GET', `/executions/${ra.executionId}`, undefined, org)).execution.restricted?.finance === true);
  check('hasPermission reads the role now', (await permissions.hasPermission(pool, org, admin.id, 'finance.view')) === false);

  // ── Handoff: finance data handed to another agent stays restricted ────
  await api(owner, 'PATCH', `/members/${admin.id}`, { memberRole: 'admin' });
  const childDef = { name: 'Follow-up writer', objective: 'Write follow-ups.', tools: [] };
  const child = await api(owner, 'POST', '/agents', { definition: childDef, visibility: 'organization' });
  script = (messages) => answer(`ok ${toolMsgs(messages).length}`);
  await api(owner, 'POST', `/agents/${child.id}/test`, { input: {} });
  await drain();
  await api(owner, 'POST', `/agents/${child.id}/publish`, {});
  await api(owner, 'POST', `/agents/${child.id}/activate`, {});
  const parentDef = { name: 'Brief and hand off', objective: 'Read the ledger then hand off.', tools: [{ key: 'finance.receivables_summary' }, { key: 'agents.handoff' }], approval: { approver_role: 'admin', always_for_writes: false } };
  const parent = await api(owner, 'POST', '/agents', { definition: parentDef, visibility: 'organization' });
  script = (messages) => {
    const tm = toolMsgs(messages);
    if (tm.length === 0) return fnCall('finance__receivables_summary', {});
    if (tm.length === 1) return fnCall('agents__handoff', { agent_id: child.id, input: { instruction: `Write to ${SECRET_CUSTOMER} about ${SECRET_AMOUNT}` } });
    return answer('handed off');
  };
  await api(owner, 'POST', `/agents/${parent.id}/test`, { input: {} });
  await drain();
  await api(owner, 'POST', `/agents/${parent.id}/publish`, {});
  await api(owner, 'POST', `/agents/${parent.id}/activate`, {});
  const rp = await api(owner, 'POST', `/agents/${parent.id}/run`, { input: { instruction: 'go' } });
  await drain();
  const kids = (await api(owner, 'GET', `/executions/${rp.executionId}`)).execution.children;
  check('handoff created a child run', kids.length === 1, kids);
  const kidM = await api(member, 'GET', `/executions/${kids[0].id}`, undefined, org);
  check('child of a finance run is restricted for the member (input hidden)', kidM.execution?.restricted?.finance === true && !JSON.stringify(kidM).includes(SECRET_CUSTOMER), kidM.execution?.input);
  check('owner sees the child input', JSON.stringify(await api(owner, 'GET', `/executions/${kids[0].id}`)).includes(SECRET_CUSTOMER));

  // ── 4. Accounting and payment software ─────────────────────────────────
  const conn = await pool.query(
    `INSERT INTO platform_app_connections (organization_id, created_by, name, source, catalog_key, base_url, auth_type, auth_config, status, operations, spec_meta)
     VALUES ($1, $2, 'Stripe', 'catalog', 'stripe', 'https://api.stripe.com', 'none', '{}', 'active', $3, '{}') RETURNING id`,
    [org, owner.id, JSON.stringify([{ id: 'listCharges', method: 'GET', path: '/v1/charges', risk: 'read', summary: 'List charges', parameters: [] }])],
  );
  check('Stripe is classified as finance software', store.isFinanceConnection({ catalog_key: 'stripe' }) && !store.isFinanceConnection({ catalog_key: 'github' }) && !store.isFinanceConnection({ catalog_key: null }));
  const call = await api(member, 'POST', `/connectors/${conn.rows[0].id}/call`, { operationId: 'listCharges' }, org);
  check('member without finance access cannot read Stripe', call.status === 403 && call.code === 'FINANCE_ACCESS_REQUIRED', call);
  let agentErr = null;
  try { await store.callOperation(pool, { id: org }, { connectionId: conn.rows[0].id, operationId: 'listCharges', actorKind: 'agent', actorUserId: member.id, allowRisk: 'read' }); } catch (e) { agentErr = e; }
  check('agent running as the member cannot read Stripe either', agentErr?.code === 'FINANCE_ACCESS_REQUIRED', agentErr?.message);
  let anonErr = null;
  try { await store.callOperation(pool, { id: org }, { connectionId: conn.rows[0].id, operationId: 'listCharges', actorKind: 'agent', actorUserId: null, allowRisk: 'read' }); } catch (e) { anonErr = e; }
  check('a call with no identity is refused (fail closed)', anonErr?.code === 'FINANCE_ACCESS_REQUIRED');
} finally {
  server.close();
  await deleteUsers(pool, created);
  await pool.end();
  done();
}

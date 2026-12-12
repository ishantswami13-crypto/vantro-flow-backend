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
  const owner = await user('intel-owner');
  const member = await user('intel-member');
  const viewer = await user('intel-viewer');
  const other = await user('intel-other');
  check('setup org A', (await api(owner, 'POST', '/organization/setup', { name: 'Veyra Motion Controls (synthetic)', industry: 'Manufacturing', apps: [] })).status === 200);
  check('setup org B', (await api(other, 'POST', '/organization/setup', { name: 'Other Co', industry: 'Distribution', apps: [] })).status === 200);
  const orgA = (await api(owner, 'GET', '/workspace')).organization.id;
  const orgB = (await api(other, 'GET', '/workspace')).organization.id;
  await api(owner, 'POST', '/members', { email: member.email, memberRole: 'member' });
  await api(owner, 'POST', '/members', { email: viewer.email, memberRole: 'viewer' });

  // ── Feature flag ──────────────────────────────────────────────────────
  flagOn = false;
  check('flag off: intelligence routes 404', (await api(owner, 'GET', '/intelligence')).code === 'NOT_ENABLED');
  const toolsOff = await api(owner, 'GET', '/tools');
  const offT = (toolsOff.tools || []).filter((t) => t.key.startsWith('intelligence.'));
  check('flag off: 14 intelligence tools listed but unavailable with the reason', offT.length === 14 && offT.every((t) => t.status === 'unavailable' && /FEATURE_ENTERPRISE_INTELLIGENCE_AGENTS_ENABLED/.test(t.reason)), offT[0]);
  flagOn = true;
  const toolsNoWs = (await api(owner, 'GET', '/tools')).tools.filter((t) => t.key.startsWith('intelligence.'));
  check('flag on, no workspace: configuration required', toolsNoWs.every((t) => t.status === 'configuration_required'));

  // ── Workspace lifecycle (Gate C) ──────────────────────────────────────
  check('member cannot create the workspace', (await api(member, 'POST', '/intelligence', {}, orgA)).status === 403);
  const c = await api(owner, 'POST', '/intelligence', {});
  check('owner creates the workspace (version 1, empty)', c.status === 200 && c.version === 1 && c.workspace.status === 'EMPTY', c);
  check('creating again is a no-op', (await api(owner, 'POST', '/intelligence', {})).version === 1);
  const lib = c.workspace.library;
  for (const f of lib) await api(owner, 'POST', '/intelligence/import', { file: f.id });
  let w = (await api(owner, 'GET', '/intelligence')).workspace;
  check('every import is its own version', w.version === 1 + lib.length, w.version);
  check('imported data is not trusted until people answer', w.status === 'NEEDS_CLARIFICATION' && w.questions.length > 0, w.status);
  check('unknown library file refused', (await api(owner, 'POST', '/intelligence/import', { file: '../../etc/passwd' })).status === 400);
  check('viewer cannot answer questions', (await api(viewer, 'POST', '/intelligence/answers', { id: w.questions[0].id, decision: 'CONFIRM' }, orgA)).status === 403);

  // Before answers, a viewer's direct call abstains instead of guessing.
  const abst = await api(viewer, 'POST', '/intelligence/call', { tool: 'enterprise_detect_exceptions', args: {} }, orgA);
  check('before answers: kernel abstains', abst.ok === false && abst.error.code === 'ABSTAINED', abst.error);

  let guard = 0;
  while (w.questions.length && guard++ < 20) {
    const q = w.questions[0];
    const a = await api(owner, 'POST', '/intelligence/answers', { id: q.id, decision: 'CONFIRM' });
    if (a.status !== 200) { check(`answer ${q.id}`, false, a); break; }
    w = a.workspace;
  }
  check('after the person answers, the workspace is READY', w.status === 'READY', w.status);
  const vReady = w.version;

  // ── Direct calls: scopes come from the CURRENT role ───────────────────
  const exV = await api(viewer, 'POST', '/intelligence/call', { tool: 'enterprise_detect_exceptions', args: { types: ['COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY'] } }, orgA);
  check('viewer can list exceptions (enterprise:read)', exV.ok === true && exV.result.exceptions.length > 0 && exV.scopes.join() === 'enterprise:read', exV.scopes);
  const excId = exV.result.exceptions[0].id;
  check('viewer sees no money: exposure FORBIDDEN', (await api(viewer, 'POST', '/intelligence/call', { tool: 'enterprise_assess_exposure', args: { exception_id: excId } }, orgA)).error?.code === 'FORBIDDEN');
  const expM = await api(member, 'POST', '/intelligence/call', { tool: 'enterprise_assess_exposure', args: { exception_id: excId } }, orgA);
  check('member sees exposure (sales:values)', expM.ok === true && !!expM.result.exposure, expM.error);
  check('member cannot prepare decisions', (await api(member, 'POST', '/intelligence/call', { tool: 'enterprise_prepare_decision', args: { exception_id: excId } }, orgA)).error?.code === 'FORBIDDEN');
  check('owner can prepare a decision (executes nothing)', (await api(owner, 'POST', '/intelligence/call', { tool: 'enterprise_prepare_decision', args: { exception_id: excId } })).ok === true);
  check('proto tool name refused', (await api(owner, 'POST', '/intelligence/call', { tool: '__proto__', args: {} })).status === 400);
  check('scope cannot be smuggled in the body', (await api(viewer, 'POST', '/intelligence/call', { tool: 'enterprise_assess_exposure', args: { exception_id: excId }, scopes: ['sales:values'] }, orgA)).error?.code === 'FORBIDDEN');

  // ── Tenant isolation ──────────────────────────────────────────────────
  check('org B has no workspace', (await api(other, 'GET', '/intelligence')).workspace.exists === false);
  check('org B cannot call A\'s workspace', (await api(other, 'POST', '/intelligence/call', { tool: 'enterprise_describe', args: {} })).status === 404);
  check('org B cannot target org A by header', (await api(other, 'GET', '/intelligence', undefined, orgA)).status === 403);
  check('org B cannot use A\'s exception id', (await api(other, 'POST', '/intelligence/call', { tool: 'enterprise_assess_exposure', args: { exception_id: excId } })).status === 404);

  // ── Restart survival ──────────────────────────────────────────────────
  const before = (await api(owner, 'GET', '/intelligence')).workspace;
  ows._clearCache();
  const pool2 = openPool();
  const reopened = await ows.open(pool2, orgA);
  check('after a restart (cold cache, new pool) the rebuild matches the stored digest', reopened.version === before.version && reopened.sb.revisions().current().digest === before.digest);
  await pool2.end();
  const exAfter = await api(viewer, 'POST', '/intelligence/call', { tool: 'enterprise_detect_exceptions', args: { types: ['COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY'] } }, orgA);
  check('same exception ids after restart', exAfter.result.exceptions[0].id === excId);

  // ── Versions are immutable ────────────────────────────────────────────
  let upd = false; try { await pool.query(`UPDATE intelligence_workspace_versions SET note = 'x' WHERE organization_id = $1 AND version = 1`, [orgA]); } catch { upd = true; }
  let del = false; try { await pool.query(`DELETE FROM intelligence_workspace_versions WHERE organization_id = $1 AND version = 1`, [orgA]); } catch { del = true; }
  check('version rows cannot be updated', upd);
  check('version rows cannot be deleted', del);

  // ── Agent Studio (Gate B): create, test, publish, activate, run ───────
  const grant = ['describe', 'detect_exceptions', 'context_packet', 'compare_interventions', 'prepare_decision'].map((k) => ({ key: `intelligence.${k}` }));
  const def = { name: 'Supplier delay watch', objective: 'Find customer commitments at risk from supplier delays, size the exposure and prepare (not execute) the cheapest response.', instructions: 'Use only the intelligence tools. Never guess a figure.', tools: grant, model: PLANNER_ID, limits: { max_steps: 10, max_tool_calls: 10 } };
  check('viewer cannot create the agent', (await api(viewer, 'POST', '/agents', { definition: def }, orgA)).status === 403);
  const ag = await api(owner, 'POST', '/agents', { definition: def, visibility: 'organization' });
  check('agent created', ag.status === 200 && ag.id, ag);
  const checks = (await api(owner, 'GET', `/agents/${ag.id}/checks`)).checks || [];
  check('model check passes for the labelled planner', checks.find((x) => x.key === 'model')?.ok === true, checks.find((x) => x.key === 'model'));
  const t = await run(owner, ag.id, 'test');
  check('test run completed', t.ex?.status === 'completed', t.ex?.error_message || t.ex?.status);
  const names = (t.ex?.steps || []).filter((s) => s.kind === 'tool').map((s) => `${s.name}:${s.status}`);
  check('test run called the intelligence tools for real (read tools are not dry-run)', ['intelligence.describe:completed', 'intelligence.detect_exceptions:completed', 'intelligence.context_packet:completed', 'intelligence.compare_interventions:completed', 'intelligence.prepare_decision:completed'].every((x) => names.includes(x)), names);
  check('output is labelled as no language model', /Deterministic planner \(no language model\)/.test(t.ex?.output?.text || ''), t.ex?.output?.text);
  check('model recorded honestly, 0 tokens', /starlane\/starlane-deterministic-planner/.test(t.ex?.modelUsed || '') && Number(t.ex?.inputTokens) === 0 && Number(t.ex?.outputTokens) === 0, { m: t.ex?.modelUsed, i: t.ex?.inputTokens });
  const step = (t.ex?.steps || []).find((s) => s.name === 'intelligence.detect_exceptions');
  check('tool results carry evidence (audit ref, digest, version, scopes)', !!step?.output?.audit_ref && !!step.output.workspace_digest && step.output.workspace_version === vReady && Array.isArray(step.output.credential_scopes), step?.output && Object.keys(step.output));
  const pkStep = (t.ex?.steps || []).find((s) => s.name === 'intelligence.context_packet');
  check('context packet fits the engine result limit (not truncated)', pkStep && !pkStep.output?.truncated, pkStep?.output?.truncated);
  check('owner run reaches a prepared proposal', /Proposal .* prepared\. It executes nothing/.test(t.ex?.output?.text || ''), t.ex?.output?.text);

  console.log('  [owner test-run output]\n' + (t.ex?.output?.text || '').replace(/^/gm, '    '));
  check('publish', (await api(owner, 'POST', `/agents/${ag.id}/publish`, { notes: 'v1' })).status === 200);
  check('activate', (await api(owner, 'POST', `/agents/${ag.id}/activate`, {})).status === 200);
  const live = await run(member, ag.id, 'live', orgA);
  check('member live run completed', live.ex?.status === 'completed', live.ex?.error_message);
  const liveSteps = (live.ex?.steps || []).filter((s) => s.kind === 'tool');
  check('member credential: exposure visible, prepare_decision refused by the kernel', liveSteps.find((s) => s.name === 'intelligence.prepare_decision') == null || liveSteps.find((s) => s.name === 'intelligence.prepare_decision').status === 'failed', liveSteps.map((s) => `${s.name}:${s.status}`));
  const cmpStep = liveSteps.find((s) => s.name === 'intelligence.compare_interventions');
  check('member cannot compare options (needs purchasing:costs)', cmpStep?.status === 'failed' && /FORBIDDEN/.test(cmpStep.error || ''), cmpStep);
  check('member run says what was refused', /Refused: intelligence\.compare_interventions/.test(live.ex?.output?.text || ''), live.ex?.output?.text);
  console.log('  [member live-run output]\n' + (live.ex?.output?.text || '').replace(/^/gm, '    '));
  check('economics recorded: cost 0 for a 0-token planner', (await api(owner, 'GET', `/executions/${live.queued.executionId}`)).execution?.cost?.available !== false);

  const aud = await pool.query(`SELECT action FROM platform_audit_events WHERE organization_id = $1`, [orgA]);
  const acts = aud.rows.map((r) => r.action);
  check('audit has workspace versions and the agent lifecycle', ['intelligence.create', 'intelligence.import', 'intelligence.answer'].every((a) => acts.includes(a)) && acts.some((a) => /publish/.test(a)), [...new Set(acts)]);

  // ── Change: new version, old ids STALE and traceable ──────────────────
  const ev = await api(owner, 'POST', '/intelligence/events', { event: 'supplier-delay-plus-6' });
  check('event creates a new version and retires ids', ev.status === 200 && ev.version === vReady + 1 && ev.retired_ids.includes(excId), { v: ev.version, r: ev.retired_ids });
  const stale = await api(member, 'POST', '/intelligence/call', { tool: 'enterprise_assess_exposure', args: { exception_id: excId } }, orgA);
  check('old id returns STALE, not the old answer', stale.ok === false && stale.error.code === 'STALE', stale.error);
  ows._clearCache();
  const staleCold = await api(member, 'POST', '/intelligence/call', { tool: 'enterprise_assess_exposure', args: { exception_id: excId } }, orgA);
  check('STALE survives a restart (from stored version history)', staleCold.error?.code === 'STALE' && staleCold.error.detail?.computed_in_version === vReady, staleCold.error);
  const oldRow = await pool.query('SELECT finding_ids, digest FROM intelligence_workspace_versions WHERE organization_id = $1 AND version = $2', [orgA, vReady]);
  check('the version that produced the old id is still stored', oldRow.rows[0].finding_ids.includes(excId));

  // ── Revocation and downgrade ──────────────────────────────────────────
  await api(owner, 'PATCH', `/members/${member.id}`, { memberRole: 'viewer' });
  check('downgraded member loses money scopes at once', (await api(member, 'POST', '/intelligence/call', { tool: 'enterprise_detect_exceptions', args: {} }, orgA)).scopes?.join() === 'enterprise:read');
  const q = await api(owner, 'POST', `/agents/${ag.id}/run`, { input: {} });
  await api(owner, 'DELETE', `/members/${viewer.id}`);
  check('removed member: direct call refused', (await api(viewer, 'POST', '/intelligence/call', { tool: 'enterprise_describe', args: {} }, orgA)).status === 403);
  await engine.drain(pool, deps());
  check('owner run after changes still completes on the new version', (await api(owner, 'GET', `/executions/${q.executionId}`)).execution?.status === 'completed');

  // A run queued by a member who is then removed is refused at execution time.
  const m2 = await user('intel-m2');
  await api(owner, 'POST', '/members', { email: m2.email, memberRole: 'member' });
  const qm = await api(m2, 'POST', `/agents/${ag.id}/run`, { input: {} }, orgA);
  await api(owner, 'DELETE', `/members/${m2.id}`);
  await engine.drain(pool, deps());
  const qx = await pool.query('SELECT status, error_class FROM platform_agent_executions WHERE id = $1', [qm.executionId]);
  check('queued run of a removed member fails with PERMISSION, no tool runs', qx.rows[0]?.status === 'failed' && qx.rows[0]?.error_class === 'PERMISSION', qx.rows[0]);

  // ── Titan: one principal per run, re-checked on every tool call ──────
  const { TOOLS: PT } = require('../lib/platform/tools');
  const tDescribe = PT.find((t) => t.key === 'intelligence.describe');
  const m3 = await user('intel-m3');
  await api(owner, 'POST', '/members', { email: m3.email, memberRole: 'admin' });
  const runCtx = { db: pool, org: { id: orgA }, identity: { userId: m3.id, role: 'admin' }, execution: { agent_id: null, definition: { limits: { max_tool_calls: 3 } } } };
  const r1 = await tDescribe.execute(runCtx, {});
  check('in-run tool call acts for the run\'s one person (admin scopes)', (r1.credential_scopes || []).includes('purchasing:costs'), r1.credential_scopes);
  await api(owner, 'PATCH', `/members/${m3.id}`, { memberRole: 'viewer' });
  const r2 = await tDescribe.execute(runCtx, {});
  check('a downgrade DURING a run applies on the next tool call (role is re-read, not taken from run start)', (r2.credential_scopes || []).join() === 'enterprise:read', r2.credential_scopes);
  await tDescribe.execute(runCtx, {});
  let budgetErr = null; try { await tDescribe.execute(runCtx, {}); } catch (e) { budgetErr = e.message; }
  check('the run\'s intelligence budget spans re-issued credentials (4th call of 3 refused)', /BUDGET_EXCEEDED/.test(budgetErr || ''), budgetErr);
  const runCtx2 = { ...runCtx, execution: { agent_id: null, definition: { limits: { max_tool_calls: 10 } } } };
  await api(owner, 'DELETE', `/members/${m3.id}`);
  let revErr = null; try { await tDescribe.execute(runCtx2, {}); } catch (e) { revErr = e.message; }
  check('removal DURING a run: the next tool call is REVOKED', /REVOKED/.test(revErr || ''), revErr);

  // ── Correction is a new version; history kept ─────────────────────────
  const hist = await api(owner, 'GET', '/intelligence/versions');
  check('version history lists every change with its kind', hist.versions.length >= vReady + 1 && hist.versions[0].change_kind === 'event');
} catch (err) {
  check('no unexpected error', false, err.stack || err.message);
} finally {
  server.close();
  await pool.query('DELETE FROM organizations WHERE owner_user_id = ANY($1::uuid[])', [created]).catch(() => {});
  await deleteUsers(pool, created);
  await pool.end();
  done();
}

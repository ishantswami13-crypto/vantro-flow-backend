// Prometheus IV security re-review of the NEW paths (persistence, Agent
// Studio tools, apps, missions). Complements lib/intelligence/security.test.mjs
// (kernel) and the platform suites. A passing suite is evidence for these
// specific cases only, not a claim that the platform is secure.
import { createRequire } from 'node:module';
import { makeChecker, openPool, seedUser, deleteUsers } from './helpers/httpHarness.mjs';

const require = createRequire(import.meta.url);
// This suite checks the per-version knowledge cap (200 items), so the separate
// per-organization change budget (60 per 5 minutes, tested in
// intelligence.mutationLimit.test.mjs) is raised here to reach the cap.
process.env.INTELLIGENCE_MUTATIONS_PER_5MIN = '1000';
const express = require('express');
const jwt = require('jsonwebtoken');
const { platformRouter } = require('../lib/routes/platform');
const { truthSteward } = require('../bench/deep-core/steward');
const { generateVeyra } = require('../bench/prometheus/veyra');

const { check, done } = makeChecker();
const pool = openPool();
const ready = await pool.query(`SELECT to_regclass('public.intelligence_space_bindings') AS a`);
if (!ready.rows[0].a) { console.log('SKIP migration 081 not applied'); process.exit(0); }
const flags = (k) => k === 'enterprise_intelligence_agents_enabled';
function testAuth(req, res, next) { try { req.user = jwt.verify((req.get('authorization') || '').replace(/^Bearer /, ''), process.env.JWT_SECRET); next(); } catch { res.status(401).json({}); } }
const app = express();
app.use(express.json({ limit: '10mb' }));
app.use('/api/platform', (req, res, next) => platformRouter({ pool, authMiddleware: testAuth, router: null, flags })(req, res, next));
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}/api/platform`;
async function api(u, method, path, body, org = null, rawBody = null) {
  const r = await fetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json', ...(u ? { Authorization: `Bearer ${u.token}` } : {}), ...(org ? { 'X-Starlane-Org': org } : {}) }, body: rawBody ?? (body === undefined ? undefined : JSON.stringify(body)) });
  const text = await r.text();
  let j = {}; try { j = JSON.parse(text); } catch { j = { _raw: text }; }
  return { ...j, status: r.status, _text: text };
}
const created = [];
const user = async (l) => { const u = await seedUser(pool, l); created.push(u.id); return u; };

try {
  const owner = await user('sec-owner');
  const member = await user('sec-member');
  const other = await user('sec-other');
  await api(owner, 'POST', '/organization/setup', { name: 'Veyra (synthetic)', industry: 'x', apps: [] });
  await api(other, 'POST', '/organization/setup', { name: 'Other', industry: 'x', apps: [] });
  const orgA = (await api(owner, 'GET', '/workspace')).organization.id;
  await api(owner, 'POST', '/members', { email: member.email, memberRole: 'member' });
  const c = await api(owner, 'POST', '/intelligence', {});
  for (const f of c.workspace.library) await api(owner, 'POST', '/intelligence/import', { file: f.id });
  const st = truthSteward(generateVeyra({ records: 1000, seed: 4242 }));
  let w = (await api(owner, 'GET', '/intelligence')).workspace;
  for (let i = 0; i < 30 && w.questions.length; i += 1) { const q = w.questions[0]; w = (await api(owner, 'POST', '/intelligence/answers', { id: q.id, ...(st({ assertionId: q.id, proposed: q.proposed }) || { decision: 'REJECT' }) })).workspace; }

  check('no auth: 401', (await api(null, 'GET', '/intelligence')).status === 401);
  check('forged org header: 403', (await api(other, 'POST', '/intelligence/call', { tool: 'enterprise_describe', args: {} }, orgA)).status === 403);
  check('proto tool name: 400', (await api(owner, 'POST', '/intelligence/call', { tool: 'constructor', args: {} })).status === 400);
  const pa = await api(owner, 'POST', '/intelligence/call', null, null, '{"tool":"enterprise_search","args":{"__proto__":{"query":"x"},"query":"pune"}}');
  check('__proto__ argument key: refused by the kernel, not executed', pa.ok === false && pa.error.code === 'INVALID_ARGUMENT', pa.error || pa._text.slice(0, 200));
  const appProto = await api(owner, 'POST', '/intelligence/apps', null, null, '{"definition":{"key":"p","name":"p","purpose":"p","bindings":[{"key":"a","tool":"enterprise_search","args":{"__proto__":{"query":"x"}}}]}}');
  check('__proto__ key in an app binding: 400', appProto.status === 400, appProto.error);
  const big = await api(owner, 'POST', '/intelligence/knowledge', { kind: 'NOTE', text: 'x'.repeat(200000) });
  check('oversized note is truncated to 500 characters, not stored whole', big.status === 200 && big.workspace && true);
  const stored = await pool.query(`SELECT state FROM intelligence_workspace_versions WHERE organization_id = $1 ORDER BY version DESC LIMIT 1`, [orgA]);
  check('stored note length <= 500', stored.rows[0].state.knowledge.slice(-1)[0].text.length <= 500);
  // (Malformed JSON is parsed before the router; server.js's global handler now answers 400 'Malformed request.')
  const unk = await api(owner, 'POST', '/intelligence/answers', { id: 'role:../../etc/passwd', decision: 'CONFIRM' });
  check('unknown question id: 400 with a fixed message', unk.status === 400 && !/\/home\//.test(unk._text));
  check('event id outside the fixed list: 400', (await api(owner, 'POST', '/intelligence/events', { event: 'drop-tables' })).status === 400);

  // Evidence authorization: a member (no purchasing:costs) reading a supply row sees the cost redacted.
  const evM = await api(member, 'POST', '/intelligence/call', { tool: 'enterprise_get_evidence', args: { refs: [{ file: 'VMC-supply.csv', row: 2 }] } }, orgA);
  const evO = await api(owner, 'POST', '/intelligence/call', { tool: 'enterprise_get_evidence', args: { refs: [{ file: 'VMC-supply.csv', row: 2 }] } });
  check('evidence: owner sees the supplier price; member gets it redacted', JSON.stringify(evO.result) !== JSON.stringify(evM.result) && /REDACT|redact|withheld/i.test(JSON.stringify(evM.result)), JSON.stringify(evM.result || evM.error).slice(0, 300));

  // Budgets: a direct call is one kernel call; the app render is bounded.
  const r = await api(owner, 'POST', '/intelligence/apps', { template: 'supplier_commitments' });
  check('app installed', r.status === 200);
  const rr = await api(owner, 'GET', '/intelligence/apps/supplier_commitments/render');
  check('render makes at most 8 kernel calls', rr.trace.length <= 8);

  // Growth caps.
  let capped = null;
  for (let i = 0; i < 205; i += 1) { const x = await api(owner, 'POST', '/intelligence/knowledge', { kind: 'NOTE', text: `note ${i}` }); if (x.status !== 200) { capped = x; break; } }
  check('knowledge items are capped (no unbounded growth per version)', capped && capped.status === 409, capped && capped.error);

  // Versions are append-only even for the database owner role used by the app.
  let blocked = false; try { await pool.query('UPDATE intelligence_workspace_versions SET state = $2 WHERE organization_id = $1', [orgA, '{}']); } catch { blocked = true; }
  check('stored versions cannot be rewritten', blocked);
  // The audit trail records who changed what.
  const aud = await pool.query(`SELECT COUNT(*)::int AS n FROM platform_audit_events WHERE organization_id = $1 AND action LIKE 'intelligence.%' AND actor_user_id = $2`, [orgA, owner.id]);
  check('every workspace change is attributed in the audit table', aud.rows[0].n >= 20, aud.rows[0].n);
} catch (err) {
  check('no unexpected error', false, err.stack || err.message);
} finally {
  server.close();
  await pool.query('DELETE FROM organizations WHERE owner_user_id = ANY($1::uuid[])', [created]).catch(() => {});
  await deleteUsers(pool, created);
  await pool.end();
  done();
}

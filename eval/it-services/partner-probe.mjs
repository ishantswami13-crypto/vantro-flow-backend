// Partner distribution probe: what an IT consultancy deploying Starlane for
// several of its own customers can do TODAY with the existing platform.
//
// Measures the real /api/platform router on a real Postgres. Synthetic users
// on the reserved .invalid domain. No model, no external host.
//
//   PGSSLMODE=disable DATABASE_URL=postgres://... JWT_SECRET=... node eval/it-services/partner-probe.mjs
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openPool, seedUser, deleteUsers } from '../../tests/helpers/httpHarness.mjs';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const dbHost = new URL(process.env.DATABASE_URL || 'postgres://x@127.0.0.1/x').hostname;
if (!['127.0.0.1', 'localhost', '::1'].includes(dbHost) && process.env.EVAL_ALLOW_REMOTE_DB !== '1') { console.error('Refusing a non-local database.'); process.exit(2); }
process.env.OUTBOUND_CREDENTIALS_KEY = process.env.OUTBOUND_CREDENTIALS_KEY || randomBytes(32).toString('hex');
const express = require('express');
const jwt = require('jsonwebtoken');
const { platformRouter } = require('../../lib/routes/platform');
const { ROLES, PERMISSIONS } = require('../../lib/platform/roles');

const pool = openPool();
const results = [];
const probe = (requirement, name, observed, status, detail = null) => {
  results.push({ requirement, name, observed, status, detail });
  console.log(`  [${status}] ${requirement}: ${name} — ${observed}`);
};

function testAuth(req, res, next) {
  try { req.user = jwt.verify((req.get('authorization') || '').replace(/^Bearer /, ''), process.env.JWT_SECRET); next(); } catch { res.status(401).json({ error: 'auth' }); }
}
const app = express();
app.use(express.json({ limit: '5mb' }));
app.use('/api/platform', platformRouter({ pool, authMiddleware: testAuth, router: null }));
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}/api/platform`;
async function api(u, method, p, body, org = null) {
  const r = await fetch(`${base}${p}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${u.token}`, ...(org ? { 'X-Starlane-Org': org } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {};
  try { j = await r.json(); } catch { /* empty */ }
  return { ...j, bodyStatus: j.status, status: r.status };
}
const users = [];
const mk = async (l) => { const u = await seedUser(pool, l); users.push(u.id); return u; };

try {
  // A consultancy (partner) and two of its customers, each its own organization.
  const partner = await mk('partner-consultant');
  const custA = await mk('customer-a-owner');
  const custB = await mk('customer-b-owner');
  const custC = await mk('customer-c-owner');
  await api(partner, 'POST', '/organization/setup', { name: 'Consultancy (synthetic)', industry: 'IT services', apps: [] });
  await api(custA, 'POST', '/organization/setup', { name: 'Customer A (synthetic)', industry: 'Logistics', apps: ['finance'] });
  await api(custB, 'POST', '/organization/setup', { name: 'Customer B (synthetic)', industry: 'Insurance', apps: [] });
  await api(custC, 'POST', '/organization/setup', { name: 'Customer C (synthetic)', industry: 'Retail', apps: [] });
  const orgA = (await api(custA, 'GET', '/workspace')).organization.id;
  const orgB = (await api(custB, 'GET', '/workspace')).organization.id;
  const orgC = (await api(custC, 'GET', '/workspace')).organization.id;

  console.log('\nOrganization isolation and partner access');
  await api(custA, 'POST', '/members', { email: partner.email, memberRole: 'admin' });
  await api(custB, 'POST', '/members', { email: partner.email, memberRole: 'admin' });
  const ws = await api(partner, 'GET', '/workspace');
  probe('isolation', 'one consultant login reaches several customer organizations', `${(ws.organizations || []).length} organizations listed for the consultant`, (ws.organizations || []).length === 3 ? 'EXISTS' : 'GAP', ws.organizations?.map((o) => o.role));
  probe('isolation', 'consultant cannot enter a customer that did not invite them', `status ${(await api(partner, 'GET', '/workspace', undefined, orgC)).status}`, (await api(partner, 'GET', '/workspace', undefined, orgC)).code === 'NOT_A_MEMBER' ? 'EXISTS' : 'GAP');
  const colA = await api(partner, 'POST', '/knowledge/collections', { name: 'Runbook', scope: 'organization' }, orgA);
  await api(partner, 'POST', `/knowledge/collections/${colA.id}/documents`, { title: 'Customer A runbook', content: 'Customer A escalation matrix and confidential margins.' }, orgA);
  const leak = await api(partner, 'GET', '/knowledge/search?q=escalation', undefined, orgB);
  probe('isolation', "customer A's knowledge is invisible when the consultant works in customer B", `${(leak.results || []).length} results in B`, (leak.results || []).length === 0 ? 'EXISTS' : 'GAP');

  console.log('\nPartner permissions');
  probe('permissions', 'role model', `fixed roles ${ROLES.join(' < ')}; ${Object.keys(PERMISSIONS).length} permissions, each tied to a minimum role; no custom or partner role`, 'PARTIAL', { roles: ROLES });
  const removeOwner = await api(partner, 'DELETE', `/members/${custA.id}`, undefined, orgA);
  probe('permissions', 'consultant (admin) cannot remove the customer owner', `status ${removeOwner.status}`, removeOwner.status === 403 ? 'EXISTS' : 'GAP');
  const priv = await api(partner, 'GET', '/privacy/export?scope=organization', undefined, orgA);
  probe('permissions', 'consultant (admin) cannot export all customer data (owner only)', `status ${priv.status}`, priv.status === 403 ? 'EXISTS' : 'GAP');
  const audit = await api(custA, 'GET', '/audit');
  const byPartner = (audit.events || audit.items || []).filter((e) => (e.actorUserId || e.actor_user_id) === partner.id);
  probe('permissions', 'customer owner sees what the consultant did in the audit log', `${byPartner.length} audit events attributed to the consultant`, byPartner.length > 0 ? 'EXISTS' : 'GAP', byPartner.slice(0, 3).map((e) => e.action));
  const kick = await api(custA, 'DELETE', `/members/${partner.id}`);
  const after = await api(partner, 'GET', '/workspace', undefined, orgA);
  probe('permissions', 'customer owner can revoke the consultant at any time', `remove ${kick.status}, then consultant gets ${after.code || after.status}`, after.code === 'NOT_A_MEMBER' ? 'EXISTS' : 'GAP');
  await api(custA, 'POST', '/members', { email: partner.email, memberRole: 'admin' });
  probe('permissions', 'time-boxed or scoped partner access (e.g. 30 days, Agents only, no finance)', 'not modelled: membership has a role, no expiry, no scope', 'GAP');

  console.log('\nReusable configuration and templates');
  const tmpl = await api(partner, 'GET', '/templates', undefined, orgA);
  probe('templates', 'built-in agent templates', `${(tmpl.templates || []).length} built-in templates (code, same for every organization)`, 'PARTIAL', (tmpl.templates || []).map((t) => t.key));
  const fac = await api(partner, 'GET', '/factory', undefined, orgA);
  probe('templates', 'built-in agent packs (factory)', `${(fac.packs || []).length} packs`, 'PARTIAL', (fac.packs || []).map((p) => p.key));
  const def = { name: 'Delivery risk reviewer', objective: 'Review open P1 blockers and SLA breaches every Monday.', tools: [{ key: 'knowledge.search' }], knowledge: { collection_ids: [colA.id] } };
  const agA = await api(partner, 'POST', '/agents', { definition: def, visibility: 'organization' }, orgA);
  const got = await api(partner, 'GET', `/agents/${agA.id}`, undefined, orgA);
  const copy = await api(partner, 'POST', '/agents', { definition: got.agent?.definition || def, visibility: 'organization' }, orgB);
  probe('templates', 'copy a configured agent from customer A to customer B', copy.status < 300 ? `copied by hand through the API (status ${copy.status}); no export/import or partner template library` : `refused (${copy.status} ${copy.code || copy.error || ''}): the definition carries customer A's knowledge collection id`, copy.status < 300 ? 'PARTIAL' : 'GAP', { status: copy.status, code: copy.code, error: copy.error });
  probe('templates', 'versioned template that updates every customer that installed it', 'agent versions exist per organization only (platform_agent_versions); nothing links copies across organizations', 'GAP');
  probe('templates', 'workflow templates', 'lib/domain/os/workflowTemplates.js and custom workflows are keyed by user_id (finance OS), not by organization, and are not shareable', 'GAP');

  console.log('\nDeployment controls');
  const pol = await api(partner, 'PUT', '/policies', { disabledTools: ['apps.act', 'connections.http_request'], dailyExecutionLimit: 50 }, orgA);
  probe('deployment', 'per-customer tool switches and run limits', pol.status === 200 ? 'organization policy: disabledTools, maxConcurrentExecutions, dailyExecutionLimit, default approver role' : `status ${pol.status}`, pol.status === 200 ? 'EXISTS' : 'GAP', pol.policy || pol);
  const apps = await api(partner, 'GET', '/apps', undefined, orgA);
  probe('deployment', 'per-customer application switches', `apps per organization: ${(apps.apps || []).map((a) => `${a.key}:${a.status}`).join(', ')}`, 'EXISTS');
  const flagsSrc = fs.readFileSync(path.join(HERE, '../../lib/featureFlags.js'), 'utf8');
  probe('deployment', 'feature flags per customer (staged rollout, pilot-only features)', /function isEnabled\(flag\)\s*\{\s*return FLAGS\[flag\] === true;/.test(flagsSrc) ? 'isEnabled(flag) reads one server-wide value from the environment; no organization argument' : 'see lib/featureFlags.js', 'GAP');
  probe('deployment', 'dedicated deployment / data region per customer', 'one backend service and one database for all organizations (railway.toml, lib/db/pg.js); lib/routes/region.js is a locale/currency setting, not data placement', 'GAP');

  console.log('\nUsage accounting');
  const usage = await api(partner, 'GET', '/usage', undefined, orgA);
  probe('usage', 'per-customer usage (runs, tokens per model, cost when prices are set)', usage.status === 200 ? `GET /usage per organization: ${Object.keys(usage).filter((k) => !['status', 'bodyStatus'].includes(k)).join(', ')}` : `status ${usage.status}`, usage.status === 200 ? 'EXISTS' : 'GAP');
  probe('usage', 'one view of usage across all customers a partner manages', 'none: usage is read one organization at a time, and only by its admins', 'GAP');
  probe('usage', 'invoiceable usage export (per customer, per month, with rates)', 'none: cost is shown only when an admin enters model prices; no metering of runs, connector calls or seats for billing', 'GAP');
  probe('usage', 'Ask Starlane and legacy finance AI usage per organization', 'ai_usage rows are keyed by user_id, not organization_id', 'PARTIAL');
} catch (err) {
  console.error(err);
  probe('harness', 'probe ran to the end', String(err.message || err), 'ERROR');
} finally {
  server.close();
  await deleteUsers(pool, users);
  await pool.end();
}
fs.mkdirSync(path.join(HERE, 'reports'), { recursive: true });
fs.writeFileSync(path.join(HERE, 'reports', 'partner-probe.json'), JSON.stringify(results, null, 2));
const md = ['# Partner distribution probe (what exists today)', '', '| Requirement | Probe | Observed | Status |', '|---|---|---|---|', ...results.map((r) => `| ${r.requirement} | ${r.name} | ${String(r.observed).replace(/\|/g, '/')} | ${r.status} |`)];
fs.writeFileSync(path.join(HERE, 'reports', 'partner-probe.md'), md.join('\n') + '\n');
console.log(`\n${results.length} probes. Report: eval/it-services/reports/partner-probe.md`);

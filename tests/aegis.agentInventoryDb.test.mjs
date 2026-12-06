// Aegis Intelligence: the Starlane part of the agent and credential
// inventory, read from a real Postgres (migrations 072, 075), and the review
// rules run over it.
//
// Proves: the reader returns metadata only (no stored ciphertext or value),
// rotation dates come from the credential-rotation audit events, per-
// connection usage comes from the connector call log, another
// organization's identities never appear, and the agent rules fire on the
// real tool grants.
//
// Synthetic tenants on .invalid. Run: DATABASE_URL=... JWT_SECRET=... node tests/aegis.agentInventoryDb.test.mjs
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import { makeChecker, openPool, seedUser, deleteUsers } from './helpers/httpHarness.mjs';

const require = createRequire(import.meta.url);
process.env.OUTBOUND_CREDENTIALS_KEY = process.env.OUTBOUND_CREDENTIALS_KEY || randomBytes(32).toString('hex');
const store = require('../lib/platform/connectors/store');
const agents = require('../lib/platform/agents');
const { readStarlane } = require('../lib/aegis/intel/inventory');
const { detect } = require('../lib/aegis/intel/detectors');
const guard = require('../lib/aegis/intel/secretGuard');

const { check, done } = makeChecker();
const pool = openPool();
const ready = await pool.query(`SELECT to_regclass('public.platform_app_connections') AS t`);
if (!ready.rows[0].t) { console.log('SKIP migration 075 not applied'); process.exit(0); }

const SPEC = (base) => JSON.stringify({ openapi: '3.0.0', info: { title: 'CRM (synthetic)', version: '1' }, servers: [{ url: base }], paths: { '/c': { get: { operationId: 'list' }, post: { operationId: 'create' } } } });
const users = [];
async function org(label) {
  const u = await seedUser(pool, label); users.push(u.id);
  const o = (await pool.query(`INSERT INTO organizations (owner_user_id, display_name) VALUES ($1, $2) RETURNING id`, [u.id, `${label} (synthetic)`])).rows[0];
  await pool.query(`INSERT INTO organization_members (organization_id, user_id, role) VALUES ($1, $2, 'owner')`, [o.id, u.id]);
  return { user: u, org: { id: o.id, ownerUserId: u.id, role: 'owner' } };
}

try {
  const A = await org('aegis-inv-a');
  const B = await org('aegis-inv-b');
  const KEY = `canary_${randomBytes(12).toString('hex')}`;
  const crm = await store.createFromSpec(pool, A.org, A.user.id, { name: 'CRM API', spec: SPEC('https://crm.example.invalid/v1'), auth: { type: 'api_key', in: 'header', name: 'X-API-Key', secret: KEY } });
  const ro = await store.createFromSpec(pool, A.org, A.user.id, { name: 'CRM read-only', spec: SPEC('https://crm.example.invalid/v1'), readOnly: true, auth: { type: 'bearer', secret: `${KEY}_ro` } });
  await store.createFromSpec(pool, B.org, B.user.id, { name: 'Other tenant CRM', spec: SPEC('https://crm.example.invalid/v1'), auth: { type: 'bearer', secret: 'other-tenant-secret-123' } });
  // Age the CRM credential, record a rotation for the read-only one, and log usage.
  await pool.query(`UPDATE platform_app_connections SET created_at = NOW() - INTERVAL '400 days' WHERE id = $1`, [crm.id]);
  await pool.query(`UPDATE platform_app_connections SET created_at = NOW() - INTERVAL '400 days' WHERE id = $1`, [ro.id]);
  await store.setCredentials(pool, A.org, A.user.id, ro.id, { secret: `${KEY}_ro2` });
  for (let i = 0; i < 3; i += 1) {
    await pool.query(`INSERT INTO platform_connector_calls (organization_id, connection_id, operation_id, method, risk, actor_kind, ok) VALUES ($1, $2, 'list', 'GET', 'read', 'agent', true)`, [A.org.id, crm.id]);
  }
  // An agent with apps.read + apps.act (published version simulated: the
  // publish flow needs a completed test run, which needs a model).
  const ag = await agents.create(pool, A.org, A.user.id, { definition: { name: 'Ops copilot', objective: 'Help with operations.', tools: ['apps.read', { key: 'apps.act' }] } });
  const def = (await pool.query('SELECT draft_definition, draft_checksum FROM platform_agents WHERE id = $1', [ag.id])).rows[0];
  await pool.query(`INSERT INTO platform_agent_versions (organization_id, agent_id, version, definition, checksum) VALUES ($1, $2, 1, $3, $4)`, [A.org.id, ag.id, def.draft_definition, def.draft_checksum]);
  await pool.query(`UPDATE platform_agents SET published_version = 1, status = 'active' WHERE id = $1`, [ag.id]);

  const inv = await readStarlane(pool, A.org.id);
  const stored = (await pool.query('SELECT credentials_enc FROM platform_app_connections WHERE organization_id = $1', [A.org.id])).rows.map((r) => r.credentials_enc);
  const json = JSON.stringify(inv);
  check('inventory lists this organization\'s 2 connections and 1 agent', inv.length === 3, inv.map((i) => i.id));
  check('no other organization\'s identity appears', !json.includes('Other tenant CRM') && !json.includes('other-tenant-secret'));
  check('no credential value in the inventory', !guard.findSecrets(inv, { known: guard.knownValues(KEY, `${KEY}_ro`, `${KEY}_ro2`) }).includes('known_credential'));
  check('no stored ciphertext in the inventory', stored.every((c) => !json.includes(c)) && !/"v1:|sl2:/.test(json));
  const crmIdn = inv.find((i) => i.name === 'CRM API');
  const roIdn = inv.find((i) => i.name === 'CRM read-only');
  check('rotation date comes from the rotation audit event', roIdn.credential.lastRotatedAt > crmIdn.credential.lastRotatedAt && Date.now() - new Date(roIdn.credential.lastRotatedAt) < 3600000, [roIdn.credential, crmIdn.credential]);
  check('usage comes from the connector call log', crmIdn.usage.readCalls === 3 && crmIdn.usage.writeCalls === 0);
  const agIdn = inv.find((i) => i.kind === 'agent');
  check('agent reach covers every active connection', agIdn.reach.length === 2 && agIdn.tools.find((t) => t.key === 'apps.act').requires_approval === true);

  const { findings, gaps } = detect(inv);
  const rules = findings.map((f) => `${f.rule}|${f.asset.name}`).sort();
  check('CRM API: overdue rotation and unused write', rules.includes('rotation.overdue|CRM API') && rules.includes('scope.unused_write|CRM API'), rules);
  check('rotated read-only connection: no rotation finding', !rules.includes('rotation.overdue|CRM read-only'), rules);
  check('agent runs as its own principal (no shared-identity finding); unscoped reach fires (high, approval-gated)', agIdn.runsAs === `agent:${ag.id}` && !rules.includes('agent.shared_human_identity|Ops copilot') && findings.some((f) => f.rule === 'agent.unscoped_connector_reach' && f.severity === 'high' && f.priority.factors.some((x) => /approval gate/.test(x.factor))), rules);
  check('no gaps for Starlane identities (usage is known)', gaps.length === 0, gaps);
} finally {
  await deleteUsers(pool, users);
  await pool.end();
  done();
}

#!/usr/bin/env node
// Operation Nexus quick start / demo. ONE command, cross-platform (Windows,
// macOS, Linux). LOCAL Postgres and SYNTHETIC data only; no model is called
// (the "agent" here is a scripted MCP client, labelled as such).
//
//   DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/starlane_dev node scripts/migrate.js
//   DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/starlane_dev node scripts/nexus-demo.mjs
//
// What it does, timing each step:
//   1. starts the Starlane platform API in this process (loopback only)
//   2. creates a synthetic company workspace (Veyra Motion Controls, fictional)
//      and confirms its meanings, the way a founder does in the product
//   3. starts the read-only MCP server over that workspace, as a separate
//      process, and connects an authorized client (official MCP SDK, stdio)
//   4. discovers the tools, finds the supplier delay, sizes it, prepares a decision
//   5. retrieves the evidence rows
//   6. an authorized person applies a business change through the platform API
//   7. the old decision comes back STALE; the client gets fresh intelligence
//      and a revised decision
// It also writes nexus-demo-mcp.json: a config to connect your own MCP client
// (Claude Desktop, Claude Code or any MCP client) to the same workspace.
import { createRequire } from 'node:module';
import { randomUUID, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(ROOT, 'package.json'));
const T0 = Date.now();
const step = (n, s) => console.log(`\n[${((Date.now() - T0) / 1000).toFixed(1)}s] ${n}. ${s}`);
const show = (k, v) => console.log(`     ${k}: ${v}`);

if (process.env.NODE_ENV === 'production') { console.error('nexus-demo refuses NODE_ENV=production'); process.exit(2); }
let host = ''; try { host = new URL(process.env.DATABASE_URL || '').hostname; } catch { /* invalid */ }
if (!['127.0.0.1', 'localhost', '::1'].includes(host)) { console.error('Set DATABASE_URL to a LOCAL Postgres (host 127.0.0.1 or localhost). See docs/prometheus/NEXUS-QUICKSTART.md'); process.exit(2); }
process.env.PGSSLMODE = process.env.PGSSLMODE || 'disable';
process.env.JWT_SECRET = process.env.JWT_SECRET || randomBytes(24).toString('hex'); // this process only
process.env.FEATURE_ENTERPRISE_INTELLIGENCE_AGENTS_ENABLED = 'true';

const express = require('express');
const jwt = require('jsonwebtoken');
const { Pool } = require('pg');
const { platformRouter } = require('./lib/routes/platform');
const { withDeterministicPlanner } = require('./lib/intelligence/plannerRouter');
const mcpRequire = createRequire(path.join(ROOT, 'mcp/enterprise-intelligence/package.json'));
let Client; let StdioClientTransport;
try {
  ({ Client } = mcpRequire('@modelcontextprotocol/sdk/client/index.js'));
  ({ StdioClientTransport } = mcpRequire('@modelcontextprotocol/sdk/client/stdio.js'));
} catch { console.error('Install the MCP server first: cd mcp/enterprise-intelligence && npm ci'); process.exit(2); }

const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: false });
const ok = await pool.query(`SELECT to_regclass('public.intelligence_workspace_versions') AS t`).catch((e) => { console.error(`Cannot reach the local Postgres: ${e.message}`); process.exit(2); });
if (!ok.rows[0].t) { console.error('Run the migrations first: node scripts/migrate.js'); process.exit(2); }

step(1, 'Start the Starlane platform API (loopback only)');
const noModel = { health: () => ({ configured: [], preferred: null, providers: [], models: [] }), session: () => { const e = new Error('No AI model'); e.code = 'NO_PROVIDER'; throw e; } };
const auth = (req, res, next) => { try { req.user = jwt.verify((req.get('authorization') || '').replace(/^Bearer /, ''), process.env.JWT_SECRET); next(); } catch { res.status(401).json({ error: 'auth' }); } };
const app = express(); app.use(express.json({ limit: '1mb' }));
app.use('/api/platform', platformRouter({ pool, authMiddleware: auth, router: withDeterministicPlanner(noModel), flags: (k) => k === 'enterprise_intelligence_agents_enabled' }));
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}/api/platform`;
const api = async (u, method, p, body) => { const r = await fetch(`${base}${p}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${u.token}` }, body: body === undefined ? undefined : JSON.stringify(body) }); return { ...(await r.json().catch(() => ({}))), status: r.status }; };
show('API', base);

step(2, 'Create a synthetic company and confirm what its exports mean');
const id = randomUUID();
const email = `founder-${id.slice(0, 8)}@demo.starlane.invalid`;
await pool.query(`INSERT INTO users (id, email, password_hash, business_name, created_at) VALUES ($1, $2, 'local-demo', 'Veyra Motion Controls (synthetic)', NOW())`, [id, email]);
const founder = { id, token: jwt.sign({ userId: id, email }, process.env.JWT_SECRET, { expiresIn: '1h' }) };
await api(founder, 'POST', '/organization/setup', { name: 'Veyra Motion Controls (synthetic)', industry: 'Manufacturing', apps: [] });
const orgId = (await api(founder, 'GET', '/workspace')).organization.id;
const c0 = await api(founder, 'POST', '/intelligence', {});
for (const f of c0.workspace.library) await api(founder, 'POST', '/intelligence/import', { file: f.id });
let w = (await api(founder, 'GET', '/intelligence')).workspace;
show('imported', `${w.files ? w.files.length : c0.workspace.library.length} files; ${w.questions.length} questions for a person`);
for (let i = 0; w.questions.length && i < 20; i++) { const q = w.questions[0]; console.log(`     person confirms: ${q.text}`); w = (await api(founder, 'POST', '/intelligence/answers', { id: q.id, decision: 'CONFIRM' })).workspace; }
show('workspace', `version ${w.version}, ${w.status}, digest ${w.digest}`);

step(3, 'Start the read-only MCP server over this workspace and connect an authorized client');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'starlane-nexus-'));
const principal = path.join(tmp, 'agent.json');
fs.writeFileSync(principal, JSON.stringify({ agent_id: 'agent:demo-analyst', on_behalf_of_user_id: founder.id, scopes: ['enterprise:read', 'sales:values', 'receivables:read', 'purchasing:costs', 'decisions:prepare'], budget: { max_calls: 100 } }, null, 1));
const serverEnv = { STARLANE_EI_WORKSPACE: `org:${orgId}`, STARLANE_EI_PRINCIPAL: principal, STARLANE_EI_AUDIT: path.join(tmp, 'audit.jsonl'), DATABASE_URL: process.env.DATABASE_URL, PGSSLMODE: 'disable' };
const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(ROOT, 'mcp/enterprise-intelligence/server.js')], env: { ...process.env, ...serverEnv }, stderr: 'ignore' });
const client = new Client({ name: 'nexus-demo (scripted, no model)', version: '1.0.0' });
await client.connect(transport);
const cfgFile = path.join(process.cwd(), 'nexus-demo-mcp.json');
fs.writeFileSync(cfgFile, JSON.stringify({ mcpServers: { starlane: { command: 'node', args: [path.join(ROOT, 'mcp/enterprise-intelligence/server.js')], env: serverEnv } } }, null, 1));
const call = async (tool, args = {}) => { const r = await client.callTool({ name: tool, arguments: args }); return r.isError ? { ok: false, error: r.structuredContent.error } : { ok: true, r: r.structuredContent }; };
const tools = await client.listTools();
show('tools', `${tools.tools.length} read-only: ${tools.tools.map((t) => t.name.replace('enterprise_', '')).join(', ')}`);
show('your own client', `config written to ${cfgFile} (keep the database running)`);

step(4, 'Business intelligence task: supplier delay -> affected commitments -> decision');
const ex = (await call('enterprise_detect_exceptions', { types: ['COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY'] })).r;
const e1 = ex.exceptions[0];
show('found', `${e1.title} [${e1.id}, workspace v${ex.workspace_version}]`);
const a1 = (await call('enterprise_assess_exposure', { exception_id: e1.id })).r;
show('exposure (deterministic)', `INR ${a1.exposure.value_text} across ${a1.lines.length} order lines: ${a1.lines.map((l) => `${l.order_ref} ${l.customer}`).join('; ')}`);
const p1 = (await call('enterprise_prepare_decision', { exception_id: e1.id })).r.proposal;
show('decision', `${p1.id} ${p1.option} ${p1.status}; modelled cost INR ${p1.money.modelled_total_cost}; approvals: ${p1.approvals_required.join(' | ') || 'none'}`);

step(5, 'Retrieve the evidence behind it');
const ev = (await call('enterprise_get_evidence', { refs: e1.evidence_refs.slice(0, 2), workspace_digest: ex.workspace_digest })).r;
for (const row of ev.rows) show(`${row.file} row ${row.row}`, row.cells.filter((x) => x.meaning).map((x) => `${x.meaning}=${typeof x.cell === 'string' ? x.cell : JSON.stringify(x.cell)}`).join(', '));

step(6, 'An authorized person changes the business (platform API, not the agent)');
const evt = await api(founder, 'POST', '/intelligence/events', { event: 'supplier-delay-plus-6' });
show('applied', `${evt.workspace.last_change.note} -> workspace v${evt.version}`);

step(7, 'The old decision is refused; fresh intelligence and a revised decision');
const s = await call('enterprise_get_decision', { proposal_id: p1.id });
show('old decision', s.ok ? 'STILL CURRENT (unexpected)' : `${s.error.code}: prepared in v${s.error.detail.computed_in_version}, now v${s.error.detail.current_version}; changed: ${s.error.detail.changed}`);
const ex2 = (await call('enterprise_detect_exceptions', { types: ['COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY'] })).r;
const e2 = ex2.exceptions[0];
const a2 = (await call('enterprise_assess_exposure', { exception_id: e2.id })).r;
show('updated exposure', `INR ${a2.exposure.value_text} across ${a2.lines.length} lines (was ${a1.exposure.value_text}); ETA ${a1.event.to} -> ${a2.event.to}`);
const p2 = (await call('enterprise_prepare_decision', { exception_id: e2.id })).r.proposal;
show('revised decision', `${p2.id} ${p2.option} ${p2.status}; modelled cost INR ${p2.money.modelled_total_cost} (was ${p1.money.modelled_total_cost}); workspace v${ex2.workspace_version}`);

console.log(`\nDone in ${((Date.now() - T0) / 1000).toFixed(1)} s. Audit log: ${serverEnv.STARLANE_EI_AUDIT}`);
await client.close();
server.close();
await pool.end();

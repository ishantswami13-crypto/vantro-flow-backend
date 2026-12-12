#!/usr/bin/env node
'use strict';
// Starlane Enterprise Intelligence: read-only MCP server (Project Prometheus,
// Stage I). LOCAL stdio transport only. SYNTHETIC data only.
//
//   STARLANE_EI_DATASET=orvane:1000 \
//   STARLANE_EI_PRINCIPAL=./principals/analyst-full.json \
//   node mcp/enterprise-intelligence/server.js
//
// Environment:
//   STARLANE_EI_DATASET    orvane:<records>[:<seed>] | orvane-b:<records> | dir:<bench dataset>
//                          (no database, URL or arbitrary path is accepted)
//   STARLANE_EI_PRINCIPAL  JSON file: { agent_id, on_behalf_of, tenant_id, scopes[], budget{}, expires_at }
//   STARLANE_EI_REVOKED    optional JSON array of revoked agent_ids, re-read on every call
//   STARLANE_EI_AUDIT      optional JSONL path for the hash-chained audit log
//
//
// Versioned mode (Operation Nexus): instead of a static dataset, serve an
// organization's persisted, versioned intelligence workspace (migration 081),
// the same one the platform API, Agent Studio, Missions and Apps use. There is
// no second state engine: this process only READS the current version.
//
//   STARLANE_EI_WORKSPACE=org:<organization uuid>
//   STARLANE_EI_DATABASE_URL (preferred: a read-only role) or DATABASE_URL=postgres://...@127.0.0.1:5432/...   (loopback only; refused otherwise)
//   STARLANE_EI_PRINCIPAL  JSON file: { agent_id, on_behalf_of_user_id, scopes[] (a ceiling), budget{}, expires_at }
//
//   On every call: the current version is re-read (a change made through the
//   platform shows up on the next call; ids from older versions return
//   STALE), and the person's CURRENT membership role and team space are
//   re-read (a downgrade or removal takes effect on the next call). Effective
//   scopes = the principal's ceiling INTERSECTED with the role's scopes.
//
// There is no HTTP listener, no write tool, no credential, no connector.

// The MCP stdio transport owns stdout. Anything the backend logs goes to stderr.
console.log = (...a) => process.stderr.write(`${a.join(' ')}\n`);
console.info = console.log;

const fs = require('fs');
const path = require('path');
const { Server } = require('@modelcontextprotocol/sdk/server/index.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { ListToolsRequestSchema, CallToolRequestSchema } = require('@modelcontextprotocol/sdk/types.js');

const ROOT = path.join(__dirname, '../..');
const { specFor } = require(path.join(ROOT, 'lib/intelligence/datasets'));
const { compileWorkspace } = require(path.join(ROOT, 'lib/intelligence/workspace'));
const { createGate } = require(path.join(ROOT, 'lib/intelligence/aegis'));
const { createKernel } = require(path.join(ROOT, 'lib/intelligence/tools'));
const { TOOLS, COMMON } = require(path.join(ROOT, 'lib/intelligence/contracts'));

function fail(msg) { process.stderr.write(`[starlane-ei] refusing to start: ${msg}\n`); process.exit(2); }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Versioned mode: { kernel, describeLine } over the persisted org workspace. */
async function versionedKernel(orgRef, principal) {
  const orgId = orgRef.slice(4);
  if (!UUID.test(orgId)) fail('STARLANE_EI_WORKSPACE must be org:<organization uuid>');
  let host = '';
  // Titan: prefer a dedicated READ-ONLY role (scripts/eval-env/setup-local.mjs) over the app's DATABASE_URL.
  const dbUrl = process.env.STARLANE_EI_DATABASE_URL || process.env.DATABASE_URL || '';
  try { host = new URL(dbUrl).hostname; } catch { /* invalid */ }
  if (!['127.0.0.1', 'localhost', '::1'].includes(host)) fail('versioned mode only reads a LOCAL Postgres (DATABASE_URL host must be 127.0.0.1 or localhost)');
  if (process.env.NODE_ENV === 'production') fail('versioned mode refuses NODE_ENV=production');
  if (!principal.on_behalf_of_user_id || !UUID.test(String(principal.on_behalf_of_user_id))) fail('principal.on_behalf_of_user_id (a member user id) is required in versioned mode');
  const { Pool } = require('pg');
  const ows = require(path.join(ROOT, 'lib/intelligence/orgWorkspaces'));
  const pool = new Pool({ connectionString: dbUrl, ssl: false, max: 2 });
  const userId = String(principal.on_behalf_of_user_id);
  let entry = await ows.open(pool, orgId);
  if (!entry || !entry.sb.revisions()) fail('that organization has no imported intelligence workspace');
  let authority = { revoked: true, reason: 'not resolved yet' };
  const gate = createGate({
    principal: { ...principal, on_behalf_of: `user:${userId}`, tenant_id: entry.sb.tenant },
    revocationFile: process.env.STARLANE_EI_REVOKED || null,
    auditFile: process.env.STARLANE_EI_AUDIT || null,
    authority: () => authority,
  });
  const src = {
    current: () => entry.sb.revisions().current(),
    retired: (id) => ows.sourceOf(entry).retired(id),
    version: () => entry.version,
    versionHistory: () => entry.history || [],
    historical: (d) => (entry.historical && entry.historical.get(d)) || null,
    // External agents cache context we cannot erase: a citation must name the
    // version it came from, or get_evidence refuses (no silent current-for-historical).
    requireEvidenceDigest: true,
  };
  const kernel = createKernel(src, gate);
  // Refresh version, membership and space, then call synchronously (no interleaving).
  async function call(name, args) {
    try {
      const next = await ows.open(pool, orgId);
      if (next && next.sb.revisions()) entry = next;
      const m = await pool.query('SELECT role FROM organization_members WHERE organization_id = $1 AND user_id = $2', [orgId, userId]);
      const role = m.rows[0] ? m.rows[0].role : null;
      if (!role) authority = { revoked: true, reason: 'the person this agent acts for is no longer a member of the organization' };
      else {
        const space = await ows.spaceFor(pool, orgId, userId, role);
        authority = { scopes: ows.scopesForRole(role), record_scope: space ? { attribute: space.attribute, values: space.values } : null };
      }
    } catch (e) {
      authority = { revoked: true, reason: 'authority could not be verified' }; // fail closed
      if (process.env.STARLANE_EI_DEBUG) process.stderr.write(`[ei] authority: ${e.stack}\n`);
    }
    try { if (name === 'enterprise_get_evidence' && args && typeof args.workspace_digest === 'string') await ows.loadHistorical(pool, orgId, entry, args.workspace_digest); } catch { /* not loadable: the kernel answers STALE */ }
    return kernel.call(name, args);
  }
  return { call, ws: src.current(), line: `org workspace v${entry.version}` };
}

async function main() {
  const source = process.env.STARLANE_EI_DATASET || 'orvane:1000';
  const versioned = process.env.STARLANE_EI_WORKSPACE || null;
  const pfile = process.env.STARLANE_EI_PRINCIPAL;
  if (!pfile) fail('STARLANE_EI_PRINCIPAL is required (the agent identity and its scopes)');
  let principal;
  try { principal = JSON.parse(fs.readFileSync(pfile, 'utf8')); } catch { fail('principal file unreadable'); }
  const t0 = Date.now();
  let call; let ws; let line = 'static snapshot';
  if (versioned) {
    if (!versioned.startsWith('org:')) fail('STARLANE_EI_WORKSPACE must be org:<organization uuid>');
    ({ call, ws, line } = await versionedKernel(versioned, principal));
  } else {
    ws = compileWorkspace(specFor(source, principal.tenant_id));
    const gate = createGate({ principal, revocationFile: process.env.STARLANE_EI_REVOKED || null, auditFile: process.env.STARLANE_EI_AUDIT || null });
    const kernel = createKernel(ws, gate);
    call = async (name, args) => kernel.call(name, args);
  }
  process.stderr.write(`[starlane-ei] ${line} ${ws.digest} (${ws.company}) ready in ${Date.now() - t0} ms; agent ${principal.agent_id}; scope ceiling ${principal.scopes.join(',')}\n`);

  const server = new Server(
    { name: 'starlane-enterprise-intelligence', version: '0.1.0-stage1' },
    {
      capabilities: { tools: {} },
      instructions: [
        'Read-only enterprise intelligence over one tenant\'s exports (SYNTHETIC data in this prototype).',
        versioned ? 'The business can change while you work: every result carries workspace_version and workspace_digest, and an id or proposal from an older version returns STALE. When that happens, discard the earlier conclusion and ask again.' : '',
        'Start with enterprise_describe, then enterprise_detect_exceptions. Ask for calculations (enterprise_assess_exposure, enterprise_compare_interventions) instead of computing money yourself.',
        COMMON.untrusted, COMMON.uncertainty, 'No tool sends, writes, approves or pays.',
      ].filter(Boolean).join(' '),
    },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: Object.entries(TOOLS).map(([name, t]) => ({
      name, title: t.title,
      description: `${t.description} Requires scopes: ${t.scopes.join(', ')}. Limits: ${t.limits}.`,
      inputSchema: t.input,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const { name, arguments: args } = req.params;
    const r = await call(name, args || {});
    if (!r.ok) return { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: r.error }) }], structuredContent: { error: r.error } };
    // Titan: STARLANE_EI_COMPACT=1 sends the text part losslessly compacted (structuredContent unchanged).
    const text = process.env.STARLANE_EI_COMPACT === '1' ? JSON.stringify(require(path.join(ROOT, 'lib/intelligence/compact')).compact({ result: r.result })) : JSON.stringify(r.result);
    return { content: [{ type: 'text', text }], structuredContent: r.result };
  });

  await server.connect(new StdioServerTransport());
}

main().catch(() => fail('startup error'));

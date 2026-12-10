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

async function main() {
  const source = process.env.STARLANE_EI_DATASET || 'orvane:1000';
  const pfile = process.env.STARLANE_EI_PRINCIPAL;
  if (!pfile) fail('STARLANE_EI_PRINCIPAL is required (the agent identity and its scopes)');
  let principal;
  try { principal = JSON.parse(fs.readFileSync(pfile, 'utf8')); } catch { fail('principal file unreadable'); }
  const t0 = Date.now();
  const ws = compileWorkspace(specFor(source, principal.tenant_id));
  const gate = createGate({ principal, revocationFile: process.env.STARLANE_EI_REVOKED || null, auditFile: process.env.STARLANE_EI_AUDIT || null });
  const kernel = createKernel(ws, gate);
  process.stderr.write(`[starlane-ei] workspace ${ws.digest} (${ws.company}) ready in ${Date.now() - t0} ms; agent ${principal.agent_id}; scopes ${principal.scopes.join(',')}\n`);

  const server = new Server(
    { name: 'starlane-enterprise-intelligence', version: '0.1.0-stage1' },
    {
      capabilities: { tools: {} },
      instructions: [
        'Read-only enterprise intelligence over one tenant\'s exports (SYNTHETIC data in this prototype).',
        'Start with enterprise_describe, then enterprise_detect_exceptions. Ask for calculations (enterprise_assess_exposure, enterprise_compare_interventions) instead of computing money yourself.',
        COMMON.untrusted, COMMON.uncertainty, 'No tool sends, writes, approves or pays.',
      ].join(' '),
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
    const r = kernel.call(name, args || {});
    if (!r.ok) return { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: r.error }) }], structuredContent: { error: r.error } };
    return { content: [{ type: 'text', text: JSON.stringify(r.result) }], structuredContent: r.result };
  });

  await server.connect(new StdioServerTransport());
}

main().catch(() => fail('startup error'));

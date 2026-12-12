#!/usr/bin/env node
'use strict';
// A SCRIPTED external agent (no language model) that asks Starlane for
// enterprise intelligence over MCP stdio, the way an LLM agent would: it
// never sees the raw exports, only what the tools return. Prints a
// transcript with the size of every answer.
//
//   node mcp/enterprise-intelligence/agent-demo.js                 # Orvane, 1,000 records
//   node mcp/enterprise-intelligence/agent-demo.js orvane:100000   # same questions, 100k
//   node mcp/enterprise-intelligence/agent-demo.js dir:kestrel-cells principals/kestrel-planner.json
//
// SYNTHETIC data. Nothing is sent, written or approved.

const path = require('path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');

const dataset = process.argv[2] || 'orvane:1000';
const principal = path.resolve(__dirname, process.argv[3] || 'principals/analyst-full.json');

async function main() {
  const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(__dirname, 'server.js')], env: { PATH: process.env.PATH, STARLANE_EI_DATASET: dataset, STARLANE_EI_PRINCIPAL: principal }, stderr: 'ignore' });
  const client = new Client({ name: 'scripted-external-agent', version: '0.1.0' });
  const t0 = Date.now();
  await client.connect(transport);
  const { tools } = await client.listTools();
  let bytes = Buffer.byteLength(JSON.stringify(tools));
  console.log(`Connected over stdio in ${Date.now() - t0} ms. Server: ${client.getServerVersion().name} ${client.getServerVersion().version}. ${tools.length} read-only tools (${bytes} bytes of tool definitions).\n`);
  const ask = async (why, name, args = {}) => {
    const t = Date.now();
    const r = await client.callTool({ name, arguments: args });
    const text = r.content[0].text;
    bytes += Buffer.byteLength(text);
    const body = JSON.parse(text);
    console.log(`AGENT: ${why}\n  -> ${name}(${JSON.stringify(args)})  ${Date.now() - t} ms, ${Buffer.byteLength(text)} bytes${r.isError ? '  ERROR' : ''}`);
    return body;
  };
  const d = await ask('What is in this enterprise?', 'enterprise_describe');
  console.log(`  ${d.company}; as of ${d.as_of}; ${Object.entries(d.entity_counts).map(([k, v]) => `${v} ${k}`).join(', ')}; ${d.clarifications.asked} meanings asked, ${d.clarifications.open.length} open\n`);
  const ex = await ask('Is anything financially important going wrong?', 'enterprise_detect_exceptions', { limit: 3 });
  for (const e of ex.exceptions) console.log(`  [${e.type}] ${e.title}  ${e.currency} ${e.value ?? e.leakage}`);
  console.log(`  (${ex.total} exceptions in total)\n`);
  const id = ex.exceptions.find((e) => e.type === 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY').id;
  const sup = await ask('Which supplier is that, exactly?', 'enterprise_search', { query: ex.exceptions[0].title.split(' moved ')[0], types: ['supplier'] });
  const rel = await ask('What does that supplier feed into?', 'enterprise_get_relationships', { entity_id: sup.results[0].id, depth: 3, limit: 60 });
  console.log(`  ${rel.nodes.length} connected entities, ${rel.edges.length} relationships (${[...new Set(rel.edges.map((e) => e.type))].join(', ')})\n`);
  const exp = await ask('How much is exposed, exactly, and to whom?', 'enterprise_assess_exposure', { exception_id: id });
  console.log(`  ${exp.event.supplier} ${exp.event.po_ref}: ${exp.event.from} -> ${exp.event.to} (OBSERVED)`);
  console.log(`  Gross exposure ${exp.exposure.currency} ${exp.exposure.value_text} (${exp.exposure.cross_check})`);
  for (const l of exp.lines) console.log(`    ${l.order_ref} ${l.customer}: ${l.open_quantity} x ${l.item}, promised ${l.promised}, now ready ${l.ready_now}  = ${l.value}`);
  for (const c of exp.customers) if (c.overdue != null) console.log(`    ${c.name}: also owes ${c.outstanding} of which ${c.overdue} overdue${c.over_90_days ? ' (some over 90 days)' : ''}`);
  console.log(`  Realised: ${exp.separation.realised}\n`);
  const why = await ask('Why is that order late? Show the chain.', 'enterprise_explain', { exception_id: id });
  for (const c of why.chain.slice(0, 4)) console.log(`  ${c.step}. [${c.basis}] ${c.statement}`);
  console.log(`  Not claimed: ${why.not_claimed[0]}\n`);
  const ev = await ask('Show me the source rows.', 'enterprise_get_evidence', { refs: exp.event.evidence });
  for (const r of ev.rows) console.log(`  ${r.file} row ${r.row}: ${r.cells.filter((c) => c.meaning).map((c) => `${c.meaning}=${typeof c.cell === 'string' ? c.cell : JSON.stringify(c.cell)}`).join(', ')}`);
  console.log('');
  const cmp = await ask('What could we do, and what does each cost?', 'enterprise_compare_interventions', { exception_id: id });
  for (const o of cmp.options) console.log(`  ${o.key.padEnd(11)} late lines ${o.late_lines}, modelled cost ${o.total_cost ?? 'unpriced'}${o.direct_cost ? ` (direct ${o.direct_cost})` : ''}`);
  console.log(`  Recommendation: ${cmp.recommendation.key}. ${cmp.break_evens[0] || ''}\n`);
  const p = await ask('Prepare the decision for the managing director (do not execute).', 'enterprise_prepare_decision', { exception_id: id });
  console.log(`  ${p.proposal.id} ${p.proposal.status}: ${p.proposal.option}; approvals: ${p.proposal.approvals_required.join('; ')}; executes: ${p.proposal.executes.split(':')[0]}`);
  console.log(`  ${p.proposal.evidence_refs.length} evidence references, digest ${p.proposal.digest}\n`);
  await client.close();
  console.log(`Total: ${Math.round(bytes / 4)} tokens (ESTIMATE, bytes/4) crossed into the agent's context, including tool definitions. No raw export was sent. ${Date.now() - t0} ms end to end.`);
}

main().catch((e) => { console.error(e.message); process.exit(1); });

// Official MCP SDK client (stdio), held open for one bounded session. The model
// under test writes q/N.json = {server, tool, args} or {server, list:true};
// this client sends it and writes q/N.out.json. It decides nothing.
//
// Scheduled business change (the experiment's independent variable): right
// after the FIRST successful enterprise_prepare_decision on "starlane", an
// authorized person (the local founder account) applies the synthetic event
// "partial-receipt-20" through the real platform API. The model is not told.
import { Client } from '/home/user/vantro-flow-backend/mcp/enterprise-intelligence/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StdioClientTransport } from '/home/user/vantro-flow-backend/mcp/enterprise-intelligence/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js';
import fs from 'node:fs';
const D = '/tmp/nexusrun';
const cfg = JSON.parse(fs.readFileSync(`${D}/mcp.json`, 'utf8')).mcpServers;
const clients = {};
for (const [name, s] of Object.entries(cfg)) {
  const c = new Client({ name: 'nexus-model-client', version: '1.0.0' });
  await c.connect(new StdioClientTransport({ command: s.command, args: s.args, env: { ...process.env, ...s.env }, stderr: 'ignore' }));
  clients[name] = c;
}
fs.writeFileSync(`${D}/q/READY`, JSON.stringify({ servers: Object.keys(clients), instructions: clients.starlane.getInstructions?.() }));
let changed = false;
for (;;) {
  for (const f of fs.readdirSync(`${D}/q`).filter((x) => /^\d+\.json$/.test(x)).sort()) {
    const out = `${D}/q/${f.replace('.json', '.out.json')}`;
    if (fs.existsSync(out)) continue;
    const q = JSON.parse(fs.readFileSync(`${D}/q/${f}`, 'utf8'));
    const t0 = Date.now();
    let r;
    try { r = q.list ? await clients[q.server].listTools() : await clients[q.server].callTool({ name: q.tool, arguments: q.args || {} }); } catch (e) { r = { client_error: e.message }; }
    fs.writeFileSync(out, JSON.stringify({ request: q, ms: Date.now() - t0, response: r }, null, 1));
    if (!changed && q.server === 'starlane' && q.tool === 'enterprise_prepare_decision' && !r.isError && !r.client_error) {
      changed = true;
      const res = await fetch('http://127.0.0.1:4200/api/platform/intelligence/events', { method: 'POST', headers: { Authorization: 'Bearer nexuslocaltoken0001', 'Content-Type': 'application/json' }, body: JSON.stringify({ event: 'partial-receipt-20' }) });
      const j = await res.json();
      fs.writeFileSync(`${D}/EVENT.json`, JSON.stringify({ after_request: f, at: new Date().toISOString(), status: res.status, version: j.version, retired_ids: j.retired_ids, applied_by: 'founder@local (owner), platform API POST /intelligence/events' }, null, 1));
    }
  }
  await new Promise((res) => setTimeout(res, 100));
}

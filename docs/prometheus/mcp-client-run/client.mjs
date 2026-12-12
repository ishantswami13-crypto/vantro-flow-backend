// Official MCP SDK client over stdio, kept open for the whole session. Each
// request file q/N.json = {server, tool, args} (or {server, list:true}) is
// sent as one MCP request; the response goes to q/N.out.json. The CHOICE of
// each call is made by the model (Claude) reading the previous outputs.
import { Client } from '/home/user/vantro-flow-backend/mcp/enterprise-intelligence/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StdioClientTransport } from '/home/user/vantro-flow-backend/mcp/enterprise-intelligence/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js';
import fs from 'node:fs';
const cfg = JSON.parse(fs.readFileSync('/tmp/mcprun/mcp.json', 'utf8')).mcpServers;
const clients = {};
for (const [name, s] of Object.entries(cfg)) {
  const c = new Client({ name: 'claude-session-client', version: '1.0.0' });
  await c.connect(new StdioClientTransport({ command: s.command, args: s.args, env: { ...process.env, ...s.env }, stderr: 'ignore' }));
  clients[name] = c;
}
fs.writeFileSync('/tmp/mcprun/q/READY', JSON.stringify({ servers: Object.keys(clients), instructions: clients.starlane.getInstructions?.() }));
for (;;) {
  for (const f of fs.readdirSync('/tmp/mcprun/q').filter((x) => /^\d+\.json$/.test(x)).sort()) {
    const out = `/tmp/mcprun/q/${f.replace('.json', '.out.json')}`;
    if (fs.existsSync(out)) continue;
    const q = JSON.parse(fs.readFileSync(`/tmp/mcprun/q/${f}`, 'utf8'));
    const t0 = Date.now();
    let r;
    try { r = q.list ? await clients[q.server].listTools() : await clients[q.server].callTool({ name: q.tool, arguments: q.args || {} }); } catch (e) { r = { client_error: e.message }; }
    fs.writeFileSync(out, JSON.stringify({ request: q, ms: Date.now() - t0, response: r }, null, 1));
  }
  await new Promise((res) => setTimeout(res, 100));
}

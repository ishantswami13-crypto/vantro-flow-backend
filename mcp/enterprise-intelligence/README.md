# Starlane Enterprise Intelligence: read-only MCP server (Project Prometheus, Stage I)

SYNTHETIC DATA ONLY. Local stdio transport only. No HTTP listener, no write or action tool, no database, no credentials, no model calls. Not deployed anywhere. Do not point it at production or customer data: the Aegis P0 items (8 Dec) are still open.

```
npm --prefix mcp/enterprise-intelligence install
node mcp/enterprise-intelligence/agent-demo.js                       # scripted agent, Orvane 1,000 records
node mcp/enterprise-intelligence/agent-demo.js orvane:100000          # same questions at 100k (about a minute)
node mcp/enterprise-intelligence/agent-demo.js dir:kestrel-cells principals/kestrel-planner.json   # HHO dataset
node mcp/enterprise-intelligence/agent-demo.js dir:apex-tally principals/kestrel-planner.json      # Tally dataset
npm --prefix mcp/enterprise-intelligence test                         # 11 protocol + security checks
```

Environment: `STARLANE_EI_DATASET` (`orvane:<records>[:<seed>]`, `orvane-b:<records>`, `orvane-unconfirmed:<records>`, `dir:<bench dataset>`), `STARLANE_EI_PRINCIPAL` (agent identity and scopes, see `principals/`), optional `STARLANE_EI_REVOKED`, `STARLANE_EI_AUDIT`.

Tools and contracts: `docs/prometheus/TOOL_CONTRACTS.md`. Report: `docs/prometheus/REPORT.md`.

## Trying it from a desktop agent (UNTESTED here)

Nothing below was verified in this work: no LLM client was available. On your own machine, after the install above, a Claude Desktop or Claude Code MCP entry would look like this (absolute paths required):

```json
{
  "mcpServers": {
    "starlane-enterprise": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/vantro-flow-backend/mcp/enterprise-intelligence/server.js"],
      "env": {
        "STARLANE_EI_DATASET": "orvane:1000",
        "STARLANE_EI_PRINCIPAL": "/ABSOLUTE/PATH/vantro-flow-backend/mcp/enterprise-intelligence/principals/analyst-full.json"
      }
    }
  }
}
```

Then ask, for example: "Using the Starlane tools only, which customer orders are at risk from the latest supplier change, what is the exact exposure, and what do you recommend? Cite the source rows." Record whether the model calls the tools sensibly and whether it repeats the numbers exactly; that is the evidence this prototype does not yet have.

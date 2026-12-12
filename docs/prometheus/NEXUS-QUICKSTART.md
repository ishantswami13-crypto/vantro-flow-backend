# Starlane Nexus: local developer quick start

What you get: Starlane running on your machine with a synthetic company (Veyra Motion Controls, fictional), its read-only intelligence tools served over MCP, an authorized client that runs a business task, the evidence behind it, a business change, and the refreshed answer. Everything stays on your machine. Nothing calls a language model.

**Measured setup effort (Linux container, 12 Dec 2026, warm npm cache):** clone 0.9 s, `npm ci` 7.8 s, MCP server `npm ci` 1.3 s, migrations 0.6 s, demo 4.1 s. That is **14.6 s in total**, plus installing Node 22 and Postgres if you don't have them. On a cold npm cache, expect `npm ci` to take longer. The Windows steps below are written for Windows but **have not been run on Windows yet**.

## Prerequisites
- Node.js 22 or later.
- PostgreSQL 14 or later on your own machine. The scripts refuse any database that is not on 127.0.0.1 or localhost.

## macOS / Linux
```bash
git clone --branch claude/project-thread-onsdmk https://github.com/ishantswami13-crypto/vantro-flow-backend.git
cd vantro-flow-backend
npm ci
(cd mcp/enterprise-intelligence && npm ci)
createdb starlane_dev            # or: psql -c "CREATE DATABASE starlane_dev"
export DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/starlane_dev
node scripts/migrate.js
node scripts/nexus-demo.mjs
```

## Windows (PowerShell)
```powershell
git clone --branch claude/project-thread-onsdmk https://github.com/ishantswami13-crypto/vantro-flow-backend.git
cd vantro-flow-backend
npm ci
cd mcp\enterprise-intelligence; npm ci; cd ..\..
& "C:\Program Files\PostgreSQL\16\bin\createdb.exe" -U postgres starlane_dev
$env:DATABASE_URL = "postgres://postgres:postgres@127.0.0.1:5432/starlane_dev"
$env:PGSSLMODE = "disable"
node scripts\migrate.js
node scripts\nexus-demo.mjs
```
Use your own Postgres password in `DATABASE_URL`. Don't commit it.

## What the demo prints (actual output, abridged)
```
1. Start the Starlane platform API (loopback only)
2. Create a synthetic company and confirm what its exports mean
     person confirms: In "VMC-articles.csv", is "Physically Present" the on hand?   (5 questions)
     workspace: version 13, READY
3. Start the read-only MCP server over this workspace and connect an authorized client
     tools: 14 read-only
4. Business intelligence task
     found: Rohtak Sensorics moved VSA-5501 by 11 days: 4 customer order line(s) ... now late
     exposure (deterministic): INR 829248.00 across 4 order lines
     decision: prp_... NOTIFY PROPOSED_NOT_AUTHORISED; modelled cost INR 1368.26
5. Retrieve the evidence behind it          (the source rows, both supply exports)
6. An authorized person changes the business (platform API, not the agent)
     applied: Rohtak Sensorics moves VSA-5501 a further 6 days -> workspace v14
7. The old decision is refused; fresh intelligence and a revised decision
     old decision: STALE: prepared in v13, now v14
     revised decision: prp_... NOTIFY PROPOSED_NOT_AUTHORISED; modelled cost INR 6557.96 (was 1368.26)
```
The exposure stays at ₹8,29,248 because the same four lines were already late. What changes is how late they are, and with it the modelled cost of each option.

## Connect your own MCP client
The demo writes `nexus-demo-mcp.json` in the current folder. It holds a standard `mcpServers` entry: command, arguments, and the four environment variables for the workspace, principal file, audit log and local database. Add that entry to any MCP client that launches local stdio servers. Keep Postgres running.

What we have verified, and how:
- **Verified:** the official MCP SDK client (TypeScript 1.32.2) over stdio, in tests, in the demo and in the model runs.
- **Discovers the tools but cannot run here:** Claude Code inside this container. It discovered the tools, but it isn't signed in.
- **Not verified:** Claude Desktop, ChatGPT, Gemini or any other product.

## The agent's identity and permissions
`principal` file: `{ agent_id, on_behalf_of_user_id, scopes, budget }`.
- **Effective scopes** are the intersection of the `scopes` listed in the file and the scopes of that person's role, re-read from the organization on every call:
  - viewer: no money;
  - member: sales values and receivables;
  - admin or owner: also purchase costs and preparing decisions.
- **Downgrading or removing the person** takes effect on the agent's very next call.
- **Every call is audited:** it is appended to a hash-chained audit log, whether it was allowed or refused.
- **No tool writes, sends, approves or pays.**

## Run the protocol tests
```bash
DATABASE_URL=... JWT_SECRET=any-local-secret NODE_ENV=test node tests/mcp.versioned.test.mjs   # 47 checks
```

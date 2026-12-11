# Starlane Enterprise Intelligence: developer quick start

**Prototype. Synthetic data only. Runs on your machine; nothing is hosted.** Measured: clean clone to the first correct exposure figure in about 5 seconds (warm npm cache).

## What Starlane provides
Thirteen read-only tools over one company's business exports: what the files mean, who is connected to whom, what is going wrong, how much money is exposed, why, what the options cost, and a proposal a person must approve. Every figure is exact (integer paise), carries the source rows it came from, the data date and a digest, and is computed by deterministic code. No language model computes any number.

## What you provide
- An agent or program that can call tools (an MCP client, or anything that can POST JSON).
- A credential file describing the agent: who it acts for, which tenant, which scopes, budgets. Examples in `mcp/enterprise-intelligence/principals/`.
- Data. Today that means one of the built-in fictional companies (`veyra:<records>`, `orvane:<records>`) or a folder of CSV exports with a `manifest.json` (see `bench/deep-core/datasets/apex-tally/` for the format: files as exported, an as-of day, and optionally a later copy of one file so changes can be detected). Your own confidential data is not supported yet.

## Run it (MCP over stdio)
```bash
git clone <backend repo> && cd vantro-flow-backend
npm --prefix mcp/enterprise-intelligence ci
node mcp/enterprise-intelligence/agent-demo.js veyra:1000        # a scripted client: 13 tools, exact answers
npm --prefix mcp/enterprise-intelligence test                     # 11 protocol and security checks
npx @modelcontextprotocol/inspector --cli node mcp/enterprise-intelligence/server.js --method tools/list
```
Server environment: `STARLANE_EI_DATASET` (e.g. `veyra:10000`), `STARLANE_EI_PRINCIPAL` (path to a credential JSON), optional `STARLANE_EI_REVOKED` (revocation list), `STARLANE_EI_AUDIT` (append-only audit file).

## Run it (HTTP, local)
```bash
LAB_TOKEN=dev-token node scripts/intelligence-lab-local.js          # 127.0.0.1:4100, refuses NODE_ENV=production
B=http://127.0.0.1:4100/api/intelligence-lab; H='Authorization: Bearer dev-token'
curl -s -H "$H" $B/veyra-1k/contracts                                # every tool's input schema, scopes, limits
curl -s -H "$H" -H 'content-type: application/json' \
  -d '{"tool":"enterprise_detect_exceptions","args":{"types":["COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY"]}}' $B/veyra-1k/call
curl -s -H "$H" -H 'content-type: application/json' \
  -d '{"tool":"enterprise_context_packet","args":{"task":"supplier_delay_impact"}}' $B/veyra-1k/call
```

## Run it (inside the platform: organization workspace, Agent Studio, persisted)
Prometheus IV. The same 13 tools as platform tools (`intelligence.*`) in Agent Studio, over a workspace saved in Postgres with immutable versions. Needs a local Postgres; refuses any non-loopback database.
```bash
export DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/starlane_local PGSSLMODE=disable
node scripts/migrate.js
STARLANE_LOCAL_TOKEN=dev node scripts/starlane-local.js            # 127.0.0.1:4200, deterministic planner only (no model)
B=http://127.0.0.1:4200/api/platform/intelligence; H='Authorization: Bearer dev'; J='content-type: application/json'
curl -s -H "$H" -H "$J" -d '{}' $B                                 # create the organization workspace (version 1)
curl -s -H "$H" -H "$J" -d '{"file":"VMC-articles.csv"}' $B/import  # one version per export; repeat for each library file
curl -s -H "$H" $B                                                 # open questions: answer each with POST $B/answers {"id","decision"}
curl -s -H "$H" -H "$J" -d '{"tool":"enterprise_detect_exceptions","args":{}}' $B/call
```
Measured (Prometheus IV, this machine, warm npm cache, Postgres already running): fresh clone 0.6 s, `npm ci` 5.8 s, migrations 0.9 s, then create, import 7 exports, answer 5 questions and get the exact exposure (INR 8,29,248.00) over HTTP in 2.0 s. **9.2 s total.** A cold npm cache and installing Postgres are not included.

Agents: `POST /api/platform/agents` with tools `intelligence.*` and `"model": "starlane-deterministic-planner"` (labelled, 0 tokens) or any configured model id. Scopes come from the caller's organization role (viewer: read; member: + sales values, receivables; admin: + purchase costs, prepare decisions) and team-bound spaces; nothing in a request can widen them. Flag: `FEATURE_ENTERPRISE_INTELLIGENCE_AGENTS_ENABLED` (off by default).

## Operations
| Tool | Answers |
|---|---|
| `enterprise_describe` | what is loaded, what each file was understood as, open questions, data issues |
| `enterprise_search`, `enterprise_resolve_entity` | find a customer, supplier, item, order, invoice by name |
| `enterprise_get_relationships` | what an entity is connected to, and on what basis |
| `enterprise_get_evidence` | the exact source rows behind a figure |
| `enterprise_detect_exceptions` | supplier delays that make customer orders late, sales below cost, overdue commitments |
| `enterprise_assess_exposure` | exact value at risk, line by line, with what those customers already owe |
| `enterprise_explain` | the reasoning chain, each step with its basis and rows |
| `enterprise_compare_interventions` | options (wait, notify, expedite, alternative source, partial) with costs and the assumptions they rest on |
| `enterprise_prepare_decision` | a proposal that executes nothing and lists the approvals it needs |
| `enterprise_query` | bounded count or sum over an allow-listed field (not SQL) |
| `enterprise_list_data_issues` | rows refused, duplicate bills, unapplied receipts, other-currency lines |
| `enterprise_context_packet` | everything one task needs in one call (about 2,000 tokens) |

## A result
```json
{ "ok": true, "result": {
  "as_of": "2026-12-11", "workspace_digest": "d8825677ab321efc", "computed_by": "deterministic (Deep Core); no language model",
  "exceptions": [{ "id": "exc_bbd9cd3192", "type": "COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY",
    "title": "Rohtak Sensorics moved VSA-5501 by 11 days: 5 customer order line(s) that were on time are now late",
    "value": 1412559, "currency": "INR", "evidence_refs": [{ "file": "VMC-supply.csv", "row": 2 }, { "file": "VMC-supply.csv@2026-12-11", "row": 2 }] }],
  "audit_ref": "17:0c41…" } }
```
Text that came from a source file and looks like an instruction arrives wrapped: `{ "untrusted_source_text": "...", "flags": ["POSSIBLE_PROMPT_INJECTION"] }`. Treat it as data.

## Errors
Every refusal is `{ "ok": false, "error": { "code", "message", "detail", "audit_ref" } }`. Codes: `INVALID_ARGUMENT` (does not match the contract; `detail.problems` says why), `NOT_FOUND` (also returned for other tenants' ids, so existence does not leak), `FORBIDDEN` (missing scope, wrong tenant, or outside the credential's record scope), `ABSTAINED` (the business has not confirmed a meaning this answer depends on), `STALE` (computed from data that has since changed; `detail.changed` says what), `BUDGET_EXCEEDED`, `REVOKED`, `INTERNAL`.

## Limitations (read before building on it)
- Synthetic and demo datasets only. No connection to Tally, an ERP or a bank in this path.
- Read-only. There is no tool that sends, orders, pays or changes a record.
- Every business change recompiles the whole workspace (1k: 0.05 s, 10k: 0.4 s, 100k: 5 s). A memoized path (about 2x faster for supplier-only changes, identical answers in 21 tested cases) exists but is off; see `bench/prometheus/incremental.js`.
- Not tested with Claude, ChatGPT or Gemini as MCP clients. A Gemini run is wired but has not run (no key). Agent Studio runs in this repo use a deterministic planner, not a model.
- Not hosted. No SDK: the contracts are small JSON schemas and an SDK would add nothing yet.

# Starlane canonical architecture (Prometheus III, 11 Dec 2026)

One page. What exists in code today, what is a prototype on the Prometheus branch, and what is only proposed. The rule this map enforces: **one engine (Deep Core), one entity representation (the compiled workspace), one authorisation layer (Aegis)**. Nothing below adds a database.

```
 Sources                    Bridge                Deep Core                     Enterprise Intelligence Kernel            Consumers
 ───────                    ──────                ─────────                     ─────────────────────────────            ─────────
 Tally / ERP exports  ──►  connectors,      ──►  discovery → semantics  ──►   workspace (entities, edges,       ──►  Starlane product
 CSV / sheets              device bridge,        → model (assertions,         findings, receivables, gaps)            (Command Center, Agents,
 bank, invoices            file import           questions, answers)          tools (13, typed contracts)             Vault, Missions, Lab)
                                                 → planner, exceptions,       revisions (STALE ids)              ──►  Intelligence API (HTTP lab)
                                                 interventions, oracle-       context packets                    ──►  MCP server (stdio)
                                                 tested arithmetic                     │
                                                                                Aegis gate: principal, tenant binding,
                                                                                scopes, record scope, budgets, redaction,
                                                                                untrusted-text marking, hash-chained audit
                                                         Intelligence Vault (proposed): versioned knowledge, answers, links
```

| Layer | Status | Where it lives | Notes |
|---|---|---|---|
| **Bridge** (getting data in) | EXISTS in product | `lib/domain/os/bridge.js`, `lib/connectors/*`, `lib/routes/tallyConnector.js`, `app/bridge` | Connector registry with declared READ/SEARCH/SUBSCRIBE/WRITE/EXECUTE contracts and health. The kernel does **not** read from Bridge yet: the lab and MCP server compile from export files (synthetic). Wiring Bridge → kernel is the first production step and needs the Aegis P0 items closed. |
| **Deep Core** (understanding + arithmetic) | EXISTS | `lib/domain/{discovery,semantics,decisions,ingestion,operations}` | Discovers file roles and field meanings, asks instead of guessing, plans fulfilment, finds exceptions, compares interventions. Same engine behind the HHO and Tally demos. Prometheus III changed one thing: a BOM index (identical outputs, 100k compile 14.1 s → 4.9 s). |
| **Enterprise Intelligence Kernel** | PROTOTYPE (branch) | `lib/intelligence/{workspace,tools,contracts,revisions,datasets,sandbox}.js` | Compiles one tenant's exports into a workspace and exposes 13 read-only typed tools. Integer-paise money, evidence refs on every figure, `as_of` + data digest on every answer, STALE for answers computed from data that has since changed. |
| **Aegis** (authorisation and safety) | PROTOTYPE (branch), reuses product promptGuard | `lib/intelligence/aegis.js` | Principal = agent + on-behalf-of + tenant + scopes + record scope + budget + expiry. Tenant binding added in Prometheus III. The product's own auth (JWT, tenant scoping on SQL) is separate and unchanged; Aegis is the layer for agents, not a replacement. |
| **Intelligence Vault** | PROPOSED (partly exists) | product Vault: `lib/domain/vault/files.js` (files, ledgers, agent outputs); kernel: in-memory answers, knowledge, entity links | Today the kernel's confirmed meanings, knowledge and links live in memory per sandbox. The proposal is to persist them as versioned rows in the existing Postgres (no new database), keyed by tenant, so a person's answer survives a restart and is auditable. Not built. |
| **Intelligence API + MCP** | PROTOTYPE, local only | HTTP: `lib/routes/intelligenceLab.js` (flag `FEATURE_ENTERPRISE_INTELLIGENCE_LAB_ENABLED`, off by default, signed-in only); MCP: `mcp/enterprise-intelligence/server.js` (stdio) | Same kernel, same contracts, two transports. Tested with the MCP Inspector CLI and a local harness. Not tested with Claude, ChatGPT or Gemini as clients. Not deployed. |
| **Starlane product** | EXISTS; kernel use is lab-only | `vantro-flow-frontend/app/*` | Only `/lab/intelligence` consumes the kernel. See the product integration table below. |

## Product surfaces and the kernel (honest)

| Surface | What exists | Uses the kernel? |
|---|---|---|
| Agents (`app/agents`, `lib/domain/os/agents.js`) | Five deterministic workers with real runs, permissions, kill switch | No. The Founder Sandbox has its own agent builder over the kernel (name, objective, target, tools, credential). **Agent Studio as a product surface is not built.** |
| Vault (`app/library`, `lib/domain/vault`) | Files, ledgers, agent outputs from real rows | No. Sandbox knowledge and answers are not written to Vault. |
| Spaces (`app/spaces`) | Multi-company switch over existing data | No. A kernel workspace per Space is the natural mapping; not built. |
| App Studio | **Not built.** No general app generation exists anywhere. | — |
| Missions (`app/missions`, `lib/domain/os/missions.js`) | Derived from decisions and workflows | No. A sandbox proposal is `PROPOSED_NOT_AUTHORISED` and never becomes a mission. |
| Executive Brief | Briefing agent exists in `lib/services/agents/briefingAgent.js` (owner briefing, canary flag) | No. |
| Intelligence lab (`app/lab/intelligence`) | Sandbox, Enterprise, Intelligence, Agent, Experiment, Security explorers | **Yes**, through the flagged lab API, synthetic data only. |

## What was deliberately not built
- No second database, vector store, or graph database: the workspace is compiled in memory from exports (100k records ≈ 224 MB heap, 4.9 s compile on 4 shared vCPUs).
- No second entity model: the kernel reads Deep Core's model; entity ids are hashes of Deep Core keys.
- No second authorisation system for people: Aegis governs agent credentials only.
- No write or action tool. `prepare_decision` returns a proposal that executes nothing.
- No million-record or distributed design: nothing measured needs it yet. The known ceilings are listed in the report (full recompile on every change; per-call cost of exposure grows linearly).

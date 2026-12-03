# Partner distribution probe (what exists today)

| Requirement | Probe | Observed | Status |
|---|---|---|---|
| isolation | one consultant login reaches several customer organizations | 3 organizations listed for the consultant | EXISTS |
| isolation | consultant cannot enter a customer that did not invite them | status 403 | EXISTS |
| isolation | customer A's knowledge is invisible when the consultant works in customer B | 0 results in B | EXISTS |
| permissions | role model | fixed roles viewer < member < admin < owner; 24 permissions, each tied to a minimum role; no custom or partner role | PARTIAL |
| permissions | consultant (admin) cannot remove the customer owner | status 403 | EXISTS |
| permissions | consultant (admin) cannot export all customer data (owner only) | status 403 | EXISTS |
| permissions | customer owner sees what the consultant did in the audit log | 2 audit events attributed to the consultant | EXISTS |
| permissions | customer owner can revoke the consultant at any time | remove 200, then consultant gets NOT_A_MEMBER | EXISTS |
| permissions | time-boxed or scoped partner access (e.g. 30 days, Agents only, no finance) | not modelled: membership has a role, no expiry, no scope | GAP |
| templates | built-in agent templates | 11 built-in templates (code, same for every organization) | PARTIAL |
| templates | built-in agent packs (factory) | 6 packs | PARTIAL |
| templates | copy a configured agent from customer A to customer B | copied by hand through the API (status 200); no export/import or partner template library | PARTIAL |
| templates | versioned template that updates every customer that installed it | agent versions exist per organization only (platform_agent_versions); nothing links copies across organizations | GAP |
| templates | workflow templates | lib/domain/os/workflowTemplates.js and custom workflows are keyed by user_id (finance OS), not by organization, and are not shareable | GAP |
| deployment | per-customer tool switches and run limits | organization policy: disabledTools, maxConcurrentExecutions, dailyExecutionLimit, default approver role | EXISTS |
| deployment | per-customer application switches | apps per organization: finance:available, procurement:available, sales:available, operations:planned, legal:planned | EXISTS |
| deployment | feature flags per customer (staged rollout, pilot-only features) | isEnabled(flag) reads one server-wide value from the environment; no organization argument | GAP |
| deployment | dedicated deployment / data region per customer | one backend service and one database for all organizations (railway.toml, lib/db/pg.js); lib/routes/region.js is a locale/currency setting, not data placement | GAP |
| usage | per-customer usage (runs, tokens per model, cost when prices are set) | GET /usage per organization: success, limits, today, daily, perAgent, cost, prices | EXISTS |
| usage | one view of usage across all customers a partner manages | none: usage is read one organization at a time, and only by its admins | GAP |
| usage | invoiceable usage export (per customer, per month, with rates) | none: cost is shown only when an admin enters model prices; no metering of runs, connector calls or seats for billing | GAP |
| usage | Ask Starlane and legacy finance AI usage per organization | ai_usage rows are keyed by user_id, not organization_id | PARTIAL |

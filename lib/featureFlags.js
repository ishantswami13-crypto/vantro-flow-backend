// FILE: lib/featureFlags.js
// Env-driven feature flags for Vantro Cortex.
// Dangerous flags default OFF — flip individual flags in Railway env without redeploying logic.
//
// Available flags (set to "true" to enable; PROMPT_GUARD_ENABLED defaults true):
//   FEATURE_CORTEX_ENABLED                — master switch; events + audit + actions pipeline
//   FEATURE_AI_ACTION_CENTER              — show AI Action Center on frontend
//   FEATURE_CUSTOMER_SCORING              — compute and persist customer_scores
//   FEATURE_PROMISE_CHECKER               — daily cron that detects broken promises
//   FEATURE_CASHFLOW_FORECAST             — enhanced cashflow_events population
//   FEATURE_LOW_STOCK_ALERTS              — low stock → ai_actions rule
//   FEATURE_CREDIT_RISK_WARNING           — credit risk → ai_actions rule
//   FEATURE_AI_MESSAGE_DRAFTS             — AI-drafted messages on action cards
//   FEATURE_MEMORY_ENABLED                — business_memory + ai_plans + tool_calls persistence
//   FEATURE_AGENT_PLANNER_ENABLED         — use real LLM planner (Claude) for plan generation
//   FEATURE_SIMULATION_ENGINE_ENABLED     — run simulation automatically on risky events
//   FEATURE_EXTERNAL_MESSAGE_SENDING_ENABLED — gate ALL external (Twilio/WhatsApp) sends. OFF = drafts only.
//   FEATURE_CORTEX_LAB_ENABLED            — expose cortex-lab test scenarios at runtime
//   FEATURE_PROMPT_GUARD_ENABLED          — sanitize all untrusted text before LLM (DEFAULTS ON)
//   FEATURE_LEARNING_LOOP_ENABLED         — evaluationAgent outcomes write back to business_memory
//   FEATURE_WORKFLOW_RUNNER_ENABLED       — workflow_runs durable tracking around scheduled jobs
//   FEATURE_BANK_RECONCILIATION_ENABLED   — auto-apply high-confidence (amount+reference) bank
//                                           transaction matches. OFF = every imported transaction,
//                                           even an exact match, is left for owner review instead
//                                           of auto-marking an invoice/sale/purchase as paid.
//   FEATURE_AGENT_AUTOEXECUTE_ENABLED     — master switch for "closing the loop" agent behaviour:
//                                           inventory auto-drafting a supplier PO + one-tap send
//                                           link, payables auto-preparing a payment + one-tap
//                                           approval link, collections auto-sending escalation
//                                           messages and offering a one-tap auto-call trigger.
//                                           Still subject to FEATURE_EXTERNAL_MESSAGE_SENDING_ENABLED
//                                           for the actual external send -- both must be on.
//                                           Deliberately kept separate from that flag (rather than
//                                           reusing it alone) so flipping message-sending on for
//                                           existing reminder features doesn't silently also
//                                           switch on brand-new auto-execute behaviour.
//   FEATURE_PRIVACY_ERASURE_ENABLED       — run scheduled account erasures (GDPR/CCPA). DEFAULTS OFF.
//   FEATURE_RETENTION_JOB_ENABLED         — daily data retention job. DEFAULTS OFF.
//   FEATURE_DECISION_SCHEDULER_ENABLED    — hourly decision discovery + daily contract verification (DEFAULTS OFF)
//   FEATURE_DATA_FEEDS_SCHEDULER_ENABLED  — run scheduled data feeds in the background (DEFAULTS OFF; Run now and push work without it)
//   FEATURE_CUSTOM_WORKFLOW_SCHEDULER_ENABLED — run owners' scheduled custom workflows (DEFAULTS OFF;
//                                           manual "Run now" works without it)
//   RUST_CORTEX_CORE_ENABLED              — use Rust CLI binary for scoring/simulation/policy (DEFAULTS OFF)
//   RUST_AUTOMATION_API_ENABLED           — use Rust Axum sidecar for bootstrap/CPI/credit-control (DEFAULTS OFF)
//   FEATURE_AGENT_REGISTRY_API_ENABLED    — expose GET /api/agents/registry (Phase 1, DEFAULTS OFF)
//   FEATURE_DATA_QUALITY_AGENT_ENABLED    — expose GET /api/agents/core.data_quality/preview (Phase 2A, DEFAULTS OFF)
//   FEATURE_POLICY_GUARD_AGENT_ENABLED    — expose POST /api/agents/core.policy_guard/evaluate (Phase 2B, DEFAULTS OFF)
//   FEATURE_COST_ROUTER_AGENT_ENABLED     — expose POST /api/agents/core.cost_router/evaluate (Phase 2C, DEFAULTS OFF)
//   FEATURE_OWNER_BRIEFING_AGENT_ENABLED  — expose GET /api/agents/core.owner_briefing/preview (Phase 2C.6, DEFAULTS OFF)
//   FEATURE_RUNTIME_TRUTH_API_ENABLED     — expose GET /api/atlas/runtime-truth (Phase 2C.21, DEFAULTS OFF)
//   FEATURE_ATLAS_PACK_REGISTRY_API_ENABLED — expose GET /api/atlas/packs (Phase 2C.26, DEFAULTS OFF)
//   FEATURE_ATLAS_WORKFLOW_REGISTRY_API_ENABLED — expose GET /api/atlas/workflows (Phase 2C.27, DEFAULTS OFF)
//   FEATURE_ATLAS_AGENT_REGISTRY_API_ENABLED — expose GET /api/atlas/agents (Phase 2C.28, DEFAULTS OFF)
//   FEATURE_ATLAS_RELATIONSHIP_GRAPH_API_ENABLED — expose GET /api/atlas/relationship-graph (Phase 2C.29, DEFAULTS OFF)
//   FEATURE_ATLAS_ACTION_APPROVAL_API_ENABLED — expose GET /api/atlas/action-approvals (Phase 2C.30, DEFAULTS OFF)
//   FEATURE_CUSTOMER_REVENUE_INTELLIGENCE — revenue/momentum/concentration/dormancy/health on customer endpoints (Phase 10, DEFAULTS OFF)

const FLAGS = {
  // existing
  cortex_enabled:                  process.env.FEATURE_CORTEX_ENABLED                     === 'true',
  ai_action_center:                process.env.FEATURE_AI_ACTION_CENTER                   === 'true',
  customer_scoring:                process.env.FEATURE_CUSTOMER_SCORING                   === 'true',
  promise_checker:                 process.env.FEATURE_PROMISE_CHECKER                    === 'true',
  cashflow_forecast:               process.env.FEATURE_CASHFLOW_FORECAST                  === 'true',
  low_stock_alerts:                process.env.FEATURE_LOW_STOCK_ALERTS                   === 'true',
  credit_risk_warning:             process.env.FEATURE_CREDIT_RISK_WARNING                === 'true',
  ai_message_drafts:               process.env.FEATURE_AI_MESSAGE_DRAFTS                  === 'true',
  memory_enabled:                  process.env.FEATURE_MEMORY_ENABLED                     === 'true',

  // Cortex X — new, all default OFF except prompt_guard
  agent_planner_enabled:           process.env.FEATURE_AGENT_PLANNER_ENABLED              === 'true',
  simulation_engine_enabled:       process.env.FEATURE_SIMULATION_ENGINE_ENABLED          === 'true',
  external_message_sending_enabled:process.env.FEATURE_EXTERNAL_MESSAGE_SENDING_ENABLED   === 'true',
  cortex_lab_enabled:              process.env.FEATURE_CORTEX_LAB_ENABLED                 === 'true',
  // prompt_guard defaults ON — only disable explicitly via "false"
  prompt_guard_enabled:            process.env.FEATURE_PROMPT_GUARD_ENABLED !== 'false',
  learning_loop_enabled:           process.env.FEATURE_LEARNING_LOOP_ENABLED              === 'true',
  workflow_runner_enabled:         process.env.FEATURE_WORKFLOW_RUNNER_ENABLED            === 'true',
  bank_reconciliation_enabled:     process.env.FEATURE_BANK_RECONCILIATION_ENABLED        === 'true',
  agent_autoexecute_enabled:       process.env.FEATURE_AGENT_AUTOEXECUTE_ENABLED          === 'true',
  tally_import_enabled:            process.env.FEATURE_TALLY_IMPORT_ENABLED               === 'true',

  // STARLANE Phase 10 — Customer & Revenue Intelligence V1. Additive-only,
  // read-only, deterministic (see revenueIntelligence.service.js). Defaults OFF.
  customer_revenue_intelligence:   process.env.FEATURE_CUSTOMER_REVENUE_INTELLIGENCE      === 'true',

  // STARLANE World Intelligence Backbone — Phase 1. Gates the USGS
  // earthquake + FX rate ingestion crons registered in server.js. Defaults
  // OFF so a bad external source or schema issue can be killed without a
  // deploy (matches every other ingestion-style flag in this file).
  world_intelligence_enabled:      process.env.FEATURE_WORLD_INTELLIGENCE_ENABLED         === 'true',
  // Scheduled decision discovery + contract verification (lib/domain/decisions).
  // OFF = the engine runs only when the owner opens Decisions or presses Refresh.
  decision_scheduler_enabled:      process.env.FEATURE_DECISION_SCHEDULER_ENABLED         === 'true',
  data_feeds_scheduler_enabled:    process.env.FEATURE_DATA_FEEDS_SCHEDULER_ENABLED       === 'true',
  custom_workflow_scheduler_enabled: process.env.FEATURE_CUSTOM_WORKFLOW_SCHEDULER_ENABLED === 'true',
  // Custom workflows may call the owner's own tools (any REST API through a
  // connection, a Slack incoming webhook). OFF = those steps are recorded as
  // BLOCKED. Emails to people still need FEATURE_EXTERNAL_MESSAGE_SENDING_ENABLED
  // and the owner's approval of each one.
  workflow_http_actions_enabled:   process.env.FEATURE_WORKFLOW_HTTP_ACTIONS_ENABLED      === 'true',
  // Aegis: an agent whose definition names no connections may use none
  // (instead of every connection in the organization). Off until existing
  // agents have their connections chosen; agents that list connections are
  // always limited to them.
  agent_connection_scoping_strict: process.env.FEATURE_AGENT_CONNECTION_SCOPING_STRICT    === 'true',

  // Account erasure (GDPR Art. 17 / CCPA delete). Requests are always
  // accepted and scheduled; they only execute while this is ON. Keep it OFF
  // until the operator has confirmed which business records must be kept by
  // law (tax / accounting retention) — erasure deletes the whole account.
  privacy_erasure_enabled:         process.env.FEATURE_PRIVACY_ERASURE_ENABLED            === 'true',
  // Daily retention job (lib/platform/security/retention.js). OFF = nothing is
  // removed automatically; admins can apply their policy on demand.
  retention_job_enabled:           process.env.FEATURE_RETENTION_JOB_ENABLED              === 'true',

  // Live app connectors (lib/connectors/apps). Each is read-only and shows as
  // "Coming soon" until its flag is on AND its developer credentials are set
  // (apps/index.js isLive reads the same variables). Turn one on only after a
  // real account has connected and a sync succeeded. WhatsApp Business is
  // receive-only; sending stays behind FEATURE_EXTERNAL_MESSAGE_SENDING_ENABLED.
  connector_zoho_books_enabled:    process.env.FEATURE_CONNECTOR_ZOHO_BOOKS_ENABLED       === 'true',
  connector_quickbooks_enabled:    process.env.FEATURE_CONNECTOR_QUICKBOOKS_ENABLED       === 'true',
  connector_razorpay_enabled:      process.env.FEATURE_CONNECTOR_RAZORPAY_ENABLED         === 'true',
  connector_whatsapp_business_enabled: process.env.FEATURE_CONNECTOR_WHATSAPP_BUSINESS_ENABLED === 'true',

  // Selective rollout gate. When ON, /api/auth/signup only accepts emails with
  // an approved access application (lib/access). Defaults OFF so existing
  // signups keep working until the access flow is live.
  access_gate_enabled:             process.env.FEATURE_ACCESS_GATE_ENABLED                === 'true',

  // Rust Cortex Core — deterministic scoring/simulation/policy via CLI binary.
  // MUST stay false until: cargo test passes, parity test passes, harness passes.
  rust_cortex_core_enabled:        process.env.RUST_CORTEX_CORE_ENABLED                   === 'true',

  // Rust Automation RS — Axum HTTP sidecar (port 3002).
  // MUST stay false until: cargo test passes, bootstrap <500ms verified, harness passes.
  rust_automation_api_enabled:     process.env.RUST_AUTOMATION_API_ENABLED                === 'true',

  // Atlas Agent Mesh — read-only registry API.
  // Phase 1: exposes GET /api/agents/registry (core_public agents only for non-admin).
  // Defaults OFF — flip FEATURE_AGENT_REGISTRY_API_ENABLED=true when registry table is seeded.
  agent_registry_api_enabled:      process.env.FEATURE_AGENT_REGISTRY_API_ENABLED         === 'true',

  // Atlas Agent Mesh — Phase 2A: data quality agent preview.
  // Read-only scan. No mutations. Requires Rust sidecar (RUST_AUTOMATION_BASE_URL).
  // Defaults OFF — flip FEATURE_DATA_QUALITY_AGENT_ENABLED=true on staging only until harness verified.
  data_quality_agent_enabled:      process.env.FEATURE_DATA_QUALITY_AGENT_ENABLED          === 'true',

  // Atlas Agent Mesh — Phase 2B: policy guard agent preview.
  // Read-only evaluation. No DB queries. No mutations. Requires Rust sidecar (RUST_AUTOMATION_BASE_URL).
  // Fail-closed: sidecar unavailable → blocked response (NOT empty/null like data_quality).
  // Defaults OFF — flip FEATURE_POLICY_GUARD_AGENT_ENABLED=true on staging only until harness verified.
  policy_guard_agent_enabled:      process.env.FEATURE_POLICY_GUARD_AGENT_ENABLED           === 'true',

  // Atlas Agent Mesh — Phase 2C: cost router agent preview.
  // Read-only routing decision. No DB queries. No mutations. No LLM calls. Requires Rust sidecar.
  // Conservative fallback: sidecar unavailable → require_approval (keeps human in loop, not hard block).
  // Defaults OFF — flip FEATURE_COST_ROUTER_AGENT_ENABLED=true on staging only until harness verified.
  cost_router_agent_enabled:       process.env.FEATURE_COST_ROUTER_AGENT_ENABLED            === 'true',

  // Atlas Agent Mesh — Phase 2C.6: owner briefing agent preview.
  // Read-only business aggregation. Requires Rust sidecar.
  // Conservative fallback: sidecar unavailable → returns safe empty briefing.
  // Defaults OFF — flip FEATURE_OWNER_BRIEFING_AGENT_ENABLED=true on staging only until harness verified.
  owner_briefing_agent_enabled:    process.env.FEATURE_OWNER_BRIEFING_AGENT_ENABLED         === 'true',

  // Atlas Runtime Truth — Phase 2C.21: read-only honest capability snapshot.
  // Exposes GET /api/atlas/runtime-truth. Static registry + flag booleans only.
  // No DB, no mutations, no secrets/PII. Counts/booleans/status only.
  // Defaults OFF — flip FEATURE_RUNTIME_TRUTH_API_ENABLED=true to expose the endpoint.
  runtime_truth_api_enabled:       process.env.FEATURE_RUNTIME_TRUTH_API_ENABLED            === 'true',

  // Atlas Pack Registry — Phase 2C.26: read-only Atlas Pack Civilization Layer truth.
  // Exposes GET /api/atlas/packs and GET /api/atlas/packs/:id. Static registry only.
  // No DB, no mutations, no execution, no activation, no production sync, no external send.
  // Counts/booleans/status/labels only. Defaults OFF — flip
  // FEATURE_ATLAS_PACK_REGISTRY_API_ENABLED=true to expose the read-only endpoints.
  atlas_pack_registry_api_enabled: process.env.FEATURE_ATLAS_PACK_REGISTRY_API_ENABLED      === 'true',

  // Atlas Workflow Registry — Phase 2C.27: read-only business-process layer truth.
  // Exposes GET /api/atlas/workflows and GET /api/atlas/workflows/:id. Static registry only.
  // No DB, no mutations, no execution, no activation, no production sync, no external send.
  // Counts/booleans/status/labels only. Defaults OFF — flip
  // FEATURE_ATLAS_WORKFLOW_REGISTRY_API_ENABLED=true to expose the read-only endpoints.
  atlas_workflow_registry_api_enabled: process.env.FEATURE_ATLAS_WORKFLOW_REGISTRY_API_ENABLED === 'true',

  // Atlas Agent Registry — Phase 2C.28: read-only "Agent Universe" truth.
  // Exposes GET /api/atlas/agents and GET /api/atlas/agents/:id. Static registry only.
  // No DB, no mutations, no execution, no activation, no production enablement, no
  // external send. is_implemented/harness_verified are independent facts only.
  // Counts/booleans/status/labels only. Defaults OFF — flip
  // FEATURE_ATLAS_AGENT_REGISTRY_API_ENABLED=true to expose the read-only endpoints.
  atlas_agent_registry_api_enabled: process.env.FEATURE_ATLAS_AGENT_REGISTRY_API_ENABLED === 'true',

  // Atlas Relationship Graph — Phase 2C.29: read-only topology over Pack/Agent/Workflow.
  // Exposes GET /api/atlas/relationship-graph and /relationship-graph/nodes/:id. Static
  // graph only (59 nodes, 2 stored edge types). No DB, no mutations, no execution, no
  // activation, no production access, no external send, no recursion, no /paths, no
  // caller-controlled depth. Counts/booleans/status/labels only. Defaults OFF — flip
  // FEATURE_ATLAS_RELATIONSHIP_GRAPH_API_ENABLED=true to expose the read-only endpoints.
  atlas_relationship_graph_api_enabled: process.env.FEATURE_ATLAS_RELATIONSHIP_GRAPH_API_ENABLED === 'true',

  // Atlas Action Approval Contract — Phase 2C.30: read-only approval-REQUIREMENT truth.
  // Exposes GET /api/atlas/action-approvals and /action-approvals/:id. Static registry
  // only (12 action-class contracts). Describes what approval WOULD be required; it does
  // NOT request/grant/deny/record/queue/execute approvals. No DB, no mutations, no
  // execution, no activation, no production access, no external send, no auto-approval.
  // Defaults OFF — flip FEATURE_ATLAS_ACTION_APPROVAL_API_ENABLED=true to expose the
  // read-only endpoints.
  atlas_action_approval_api_enabled: process.env.FEATURE_ATLAS_ACTION_APPROVAL_API_ENABLED === 'true',

  // Starlane Brain — read-only business intelligence summary.
  // Exposes GET /api/brain/summary. Aggregates existing invoices/transactions/
  // products/stock_movements into sales direction, gross profit, cash flow,
  // receivables/payables, smart set-off, product movement, and ranked actions.
  // Pure read + compute: no mutations, no external send, no LLM. Tenant-scoped
  // by user_id. Defaults OFF — flip FEATURE_BRAIN_DASHBOARD_ENABLED=true to expose.
  brain_dashboard_enabled:         process.env.FEATURE_BRAIN_DASHBOARD_ENABLED             === 'true',

  // Project Prometheus II: Enterprise Intelligence lab. Read-only tools over
  // SYNTHETIC generated companies only (no DB, no customer data, no uploads).
  // Exposes /api/intelligence-lab/*. Defaults OFF.
  enterprise_intelligence_lab_enabled: process.env.FEATURE_ENTERPRISE_INTELLIGENCE_LAB_ENABLED === 'true',
  // Prometheus IV: intelligence tools in Agent Studio + /api/platform/intelligence. Default OFF.
  enterprise_intelligence_agents_enabled: process.env.FEATURE_ENTERPRISE_INTELLIGENCE_AGENTS_ENABLED === 'true',
};

function isEnabled(flag) {
  return FLAGS[flag] === true;
}

module.exports = { isEnabled, FLAGS };

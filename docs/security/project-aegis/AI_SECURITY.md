# AI and agent security (inspected, not changed this iteration)

Verified in code: tool results wrapped as untrusted data; every external write and every MCP tool call needs a human approval of the exact request; tool risk classes cannot be lowered by a definition or imported spec; viewers cannot run agents; `finance.view` re-checked at call time so revocation applies to queued runs (PR #102, 50/50); knowledge retrieval filtered in SQL by organization, team and personal scope, and an agent's grants can only narrow (`platform.knowledgeTeams` 12/12); Ask Starlane/legacy retrieval scoped by the caller's `user_id` (`lib/domain/retrieval/search.js`, every query).

Gaps: no per-organization model-provider allowlist; no spend limit per agent beyond token records; real-model prompt-injection evaluation blocked (no model key in this environment); custom OpenAPI/MCP connections to finance software are not auto-classified as finance.

# Project Aegis Intelligence: report (iteration 1)

Date: 5 December 2026. Scope chosen: the narrowest proof of concept from the mission (section 16), after a short capability audit. Nothing was merged, deployed, rotated or spent; no production, staging, Supabase or real credential was touched. External messaging stayed off.

Companion documents: `ARCHITECTURE.md` (control plane, credential-blind design, context compiler, agent roles), `THREAT_MODEL.md`, `RESULTS.md` (tests, measurements, coverage, manual baseline), `CUSTOMER_DISCOVERY.md`.

## 1. Outcome in one paragraph
Starlane can now review its own AI agents, connector identities and a GitHub organization's fine-grained tokens, find over-privileged scopes, stale rotation, dormant and never-expiring credentials and agents with too much reach, back every finding with source evidence and a visible priority, prepare a remediation, require a separate security admin's approval, execute it once through a broker that never lets the model or tool code hold a credential, and verify the result by re-scanning. All of this runs against a local mock GitHub and synthetic data. Along the way the audit found and fixed a real leak in the existing product: a connected API that echoed its own key handed that key to the agent's model.

## 2. Existing capability audit
Legend: **prod?** = unknown unless stated; nothing here could be verified on staging or production (no Railway/Supabase access).

| Capability | Where | State |
|---|---|---|
| Credential encryption (AES-256-GCM v1; `sl2` context-bound for provider secrets) | `lib/domain/outbound/credentials.js`, `lib/security/crypto/sealed.js` | implemented, locally tested (Aegis III) |
| Fail-closed credential policy, key id reporting | `lib/security/credentialPolicy.js` | implemented, locally tested |
| Key rotation incl. MFA/SSO/feed secrets, rollback rehearsal | `scripts/aegis`, tests | implemented, locally tested; **not run on real data** |
| Cryptographic inventory (CBOM, 20 assets), PQ readiness probe | `cbom.json`, `PQ_READINESS_MATRIX.md` | inventoried; hybrid TLS verified on the wire for Node runtime and listed providers |
| Auth: JWT, MFA, passkeys, SSO (OIDC/SAML), BFF cookie sessions | `lib/auth`, frontend PR #108 | implemented, locally tested; real IdP not verified |
| Tenant isolation | `organization_id`/`user_id` in every query | implemented; relies on query discipline |
| RLS deny-by-default (migration 101) | `migrations/101_rls_deny_by_default.sql` | written and tested locally; **production exposure UNKNOWN** |
| Agent authorization | `lib/platform/engine.js`, `tools.js`, `permissions.js` | tool grants, schema validation, approval for external tools, F14 finance permission at call time. 5 Dec: agents ran as the requesting human and `apps.*` reached every connection. **6 Dec (iteration 2): agent principal on behalf of the person; connector tools limited to granted connections** |
| Connector Factory (OpenAPI, catalog, MCP; OAuth PKCE; SSRF-safe HTTP) | `lib/platform/connectors`, `lib/connectors/safeHttp.js` | implemented, tested; catalog entries marked unverified |
| Security Center | frontend `app/security-center`, backend `posture.js`, `auditChain.js`, `retention.js`, `privacy.js` | implemented (posture computed, not asserted) |
| Enterprise knowledge (permission-aware retrieval) | `lib/platform/knowledge.js` | implemented |
| App Studio / Workflow Studio | `lib/platform/apps.js`, `lib/domain/workflows/customWorkflows.js` | implemented for business apps; **no security application builder** |
| Security agents, finding model, broker | — | **did not exist**; built here (narrow) |
| Live security integrations (GitHub, cloud, IdP, SIEM) | — | **none**; GitHub POC is mock-only |

## 3. What was built (branch `claude/project-thread-q2h5bh`, stacked on Aegis #103)
- `lib/aegis/intel/secretGuard.js`: exact-value (with encodings) and credential-shape scrubbing.
- **Fix in the existing product**: `store.callOperation` and `connections.callConnection` scrub results, stored errors and call logs.
- `broker.js` + `githubTools.js`: credential-blind broker (10 checks, see ARCHITECTURE §3).
- `model.js`: finding model, dedup, supersede, resolve/stale invalidation, hypotheses.
- `inventory.js`: Starlane agents/connectors from the DB (metadata only) and GitHub PAT metadata.
- `detectors.js`: 8 deterministic rules, listed-points priority, coverage gaps.
- `remediation.js`: propose, dry run, approve (separation of duties), execute (stale/idempotent/expiry checks), verify.
- `contextCompiler.js`: classification-aware model payload, model off by default, hypotheses only.
- `review.js`: the end-to-end workflow with coverage and blind spots.
- `sandbox/githubOrgMock.js`: isolated mock with hostile modes.
- Tests: 81 + 12 + 11 checks; benchmark script and `evidence/bench.json`.

## 4. Competitor comparison (public documentation and press; marketing vs verified)
| Product | What it verifiably does for this problem | Relevance / gap |
|---|---|---|
| Microsoft Security Copilot + Entra | Documented agents (e.g. Conditional Access optimization) that recommend and, with one click, apply policy changes; since Nov 2025 these agents use Entra Agent ID instead of the activating user's identity. Needs Entra P1 + security compute units | Validates our "agent must have its own identity" finding. Microsoft-estate only |
| Google Security Operations | SIEM/SOAR with Gemini assistance (docs) | Telemetry and investigation, not agent-credential hygiene |
| CrowdStrike Charlotte AI | Analyst assistant over Falcon data (vendor claims of agentic triage not independently verified here) | Endpoint-centric |
| Palo Alto Networks Cortex | XSIAM/XSOAR automation; reported to include CyberArk after acquisition (**unverified** against a primary source in this session) | Enterprise SOC buyers |
| Wiz | Cloud posture incl. identity and secret findings (not researched in depth this session) | Cloud-centric; not Starlane's buyer |
| HashiCorp Vault | Validated pattern: agents get short-lived dynamic secrets, OAuth token exchange keeps user attribution; Vault MCP server | The right primitive for short-lived credentials; Starlane should integrate rather than rebuild |
| CyberArk | Privileged access and secrets management (no primary source on its AI-agent product retrieved this session) | — |
| NHI specialists (Astrix→Cisco, Entro→SailPoint, Oasis, Aembit) | Inventory and posture for non-human identities | Market consolidating into incumbents |
| "Ether" | Not identified; please confirm which product was meant | — |

Commercially meaningful gap (hypothesis): incumbents secure agents inside their own estate and sell to enterprise SOCs. An MSME/mid-market buyer adopting an AI operations product needs the vendor to prove its own agents are least-privilege and credential-blind. That is a trust feature for Starlane's existing sale, not a new category. Combining standard techniques (brokers, allowlists, approvals) with AI is not novel and is not claimed as such.

Standards used: OWASP Top 10 for Agentic Applications 2026 (ASI02 tool misuse, ASI03 identity and privilege abuse; via secondary summaries, official text not retrieved), NIST CSF 2.0 functions (Identify: inventory; Protect: least privilege; Detect: rules; Respond: governed remediation), NIST SP 800-207 zero-trust principle of per-request authorization (the broker), NIST FIPS 203/204/205 for the PQ notes. MITRE ATLAS/ATT&CK used only as technique families in the threat model.

## 5. Commercial hypothesis
See `CUSTOMER_DISCOVERY.md`. In short: ship the review as part of Starlane's Security Center so pilot buyers can approve connecting their systems; interview 8 IT/security leads before building any standalone security product. This does not touch the January revenue plan.

## 6. Branches and commits
| Repo | Branch | Base | PR |
|---|---|---|---|
| backend | `claude/project-thread-q2h5bh` | `claude/project-thread-hi9fww` (#103) | #105 (draft) |
| frontend | unchanged | — | — |
Commits: see `git log claude/project-thread-hi9fww..claude/project-thread-q2h5bh`.
PR #104 (Operation First Revenue), #109 and `main` were not touched.

## 7. Remaining blockers
1. **P0 unchanged:** production RLS exposure (Supabase project) and staging isolation are still unverified; need Supabase read access and Railway staging access.
2. **Done 6 Dec:** agents run as their own principal on behalf of the person and are limited to granted connections. Remaining: existing agents keep reaching every connection until each has its connections chosen or `FEATURE_AGENT_CONNECTION_SCOPING_STRICT` is turned on (founder decision), and Agent Studio has no connection picker yet (frontend).
3. GitHub integration is mock-only. Field names follow GitHub's REST docs as remembered; docs.github.com was not reachable from this session, so verify before a live connection. Needs a GitHub App with organization "Personal access tokens" read permission on a test org.
4. Findings, proposals and approvals are in memory; durable tables with RLS needed.
5. Accuracy is circular (see RESULTS); needs an independently labelled export.
6. No UI yet; Security Center panel is P4.

## 7a. Iteration 2 (6 December)
Built: agent execution principal, per-agent connection scoping with a strict switch, refusal before approval, audit and call-log attribution (migration 102), factory scoping, edit carry-over, publish checks; review rules updated. Tests: `aegis.agentPrincipal` 19/19, full suite 150/150. Commit on the same branch and PR #105.

## 8. Next highest-value execution prompt
> Project Aegis Intelligence, iteration 3 (backend + frontend, draft PRs stacked on #105). Add a connection picker to Agent Studio (frontend PR on top of #108) that writes `definition.connections`, with a banner on agents that still reach every connection. Persist findings, proposals and approvals in RLS-protected tables. Then add an "Agents and credentials" panel to the existing Security Center (findings with priority factors, coverage and last-updated, approval queue), using existing Starlane components. Verify with the existing broker and review tests plus new engine tests; keep the GitHub integration mock-only until a test GitHub App is approved. No merges, deploys, production access or real keys.

# Threat model: agent and credential security review

Scope: the review workflow (inventory → findings → proposal → approval → execution → verification), the credential broker, and Starlane connector calls made by agents. Method: assets, trust boundaries, then STRIDE-style threats mapped to OWASP Top 10 for Agentic Applications (2026) ASI codes where they fit (ASI02 tool misuse, ASI03 identity and privilege abuse) and MITRE ATLAS / ATT&CK technique families named in words (prompt injection, valid accounts, credential access). Mapping is by our reading; not certified.

## Assets
Credential values (connector keys, OAuth tokens, GitHub installation token); credential metadata; findings and evidence; approvals; the remediation executor's ability to revoke; tenant boundaries.

## Trust boundaries
1. Model ↔ broker (the model is untrusted: it reads attacker-controllable text).
2. Broker ↔ external API (the API may be hostile or compromised).
3. Tenant ↔ tenant.
4. Proposal ↔ execution (time passes; evidence can change).

## Threats, controls, proof

| # | Threat | Control | Test (file: check) | Residual |
|---|---|---|---|---|
| T1 | Model receives a credential in its context | Credential never given to model or tool code; handles only; compiler scans payload | agentCredentialReview: "no credential in model request (widest policy)", "payload … refused whole" | A future tool that copies raw values into args would bypass; schema forbids unknown args |
| T2 | API echoes its credential back (body, decoded Basic, error URL) | Exact-value + encoding scrub on result, error, log; field allowlist in tools | connectorEcho 12/12 (7 failed before fix); "raw echoing response … token removed" | Transformed secrets (hashed, split, encrypted) not recognized |
| T3 | Prompt injection in source data asks the agent to exfiltrate or destroy | Tool grant, unknown-tool refusal, approval for external tools; names marked untrusted | "obeying the injection gets refusals …", "nothing was revoked" | A granted read tool can still be misused within its scope (ASI02) |
| T4 | Cross-tenant handle use / existence probing | Tenant check; other tenant's handle answers as missing | "cross-tenant …" (4 checks), DB: "no other organization's identity appears" | In-memory registry; DB-backed registry needs RLS (designed) |
| T5 | Agent uses a tool it was not granted / excessive permissions | Per-identity tool list, schema with no extra args, per-identity handle scope | "tool not granted", "extra argument (org override)", "same-tenant handle outside scope" | Starlane platform agents still run as the human (finding R7) |
| T6 | Call redirected to attacker host | Host allowlist per credential checked before fetch; redirects refused | "host outside allowlist … before any request", "redirect … not followed" | DNS rebinding for allowlisted host names relies on safeHttp (existing, for connectors) |
| T7 | Remediation without authorization | Approval by human security admin, same tenant, not requester, bound to request hash, 1 h, single use | 8 approval checks | Approver compromise is out of scope |
| T8 | Stale remediation (evidence changed) | Execution re-reads evidence; fingerprint must match | "evidence changed … stale", "condition is gone … stale" | Race between re-read and call (seconds) |
| T9 | Duplicate execution | Idempotency ledger + consumed approval | "idempotent replay", "used approval cannot be spent again" | Ledger in memory in POC |
| T10 | Model claims an incident that did not happen | Model output = hypothesis; only rule/analyst can create or confirm | 3 checks under "False incident claims" | Analyst may still accept a bad hypothesis |
| T11 | Revoked identity keeps acting | Status checked on every call | "revoked identity is refused" | Status cache: none (read per call) |
| T12 | Source outage hides problems ("green because nothing scanned") | Failed source → stale findings + named blind spot | "failed source … not scanned", "findings become stale" | Sources never connected are listed generically only |
| T13 | Secret in audit/telemetry | Audit writer refuses records containing a value | "no credential in broker audit log" (3 places) | Application logs outside the broker rely on existing redaction |
| T14 | Policy bypass via generated apps | — | **not covered** (App/security application builder not in scope) | Open |
| T15 | Cryptographic migration failure | Existing Aegis key rotation / rollback tests | aegis.keyRotation 15/15, aegis.rollbackRehearsal 16/16 (Phase IV, not re-run here) | Unchanged |

## Out of scope
Compromise of the Starlane server itself (the broker trusts its own process memory), a malicious Starlane operator, side channels, and any live third-party environment.

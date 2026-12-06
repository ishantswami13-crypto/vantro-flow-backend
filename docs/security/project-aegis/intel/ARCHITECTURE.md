# Aegis Intelligence: security control plane and credential-blind execution

Status key: **built** (code + tests on this branch), **existing** (already in Starlane, reused), **designed** (this document only).

## 1. Principle

Deterministic code decides who may do what, to which resource, and whether a finding exists. A model may only summarize, explain and suggest; anything it says is stored as a hypothesis. A system prompt is not a control.

## 2. Control plane (one shared model, built narrow first)

| Layer | Holds | Status |
|---|---|---|
| Asset and identity inventory | agents, connector identities, external tokens, with owner, purpose, criticality, grants, opaque credential handle, provenance | **built** for Starlane agents and connectors (`inventory.readStarlane`) and GitHub fine-grained PATs (`inventory.fromGithubPats`) |
| Credential metadata | type, issued/rotated, expiry, last use; never a value | **built** (handle = `cred_` + 24 hex) |
| Permission relationships | identity → grant → resource; agent → tool → connector (effective reach) | **built** for agent→connector reach; general graph **designed** |
| Security events / findings | normalized model below | **built** (in memory); table **designed** |
| Risk findings + priority | deterministic rules, listed-points priority | **built** (8 rules) |
| Investigation evidence | source ref, field, value, observedAt per finding | **built** |
| Remediation proposals | dry run, impact, rollback, idempotency key | **built** |
| Approval policies | human security admin, same tenant, not the requester, bound to request hash, 1 h expiry, single use | **built** |
| Outcome verification | fresh re-scan through the broker | **built** |
| Cryptographic inventory | CBOM (20 assets), PQ readiness matrix | **existing** (Aegis III, `cbom.json`) |
| Security Center UI | `app/security-center` (frontend), `lib/platform/security/posture.js` | **existing**; agent/credential panel **designed** (P4) |

### Finding (event) model (`lib/aegis/intel/model.js`)
`{ id, dedupeKey (rule|tenant|asset), tenantId, source{system, ref}, rule, category, asset{id, kind, name, owner, handle}, title, severity, claim{kind: observed|inferred|hypothesis, by: rule|model, statement}, evidence[{ref, system, field, value, observedAt}], evidenceFingerprint, priority{score, factors[], method}, assumptions[], recommendedAction, status: open|resolved|stale|superseded|dismissed, confirmed, approval, resolution, firstSeenAt, lastSeenAt }`

- `makeFinding` refuses: no provenance, no evidence, or an observed/inferred claim not made by a rule.
- Dedup: same key + same evidence fingerprint → `duplicate` (lastSeenAt only). Same key, new evidence → old `superseded`.
- After a scan: condition gone for a covered asset → `resolved/condition_cleared`; complete listing without the asset → `resolved/asset_no_longer_present`; source not scanned → `stale` (unverified, never "fixed").
- Model output → `addHypothesis` (priority 0, unconfirmed). `confirm` requires a named human and, for hypotheses, reviewed evidence.

### Priority (not a probability)
Sum of listed points: severity (10/25/40/55) + criticality from the tenant register (0/15/25) + exposure (all repositories +10, reachable by an agent +10) − inferred (5) − mitigations (approval gate 10, expired 20). Every factor is returned with the finding so an analyst sees exactly why. Assumptions travel with each finding.

## 3. Credential-blind execution (`lib/aegis/intel/broker.js`) — built

```
model / agent ── tool name + opaque handle + args ──▶ CredentialBroker.invoke
  1 identity registered and active          (UNKNOWN_IDENTITY, IDENTITY_REVOKED)
  2 identity belongs to the tenant          (TENANT_MISMATCH)
  3 tool exists and is granted              (UNKNOWN_TOOL, TOOL_NOT_GRANTED)
  4 args match the tool schema exactly      (BAD_ARGS; unknown args refused)
  5 handle exists in THIS tenant            (RESOURCE_NOT_FOUND; other tenant = same answer)
  6 handle is in the identity's scope       (RESOURCE_NOT_IN_SCOPE)
  7 external tool: approval bound to sha(identity, tenant, tool, args), unexpired, unused
                                            (APPROVAL_REQUIRED / MISMATCH / INVALID)
  8 tool receives http(), not the secret; http() adds auth itself and only reaches
    the hosts bound to that credential; redirects refused (DESTINATION_FORBIDDEN)
  9 result and error scrubbed: exact value + encodings, then credential shapes
 10 audit record: identity, tool, handle, args hash, outcome, hosts, redaction count;
    refused if it would contain a value
──▶ { ok, data, redactions } | { ok:false, code, message }
```

- The vault is a JavaScript private field; no method returns a value (tested).
- Organization, base URL and hosts come from the credential's bound scope, never from arguments, so a model cannot redirect a call to another org or host.
- Tools additionally allowlist the fields they return (`githubTools.js` keeps metadata fields only), so an echoing API is stopped twice.

### Applied to the existing product (this branch)
`lib/platform/connectors/store.callOperation` (apps.read / apps.act) and `lib/connectors/connections.callConnection` (connections.http_request) now scrub every value that authenticated the call, including a freshly minted OAuth access token, from the result, stored error and call log (`secretGuard`). Before: an API echoing its key put it straight into the model context (reproduced, 7 of 11 checks failed).

### Agent execution principal (built in iteration 2, 6 Dec)
- Every run executes as `engine.principalFor(exec, def)`: the agent (id, published version, definition checksum, execution id) **on behalf of** the person who started it. Each tool call is bounded by both: the person's permissions read at call time (membership, finance access) and the agent's grant (tools, knowledge collections, connections). Neither widens the other. Microsoft made a comparable move for its Entra agents (Entra Agent ID).
- `definition.connections: [ids]` limits `apps.list`, `apps.read`, `apps.act` and `connections.http_request`. A call to any other connection is refused in the engine **before** an approval is requested or a dry run shown, audited as `agent.connection_refused`, and refused again inside the tool (defence in depth).
- Legacy definitions without the field keep today's behaviour (every connection) until `FEATURE_AGENT_CONNECTION_SCOPING_STRICT=true`, which makes them reach none. Publish checks warn about such agents and block ids that no longer exist. The agent factory scopes what it builds to its one app. An edit that omits `connections` keeps the existing list, so an older editor cannot widen an agent.
- Migration 102 adds `platform_connector_calls.agent_id` (additive, rollback = drop column). Connector calls and external-call audit events now record the agent and the person it acted for.
- Not built: a separate principal table with its own status (an agent is disabled through its existing lifecycle), and the Agent Studio UI for choosing connections (frontend).

### Gaps against the target design (designed, not built)
1. (done, see above) Agent execution identity.
2. (done, see above) Per-agent connection scoping.
3. **Broker in the engine.** Today the platform engine decrypts inside `store.callOperation` (trusted code, never the model), which already meets "model never receives credentials"; the broker adds identity/scope/approval binding. Migration: wrap `callOperation` behind `broker.invoke` with principal = agent principal.
4. **Short-lived credentials.** GitHub App installation tokens (1 h) are what the POC's handle represents; Starlane connectors still store long-lived keys. Where providers support it: OAuth client credentials (already supported), GitHub App tokens, cloud workload identity federation (AWS STS / GCP WIF / Azure federated credentials). Not built.
5. **Durable storage.** Findings, proposals and approvals are in memory in the POC. Target tables: `aegis_findings`, `aegis_proposals`, `aegis_approvals` with RLS deny-by-default (migration 101 pattern) and `organization_id` scoping.

## 4. Permission-aware context compiler (`contextCompiler.js`) — built (narrow)

| Class | Examples | Default |
|---|---|---|
| metadata | rule, severity, permission levels, dates, counts | allowed |
| personal | token owner logins | withheld |
| untrusted | token and connector names (attacker-controllable text) | withheld; when allowed, labelled `_untrusted` |
| restricted | everything else (document text, payloads) | never compiled in this POC |

- Tenant policy `modelEnabled` defaults to **false**: the deterministic summary is the product; a model pass is opt-in.
- The compiled payload is scanned for credential values and shapes; any hit refuses the whole payload.
- Restricted processing (investigations that must read sensitive content) is **designed only**: an explicit, time-boxed, audited grant naming purpose, analyst, records and provider; not built and not promised.

## 5. Cryptography (unchanged this iteration)
AES-256-GCM `sl2` context-bound sealing, key rotation and CBOM are Aegis III/IV work (see `CRYPTO_AGILITY.md`, `PQ_READINESS_MATRIX.md`). Hybrid X25519MLKEM768 key establishment is verified on the wire for the Node runtime and several providers; GitHub, Stripe, Razorpay, Slack, Salesforce and Microsoft Graph negotiated classical groups in the 4 Dec probe; all certificate authentication remains classical. No ML-DSA/SLH-DSA in use. Nothing here is quantum-proof. A Quantum Agent should start as a read-only consumer of `cbom.json` and the probe output; designed only.

## 6. Agent roles (designed; only the review/executor pair is built)

| Agent | Scope | Tools (read unless noted) | Built |
|---|---|---|---|
| Watch | authorized telemetry | event read | no |
| Scan | config metadata, dependency inventory | metadata read | no |
| Identity | permissions, sessions, unused accounts | identity read | partly (review rules) |
| Vault | credential metadata, rotation, scopes | `github.list_org_pats`, inventory | **yes** (`agent:aegis-reviewer`) |
| Response | incident summaries, containment proposals | propose only; execution via executor + approval | **yes** (`agent:aegis-executor`, revoke only) |
| Quantum | CBOM, PQ readiness | cbom read | no |
| Architect | secure app/agent design | definition validation | no |
| Governance | policy and audit evidence | posture + frameworks read | no (`posture.js` exists) |

Each gets its own broker identity, tool list and handle scope; none receives a value.

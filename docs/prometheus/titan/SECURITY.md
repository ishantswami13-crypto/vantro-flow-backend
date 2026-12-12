# Titan Phase 5: Aegis P0 security findings

**What was checked:** read-only inspection where this session has access, plus a code review, on 12 Dec 2026.

**What was not checked:** anything this session cannot reach is marked NOT VERIFIED. None of those systems is claimed to be secure.

## What was checked and what was found

| # | Finding | Severity | Evidence | Status |
|---|---|---|---|---|
| F1 | **Both repositories are PUBLIC**: `vantro-flow-backend` and `vantro-flow-frontend` (visibility "public", forking allowed). This makes public the full source, migrations, `scripts/sec_os` policy documents, internal planning docs, prompts and synthetic demo data. | High (exposure of design, not of credentials) | `gh api repos/...` → `"visibility":"public"` | Founder decision (A1) |
| F2 | No live credentials were found in the history this session can see. The patterns checked were Razorpay live, AWS, Google, GitHub, Slack, Twilio SID, JWTs and Supabase/Neon/Railway URLs with passwords. Five matches were placeholders (`xxxxxx`, test fixtures). **The clone is shallow** (151 and 55 commits), so older history was not scanned. `npm run security:secrets` passes on the working tree. | Unknown for full history | masked scan output | Founder (A2): scan the full history |
| F3 | The `xlsx` 0.18.5 dependency has a **high**-severity advisory with no npm fix. It parses **untrusted uploaded files** in `lib/domain/ingestion/fileParser.js` and `lib/domain/decisions/ledgerImport.js`. | High | `npm audit --omit=dev` (backend: 1 high, 1 moderate; frontend: 1 moderate) | Engineering: replace or upgrade from the vendor's own distribution, with tests; needs review, not done here |
| F4 | Branch protection on `main` cannot be read (403 for the integration), and there are **0 repository rulesets**. Collaborators, deploy keys, webhooks, Actions permissions, secret-scanning and Dependabot alerts are not readable from here (blocked by the proxy or the integration). GitHub reported Dependabot alerts when this session pushed. | Unknown | API responses | Founder (A3) |
| F5 | **Agent Studio identity.** Each run acts for exactly one person (`requested_by`), and that person's membership is checked when the run starts. **Before Titan**, a role change *during* a run was ignored until the next run. **Fixed**: the role and Space are now re-read on every intelligence tool call, removal gives REVOKED on the next call, and the call budget carries across re-issued credentials. | Medium → fixed | `tests/platform.intelligence.test.mjs` 56 → 60 checks | Fixed (in PR) |
| F6 | **Evidence without a version** silently returned the current cells. **Fixed** (see EVIDENCE.md). | Medium → fixed | `evidence.test.mjs`, `mcp.versioned` 52/52 | Fixed (in PR) |
| F7 | **Prompt injection.** Authorization never depends on the model obeying text. Scopes, Spaces, tenant, budget and revocation are enforced by the gate, in code. Flagged source text is kept, so evidence is not destroyed: it is returned inside `{untrusted_source_text, flags}` and prefixed `[redacted:injection]`. A stored injection grants nothing (the test shows FORBIDDEN). Limitation: a model can still be *misled* by text into a wrong summary. That is a quality risk, not an authorization risk, and it is why proposals are never authorised by an agent. | Medium (residual) | `mcp.versioned` injection checks | Design documented |
| F8 | **The versioned MCP server uses `DATABASE_URL`**, which is a full-privilege role. The loopback and NODE_ENV guards prevent production use, but least privilege is not enforced. | Medium | `mcp/enterprise-intelligence/server.js` | Addressed by the Phase 6 read-only role candidate |
| F9 | **The audit chain** is hash-linked per process, and in the versioned server it is optionally written to a file. It detects edits to the chain, but not deletion of the whole file by someone with host access. It is not externally anchored. | Low/Medium | `aegis.js` | Remaining risk |
| F10 | **Tenant isolation** is enforced in code: the tenant comes from the credential, never from arguments (`organization_id` as an argument gives INVALID_ARGUMENT), and every route is scoped by `req.user.id` / org membership. **RLS migration 006 is still not applied** (CLAUDE.md), so there is no database-level defence in depth. | Medium | tests: cross-tenant REVOKED/FORBIDDEN | Remaining risk |

## NOT VERIFIED (no access from this session)

- **Railway:** account 2FA, team members, environment variables, deploy tokens.
- **Supabase and Neon:** project members, database roles, network restrictions, PITR/backups, service-role key rotation.
- **Google:** third-party OAuth grants on the founder's account.
- **Vercel:** the team `swami-enterprises` is not authorized for this connector (403), so team members, deployment protection and environment variables were not inspected.
- **GitHub:** collaborators, deploy keys, webhooks, installed apps, Actions settings, branch protection.

## Architecture review (summary)

- **Least-privilege database roles.** The app and MCP use one owner-level role. A read-only role for intelligence reads has been specified and tested locally (Phase 6). Production roles are not changed.
- **Network isolation.** MCP uses stdio, with loopback-only Postgres in versioned mode. The API is on Railway behind CORS and JWT. Database network allow-lists are not verified.
- **Tenant isolation.** Code-level scoping is covered by tests. RLS is not applied.
- **Credentials.** Environment variables only. `validateSecurityEnvironment()` fails fast without JWT_SECRET. Secrets are never printed, and the scan is clean on the working tree.
- **Session identity.** It comes from the JWT (`req.user.id`), never from the browser. MCP uses a principal file `{agent_id, on_behalf_of_user_id, ceiling}`, and role and Space are re-read on every call.
- **Revocation.** Membership removal, a role downgrade or a revocation-list entry takes effect on the next call in both MCP and Agent Studio. Tokens that third-party clients already hold cannot be recalled.
- **Audit integrity.** Hash chain (F9). Versions are immutable in the database (triggers).
- **Retention and deletion.** Versions are deleted only by cascade from the organization. Deletion verification is part of the Phase 6 spec. No retention schedule is enforced yet.
- **Sensitive logs.** Error messages are fixed strings (no stack, path, SQL or data). The audit stores argument digests, not values.

## One principal per agent session: what we enforce and what we can't

**Enforced by Starlane:**
- one MCP server process serves one principal, from the principal file;
- the tenant is fixed;
- effective scopes = ceiling ∩ the person's current role;
- per-call checks;
- a budget per session;
- an Agent Studio run is bound to `requested_by`.

**Cannot be forced on a third-party client** (Claude, ChatGPT, Gemini or a custom agent):
- that it doesn't share one MCP connection between several humans;
- that it forgets results after access is revoked;
- that it shows our STALE and HISTORICAL labels to the user;
- that it doesn't paste figures into other tools.

Mitigation: one connection per named person, no shared credentials (stated in the acceptance procedure), short-lived principal files, and an evaluation offer that keeps client data away from external models by default.

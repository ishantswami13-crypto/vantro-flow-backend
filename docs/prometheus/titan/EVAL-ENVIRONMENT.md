# Titan Phase 6: isolated evaluation environment

There are two parts. **Part A** is the specification of what an evaluation for a client would run on. **Part B** is a local candidate, implemented and verified on this session's disposable Postgres 16.

**Nothing here was provisioned on any cloud, and nothing was purchased.** A real client evaluation needs a hosted instance that meets Part A, and that has not been built.

## Part A: specification

| Area | Requirement |
|---|---|
| Separate database | One Postgres database **per client evaluation**. It is never the production database and never shared between clients. It holds only that client's imports and the Starlane schema. |
| Separate credentials | Three roles: an owner/migrator (used only for setup), the app role (imports and answers), and a **read-only reader** for MCP and evaluation reads. No production secret is reused, and every credential is generated per evaluation. |
| Read-only access | Agents and evaluators use the reader only. It has SELECT on the 6 tables it needs, read-only transactions by default, no DDL, no role creation, a statement timeout and a connection limit. |
| Tenant boundary | (1) One database per client is the hard boundary. (2) The reader is also bound to the client's organization by row-level security. (3) The app's own checks still apply: tenant from the credential, Spaces, roles. |
| Import authorization | Files are imported only by a named client user with owner or admin role, through the platform API. Every import is a new immutable version with the actor recorded. No import is ever done from an agent. |
| Resource limits | Statement timeout 5 s and connection limit (default 8) for the reader; MCP budget per session (calls, rows, bytes); upload size limits in the platform. |
| Audit | Hash-chained call audit for every agent call, the platform audit log for every human change, and immutable versions. The audit file is exported to the client at the end. |
| Retention | Fixed in the contract: for example, data deleted 30 days after delivery or on request, whichever is first. Backups expire on the same schedule. |
| Deletion verification | Delete the organization (cascades), verify zero rows for that organization in every intelligence, Space and membership table, then drop the database and destroy the backups. Give the client a signed deletion record that lists what was checked. |
| Backup and recovery | A logical dump (`pg_dump -Fc`) after each import. Restore is tested before the client's data arrives, and every restore must reproduce the version digests exactly. |
| Monitoring | Failed logins, refused calls (FORBIDDEN, REVOKED, BUDGET_EXCEEDED), statement timeouts, and the disk and connection usage of that one database. |
| Failure handling | Authority that cannot be verified fails closed (REVOKED). A version that cannot be rebuilt exactly is refused (WORKSPACE_REBUILD_MISMATCH / STALE). An unknown price gives an unknown exposure. An evaluation stops rather than guessing. |
| Model access | **Standard evaluation: no language model sees client data.** An AI-connected evaluation is a separate offer that needs a separate authorisation, a provider review and a DPA; it is not included. |

## Part B: local candidate (implemented and verified)

- `scripts/eval-env/setup-local.mjs` creates `starlane_ei_reader`. It works on loopback only, refuses `NODE_ENV=production`, and writes a random password to a mode-600 file without printing it.
  - It grants SELECT on exactly 6 tables.
  - It sets `default_transaction_read_only`, a 5 s statement timeout and a connection limit.
  - It sets RLS policies that apply only to the reader. `EVAL_ORG_ID` binds the reader to one organization.
- The MCP server prefers `STARLANE_EI_DATABASE_URL` (the reader) over the app's `DATABASE_URL`.
- `scripts/eval-env/verify-local.mjs` produced **22/22 PASS**:
  - the role is read-only and has the 5 s timeout;
  - the reader can SELECT its 6 tables;
  - `users` gives permission denied, and **every one of the other 169 tables** gives permission denied;
  - INSERT, UPDATE, DELETE, CREATE TABLE and CREATE ROLE are all refused, including after the session turns read-only off;
  - a long query is stopped (57014);
  - bound to one organization, the reader sees only that organization;
  - `pg_dump` plus restore into a disposable database reproduced all **32 workspace versions byte-exactly** (digest and state hash) in about 1 s;
  - the immutability trigger survives the restore;
  - a direct DELETE of a version is refused;
  - deleting the organization leaves **0** intelligence, Space and membership rows (21 before).
- **`tests/mcp.versioned.test.mjs` passes 52/52 when the MCP server connects as the read-only reader.** It needed a connection limit of 16, because the test opens 6 concurrent agent sessions with 2 connections each.

## Known limits of the candidate

- **The organization binding can be cleared by the reader.** It is a role-level session setting, and the reader can clear it in its own session; the verifier shows this. That is why one database per client is the hard boundary in the spec.
- **Passwords were not checked here.** The local cluster uses `trust` authentication for loopback. A hosted instance must use scram-sha-256 and TLS.
- **The RLS policies are not migrations.** They are applied by the setup script to an evaluation database only, and production RLS (migration 006) is still not applied.
- **Not tested here:** monitoring, alerting, retention schedules and hosted backups.

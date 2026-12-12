# Titan Phase 4: version-bound contracts

## Audit (before the change)

| Surface | Before Titan | Problem |
|---|---|---|
| Exception ids | Bound to the digest and tenant; an old id returns STALE | none |
| Proposal ids (`prp_`) | Bound to the digest; `get_decision` returns STALE or withdrawn | none |
| `get_evidence` with an old `workspace_digest` | STALE | Safe, but a historical citation could never be checked |
| `get_evidence` **without** `workspace_digest` | Returned **current** cells with no marker | **Silent current-for-historical substitution**: an agent holding refs from v0 got v1 cells as if they were the cited ones |

## After

- **Old digest.** The cited version is rebuilt from the immutable version row (migration 081 triggers refuse UPDATE and DELETE). The rebuild must reproduce the stored digest exactly, or the answer is STALE.
  - Cells come back **as cited**, with `historical: true`, `resolved_against {version, digest}`, `current {version, digest}` and the change that followed.
  - Each row carries a `current_status`: `UNCHANGED_SINCE`, `CHANGED_SINCE` or `ABSENT_NOW` (deleted, moved or out of scope).
- **No digest:**
  - the versioned MCP server (external agents) refuses with `INVALID_ARGUMENT`;
  - the platform API and Agent Studio return the current cells, marked `UNBOUND`, with a warning.
- **Unknown digest**, or a version that cannot be rebuilt: STALE, and nothing is resolved.
- **Authority.** Historical rows obey **today's** authority: money scope, record scope (Spaces), tenant, revocation. An old citation never widens access.
- **Code:**
  - `lib/intelligence/tools.js` (`enterprise_get_evidence`);
  - `orgWorkspaces.loadHistorical()` (cache of 8 per entry);
  - `sourceOf(entry, {requireEvidenceDigest})`;
  - the MCP server, `/intelligence/call` and the Agent Studio tool pre-load the cited version.

## Tests

- **In process: `lib/intelligence/evidence.test.mjs` (8 checks).**
  - historical cells as cited;
  - a changed row, an unchanged row, and a deleted row reported as ABSENT_NOW;
  - a deleted row is NOT_FOUND against the current version;
  - the UNBOUND label;
  - an omitted digest is refused where required;
  - a version that cannot be rebuilt gives STALE;
  - today's money scope applies to historical rows;
  - no cross-tenant access.
- **Separate process over the real MCP SDK and a local Postgres: `tests/mcp.versioned.test.mjs` (52 checks, was 47).**
  - Historical citation after a business event, with cells byte-identical to the v0 answer.
  - Per-row status.
  - Refusal without a digest.
  - Unknown digest gives STALE.
  - Two concurrent changes become two consecutive versions (row lock, no lost update), and the agent process sees the later one on its next call.
  - A downgrade redacts cost cells, including in a historical citation.
  - Removal from the organization means REVOKED on the next call.
  - Revocation list.
  - Old proposal and old exception id give STALE across processes, with no restart.
- **Multi-call changes.** Every result carries `workspace_version`, so an agent can see that call 1 (v0) and call 2 (v1) came from different versions. The kernel does not stop an agent from combining them. The server instructions tell it to discard anything that comes back STALE.

## Boundary: what Starlane cannot do

**Starlane cannot erase or correct context that an external agent has already received.**

- Once a result has gone to Claude, ChatGPT, Gemini or any other MCP client, it may sit in that client's conversation, memory or logs indefinitely.
- What Starlane can do:
  - refuse to re-serve stale ids and proposals;
  - answer every later call from the current version;
  - label historical evidence;
  - give every result a `workspace_version` and `workspace_digest` that the client can compare.
- It cannot:
  - force a client to re-ask;
  - stop a model from repeating an old figure from its own context;
  - recall text from a provider's logs.
- The real controls are three:
  1. Nothing Starlane returns authorises an action: proposals are `PROPOSED_NOT_AUTHORISED`.
  2. A person acts only in Starlane, which re-checks the version at that moment.
  3. The evaluation offer keeps client data away from external models entirely unless a separate AI-connected evaluation is authorised.

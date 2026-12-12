# Titan Phase 11: release plan, verified on disposable local databases

**Nothing was merged, deployed or migrated in production.** The integration was rehearsed in a scratch git worktree (`/tmp/integ`, never pushed), on fresh local databases.

## Where things stand (12 Dec 2026)

**Backend**: two long draft stacks and a set of base PRs, all pointing at `main`.

- **Starlane stack** (each PR is based on the one after it):
  - #109 (this work) → #108 HHO → #107 Tally → #106 Deep Core → #97 → #95 → #92 → #91 → #90 → #89 → #87 → `main`
- **Security / release-candidate stack:**
  - #105 Aegis Intelligence (`q2h5bh`) → #103 Aegis (`hi9fww`) → #102 Infinity P0 → #99 Release candidate → `main`
  - #104 (Daily brief) and #100 (IT services) branch from it as well.
- **Platform core:** #86 Agent Studio core → `main`; #88 builds on it.
- **Separate PRs to `main`:** #93 data layer, #94 retrieval, #96 import readiness, #98 Ask Starlane, #101 connectors, #80 readiness, plus dependabot PRs.

**Frontend:**
- #120 (company intelligence page, based on `main`);
- the security stack #108 → #106 → #104 (release candidate) → `main`, with #109 on top;
- the decision and data-feed chain #102 → #100 → #99 → #98 → #95;
- #91 and #97 (platform UI).

**`main` has migrations up to 071.**

| Branch | Migrations not on `main` |
|---|---|
| Starlane (#109) | 072_platform_core, 072_shipment_delays, 073, 074, 078, 079, 080, **081_intelligence_workspaces** |
| Security (#105) | 072 (both), 073, 074, **075–077** (MFA/SSO/passkeys), 078–080, **090–102** (data layer, RLS deny-by-default 101, agent principal 102) |

- **Numbering.**
  - Both stacks share the same 072–080 files, from the common ancestors #86 and #87.
  - **Two files are numbered 072** (`072_platform_core`, `072_shipment_delays`). The runner orders and records migrations by full filename, so this works, but avoid it in future.
  - 081 (Starlane) and 090–102 (security) do not collide.
- **Divergence.** The security branch has 81 commits that #109 lacks, and #109 has 49 that the security branch lacks. The merge base is `fad52ca`.

## Rehearsal results

| Check | Result |
|---|---|
| Trial merge of #109 into #105 | **4 conflicts, all mechanical.** `server.js`: keep the planner router *and* the trust and retention routes. `lib/platform/tools.js`: return `appConnectionCount` *and* `intelligence`. `tests/helpers/decisionHarness.js`: keep both startup waits. `.gitignore`: both. |
| Semantic conflict found by tests | The security branch's `cost.js` treats "calls but 0 tokens" as *unknown* cost, so the labelled deterministic planner showed "provider did not report usage". **Integration fix:** price the planner at 0 explicitly (6 lines). After that fix, `platform.intelligence` passes 60/60. |
| All migrations on a fresh database (`starlane_integ`) | 204 tables, in 0.7 s; the second run says "Schema is up to date" (idempotent) |
| Full suite on the merged tree (after `npm ci` for the security branch's new dependencies: `@node-saml/node-saml`, `yaml`, `xml-crypto`, `@simplewebauthn/server`) | **166/167 test files pass** |
| The one failure | `aegis.credentialInventory`: "expired runner cannot log in". The local cluster uses `trust` authentication, so password expiry cannot be tested here. **The same test fails on the unmerged security branch in this environment** (row below), and it passes in that branch's CI (28/28 checks green). |
| **Rollback rehearsal:** the previous release (#105, without Starlane) on the *new* schema (a copy of `starlane_integ` that includes 081) | **149/150 pass** (the same `trust` artefact). The older code ignores the extra tables, and the migrator reports "Schema is up to date". **Rolling back the app does not need a schema rollback.** |

## Integration order (proposed; the founder decides and merges)

1. **Freeze the demos.** Tag the HHO (#108) and Tally (#107) heads before anything moves. The 18 Dec Tally meeting uses the frozen tag, not a rebuilt branch.
2. **Security first.** Review and land the release-candidate line #102 → #103 → #105 into #99, then #99 into `main`. Its MFA/SSO, sealed secrets and RLS-deny work protects everything after it.
3. **Rebase the Starlane stack onto the new `main`** in one integration branch:
   - resolve the 4 mechanical conflicts above;
   - apply the planner-cost fix;
   - run the full suite on a fresh database;
   - run `scripts/eval-env/verify-local.mjs`.
4. **Land the Starlane stack bottom-up** (#87 … #109), or as one squashed integration PR if review bandwidth is short. Each step goes to staging first.
5. **Frontend:** land the security stack (#108 same-origin proxy and cookie-only sessions) first, then #120.
   - `lib/companyIntelligence.ts` uses the shared `authHeaders` and `credentials: 'include'`, so it should work behind the proxy. **This is not verified.**
   - Re-run the Titan walkthrough on the integrated frontend. The local sign-in stub uses a bearer token, which the cookie-only mode removes, so the walkthrough script needs cookie sign-in.

## Flags at release (all default OFF)

- `FEATURE_ENTERPRISE_INTELLIGENCE_AGENTS_ENABLED`: OFF in production until an evaluation has been accepted.
- Automatic memory reuse and continuity review: **not wired into product paths**; stays OFF.
- `STARLANE_EI_COMPACT`: opt-in, MCP only.
- The versioned MCP server refuses `NODE_ENV=production` and non-loopback databases **by design**. A hosted evaluation needs a deliberate, reviewed change to that guard, together with the Phase 6 environment.

## Rollback plan

- **App:** redeploy the previous release. This was rehearsed: the previous code passes on the new schema.
- **Schema:** forward-only. 081 adds tables only, does not alter existing ones, and is not used by older code.
- **Data written while the feature was on:** the intelligence versions stay, immutable, harmless, and visible only to the new code. To remove them, delete the organization's workspace (cascade, with deletion verified as in Phase 6).
- **Fast off switch:** set `FEATURE_ENTERPRISE_INTELLIGENCE_AGENTS_ENABLED=false`. The intelligence tools disappear from Agent Studio on the next run.

## Not verified

- Railway and Vercel deploy behaviour.
- Supabase and Neon running these migrations (Supabase has its own roles and RLS defaults).
- The frontend security stack together with #120.
- Performance under real data volumes.

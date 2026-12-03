# Dependency map and integration order

Refreshed from GitHub 2 Dec 2026 ~17:57 UTC (`gh api repos/.../pulls?state=all`). Every PR below is
OPEN and unmerged. Backend `main` = `8186eb7` (#85). Frontend `main` = `61daf84` (#94).

## Backend PR stack (head SHAs at refresh)
```
main 8186eb7
├── #86 jbmfx8 096374a  platform core, orgs, Agent Studio, execution engine   (migration 072_platform_core)
│   └── #88 5pa8vf b474020  connectors, MFA/SSO/passkeys, agent factory     (075+)
├── #87 tmj29q 5eae089  supplier delay                                      (072_shipment_delays)
│   └── #89 i30drx 27dc318  CSV imports, goods receipts
│       └── #90 lzt9pv 414694a  data feeds
│           └── #91 w6nv20 4f524d7  timezone + decision reconciliation
│               └── #92 q00bv1 c3a9e30  stale reminder withdrawal
│                   └── #95 phkfk5 995682e  outcome verification
│                       └── #97 vp27dd fad52ca  seeded DB tests, demo locator fix
├── #93 td7noa bd0fc8d  layered data backend (090–095)
├── #94 lhv1rt 696587c  RAG retrieval (096)
├── #96 z28t8v 0bf4148  accounting import readiness
├── #98 8350n9 cddff2c  shared receivables balance, token cost, eval harness (needs #86 for the Agent Studio mission)
├── #80 lec0lg e1205e3  readiness: Supabase not needed on DATABASE_URL (not integrated here)
└── #79 dependabot qs bump (not integrated here)
```
Out-of-tree patch: `/mnt/project-files/ai-eval/pr86-agent-studio-token-cost.patch` (Agent Studio token/cost; meant for #86).

## Integration order used (backend) and conflicts met
Base `origin/claude/project-thread-5pa8vf` (#88, contains #86), then:

| Step | Merge | Conflicts | Resolution |
|---|---|---|---|
| 1 | #94 lhv1rt | none | — |
| 2 | #97 vp27dd (holds #87–#92, #95) | package.json, package-lock.json | union of scripts/deps (only clash: `test:decisions`, took superset that adds supplierDelay test); lockfile regenerated `npm install --package-lock-only` |
| 3 | #93 td7noa | server.js (1 hunk) | both additive route mounts kept (platform router + `/api/data`) |
| 4 | #96 z28t8v | package.json, .gitignore | union; both ignore lines kept |
| 5 | #98 8350n9 | server.js (1 hunk) | one response line: kept both `sources` (RAG) and `usage` (#98) fields |
| 6 | `git am -3` pr86 token-cost patch | none | — |

Every conflict was additive; no business logic had to be chosen between. Result commit before mission
fixes: `2d9c242` (local merge commits; hashes differ per machine, rebuild with RELEASE_CANDIDATE.md).

## Migration ordering
73 files in `migrations/`. Duplicate numeric prefixes: `006_*` (×2, pre-existing on main), `068_*` (×2,
pre-existing), and **`072_platform_core.sql` (#86) + `072_shipment_delays.sql` (#87)** (new when the two
stacks meet). The runner (`scripts/migrate.js`) orders by full filename and ledgers by filename, so both
apply, in that order, on a fresh Postgres 16 (verified: all applied, no error). On a database that
already applied one of them, the other is simply pending. Recommendation: renumber is NOT needed; do not
rename an applied file (the ledger is keyed by name).

## Frontend PR stack
```
main 61daf84
├── #91 jbmfx8 3bc405a  universal workspace UI (Agent Studio, Knowledge, Approvals, Organization)
│   └── #97 5pa8vf 61e7405  connected apps, agent factory, security & privacy
├── #95 tmj29q → #98 i30drx → #99 lzt9pv → #100 w6nv20 → #102 phkfk5 (supplier delay … decision outcome)
├── #101 lhv1rt c739824  sources behind answers + Knowledge (RAG)
└── #82 l9gtqu 4fb0c2f  two views from home cards
```
Trial integration from #97 (5pa8vf): + #102 phkfk5 merged clean (`3069f99`). + #101 lhv1rt conflicts in
`middleware.ts` (trivial: union of protected paths), `app/decisions/[id]/page.tsx` (known; the pinned
demo script keeps both sides) and **`app/knowledge/page.tsx`: two different Knowledge pages** — #91's
organization-scoped collections page and #101's RAG Knowledge page. That is a duplicate implementation
needing a product/engineering choice, so the frontend release candidate was not completed.

## Capability dependencies (runtime)
```
Imports/feeds (#89,#90,#96) ─► invoices / orders / POs / receipts tables (user_id-scoped)
                                   │
         ┌─────────────────────────┼──────────────────────────┐
         ▼                         ▼                          ▼
 lib/finance/receivables (#98)  decisions engine (#87–#95)   data layer read models (#93)
   │   one balance contract        supplier delay, reconcile,   own SQL customer_key
   │                                stale-draft withdrawal,      (lower(btrim(name)))
   │                                outcome verification
   ├─► Ask Starlane tools + no-model answers (server.js)
   └─► Agent Studio finance.receivables_summary (#86)  ◄── fixed in this mission to use it
 Agent Studio engine (#86) ─► tools.js catalog ─► approvals ─► audit; knowledge (#86) + RAG (#94)
 Organizations (#86) map to ONE owner user_id: every tool reads ctx.org.ownerUserId's rows
```

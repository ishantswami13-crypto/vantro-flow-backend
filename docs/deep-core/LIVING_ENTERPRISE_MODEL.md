# Living Enterprise Model (Project Deep Core)

Code: `lib/domain/semantics/` (pure, no database yet).

## What it represents today
| Concept | Where | State |
|---|---|---|
| Entities (items, customers, suppliers, order lines, PO lines) | `materialize.buildGraph` | built per run, with source file + row |
| Relationships | `discover` references (value inclusion) + graph edges (ORDERED, NEEDS, SUPPLIES, DELIVERS, BUILT_FROM) | evidence-backed |
| Business events | `materialize.snapshotEvents` (ETA_MOVED, RECEIVED, LINE_ADDED between two exports) | built |
| Meaning of data | `model.js` assertions: tableRole, columnMeaning, dateOrder, references | built, versioned |
| Permissions | `model.PERMISSIONS` role map, tenant check on every call, money evidence redaction | built (to be swapped for #86 organization roles) |
| Decisions, outcomes | `decisions/decisionLedger.js`, `preparedAction.js` | built |
| Objectives | `preparedAction.objective` (which lines should stay on time, measured after) | built for supplier delay only |
| Constraints, financial records | importer validators + planner | existing |
| Processes, organisational roles beyond the role map, dependencies between objectives | not built | gap |

## Assertion lifecycle
ACCEPTED (independent kinds of evidence agree, margin over the next reading)
or NEEDS_CONFIRMATION / UNRESOLVED -> a person with `model.correct` answers
CONFIRM / CORRECT / REJECT -> new version appended, previous one kept.
Bitemporal: `recordedAt` (when Starlane learned it) and `validFrom/validTo`
(when it is true of the business). `current(model, { atIso })` answers "what
did we believe then".

Strict import: an unconfirmed required field, or an unconfirmed price,
quantity, date or currency, blocks the table. Other unconfirmed optional
fields are left out, never guessed.

## Proposed Postgres mapping (not in this PR; no migration added)
```
semantic_assertions(
  id uuid pk, user_id uuid not null,            -- tenant scope, as every table
  assertion_key text not null,                  -- e.g. field:<source>:<field>
  version int not null, predicate text, subject jsonb, object jsonb,
  status text, evidence jsonb, alternatives jsonb,
  actor_kind text, actor_id text, recorded_at timestamptz, valid_from date, valid_to date,
  unique (user_id, assertion_key, version))
```
Append-only (no UPDATE grants to the app role), RLS on `user_id` like the
other tenant tables once migration 006's auth bridge exists. Answers to
discovery questions become rows here and are reused on the next import of a
file with the same header signature for that tenant only.

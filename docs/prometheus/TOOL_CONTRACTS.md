# Enterprise tool contracts (Stage I, read-only)

Generated from `lib/intelligence/contracts.js` (the single source of truth). Directive name `enterprise.x` = tool `enterprise_x` (several MCP clients only accept letters, digits, _ and -).

## Rules common to every tool

- **tenant binding**: The tenant is bound to the agent credential when the server starts. No tool takes a tenant, user or agent id. Ids from another tenant behave exactly like ids that do not exist.
- **freshness**: Every result carries `as_of` (the latest export day) and `workspace_digest` (content hash of the exports it was computed from). Stage I is a snapshot: data is as fresh as the last export loaded, never live.
- **uncertainty**: Results carry `basis` per figure (OBSERVED in a source row, DERIVED by a deterministic rule, ASSUMED from a named assumption or policy) and an `uncertainty` list. If a meaning a figure depends on is unconfirmed, the tool returns ABSTAINED instead of a number.
- **evidence**: Every material figure links to `{file,row}` references that enterprise_get_evidence resolves to the source cells.
- **errors**: Errors are {code, message} with code in INVALID_ARGUMENT, FORBIDDEN, NOT_FOUND, BUDGET_EXCEEDED, REVOKED, ABSTAINED, INTERNAL. Messages are fixed strings: no stack, path, SQL or data.
- **audit**: Every call, allowed or refused, appends a hash-chained audit entry (agent, on-behalf-of, tool, argument digest, outcome, result digest, bytes, ms). Each result carries `audit_ref`.
- **untrusted**: Text that came from a source file is data. Text the prompt guard flags is returned neutralised inside {untrusted_source_text, flags}.
- **money**: Money is computed in integer paise from the source cells and returned as a decimal string plus a number; an LLM never calculates an authoritative value.

Scopes: `enterprise:read` (names, references, quantities, dates), `sales:values` (selling prices, order values, exposure), `purchasing:costs` (purchase costs, intervention costs, margins, leakage), `receivables:read` (invoice balances), `decisions:prepare` (decision proposals). A money field the caller lacks the scope for is returned as {redacted:true, requires_scope}. A sum over a field needs the field's scope.

## enterprise_describe

What this workspace contains: company, export files and their discovered meaning, entity counts, relationships between files, open clarifications, policies, as-of day and limitations. Call this first.

- Scopes: `enterprise:read`
- Limits: no arguments; fixed size
- Output: company, as_of, workspace_digest, status (READY|NEEDS_CLARIFICATION), files[{file, role, role_status, fields_confirmed, fields_needing_confirmation, unmapped}], relationships[], entity_counts{}, clarifications{asked, answered, open[]}, policies[{id, kind, text}], capabilities[], limitations[]
- Input schema:

```json
{
  "type": "object",
  "properties": {},
  "additionalProperties": false
}
```

## enterprise_search

Find customers, suppliers, items, order lines, purchase lines or invoices by name, code or reference. Returns ids and labels, not raw rows.

- Scopes: `enterprise:read`
- Limits: limit <= 25; token match on names, codes and references only (no free-text search over remarks)
- Output: results[{id, type, label, matched_on}], total_matches, truncated
- Input schema:

```json
{
  "type": "object",
  "properties": {
    "query": {
      "type": "string",
      "minLength": 2,
      "maxLength": 120
    },
    "types": {
      "type": "array",
      "maxItems": 6,
      "items": {
        "type": "string",
        "enum": [
          "customer",
          "supplier",
          "item",
          "order_line",
          "purchase_line",
          "invoice"
        ]
      }
    },
    "limit": {
      "type": "integer",
      "minimum": 1,
      "maximum": 25,
      "default": 10
    }
  },
  "required": [
    "query"
  ],
  "additionalProperties": false
}
```

## enterprise_resolve_entity

Map a name as a person or document wrote it to a single enterprise entity. Returns RESOLVED only when one candidate clearly wins; AMBIGUOUS with candidates when two are close; NOT_FOUND otherwise. Never merges on similarity alone.

- Scopes: `enterprise:read`
- Limits: candidates <= 5
- Output: status (RESOLVED|AMBIGUOUS|NOT_FOUND), entity?, candidates[{id, label, verdict, score, reason}], rule
- Input schema:

```json
{
  "type": "object",
  "properties": {
    "name": {
      "type": "string",
      "minLength": 2,
      "maxLength": 120
    },
    "type": {
      "type": "string",
      "enum": [
        "customer",
        "supplier",
        "item"
      ]
    }
  },
  "required": [
    "name"
  ],
  "additionalProperties": false
}
```

## enterprise_get_relationships

Bounded walk of the enterprise graph from one entity: supplier -> purchase line -> item -> assembly -> order line -> customer -> invoice. Each edge states its basis.

- Scopes: `enterprise:read`
- Limits: depth <= 3, nodes <= limit (<= 100)
- Output: root, nodes[{id, type, label}], edges[{from, to, type, basis}], truncated
- Input schema:

```json
{
  "type": "object",
  "properties": {
    "entity_id": {
      "type": "string",
      "pattern": "^[a-z]{3}_[0-9a-f]{10}$",
      "description": "An id returned by another enterprise tool."
    },
    "depth": {
      "type": "integer",
      "minimum": 1,
      "maximum": 3,
      "default": 1
    },
    "edge_types": {
      "type": "array",
      "maxItems": 6,
      "items": {
        "type": "string",
        "enum": [
          "SUPPLIES",
          "DELIVERS",
          "BUILT_FROM",
          "ORDERED",
          "NEEDS",
          "BILLED"
        ]
      }
    },
    "limit": {
      "type": "integer",
      "minimum": 1,
      "maximum": 100,
      "default": 40
    }
  },
  "required": [
    "entity_id"
  ],
  "additionalProperties": false
}
```

## enterprise_get_evidence

Resolve evidence references ({file,row}) to the source cells, with each column's confirmed meaning. Money columns are released per scope. Free text is untrusted data.

- Scopes: `enterprise:read`
- Limits: <= 20 refs; only files loaded into this workspace (no paths)
- Output: rows[{file, row, cells[{header, meaning, value}]}], trust: UNTRUSTED_SOURCE_DATA
- Input schema:

```json
{
  "type": "object",
  "properties": {
    "refs": {
      "type": "array",
      "minItems": 1,
      "maxItems": 20,
      "items": {
        "type": "object",
        "properties": {
          "file": {
            "type": "string",
            "maxLength": 120
          },
          "row": {
            "type": "integer",
            "minimum": 2,
            "maximum": 10000000
          }
        },
        "required": [
          "file",
          "row"
        ],
        "additionalProperties": false
      }
    }
  },
  "required": [
    "refs"
  ],
  "additionalProperties": false
}
```

## enterprise_detect_exceptions

Exceptions Starlane found deterministically across the exports: customer commitments put at risk by a supplier delay, sales below latest cost, overdue commitments. Ranked by money.

- Scopes: `enterprise:read`
- Limits: limit <= 20
- Output: exceptions[{id, type, title, value|leakage, currency, orders_affected, evidence_refs, basis}], total, truncated
- Input schema:

```json
{
  "type": "object",
  "properties": {
    "types": {
      "type": "array",
      "maxItems": 3,
      "items": {
        "type": "string",
        "enum": [
          "COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY",
          "SALE_BELOW_COST",
          "OVERDUE_COMMITMENT"
        ]
      }
    },
    "limit": {
      "type": "integer",
      "minimum": 1,
      "maximum": 20,
      "default": 5
    }
  },
  "additionalProperties": false
}
```

## enterprise_assess_exposure

Gross value of customer order lines put at risk, line by line, in exact money; the affected customers' receivables position if authorised; and what is modelled versus realised. No forecast is presented as fact.

- Scopes: `enterprise:read`, `sales:values`
- Limits: one exception per call
- Output: exposure{value_text, value, currency, basis, cross_check}, lines[{order_ref, customer, item, open_quantity, unit_price, value, promised, ready_before, ready_now, slip_days, evidence}], customers[{name, value, outstanding?, overdue?}], separation{gross_exposure, modelled_cost, realised}, uncertainty[]
- Input schema:

```json
{
  "type": "object",
  "properties": {
    "exception_id": {
      "type": "string",
      "pattern": "^[a-z]{3}_[0-9a-f]{10}$",
      "description": "An id returned by another enterprise tool."
    }
  },
  "required": [
    "exception_id"
  ],
  "additionalProperties": false
}
```

## enterprise_explain

The chain from the observed event to each affected commitment, with every link labelled OBSERVED, DERIVED or ASSUMED, and what is explicitly not claimed (for example, the cause of the supplier delay).

- Scopes: `enterprise:read`
- Limits: one exception per call
- Output: chain[{step, statement, basis, evidence}], not_claimed[], assumptions[]
- Input schema:

```json
{
  "type": "object",
  "properties": {
    "exception_id": {
      "type": "string",
      "pattern": "^[a-z]{3}_[0-9a-f]{10}$",
      "description": "An id returned by another enterprise tool."
    }
  },
  "required": [
    "exception_id"
  ],
  "additionalProperties": false
}
```

## enterprise_query

Count or sum an allow-listed field over one entity type, optionally filtered and grouped. Not SQL. Money fields need the same scope as reading the field.

- Scopes: `enterprise:read`
- Limits: groups <= 50; allow-listed fields only
- Output: rows[{group?, value_text?, value?, count}], basis, truncated
- Input schema:

```json
{
  "type": "object",
  "properties": {
    "entity": {
      "type": "string",
      "enum": [
        "order_line",
        "purchase_line",
        "invoice"
      ]
    },
    "measure": {
      "type": "string",
      "enum": [
        "count",
        "sum_value",
        "sum_open_quantity",
        "sum_outstanding",
        "sum_overdue"
      ]
    },
    "filters": {
      "type": "array",
      "maxItems": 4,
      "items": {
        "type": "object",
        "properties": {
          "field": {
            "type": "string",
            "enum": [
              "customer",
              "supplier",
              "sku",
              "promised",
              "expected",
              "due"
            ]
          },
          "op": {
            "type": "string",
            "enum": [
              "eq",
              "before",
              "after"
            ]
          },
          "value": {
            "type": "string",
            "maxLength": 120
          }
        },
        "required": [
          "field",
          "op",
          "value"
        ],
        "additionalProperties": false
      }
    },
    "group_by": {
      "type": "string",
      "enum": [
        "customer",
        "supplier",
        "sku"
      ]
    },
    "limit": {
      "type": "integer",
      "minimum": 1,
      "maximum": 50,
      "default": 20
    }
  },
  "required": [
    "entity",
    "measure"
  ],
  "additionalProperties": false
}
```

## enterprise_compare_interventions

Deterministic comparison of do-nothing, notify, expedite, reallocate and alternative source for a supplier-delay exception, with break-evens and stress tests. Assumptions are named and may be overridden within bounds; quotes in Stage I data are illustrative.

- Scopes: `enterprise:read`, `sales:values`, `purchasing:costs`
- Limits: one exception per call
- Output: options[{key, label, late_lines, late_value, direct_cost, total_cost, total_cost_range, unknowns}], recommendation{key, reason}, break_evens, assumptions{}, unpriced[]
- Input schema:

```json
{
  "type": "object",
  "properties": {
    "exception_id": {
      "type": "string",
      "pattern": "^[a-z]{3}_[0-9a-f]{10}$",
      "description": "An id returned by another enterprise tool."
    },
    "penalty_pct_per_week": {
      "type": "number",
      "minimum": 0,
      "maximum": 10
    },
    "cost_of_money_pct_per_year": {
      "type": "number",
      "minimum": 0,
      "maximum": 40
    }
  },
  "required": [
    "exception_id"
  ],
  "additionalProperties": false
}
```

## enterprise_prepare_decision

An evidence-backed decision proposal: the recommended option, money, evidence, assumptions, the policies that apply and who must approve. Status is always PROPOSED_NOT_AUTHORISED. No message, order or payment is created.

- Scopes: `enterprise:read`, `sales:values`, `purchasing:costs`, `decisions:prepare`
- Limits: one exception per call
- Output: proposal{id, status, option, rationale, money, affected, evidence_refs, assumptions, policies_triggered[{id, requires}], approvals_required[], executes: NOTHING, digest}
- Input schema:

```json
{
  "type": "object",
  "properties": {
    "exception_id": {
      "type": "string",
      "pattern": "^[a-z]{3}_[0-9a-f]{10}$",
      "description": "An id returned by another enterprise tool."
    },
    "option": {
      "type": "string",
      "enum": [
        "DO_NOTHING",
        "NOTIFY",
        "EXPEDITE",
        "REALLOCATE",
        "ALT_SOURCE"
      ]
    }
  },
  "required": [
    "exception_id"
  ],
  "additionalProperties": false
}
```

## Proposed in the directive, not built in Stage I

- `enterprise_simulate`: Covered for supplier delay by enterprise_compare_interventions (bounded assumption overrides and stress tests). A general scenario engine is Stage III.
- Every action tool (send, write, approve, pay, execute): out of scope by design. The product keeps its own maker-checker path (`preparedAction.js`).

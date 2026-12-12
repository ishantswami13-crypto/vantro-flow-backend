# Titan Phase 8: context efficiency

## What these numbers are

- **Tokens** are the totals that the agent harness reported for each subagent run. They cover every input and output token across all of that run's turns, and since history is re-sent each turn, the same content is counted more than once. That is the only token figure measured here.
- **Characters** are measured exactly from the archived tool results.
- **Characters are not tokens and not billing.** No price is implied.
- **Sample:** one run per system, one model (Claude Opus 5.5).

## Fixed overhead, measured

A trivial run ("Reply with exactly the word OK", no tools) used **61,007 tokens**. That is the harness's own system prompt and tool definitions, the same for every run, and it has nothing to do with Starlane.

| Run | Total tokens | Minus fixed overhead (task-dependent) | Tool calls | Tool-result chars | Prompt chars |
|---|---|---|---|---|---|
| A: SQL | 121,866 | **60,859** | 26 | 69,770 | 3,057 |
| B: primitives | 92,985 | **31,978** | 13 | 37,602 | 2,996 |
| C: context packets | 88,158 | **27,151** | 7 | 30,326 | 3,039 |

**Once the fixed overhead is removed, B and C used about half (47–55% fewer) of A's task-dependent tokens.** Measured on the raw totals, which is what earlier reports quoted, the difference looks like only 24–28%, because overhead dominates.

## Where the task-dependent context goes (characters, from the logs)

- **A:** `run_sql` results 61,215 of 69,770 (88%). Iterating SQL over raw exports is the cost.
- **B:** the tool list (schemas) 8,828, `assess_exposure` 7,634, `describe` 3,779, `get_relationships` 3,733, evidence 3,210, and the rest. **Tool schemas are the single largest item, at 23%.**
- **C:** context packets 16,229 and evidence 11,213. With 3 tools the list is only 1,765.
- **Not separable from these logs:** the model's own reasoning and output tokens, and the re-sending of history. The harness reports one total per run, so this breakdown cannot be completed.

## Compact typed results: before and after

`lib/intelligence/compact.js` is opt-in (`--compact` in the bridge, `STARLANE_EI_COMPACT=1` in the MCP server). It is **lossless**: `expand(compact(x))` reproduces x exactly, tested on all 24 archived and fresh results in `compact.test.mjs`. It works in four ways:

- arrays of objects become tables;
- repeated long strings are stored once;
- nulls and empty arrays are dropped;
- the duplicate numeric money `value` and the constant `computed_by` are removed.

| | Before | After | Change |
|---|---|---|---|
| B results (13) | 37,602 chars | 34,760 | −7.6% |
| C results (7) | 30,326 chars | 27,661 | −8.8% |

**Not measured:** the effect on tokens. The saving is about 2,700 characters per run, which is small next to the measured spread between runs (B and C differ by 4,800 tokens), so one more agent run could not separate it from noise and was not spent. Measuring it would take several paired runs per mode.

**Bigger levers the logs point to (not implemented):**
1. Send fewer tool schemas. In B, the listing is 23% of the result characters. C's 3-tool surface shows the effect.
2. Return evidence on request rather than inline.
3. The fixed harness overhead (61k tokens) is outside Starlane's control.

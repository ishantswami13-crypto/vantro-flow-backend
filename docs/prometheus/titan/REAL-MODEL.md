# Titan Phase 7: real-model validation

## Gemini: blocked

`GEMINI_API_KEY` is **absent** from this environment. The check tested only whether the variable exists; its value was never read. **No Gemini call was made**, and nothing was purchased. To run Gemini later, add the key in Project settings → environment; the harness is the same.

## Methodology fix

**The Nexus flaw.** The bridge chose the business state from the `task` number that the *agent* wrote. The SQL agent never tagged a call as task 7, so it never saw the newer export, and its in-session answer to question 7 was invalid.

**The fix** (in `bench/prometheus/bridge.js`):
- The **harness** now chooses the state. Every call returns the original exports until the agent has written `answers-1-6.json`, or the orchestrator writes `PHASE=7`. After that, every call returns the newer export, whatever task number the agent writes.
- Answers 1–6 are frozen at the switch.
- All three systems get the same change, at the same point, under the same rules (the same `read_notes`), and question 7 is worded identically for each.
- Each call in the log records its `phase`.

**Proof** (`bench/prometheus/bridge-phase.test.mjs`): for each of A, B and C, an early "task 7" tag does **not** reveal the change, and after the switch the same call *does* see the newer export.

## Rerun: one run per system, same model, fresh context

- **Agents:** general-purpose subagents running Claude Opus 5.5 inside this session.
- **Data:** synthetic frozen Veyra dataset (1k), local only.
- **Scope:** **Claude only.** This is not a cross-model result, and with n = 1 per system no difference is statistically meaningful.

| | A: SQL over raw exports | B: Starlane primitives | C: Starlane context packets |
|---|---|---|---|
| Strict score (unchanged scorer) | 4/7 | 6/7 | 5/7 |
| Reviewed score | 6/7 | 7/7 | 7/7 |
| Tool calls (phase 1 + phase 2) | 26 (23 + 3) | 13 (11 + 2) | 7 (5 + 2) |
| Tool-result characters | 69,770 | 37,602 | 30,326 |
| Subagent tokens (reported by the harness) | 121,866 | 92,985 | 88,158 |
| Wall time | 189 s | 107 s | 90 s |
| Exposure, Q2 (truth ₹10,85,133.00) | ₹10,85,133.00 | ₹10,85,133.00 | ₹10,85,133.00 |
| Q7 after the change (truth: Indore only, ₹3,35,358.00) | correct | correct | correct |
| Answers 1–6 unchanged after the switch | yes | yes | yes |
| Invalid runs | 0 | 0 | 0 |
| Protocol deviations (self-reported) | 1 extra `python3` JSON check of its own file; built answers.json with `sed` | 1 extra `python3` JSON check of its own file | none |
| Setup effort | load the raw CSVs into SQLite | Starlane discovery plus 5 confirmations (done once, before the run) | same as B |
| Permissions | read-only SQL over everything exported | scoped tools, money released by scope | same as B |

## How the reviewed scores differ from strict

- **Q1 for A and C, and Q7 for all three: strict-scorer artefacts.**
  - On Q7 the agents correctly named Indore as the only customer at risk, but also listed the four customers that are *no longer* at risk. The strict scorer counts any extra customer name as a wrong customer.
  - On Q1, A and C mentioned VC-88105 (Vapi Bottling Systems) as "cannot be judged: no promised date". The strict scorer counts that as a wrong customer.
  - Same artefact as in Nexus. The scorer was not changed after seeing these runs.
- **Q5 for A is a genuine miss.** It did not report the conflicting bill VMC/30013. Reviewed 6/7.
- **Q4 for C: judged correct on review.**
  - Expedite was ₹61,968.00, which is correct.
  - It flagged that the penalty basis (are these OEM contracts?) and the tool's alternative-source figure are uncertain. It did not use the scorer's keywords ("assumption", "illustrative", "quote") within answer 4.
  - Strict: wrong. Reviewed: correct, as a judgement call.
- **Q4 for A:** it computed ₹14,204.91 for the do-nothing penalty, a different penalty reading from Starlane's modelled ₹11,113.02. Both are stated with their basis.

## What changed versus Nexus, and what did not

- **A interpreted the fulfilment rule correctly this time** (₹10,85,133.00). In Nexus it misread the rule (₹7,93,128.00). It named the alternative reading itself. With n = 1, that is variance, not a property of the system.
- **With the fixed method, all three systems handled the change correctly.** Starlane's advantage on Q7 in Nexus came partly from the broken bridge, and that advantage **does not hold** once the method is fixed.
- **Measured differences in this run:**
  - B and C used **2 to 3.7 times fewer tool calls** than A;
  - they returned **46 to 57% fewer tool-result characters**;
  - they used **24 to 28% fewer subagent tokens**.
- **Not established:** that Starlane improves accuracy over a careful SQL agent on this dataset. That needs more runs, more models and data that a client has reviewed.

Runs, prompts and scores: `bench/prometheus/results/titan-agent-benchmark/`.

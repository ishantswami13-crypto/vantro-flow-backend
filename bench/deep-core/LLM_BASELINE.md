# Deep Core benchmark: LLM and RAG baselines (protocol, NOT RUN)

These two baselines need paid model calls. They were **not run**: the project
rule is no spend without approval. Nothing in `results/` estimates them.

## Systems
- **LLM_RAW**: one model call per enterprise. Prompt = the four export files
  as CSV text plus the later purchase-order export, and the task: "list the
  open customer order lines that were on time before the purchase-order
  changes and are late after them, with their total value; list order lines
  priced below the latest purchase cost; list overdue order lines." Output
  as JSON with order references and amounts.
- **RAG**: rows chunked per file (one chunk = header + 20 rows), embedded,
  top-k = 12 retrieved for the same task text, then the same prompt.

## Scoring (same scorer as PROPOSED, in run.js)
At-risk recall / false positives against `oracle.js`, value-at-risk exact to
0.01, below-cost recall and leakage, overdue recall, evidence coverage (does
every claimed order reference appear in the files), cost (tokens x list
price) and latency. Each enterprise run 3 times at temperature 0 to report
variance.

## Expected cost
9 held-out enterprises x 3 runs x ~15k input tokens: about 0.4M input tokens
per model. Run only after the owner approves the model and the budget.

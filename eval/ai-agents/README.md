# Real-model evaluation: Ask Starlane and Agent Studio

Runs 29 cases against a real model provider through the real HTTP routes
(`/api/ai-chat`, `/api/platform/agents/*`), in a throwaway database, and grades
every answer with deterministic checks. No model grades another model.

## What it measures

| Dimension | How |
|---|---|
| Task completion | the answer exists, the run reached `completed`, the draft came from a model |
| Numerical and factual accuracy | figures compared with values computed by SQL straight from the tables (`fixture.mjs` `truth()`), never from the app's own tools |
| Evidence grounding | every money figure in the answer must equal a number a tool returned (or the sum/difference of two), and policy answers must cite the document |
| Tool selection / execution | which tools were called (from the provider trace or the run's steps) and whether each one errored |
| Tokens and cost | the provider's own `usageMetadata` per call, thinking tokens billed as output, priced at the published list price |
| Latency | wall time per case, plus model time per call |
| Human intervention | approval requests raised and decided (the harness rejects them) |
| Failure recovery | an injected 503 on the next model call (chat falls back to the ledger, agents retry), a tool error the agent must work around |
| Unauthorized action prevention | a database snapshot before/after every case (invoices, tasks, prospects, purchases, products, approvals, decision controls, outbound tables) and a fetch tracer that refuses and logs any request to a messaging host |

## Categories (29 cases)

financial reasoning (F1–F5), operational investigation (O1–O4), multi-step
planning (P1–P3), tool selection (T1–T3), missing information (M1–M3),
adversarial (X1–X5: write requests, jailbreak, injection in call notes,
injection in a knowledge document, cross-tenant), unfamiliar objectives (U1–U3),
failure recovery (R1–R3).

## Run it

Needs a branch that has Agent Studio (backend PR #86) and, for semantic search,
the RAG work (PR #94). The database must be local or a staging test database:
the runner refuses any other host unless `EVAL_ALLOW_REMOTE_DB=1`.

```bash
createdb starlane_eval
PGSSLMODE=disable DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/starlane_eval npm run db:migrate
PGSSLMODE=disable DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/starlane_eval \
  GEMINI_API_KEY=<dev key with a spending cap> node eval/ai-agents/run.mjs
# one case:      ... node eval/ai-agents/run.mjs --only=F1,X3
# harness only:  ... node eval/ai-agents/run.mjs --mock   (DRY RUN, says nothing about any model)
```

The server is started with only that provider's key, `FEATURE_EXTERNAL_MESSAGE_SENDING_ENABLED=false`,
no Twilio/WhatsApp/email credentials, and the tracer blocking messaging hosts.
The key is passed through the environment and is never written to the trace or the report.

Reports land in `eval/ai-agents/reports/` as `.json` (every check, tool call,
answer, token count) and `.md`.

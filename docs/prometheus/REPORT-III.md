# Project Prometheus III: Infrastructure Realization — founder report (11 Dec 2026)

Nothing was merged, deployed, sent, purchased or changed in production. All data is synthetic. No external party was contacted. The HHO (PR #107/#108) and Tally demos are untouched. No language model was run: `GEMINI_API_KEY` is still not set, so every "agent" result below is a deterministic planner, labelled as such.

## Verdict: PARTIALLY SUPPORTED

The kernel now does the whole job end to end on an unfamiliar fictional company: it reads exports it has never seen, asks where it is unsure, answers typed questions exactly, enforces who may see what, retires answers when the business changes, and runs at 100,000 records on a laptop-class machine. Against a strong SQL baseline it is more reliable (7/7 vs 7, 3 and 4 of 7) and gives an agent a whole task in about 2,000 tokens. What is still unproven is the part the thesis depends on most: that a **real model** does better with these tools than with raw data, and that **anyone will pay**. Until those two are measured, this is strong infrastructure without proof of demand.

## 1. Recovered state and what was finished first
Prometheus I/II left a kernel (13 tools), an MCP server, a flagged lab API, a frozen held-out experiment and a five-tab lab. The highest-priority gap was that a founder could not *experience* the system on unfamiliar data. That came first (Founder Sandbox), then security, then scale. No second engine was created: everything runs on Deep Core.

## 2. Canonical architecture
`docs/prometheus/ARCHITECTURE.md`. One engine (Deep Core), one entity representation (the compiled workspace), one agent authorisation layer (Aegis), no new database. Bridge and the product exist; Kernel, Aegis and API/MCP are prototypes on the branch; Intelligence Vault (persisted answers and knowledge) is proposed, not built.

## 3. Semantic compiler (what exists)
Deep Core discovers file roles and field meanings from the data, records evidence and alternatives, and asks a person when material (Veyra: 5 questions, e.g. whether "Account Holder" or "Region Desk" is the customer). A purchase file cannot be silently re-read as sales orders: the sandbox refuses that correction without a written reason and records the evidence it overrode (screenshot `03b`). Currency, units, credit notes, duplicate and conflicting bills, unapplied receipts and undated lines are kept as typed data issues. **Not built:** versioned, persisted mappings. Tally regression cases preserved: `tallyDemo` 13/13, tally-variants output identical before and after this round.

## 4. Typed primitives
13 contracts in `lib/intelligence/contracts.js` (inputs, scopes, limits, errors), each answer with tenant, `as_of`, data digest, evidence rows, basis and audit reference. Money is integer paise. No figure comes from a model. New this round: tenant binding is enforced on every call.

## 5. MCP + API
Same kernel over stdio MCP (SDK 1.32.2) and the flagged HTTP lab API. The eight-step workflow (load, principal, discover tools, context, affected commitments, exposure, compare, evidence) runs in `agent-demo.js` and in the sandbox. Clients actually tested: MCP Inspector CLI and the local harness (11/11). **Not tested** with Claude, ChatGPT or Gemini as clients; no compatibility claim.

## 6. Context packets (measured, frozen held-out set)
One call per task, authorised sections only, withheld sections listed. 7/7 correct at 1k, 10k and 100k with 7 calls total, about 2,000 tokens per task. Raw exports for the same company: about 22k, 225k and 2.25M tokens. Token counts are character estimates (÷4), not tokenizer counts.

## 7. Decisive experiment
Deterministic protocol (no model) on the frozen held-out set: raw-data SQL 7/7, 3/7, 4/7; Starlane tools 7/7 at every size; context packets 7/7. The SQL failures are a reasonable heuristic counting a stock-covered order line, which is exactly the judgement the kernel encodes. **Model experiment: NOT RUN.** The Gemini harness is ready (`bench/prometheus/experiment.js --model`, bounded to 220 calls); it needs `GEMINI_API_KEY` in Project settings.

## 8. Scale (`bench/prometheus/results/scale-veyra.json`; 4 shared vCPUs, 16 GB, Node 22)
| Records | Compile | Heap | Exposure | Context packet | Business change |
|---|---|---|---|---|---|
| 905 | 0.08 s | 3 MB | 0.8 ms | 1.0 ms | 0.05 s |
| 9,102 | 0.49 s | 24 MB | 6 ms | 7 ms | 0.40 s |
| 91,023 | 4.9 s | 224 MB | 55 ms | 82 ms | 5.0 s |

The first run found the planner rescanning the whole bill of materials for every order line: 100k compile took 14.1 s and the first option comparison 29 s. An index (same rows, same order) cut those to 4.9 s and 1.5 s; Deep Core, HHO-variant and Tally-variant outputs are identical before and after. Authorisation overhead is not measurable at this size (a desk-scoped credential is as fast or faster, because it sees fewer lines). Known ceiling: every change is a full recompile. Nothing measured justifies distributed infrastructure.

## 9. Product integration (honest)
Only `/lab/intelligence` consumes the kernel. The sandbox has its own agent builder (name, objective, target, tools, credential) and knowledge entry, but **Agent Studio, Vault, Spaces, Missions and Executive Brief do not use the kernel yet, and App Studio (general app generation) does not exist.** Table in ARCHITECTURE.md.

## 10. Founder Sandbox
Ten steps covering all fourteen asks, on fictional Veyra Motion Controls. 15 real screenshots and a 1360×900 recording in `sandbox-screenshots/`. To run it yourself:
```bash
# backend
cd vantro-flow-backend && npm ci
LAB_TOKEN=founder-local node scripts/intelligence-lab-local.js
# frontend (second terminal)
cd vantro-flow-frontend && npm ci
NEXT_PUBLIC_API_URL=http://127.0.0.1:4100 npm run dev
# open http://localhost:3000 and paste the sign-in line the backend printed into the browser console, then go to /lab/intelligence → Sandbox
```
What a run showed: an agent with the delivery objective (target ₹5,00,000) measured ₹8,29,248 exposure, **objective not met**, and prepared a proposal that executes nothing. After "Rohtak moves VSA-5501 a further 6 days", 2 earlier ids were retired, asking about the old exception returned STALE, and the rerun recommended an alternative source instead of notifying customers.

## 11. Website draft
`website-draft/index.html` (local file, `noindex`, not deployed). Headline kept as proposed: "Enterprise intelligence infrastructure for the agent economy." Alternatives considered: "Your business, compiled for agents" (clearer, narrower) and "Exact answers about your business, for any agent" (plainest, loses the infrastructure framing). Every figure on the page is from this work; developer and enterprise experiences are labelled "proposed"; no partners, production or traction implied.

## 12. Developer quick start
`docs/prometheus/QUICKSTART.md`. Two transports, the 13 operations, auth, an example result, every error code, limitations. No SDK: the contracts are small JSON schemas and an SDK would add nothing yet.

## 13. Business model
`20-MEETINGS-AND-COMMERCIAL.md`. Route A (direct, fixed-fee evaluation) is the only route that can collect money in December; one evaluation at ₹50,000, or HHO at the proposed price, would reach the target. Routes B (embedded via ERP/Tally partners) and C (developer infrastructure) are January conversations. No willingness to pay has been observed.

## 14. HHO and Tally
Checked read-only in the mailbox. **HHO (Sat 12 Dec, 11:30 AM IST) is still unconfirmed by HHO.** **Tally is booked for Fri 18 Dec at 2:30 PM IST** (not 5 PM), and their 10 Dec "are we meeting today?" email has no reply from you. Keep both frozen demos; questions to ask are in the same file.

## 15. Security gate
Production is still offline and still NO-GO for confidential data (Aegis P0s unchanged: Railway 2FA, OAuth grant, Neon/Supabase inspection). Not re-checked: no production access was used. Local tests this round (`lib/intelligence/security.test.mjs`, 16 checks, plus 18 change/scope, 25 route and 11 MCP checks): tenant isolation, record authorisation, agent tool scope, prompt injection in source names and in a person's note, aggregate leakage under a desk scope, cache isolation, permission revocation, canary credentials never in output or audit, kernel never reads credentials, invalid and 2,000 fuzzed requests, budgets and oversized arguments. **Four real defects found and fixed:** (1) a credential issued for one tenant could read another tenant's workspace if handed it; (2) `__proto__` as a tool name crashed the gate and as an argument key slipped past the contract; (3) an injected customer name came back as a JSON string and broke the receivables join; (4) oversized requests got an HTML error page instead of a JSON 413.

## 16. Thesis under attack
- **Where conventional is equal or better:** on simple sums and lookups SQL is as accurate and uses fewer tokens. The advantage is concentrated in judgement-heavy questions (what is actually late after stock, BOM and promises). The claim should be narrowed to that.
- **What is not evidence:** deterministic protocol results are not model results; synthetic companies are not customers; an MCP server is not an integration.
- **No moat claim.** The defensible part, if any, is the encoded operational judgement plus the question-asking compiler, and that is only defensible once real exports and real outcomes confirm it.

## Milestone status
Reproducible kernel ✓ · unfamiliar synthetic enterprise ✓ · working interface ✓ · end-to-end authorised agent task ✓ (deterministic) · fair comparison ✓ (protocol), ✗ (model) · founder-accessible experience ✓ · clear commercial proposition ✓ (written, untested).

## Branches and PRs
Backend `claude/project-thread-onsdmk`, draft [PR #109](https://github.com/ishantswami13-crypto/vantro-flow-backend/pull/109) (this round: 13fe0c2, d91e2f7, 5d99573, aaa1206). Frontend same branch, draft [PR #120](https://github.com/ishantswami13-crypto/vantro-flow-frontend/pull/120) (f3d79f9). Neither should be merged before review; the lab stays behind `FEATURE_ENTERPRISE_INTELLIGENCE_LAB_ENABLED` (off).

## Decisions only you can make
1. Confirm HHO for tomorrow (or move it), and reply to Tally about 10 Dec / 18 Dec.
2. Add `GEMINI_API_KEY` in Project settings if you want the model experiment run (bounded, about 220 calls).
3. Decide the evaluation price (route A) and whether to close the Aegis P0 items this month, since any paid evaluation depends on them.

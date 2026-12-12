# Titan Phase 9: product workflow in the real UI

## How it was run

- **Browser:** headless Chromium driven by Playwright, at 1360×900.
- **Page:** `/company-intelligence` on the real Next.js frontend (PR 120 head 6d1cb0b, `next dev`).
- **Backend:** the real `/api/platform` router from this branch, served by `scripts/starlane-local.js`.
- **Database:** a fresh local Postgres 16 database (`starlane_walk`, all 81 migrations applied).
- **Data and model:** synthetic Veyra data. There is no language model; the agent engine is the labelled deterministic planner.
- **Evidence:** screenshots and the full API traffic (status plus the first part of each body) are in `walkthrough/` (`log.json`). **Every figure on screen came from an API response.** All 40 platform calls returned 200 or 202, and there were no page errors.

## Steps and what happened

| # | Workflow step | Result in the UI | Screenshot |
|---|---|---|---|
| 1 | Bridge import | The workspace was created, and **Import all** loaded the 7 exports (7 × `POST /intelligence/import` = 200) | 01, 02 |
| 2 | Meaning and ambiguities | Starlane asked its questions with the evidence for each, e.g. *In "VMC-articles.csv", is "Physically Present" the on hand? — values fit… 100% numbers, 0–299* | 02 |
| 3 | Persistent understanding | Each answer became a new version (v8 → v13), and the version history lists who answered what | 03, 07 |
| 4 | Executive Intelligence findings | The Supplier Commitment Intelligence app rendered from the kernel: 1 open supplier-delay exception, **₹8,29,248** revenue exposed, 4 data issues needing a person, version 14 with its digest | 04 |
| 5 | Agent Studio agent | Agent built and test-run. Status completed; engine `starlane-deterministic-planner`; 5 tool calls, each with an audit ref and v14; 0 model tokens. The output names its proposal `prp_…` "executes nothing" | 05 |
| 6 | Intelligence app | Same as step 4 (the app is the declarative intelligence app) | 04 |
| 7 | Spaces permissions | **Not available in the UI.** See the gaps below | 09 |
| 8 | Mission | *Reduce overdue receivables by 20% in 30 days*: baseline ₹14,91,858 (v14), target ₹11,93,486.40, progress 0% | 06 |
| 9 | Business change | *Rohtak Sensorics moves VSA-5501 a further 6 days* → new version v16; the retired ids are listed | 07 |
| 10 | Stale marked | *Asking about the old id now answers STALE: … computed in version 15; changed: Rohtak Sensorics moves VSA-5501 a further 6 days* | 07 |
| 11 | Recalculate | After Refresh, the app shows version 16 with a new digest. Exposure is still ₹8,29,248: the longer delay makes no further line late, which is consistent with the kernel test (a longer delay cannot shrink exposure) | 08 |

## Gaps found (honest)

1. **Spaces (record-level permissions) have no UI.** The backend API exists and is tested (`GET/PUT /intelligence/spaces`, 33 checks). The `/spaces` page in the app is a *different* feature (company spaces). Under the local launcher it shows "needs migration 071", because its endpoint is not served there, so that message is a harness artefact and not a migration problem. Assigning a Space today needs the API.
2. **An earlier agent result is not marked stale on screen.** After the change, the agent run panel still shows the v14 output. It is labelled "v14", but there is no STALE badge. The mission and change panels do say STALE.
3. **Question wording** reads awkwardly ("is 'Physically Present' **the on hand**?"). The field labels need human phrasing.
4. **Six 404s in the console** come from shell widgets calling endpoints that the local launcher does not serve. The intelligence journey itself had none.
5. **The agent is the deterministic planner, not a model.** The UI says so. The agent step has not been shown with a real model.
6. **One path only.** Every question was answered "Yes". The "No" path and the Titan continuity review (re-import with drift) were **not** exercised in the UI, and no UI for continuity review exists yet; it lives in the benchmark only.

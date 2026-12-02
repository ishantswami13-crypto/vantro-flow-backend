# Security and correctness findings

Severity uses the directive's P0–P4. "Fixed" means fixed on branch `claude/project-thread-y6uern`
with a test that fails on the old code. Nothing here was tested against live systems.

| ID | P | Finding | Status |
|---|---|---|---|
| F1 | P0 | Agent Studio `finance.receivables_summary` (#86) summed five currencies into one figure, double-counted a duplicate import, counted a cancelled bill, ignored a credit note. An agent would brief a treasury committee with a meaningless number. | **Fixed**: tool now reads `lib/finance/receivables.js`; `tests/platform.receivablesTool.test.mjs` |
| F2 | P0 | Shared contract's customer key kept only `a-z0-9` and Devanagari: every Chinese/Arabic/Japanese name became "" so distinct customers with the same invoice number were merged as "duplicates" and their balances lost. | **Fixed**: NFKC + Unicode letters/marks/numbers; `customer_id` preferred when present |
| F3 | P0 | `lib/features/core.js` `customerKey` ASCII-only: a collections Mission for one CJK-named customer selected all CJK-named customers' overdue invoices (wrong recipients if a reminder were later approved). | **Fixed** + empty key matches nobody; `features.test.mjs` |
| F4 | P1 | Ambiguous dates (`03/04/2026`) were parsed by `Date.parse` (US order) or silently treated as not overdue. | **Fixed** in shared contract: only unambiguous formats; else "overdue unknown" and listed |
| F5 | P1 | Missing invoice amounts became verified zero; missing currency silently INR. | **Fixed** in shared contract: `incomplete` list; `assumed_currency_rows` disclosed |
| F6 | P1 | 3-decimal currencies (KWD/BHD/OMR) rounded to 2 decimals. | **Fixed**: integer thousandths internally |
| F7 | P1 | #93 read model disagrees with the contract (duplicates ×2, credits ignored). Flag-gated off (`STARLANE_DATA_LAYER_ENABLED`). | **Open**: do not enable `/api/data` for finance figures until it reuses the contract |
| F8 | P1 | Missions planner sums open amounts across currencies, no duplicate handling. | **Open** |
| F9 | P2 | `entityResolution.normalizeName` ASCII-only: "Müller" and "Mäller" normalise equal (capped at PROBABLE_MATCH, never auto-merged, so no silent merge); CJK names never match (creates duplicates instead of merges — the safe direction). | Open, documented |
| F10 | P2 | Status vocabulary is English-only: German "Storniert" is not treated as cancelled. | Open, documented in test |
| F12 | P1 | `npm audit --omit=dev`: **high** in `xlsx` (all versions on npm; SheetJS publishes fixes outside npm) — customer XLSX uploads are parsed with it; **moderate** in `qs` 6.7.0–6.16.0 (dependabot PR #79 open). | Open: move `xlsx` to the SheetJS CDN build ≥0.20.2 or parse XLSX in an isolated worker with size/time limits; merge #79 |
| F11 | P2 | Two migrations share prefix 072. Safe with filename-keyed ledger. | No action; do not rename applied files |

Controls observed in code (not independently pen-tested here): Agent Studio wraps every tool result in
`<untrusted_data>`; external and financial tools always require human approval (definition.js);
viewers cannot run agents; cancel limited to requester or admin; mission eval asserts an injected
`connections.http_request` is never attempted. The international mission fixture includes a prompt-
injection document; its real-model check is BLOCKED with the rest of the model evaluation.

Secret scan: `npm run security:secrets` passed on the RC. Not done: SSRF and rate-limit negative tests against the
integrated build, secret-rotation review. No compliance certification exists or is claimed.

# Starlane x Tally demo (Operation Ascension)

SYNTHETIC DATA ONLY. Apex Industrial Supplies Pvt Ltd is fictional. Outcomes are simulated. Nothing is sent.

## Run

```
node scripts/deep-core/tally-demo-data.js            # (re)write the dataset; already committed
node scripts/deep-core/tally-demo.js                 # narrative in the terminal
node scripts/deep-core/tally-demo.js --html out.html # 9-step walkthrough page (arrow keys)
node scripts/deep-core/tally-demo.js --json          # full result
node lib/domain/discovery/tallyDemo.test.mjs         # 12 checks against hand-worked figures
node bench/deep-core/tally-variants.js               # robustness probe (11 Tally-style variants)
```

No database, network or model. Tally is not contacted: step 1 runs the bridge
(`tally-connector/tally-sync.mjs --test`) on `tally-connector/demo-apex-*.xml`.

## Hand-worked expected figures (as of 2026-12-08)

| Figure | Value | Working |
|---|---|---|
| Outstanding | 33,00,800 | 56,200 + 6,85,000 + 4,40,500 + 5,10,000 + 4,34,900 + 1,76,500 + 1,77,650 + 6,15,150 + 2,04,900 |
| Overdue | 23,03,100 | the first six bills above |
| Over 90 days | 7,41,200 | S/2401 (119 days) + S/1988 (271 days) |
| S/2433 outstanding | 4,40,500 | 5,40,500 less receipt R/655 1,00,000 |
| Value at risk from the PO slip | 9,93,000 | 10 x 24,900 (SO 0419) + 12 x 62,000 (SO 0418) |
| Below-cost leakage | 2,500 | 25 x (2,400 - 2,300) |
| Expected cost of the delay | 4,402.73 | penalty 0.5%/week x (2,49,000 x 5/7 + 7,44,000 x 4/7) + cost of money 12% x (2,49,000 x 5 + 7,44,000 x 4)/365 |
| Penalty break-even (ALT_SOURCE beats NOTIFY) | 5.35%/week | (33,600 - 1,387.73) / 6,030 = 5.342, first 0.01 grid step above |
| Narmada exposure if dispatched | 29,94,650 | 22,50,650 + 7,44,000 |
| Narmada carrying cost | 537.70/day | 16,35,500 x 12% / 365 |

## Defects found and fixed while building it

1. `interventions.js`: the penalty break-even was tested only against the runner-up at base, which can tie the best option (REALLOCATE that moves nothing). It reported "NOTIFY stays cheapest up to 10%/week" when ALT_SOURCE is cheaper from 5.35%. Now every priced option is checked. Regression check in `tallyDemo.test.mjs` fails on the old code.
2. `discover.js`: a list price found through one reference was filed under another reference's table, so `discover()` crashed (`dateOrder` of undefined) when a sales export named items by description or carried "Dr" amounts. Now the price relation remembers its own table.

## Known failure (not fixed)

With item names instead of codes, or "Dr" suffixes on sales amounts, the PO and SO exports are given each other's roles. In the "Dr" case the SO file is ACCEPTED as purchase lines without a question; only the PO file is questioned. A careful steward would refuse, but a click-yes steward would not. Results: `bench/deep-core/results/tally-variants-run-1.txt`.

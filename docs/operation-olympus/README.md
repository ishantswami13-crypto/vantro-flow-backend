# Operation Olympus: HHO manufacturing demo (synthetic)

Kestrel Automation Co. is a fictional robotic machine-tending cell builder made for the HHO Automation meeting (12 Dec 2026). It is not HHO and contains no HHO data.

```
node scripts/deep-core/mfg-demo.js                   # narrative
node scripts/deep-core/mfg-demo.js --html out.html   # offline walkthrough (13 screens)
node scripts/deep-core/mfg-demo.js --json            # full result
node lib/domain/decisions/buildLead.test.mjs         # 7 checks
node bench/deep-core/mfg-variants.js                 # 5 independent export variants
```

What changed in the engine:
- `planFulfilment({ ..., buildDays })`: a unit built from components is ready `buildDays[productId]` calendar days after its last component arrives (never before today). Finished stock and resale items are unaffected. Absent = unchanged behaviour.
- Penalty break-even is searched both ways from the base rate (the old scan from 0% mislabelled a below-base flip).

Results (10 Dec): full suite 97/97 files; Apex Tally and Meridian outputs unchanged; held-out benchmark unchanged; variants 2/5 correct, 0 wrong answers (Chinese headers, ROC dates and one noisy PO export stop safely). Meeting package: project files `operation-olympus/`.

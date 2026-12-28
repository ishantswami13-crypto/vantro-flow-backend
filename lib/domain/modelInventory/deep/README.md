# Deep tests

Six tests that find something out from a lender's own files. Each is one pure module (no database, no network) with the same shape.

| Module | Asks | RBI paragraphs |
| --- | --- | --- |
| `replay.js` | Does the live system give the score the approved scorecard gives? | 7(3), 29, 35, 40 |
| `weakSpots.js` | Where did the bad loans come from, and which group does worse than its score says? | 16, 29, 36, 49 |
| `retest.js` | Did a model, often a vendor's, change between two runs of the same cases? | 43, 46, 47 |
| `provisions.js` | Are defaults in each grade higher than the PD used for provisions? | 14, 16, 29, 36 |
| `answers.js` | How many answers of a chat tool were wrong or made up, when a person marked them? | 29, 43, 49(2) |
| `values.js` | How far are values that a model estimates or reads from the true ones? | 29, 36, 43 |

`caseFile.js` reads the files for all of them and refuses columns that hold personal data. `card.js` reads and checks an approved points table. `index.js` runs a test in its own thread, with a time limit. `report.js` prints any of them. Routes: `lib/routes/modelDeep.js`; tables: migration 110, with later kinds in 111 and 113. Only results and file fingerprints are stored.

## What a module exports

- `look(files, options)` → what a person must confirm before the run (headings, codes that may mean blank), or `{ error }`.
- `run(files, options)` → `{ error }` or `{ state, result }`.
- `findings(test, model)` → proposals for findings `[{ title, severity, detail, source, owner }]`; a person raises or turns down each one.

`files` is an object of Buffers. `state` is `Within`, `Watch`, `Over` or `Cannot tell`.

`result` is what is stored and printed, so it must hold no row of the file and no loan number:

```
{ headline: 'one sentence, the main answer',
  numbers: [{ label, value, note? }],              // value is text ready to show
  tables: [{ title, note?, columns: [..], rows: [[..]] }],   // text cells, at most 40 rows each
  points: ['what was found, one sentence each'],
  cannot: ['what this test does not show'],
  data: { ... } }                                  // the same figures as numbers, for other code
```

## Wording

Say "differs from the approved scorecard", never "wrong". Say "bad loans" and "amount applied for", never "loss". Say "question for the CFO", never "under-provided". Never say "compliant", "proven cause" or "avoidable". The RBI gives no numbers: every limit is Halvor's own and the result says so.

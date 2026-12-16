# Paid review runbook (Northmore replay)

One customer, their own exports, one afternoon. Everything runs on the analyst's laptop: no database, no network, no model calls, nothing sent. Tool: `scripts/deep-core/replay.js`.

## 1. Ask the customer for (CSV or XLSX, as their ERP or Tally saves them)

| File | Needed | Notes |
|---|---|---|
| Item master / stock summary (item code, on-hand) | yes | as of one day: that day is `--as-of` |
| Bill of materials (parent, child, qty per) | if they assemble | |
| Open purchase orders (PO, supplier, item, qty, promised date) | yes | |
| Open sales orders (SO, customer, item, open qty, price, promised date) | yes | |
| A later export of the open POs, or "PO X moved to date Y" | for a delay replay | `--later` or `--delay` |
| Goods-receipt (GRN) history, last 6-12 months | recommended | supplier, promised date, received date: `--history` |
| Outstanding invoices (Tally Bills Receivable or similar) | recommended | `--receivables` |
| Build time per assembled item, and how many build at once | ask in the meeting | `--build SKU=days`, `--slots SKU=n` |
| Late-penalty terms, borrowing rate, any expedite or other-supplier quote | ask in the meeting | `--penalty`, `--cost-of-money`, `--expedite`, `--alt-source` |

English, Traditional and Simplified Chinese headers are read. Taiwan ROC dates (115/12/18), 年月日 dates, full-width digits, Indian and western number formats, title rows above the header and Excel date cells are handled.

## 2. Run

Put the four main files in one folder. Keep the later PO export, GRN history and receivables files outside it (or pass them by path; they are excluded from the folder scan).

```bash
# Day one, no supplier news: which promises are late, tight or safe; room per PO;
# with receivables, who owes overdue money and has orders ready to ship soon
node scripts/deep-core/replay.js ./acme --as-of 2026-12-10 --currency INR --build PMP-SET=3 --history ./grn.csv --receivables ./outstanding.csv

# A specific delay
node scripts/deep-core/replay.js ./acme --as-of 2026-12-10 --delay PO/26-27/311=2026-12-19 \
  --build PMP-SET=3 --receivables ./outstanding.csv --history ./grn.csv \
  --expedite 2026-12-12:38000 --alt-source "2:2100:Rajkot dealer" --penalty 0.5:5 --cost-of-money 11
```

For a review that runs over several days, run the promise check on each day's fresh exports into the same folder: each check is kept in `northmore-replay/checks/promise-check-<day>.json`, and the next day's report opens with what changed since the last one (promises that got worse or better, PO dates and open quantities that moved, lines that are new or no longer open). `--since <file>` compares with a specific earlier check instead.

The first run stops with exit code 2 and writes `northmore-replay/questions.md` and `answers.json`. Go through the questions **with the customer**: set each `decision` to `CONFIRM`, `CORRECT` (with `object`) or `REJECT`. Run again; answers are kept.

Exit codes: 0 done, 1 error (message says which file and column), 2 questions open, 3 nothing at risk, 64 bad arguments.

## 3. Check before anything leaves your laptop

- **Every number traced.** Pick the largest at-risk order and check its line in the SO file, its PO, and (if built) the BOM by hand. Each finding in `replay-result.json` lists its evidence: file, row and what that row says. Rows count from the header row (the header is row 1, the first data line row 2); title rows above the header and blank lines are not counted, so in a spreadsheet with a title, look a few lines lower.
- **"Not used" columns.** The files section lists columns that were not read. A "Pending" or "Recv Qty" column is named with a check that it changes nothing; if the report says it differs, stop and ask the customer.
- **Placeholders.** Every term not given by the customer is marked PLACEHOLDER. Do not present a recommendation that turns on a placeholder (see the sensitivity lines) as a finding.
- **Projections are projections.** The "if suppliers slip as usual" section is from the GRN history, not a supplier's date. Fewer than 5 receipts gives no prediction.
- **Currency.** Totals add the base currency only; other currencies are counted, not added.
- **Read "In short" first, then the files section.** It warns, in this order, when: no stock column was read (every order then looks short); lines could not be checked (item code not in the item master, or no promise date); order, PO, item-master or BOM rows were refused; PO lines are past their date and not received (planned as arriving today). The files section names what was changed on the way in: repeated page headers and total rows left out, stock added up across godowns, negative stock counted as 0, rows identical to an earlier row counted once, lines marked closed or cancelled left out. Each of these is a question for the customer before the report is final.

## 4. Deliver

`northmore-replay/replay-report.html` opens offline (no scripts, no network) and prints to A4 PDF. `replay-summary.md` is the same text. `replay-result.json` holds every line, including those the report only counts. After a promise check, `promise-check.csv` has every order line for the customer's own Excel.

## 5. After the review

Delete the folder and `northmore-replay/` (including `checks/`, which holds each day's order lines and PO dates) from your laptop, or hand them to the customer. Nothing was stored anywhere else.

## What the replay does not do

- It plans earliest promise first, whole lines only (it reports how much of a late line could ship as a part shipment, but does not plan that way).
- Stock is as of the export day; movements after it are not seen.
- Supplier lateness is one number per supplier (80% of past receipts); no item or season effects.
- The prepared action is simulated. Nothing is sent to a supplier or customer.

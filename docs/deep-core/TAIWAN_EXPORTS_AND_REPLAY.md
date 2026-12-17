# Taiwan / China exports and the customer replay

Status: on branch `claude/project-thread-4r5kh5`, stacked on PR #108. SYNTHETIC data only.

## What changed

| Gap (from `EVALUATION_RESULTS.md`, 10 Dec) | Fix |
|---|---|
| ROC calendar dates (`115/12/18`) not read | `ledgerImport.parseDateWithOrder` reads a three-digit leading year as ROC (+1911), `年月日` dates (Gregorian and ROC) and full-width digits. Two-digit ROC years (before 2011) are **not** read: they collide with day/month/year. `detectDateOrder` reports `calendar: 'ROC'` with the reason. Shared by the receivables, operational and Deep Core imports. |
| Traditional Chinese headers stopped the import | `lib/domain/operations/headerVocabularyZh.js`: Digiwin / TIPTOP (Traditional) and Kingdee / Yonyou (Simplified) column names, merged into the importer's field aliases. CJK headers match by containment as a *partial* match only (`採購數量(PCS)` is suggested, never silently accepted). Chinese status words (未結案, 已結案, 作廢). |
| Correcting a file's role left it blocked (`unknown field "order_ref"`) | `discover(..., { roles })` holds person-decided roles fixed; `model.rederiveFields` supersedes the old role's column meanings (history kept) and adds the new role's. The pipeline does this after every role correction. |
| "Buyer" column on a PO export refused a person's "yes, these are purchase orders" | "Buyer" (and 採購人員 / 采购员) names the purchasing agent on a PO export, so it no longer counts as a contradiction. "SO No" on a PO file still does. |
| (found today) Chinese, Arabic and Hindi names all normalised to `""` | Ported PR #102's Unicode `normalizeName` (identical code) so the two stacks merge cleanly. Before: every Chinese customer was one entity and the replay named the wrong customer on the at-risk path. |
| Chinese names were not "text" | Profiles count letters in any script; 4+ Han characters count as a multi-word name. |

## Variant benchmark (`node bench/deep-core/mfg-variants.js`)

Before (10 Dec, run 1): 2 of 5 correct. Now (run 2): **8 of 8 correct, 0 wrong answers, 0 silent wrong meanings.**

| Variant | Questions | Corrections |
|---|---:|---:|
| Base demo files | 5 | 0 |
| Shuffled columns + noise (Buyer, Remarks, Tax %) | 6 | 0 |
| Traditional Chinese headers | 6 | 0 |
| ROC dates | 5 | 0 |
| Simplified Chinese headers, Chinese names, 年月日 dates (new) | 5 | 0 |
| Taiwan worst case: Traditional headers + full-width ROC dates + Chinese names + buyer/remarks/tax/amount columns (new) | 7 | 1 |
| **Held out**: Chinese synonyms not in the vocabulary (new; leakage check enforced) | 19 | 9 |
| Partial receipt | 5 | 0 |

Read honestly: the Traditional/Simplified variants use standard ERP words that are now in the vocabulary, so they test the vocabulary. The held-out variant uses words Starlane has never seen; it is correct only because a simulated steward answers 9 corrections from ground truth, and role correction now re-derives the columns. With a real person that is about 19 questions for four files. Same author wrote the variants and the fixes.

Unchanged, checked before/after: Tally Apex demo, Meridian (Allzone) PoC, Kestrel (HHO) demo outputs identical; held-out benchmark (`bench/deep-core/run.js`) identical; tally variants identical.

## Customer replay (`scripts/deep-core/replay.js`)

For the paid supplier-delay replays (Pneumatics India, Allzone, HHO): point it at a folder of the customer's own exports.

```
node scripts/deep-core/replay.js ./customer-files --as-of 2026-09-15 --currency INR \
  --delay PO-2291=2026-10-20 --build FG-100=5
```

1. First run writes `northmore-replay/questions.md` and an `answers.json` template and stops (exit 2). Nothing is pre-answered.
2. The customer fills in CONFIRM / CORRECT (+ value) / REJECT. A contradicted reading needs `"override": true` and a reason.
3. Second run writes `replay-summary.md` (files understood, what changed, at-risk orders with the supplier→PO→item→order→customer path, value, options compared, every assumption labelled PLACEHOLDER or given, uncertainty) and `replay-result.json`.

Either `--delay PO=YYYY-MM-DD` (the delay the customer remembers) or `--later <file>` (a second export). Contract terms via `--assumptions terms.json` (same shape as the demo manifests). Pure and local: no database, network or model; the prepared action is simulated; delete the folder at the end.

### Cash with delivery risk (`--receivables`)

Add `--receivables outstanding.csv` (Tally Bills Receivable as CSV/XLSX, or any outstanding-invoices export). It is read by the production receivables importer (its questions join `answers.json` as `receivables:*`), and for each customer with a late order the summary shows what they already owe, how much is overdue and the oldest bill, the exposure if the late order ships unpaid, and the overdue carrying cost at the stated cost of money. Customers are matched across files by exact name or the legal-name key ("Northgate Valve Pvt Ltd" = "Northgate Valve"), never fuzzily.

## Sub-assembly build times

`--build` (and the manifests' `buildDays`) now chain: a part inside a sub-assembly waits for the sub-assembly's build days and then the finished item's (`commitments.bomPathLead`). A part used on two paths takes the longer one. With build days for the top item only, results are unchanged (Kestrel demo identical). Checked by `lib/domain/decisions/subAssemblyLead.test.mjs` (5 hand-worked cases).

## Build capacity (`--slots`)

`--slots CELL-MT6=1` says how many units of an item can be built at the same time (assembly bays, integration teams). Each built unit holds a slot for that item's build days; a unit whose parts are in waits for the next free slot (`planFulfilment({ buildSlots })`). Absent = unlimited, the earlier behaviour. On the Kestrel files with one bay, the 28-day robot delay puts SO-26-7001 and SO-26-7005 at risk (NT$6,970,000) and shows SO-26-7002 was already late before it (ready 19 Feb vs 29 Jan); hand-checked in `tests/deepCoreReplay.test.mjs`. The Kestrel demo itself is unchanged. Checks: `lib/domain/decisions/buildSlots.test.mjs`.

## Quotes and contract terms as flags

`--expedite 2026-12-28:60000`, `--alt-source 10:95000:Local distributor`, `--penalty 0.5:5` (% per week : cap %), `--cost-of-money 4` (% a year). Given terms are labelled given; anything missing stays a labelled PLACEHOLDER. With the Kestrel manifest's base-case terms the replay reproduces the HHO demo's totals exactly (do nothing 84,464; expedite 60,000; reallocate 118,720; other supplier 285,000), checked in `tests/deepCoreReplay.test.mjs`.

## Several shipments moved at once

Each single-delay finding holds the other moved shipments fixed, so an order late only because two parts slipped together appears in none of them. `COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAYS_COMBINED` (exceptions.js) compares the plan with every moved shipment on its earlier date against now, counts each order once, marks the ones late only because of the combination, and says which single shipment keeping its date would save each order. Emitted only when two or more shipments moved, so every single-delay demo is unchanged. Checks: `lib/domain/discovery/combinedDelays.test.mjs`. The replay prints it when you pass several `--delay`s.

## Supplier track record from past receipts (`--history`)

`lib/domain/discovery/supplierReliability.js` reads a receipt (GRN) history: supplier, promised date, received date, optionally PO and SKU. Columns are found by exact header name (English and Chinese ERP headers) or named with `--history-columns received=Posting Date`; a file whose columns cannot be found is refused with its headers, never guessed. Day/month order is decided per date column (ROC and 年月日 dates read too); a column that contradicts itself is refused.

Per supplier: receipts, on-time share, typical (median) lateness, the lateness 80% of receipts arrive within, and the worst. Percentiles use the nearest-rank method. Fewer than 5 receipts: shown, but no prediction.

Projection ("if suppliers slip as usual"): each open line from a supplier with a prediction and positive 80% lateness moves by that many days, and the moves go through the same single and combined delay detectors. Lines past their date, fully received, or already moved by the customer with `--delay` are left alone. The report says plainly it is a projection, not a supplier's date.

- `--history` alone is the outlook: who usually slips and which orders that would make late. Kestrel sample (`bench/deep-core/datasets/kestrel-cells/history/grn-history.csv`, SYNTHETIC): Arcwell 80% within 15 days, so PO-26-2611 18 Dec to 2 Jan and SO-26-7001 (21-day build) ready 23 Jan vs promised 20 Jan: TWD 3,450,000. Lumina +8 and Delta +3 are absorbed by stock on hand.
- With `--delay`, the stated delay's answer is unchanged (10,210,000) and the track record follows it as an extra section.

Checks: `lib/domain/discovery/supplierReliability.test.mjs` (8, hand-worked) and three replay tests.

## How much room each open PO has

`lib/domain/discovery/slipTolerance.js`: for each open purchase line, the plan is re-run with that line 1, 2, 3 ... days later (others held) until an order that is on time now goes late, up to 90 days. Only the days where the plan can change are planned: where the moved line passes another line of the same item, or passes an on-time order's promise minus its build path; lines whose item no on-time order needs are not planned at all (items feeding a slotted build are scanned day by day). Checked equal to trying every day on 200 random plans in the tests (and 4,000 once by hand). On a synthetic 300-PO / 1,000-order book this took 6 s instead of 69 s. With `--history`, the replay prints it next to each supplier's usual slip and marks **Ask now** where the usual slip is larger than the room. Kestrel: PO-26-2611 has 12 days (until 30 Dec), Arcwell usually slips 15, so SO-26-7001 is flagged; Delta (22 days of room, slips 3) is not. Checks: `slipTolerance.test.mjs` (3) and the replay outlook test.

## Part shipments

The planner still reserves whole order lines (all-or-nothing), so statuses and every at-risk total are unchanged. It now also reports, per late line, how many units could still ship by the promise as a part shipment (`onTimeQty`): for a bought item, the units that arrive by then; for a built item, the units whose parts arrive by the promise minus the build path; with build slots, the units whose slot finishes by then. A line supply cannot cover gets no figure. Findings carry `partialShipment.amountIfAccepted` (the late units only), and the replay prints one line only when some units can ship. Meridian (Allzone files): 262,575 at risk; SO-102 can ship 10 of 150 panels by 29 Nov, so the late part is 250,070. Checks: `partialShipment.test.mjs` (5) and a Meridian replay test.

## Promise check (replay with no change given)

`node scripts/deep-core/replay.js <folder> --as-of <day>` with no `--delay` or `--later` no longer refuses: it prints every open customer order as the plan stands (`lib/domain/discovery/promiseBoard.js`): late, not covered by stock or open POs, tight (3 days or less to spare), safe, or unknown (no promise date), with the margin in days and the POs each order waits on, then the room per open PO. Totals add the base currency only and count other currencies separately. Meridian: 1 late (SO-106, promise already passed), 4 tight (395,821), PO-A1 has 2 days of room before SO-102 goes late. Checks: `promiseBoard.test.mjs` (3) and a replay test.

## "In short" at the top of every summary

Both replay modes now open with three to five lines before the file list, each repeating a figure shown in full further down: what becomes late and why, the late part if customers take part shipments, the cheapest option against doing nothing, the customer who already owes the most overdue, and the projection from past receipts. In the promise check: counts per state, the orders late or not covered now with their value, the PO with least room (and the supplier's usual slip when it is larger), and the top before-you-ship customer. Kestrel: "TWD 10,210,000 of customer orders (SO-26-7001, SO-26-7002) become late because Arcwell Robotics moved PO-26-2611 by 28 days." Meridian: "the late part is INR 250,070: SO-102 can ship 10 of 150 on time."

## Since the last check

Each promise check keeps a small snapshot (order lines with state and margin, open PO lines with date and open quantity) in `northmore-replay/checks/promise-check-<day>.json`. The next check on a later export day compares with the newest earlier one, or with `--since <file>`, and says what got worse or better, which PO dates and open quantities moved, and which lines are new or no longer open (`lib/domain/discovery/promiseChanges.js`). Lines are matched by order number and item, PO lines by PO number and item, never by internal hashes, so reordered exports still match. A promise that lost margin but stayed in the same state is not listed as worse. Kestrel, 10 Dec then 11 Dec with the later PO file: SO-26-7001 safe to late (12 days to spare, then 16 late), SO-26-7002 safe to late (21 to spare, then 7 late), PO-26-2611 28 days later; the late total is TWD 10,210,000, the same as the stated-delay replay. Checks: `promiseChanges.test.mjs` (4) and a replay test.

## Notes to customers whose orders will be late

Drafts only, one per customer, for the owner to send in their own words: the order, its due date, the new expected ship date and, where some units can still go on time, the part-shipment offer ("We can ship 10 of the 150 by 29 Nov 2026 and the rest by 2 Dec 2026"). The supplier is not named. An order that is in stock and only past its date gets "it is ready and we can ship it now" with no supplier reason. In a delay replay the notes appear only when the recommended option leaves the orders late; with the HHO quotes (expedite recommended) none are written. Nothing is sent from the replay.

## By customer, and the spreadsheet

The promise check adds a table per customer (open lines and value, late or not covered value with the orders, tight value, next due date and, with `--receivables`, the overdue amount for every customer matched by exact name or legal-name key), most late value first. Every order line is also written to `northmore-replay/promise-check.csv` for Excel: UTF-8 with a byte-order mark so Chinese and Hindi names show correctly, and text starting with = + - @ is prefixed with a quote so the sheet never runs a formula from a customer's file.

## Printed exports: page headers and total rows

Exports printed to CSV (Tally and many ERPs) repeat the header at each page and end with "Grand Total" or 合計 rows. Left in, a repeated header reads as a PO numbered "PO" with a date of "ETA" and can stop a column being recognised; on the Meridian files with one page break and a total per file, the replay stopped with an unanswerable question. The replay now leaves these rows out (`lib/domain/semantics/tableClean.js`) and names them per file. Dates saved from a spreadsheet as "General" arrive as day numbers (46353 = 27 Nov 2026); before, the date column was not recognised and the person had to name it, then every row failed. A column whose header names a date (ETA, Due, 交期 ...) and not money or a count ("Amount Due" is left alone), with 90% or more whole numbers between 2000 and 2050, is now read as dates and named. It is strict: a repeated header must match cell for cell (3+ cells, 80% of the filled cells), a total row must have a total label as its only text with every other cell a number; "Total Solutions Pvt Ltd" or an item "Total Station" stay. Same promise check as the clean files. The shared ledger importer used by the app is unchanged.

## A line-number column is not the open quantity

Found by probing the Meridian files with one order split into two lines: once "Ln" held 1 and 2 instead of always 1, it was ACCEPTED with no question as the quantity still to deliver, because small whole numbers are always below the ordered quantity. Every order then counted 1 or 2 units. A column shaped like line numbers (whole numbers from 1, small, almost no gaps) now gets no evidence from that comparison, so it can only become the open quantity by its name or a person's answer. The same probe found the wider gap: a count such as "Boxes" (2 to 12, always below Qty) was also ACCEPTED as the open quantity. The open and received quantities change every total, so without their name they are now ACCEPTED only when the values tie them to the ordered quantity (equal to it on some lines; for received, 0 on some), otherwise proposed for a person. Demos, variants and the benchmark (43 questions, 0 silent wrong) are unchanged. The replay also says in "In short" how many order and PO rows were left out, and a repeated order line now gets advice that matches what the importer reads ("a column headed Line or Line No").

## Item codes typed differently

When an order or PO line's item is not in the item master ("LED 40W" in the SO export, "LED-40W" in the item master), the line is never linked by guess. Before, it showed as "Unknown" in the table while "In short" said "0 late"; now "In short" says how many lines could not be checked and why, and the files section lists each unknown code with its rows and, where exactly one item has the same letters and digits ignoring spaces, dashes and case, the likely match for a person to fix.

## Rows that repeat an earlier row

The importer counts a row identical to an earlier one once (in a bill of materials, the same part, product and quantity twice). That was silent; the replay now says it per file with the row numbers, and for a bill of materials adds that if the part is really needed on both rows, the total goes in one row's quantity. Planning is unchanged.

## Closed and cancelled lines

A Status column ("Status", "Line Status", 狀態 ...) whose values are words the importer knows (Open, Pending, Closed, Short Closed, Cancelled, 已結案 ...) is now read. PO lines marked closed or cancelled are not counted as supply and order lines marked dispatched, delivered or cancelled are not counted as demand; each is named in the files section and, for POs, in "In short". Before, a cancelled PO still counted as arriving: on the Kestrel files with PO-26-2611 cancelled, the promise check said every order was safe; now SO-26-7001, SO-26-7002 and SO-26-7005 are not covered. No demo file has a status column, so demos, variants and the benchmark are unchanged.

## POs past their date

An open PO line whose date has passed and is not received is planned as arriving today (the planner's rule). The room table used to leave such lines out, so on the Kestrel files run on 20 Dec (three POs 2 to 4 days overdue) the report showed only Guardline's line with 63 days and said nothing about the overdue ones. Now each overdue line is in the room table with "N days overdue" and its room counted from today (Arcwell: 10 days, until 30 Dec), "In short" names the overdue lines, and the drafted supplier question asks "When will you deliver?". The breakpoint search still equals the day-by-day scan (test with an overdue line). On such a late book the PO file's date column was also no longer proposed as the expected date ("mostly in the future" fails), so the person had to type the header; the only date column of an open-lines file is now proposed for confirmation (never accepted on that alone). Demos, variants and benchmark unchanged.

## Stock listed per godown

Tally and most ERPs can export the stock summary godown-wise: one item on a row per godown or warehouse. The importer refuses an item that appears twice with different values, so the second godown's stock was dropped and orders showed late that were not (Meridian with LED-40W as Main 80 + Branch 40: SO-101 "late"). The replay now adds the rows up per item when the file has a godown / warehouse / location column (倉庫, 庫別 ...) and the rows differ only in that column and the quantity, says so per item, and reads the file again. Rows that differ in anything else (Allzone's "LED Panel 40W duplicate" at price 1) are still refused. "In short" now also counts refused item-master and BOM rows.

## Negative stock

Tally allows negative closing stock (more issued than received), written "-20" or "(20)". Two problems: the importer refuses the row, which drops the item (on the Allzone files the "LED Panel 40W duplicate" row at stock 5 then took its place), and "(20)" was not seen as a number at all, so the whole stock column went unread and every order was planned as if nothing was on hand, with no warning. Now "(20)" profiles as a negative number, negative stock is counted as 0 and named, and if no stock column is read from the item master "In short" says so first. Demos, variants and benchmark unchanged.

## Money columns are not identifiers

A unique column of whole amounts written as money ("2,450,000.00") was taken as a key, so a PO's "Unit Cost" that happened to equal the item master's "Std Cost" became a reference: the customer was asked whether it pointed at Std Cost, and after a correct "no" the unit cost stayed unread. On the Taiwan files it was worse: the line amount (金額) was proposed as the unit cost. A number column needs fewer than half its values money-shaped to count as an identifier now. Kestrel demo: 4 questions instead of 5, Unit Cost read, every result identical (findings, schedule, options, totals). Variants: fewer questions in all 8; Taiwan worst case 7 to 5 questions and 1 to 0 corrections; held-out 19 to 15 and 9 to 8 (`results/mfg-variants-run-3.txt`). Tally, Meridian and benchmark outputs unchanged.

## Prices written with their unit

A rate column exported as "450/pcs" or "₹450 per Nos" was not read as a number, so every order showed no value and the option money added up to 0 with no warning. When at least half a numeric-looking column ends in a per-unit suffix, the suffix is dropped and the file note names the column. If no price is read at all, "In short" now says so first, so a 0 total is never taken as "nothing at risk".

## Zero written "Nil", and headings in capitals

Tally and hand-kept sheets write zero stock as "Nil". That one word made the whole "Closing Qty" column look like text, so no stock was read and every order showed late (the report did say "no stock column was read" first, but the answer was still wrong). In a column whose other values are all numbers, "Nil", "None" and "Zero" now read as 0 and the file note names them. A column of only "Nil" is left alone.

A person correcting a column types its heading as they see it. On a file headed "ORDERED" or "Ordered:", the answer "Ordered" was refused as "not in the file" and the file was blocked. When exactly one heading matches ignoring case, spaces and a trailing colon or full stop, that heading is used. Demos, variants and benchmark unchanged.

## One party written two ways

Indian exports often write the same party as "Kiran Electricals" on one order and "M/s KIRAN ELECTRICALS PVT LTD" on the next. The report counted them as two customers in "By customer" (splitting the late value) and wrote two supplier drafts for one supplier. Customers and suppliers are now grouped by the same legal-name key used for receivables and history matching (case, punctuation and legal-form words set aside, and now a leading "M/s" or "Messrs."), never by likeness. The first spelling is shown and the others are named next to it. Demos, variants and benchmark unchanged.

## POs with no expected date

An open PO line with a blank ETA was imported but not counted as supply (the planner cannot place it in time), and the report said nothing: the order it was meant for showed "not covered by stock or open POs", which was false, and no supplier was asked. Now "In short" names each undated line and the late or uncovered orders that need its item (directly or as a kit part), and the supplier draft asks for a date. The plan itself is unchanged: an undated line is still not counted. Demos, variants and benchmark unchanged.

## Extra files in the folder

Each kind of list is read from one file. A second order file ("orders part 2") got no role and an unanswerable question ("Is it a list of null?"); confirming it errored and rejecting it blocked the whole check. A summary sheet dropped in the same folder did the same. Now:

- Files with exactly the same column headings are read as one list, under the first file's name, and said. A row in both parts is counted once and named.
- A file that reads as no list, or as a kind already read from another file, gets a plain question that says which ("It reads most like open customer order lines, but those are already read from another file").
- Answering REJECT leaves that file out instead of blocking the rest, and "In short" says it was left out.

Demos, variants and benchmark unchanged. A second order file with different columns is still not merged: its rows must be copied into the main file.

## Workbooks with one list per sheet

A customer who keeps items, BOM, POs and orders as sheets of one .xlsx had only the first sheet read; the other lists were dropped with no word, and the run then failed for lack of orders and POs. Every sheet with a header row is now its own table, named "file.xlsx [Sheet]" (a one-sheet workbook keeps the file name, so earlier answers still apply). Sheets with the same columns are read as one list, as with files. The Meridian files as one workbook give the same promise check. Demos, variants and benchmark unchanged.

## Units that differ

The plan has no unit conversion: an order for 10 Box of an item whose stock is counted in pcs was compared as 10 pcs, with no word. Where the item master and the order or PO file both have a unit column (UOM, Unit, UQC, 單位) and they disagree on a line, "In short" says so first and names the line. Spellings of one unit count as the same (Pcs, Nos, Each; m, Mtr; kg, Kgs). Nothing is converted. Demos, variants and benchmark unchanged; Kestrel gives no warning.

## Dates that look mistyped

A promise typed 2016-11-29 for 2026-11-29 made SO-102 "3650 days late", let it take stock ahead of SO-101 (which then showed late too), and drafted a customer note saying "due 29 Nov 2016". A promise more than a year before the export, or any promise or ETA more than two years after it, is now said first in "In short" ("2 dates look mistyped: SO-102 promised 2016-11-29 (10 years before the export)"), and no customer note is drafted on such a date. The dates are still used as written: nothing is guessed. Demos, variants and benchmark unchanged.

## Quantities written with a measure

Stock written "1000.5 Mtr" or "0 Kit" was refused ("is not a quantity"), so the item dropped out and its orders could not be checked. A measure after the number (m, Mtr, kg, Kgs, L, Ltr, ml, g, Set, Kit), like Pcs and Nos before, is the item's own unit and is read. Units that hide a multiplier (Box, Case, Pack, Dozen) are still refused, so "10 Box" is named instead of being read as 10 pieces. Demos, variants and benchmark unchanged.

## POs delivered in parts

A PO line delivered in parts is often exported as one row per delivery: same PO, item and price, each with its own date and quantity, and no line-number column. The importer kept the first row and refused the rest, so later deliveries were dropped from supply and orders that needed them showed "not covered". Rows that differ only in date and quantities (ordered, open, received) are now kept as separate deliveries. The later ones show as "PO-A1 #2" (in a supplier draft, "PO-A1 (delivery 2)"), and the file note names them. `--delay PO-A1=...` moves every delivery of PO-A1, and a `--later` export is read the same way. A row that differs in anything else (price, supplier) is still refused and named. The same applies to order files with no line column. Demos, variants and benchmark unchanged.

## Large exports

A synthetic export of 800 items, 1,500 PO lines and 4,000 order lines took 60 seconds, nearly all in the room-per-PO search: each PO line's re-plans re-ran every order. Orders only compete through shared items (an order's own item and its bill-of-materials leaves), so each re-plan now runs on the orders, stock and PO lines of the moved line's item group. Same run: 1.3 seconds, identical summary, promise check and room table. A new test checks the result against re-planning every order (150 random plans with kits and build days).

The same file showed a second issue. The item master's "Sale Rate" (unique whole numbers) was taken as an identifier, so the order file's "Rate" was proposed as a reference to it. A correct "no" then left the order price unread and every value was 0. A column headed as money (Rate, Price, Cost, Amount, MRP, Value, 單價, 金額) is no longer a key. Demos, variants and benchmark unchanged.

## A delay that harms nothing, and answers that clash

- A stated delay that makes no on-time order late now says so ("Result: this delay makes no order late") instead of failing when the book already has late orders. Those are in the promise check.
- Answering REJECT for one field ("Vendor Promise is not the purchase date") leaves that column free, so CORRECT can give it to the expected date. Before, the rejected guess still blocked it.
- If answers.json gives one column two meanings, the run stops with exit 1 and says which column, which file and which two fields, and what to do. It no longer prints a stack trace.

## Many delays at once (receipt history on a large export)

With `--history`, every open line of a usually-late supplier is moved by its usual lateness, so hundreds of lines can move at once. Each was re-planned against the whole order book twice. Now the plan as it stands is made once, and each moved line re-plans only the orders that share items with it (`commitments.prepareMoves` / `planOneMove`, the same item groups the room search uses). On 4,000 orders and 1,500 PO lines: 66 s to 3.4 s for the promise check, 54 s to 4.2 s with a stated delay, the same report word for word. A test compares this with a full re-plan on 200 random plans.

## Ordinal dates and two-row headings

- Dates written with an ordinal day ("27th Nov 2026", "Nov 27th, 2026", "1st-Dec-26") are read. Before, a column written that way was not seen as a date at all, so the expected date had to be named by hand. A bare "27th" or "3rd Floor" is still not a date.
- A heading split over two rows, as merged cells look when saved as CSV ("Pending" above "Qty", "Sales" above "Order No"), is read as one heading ("Pending Qty", "Sales Order No"). The second row must be all heading words, with no digits, and must fill a column the first row left blank. A first data row of names ("Kiran, Pune") stays data.

## A supplier getting later

The track record now compares each supplier's most recent receipts with the ones before, ordered by received date. "Recent" means the last third of its receipts, and never fewer than 5. A supplier counts as getting later when both its typical lateness and its 80% lateness rose by 3 days or more. Then its open lines are projected with the recent 80% figure, the "can slip" table shows "(lately)", and In short names it. A supplier getting earlier is mentioned, but the projection keeps its whole record: one good run is not yet a habit. With fewer than 10 receipts, nothing is said.

## Key customers (`--key-customer NAME`, repeatable)

The accounts the business would serve first. Names are matched as company names, so "M/s Kiran Electricals" is the same as "Kiran Electricals". A name with no open order is listed, in case it is misspelled.

- Promise check: In short says where their lines stand. A "Key customers" section lists their late and tight lines, each with its ready date as the plan stands and its ready date if key customers were served first. The planner is the same; only the order of serving changes.
- It then says what serving them first would do. Which of their late lines it puts back on time, and which other customers' lines it makes late instead (they would need telling). A line that stays late gets a reason: its promise is already past, or it waits on supply no earlier order uses, or it competes with another key customer for the same stock. Which key customer comes first is the owner's call.
- Delay mode: In short says whether a key customer is among the orders made late.
- Values stay in each line's own currency ("INR 12,505 + USD 600"), never converted.
- Hand-checked on the Meridian files in tests/deepCoreReplay.test.mjs.

## If one supplier stopped delivering (promise check)

Each supplier's open PO lines are taken out in turn, with everything else left as it stands. The table lists the orders that are on time now and would then be late or not covered, their value (in each line's own currency), how many customers they belong to, and the items for which this supplier is the only open source. In short names the most depended-on supplier. Spellings of one company ("Acme Ltd", "ACME LIMITED") count as one supplier. Only orders sharing items with that supplier's lines are re-planned, the same item groups as the room search. On the large synthetic export (25 suppliers, 4,000 orders) the whole promise check takes 1.7 s. `lib/domain/discovery/supplierExposure.test.mjs` checks it by hand and against a full re-plan on 150 random plans.

## Not done

- Units are only compared, never converted: a pack size (1 Box = 10 pcs) is not read from any file.
- A column of all zeros ("Recv Qty") or one equal to the ordered quantity ("Pending") stays unread. The replay now says so in the report and checks it changes nothing; where the values differ, discovery already reads the column (Apex with one part-delivered order: at risk drops from 993,000 to 744,000, checked in the replay tests).
- Integration with PR #102's `lib/import/locale.js` (localized dates for the receivables mapper) when the stacks merge: both now read `2026年3月12日`; only this branch reads ROC.
- The usual-slip projection treats each supplier's lateness as the same for every item and season. It notices a supplier getting later (above), not seasons. 80% is fixed, not a flag yet.
- No real Taiwanese export has been tested. Vocabulary is from ERP conventions, not customer files.

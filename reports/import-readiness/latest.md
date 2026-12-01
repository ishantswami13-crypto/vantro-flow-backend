# Accounting import readiness — harness run

Run 2026-12-01T04:15:40.321Z · as-of 2026-12-01 · commit fefbd82 · database: throwaway local Postgres

**49 PASS · 1 INFO**

| Area | Check | Result | Detail |
|---|---|---|---|
| mapping | tally-bills-receivable: auto-proposed column mapping | PASS | 5/5 fields right (5 confirmed, 0 asks a human), 0 missed, 0 wrong, 0 extra |
| reconciliation | tally-bills-receivable: every row accounted for | PASS | 27 data rows in file; importer read 27; accepted 21 + rejected 5 + duplicates skipped 1 = 27 |
| mapping | tally-bills-receivable: field values on accepted rows | PASS | 168/168 field values exactly right |
| missing-values | tally-bills-receivable: planted defects caught | PASS | 6/6 defects rejected or skipped; 0 imported as if valid; 0 good rows wrongly rejected |
| missing-values | tally-bills-receivable: rejection row numbers match the spreadsheet line | PASS | planted on lines 27, 28, 29, 30, 31; importer reported 27, 28, 29, 30, 31 (header on line 4) |
| reconciliation | tally-bills-receivable: control totals (count, invoiced, outstanding, overdue per currency) | PASS | INR: 21 invoices, invoiced 4657445.95, outstanding 4657445.95, overdue 4197261.11 — exact match |
| privacy | tally-bills-receivable: unneeded columns are dropped from the invoice records | PASS | no PII canary in normalised records |
| mapping | zoho-books-invoices: auto-proposed column mapping | PASS | 9/9 fields right (8 confirmed, 1 asks a human), 0 missed, 0 wrong, 0 extra |
| reconciliation | zoho-books-invoices: every row accounted for | PASS | 40 data rows in file; importer read 40; accepted 35 + rejected 5 + duplicates skipped 0 = 40 |
| mapping | zoho-books-invoices: field values on accepted rows | PASS | 315/315 field values exactly right |
| missing-values | zoho-books-invoices: planted defects caught | PASS | 5/5 defects rejected or skipped; 0 imported as if valid; 0 good rows wrongly rejected |
| missing-values | zoho-books-invoices: rejection row numbers match the spreadsheet line | PASS | planted on lines 37, 38, 39, 40, 41; importer reported 37, 38, 39, 40, 41 (header on line 1) |
| reconciliation | zoho-books-invoices: control totals (count, invoiced, outstanding, overdue per currency) | PASS | INR: 34 invoices, invoiced 8191260.7, outstanding 4510028.25, overdue 3980569.6 — exact match / USD: 1 invoices, invoiced 12500, outstanding 12500, overdue 12500 — exact match |
| reconciliation | zoho-books-invoices: currencies kept separate | PASS | currencies: INR, USD |
| privacy | zoho-books-invoices: unneeded columns are dropped from the invoice records | PASS | no PII canary in normalised records |
| privacy | zoho-books-invoices: preview response hides email, GSTIN, PAN, phone and address | PASS | no canary identifier in the preview response; 20 sample cells shown hidden or masked, e.g. ["[hidden]","[hidden]","[hidden]","••••••0000"] |
| mapping | quickbooks-invoice-list: auto-proposed column mapping | PASS | 6/6 fields right (4 confirmed, 2 asks a human), 0 missed, 0 wrong, 0 extra |
| reconciliation | quickbooks-invoice-list: every row accounted for | PASS | 30 data rows in file; importer read 30; accepted 26 + rejected 4 + duplicates skipped 0 = 30 |
| mapping | quickbooks-invoice-list: field values on accepted rows | PASS | 208/208 field values exactly right |
| missing-values | quickbooks-invoice-list: planted defects caught | PASS | 4/4 defects rejected or skipped; 0 imported as if valid; 0 good rows wrongly rejected |
| missing-values | quickbooks-invoice-list: rejection row numbers match the spreadsheet line | PASS | planted on lines 32, 33, 34, 35; importer reported 32, 33, 34, 35 (header on line 5) |
| reconciliation | quickbooks-invoice-list: control totals (count, invoiced, outstanding, overdue per currency) | PASS | INR: 26 invoices, invoiced 6456719.59, outstanding 4812793.2, overdue 4078693.47 — exact match |
| duplicates | quickbooks-invoice-list: two spellings of one customer flagged, not merged | PASS | [["Kapoor and Sons Pvt Ltd (Fixture)","Kapoor & Sons (Fixture)"]] |
| privacy | quickbooks-invoice-list: unneeded columns are dropped from the invoice records | PASS | no PII canary in normalised records |
| privacy | quickbooks-invoice-list: preview response hides email, GSTIN, PAN, phone and address | PASS | no canary identifier in the preview response; 1 sample cells shown hidden or masked, e.g. ["call owner after 6pm: [phone hidden], PAN [PAN hidden], [email hidden]"] |
| mapping | accountant-ledger-v1: auto-proposed column mapping | PASS | 8/8 fields right (8 confirmed, 0 asks a human), 0 missed, 0 wrong, 0 extra |
| reconciliation | accountant-ledger-v1: every row accounted for | PASS | 24 data rows in file; importer read 24; accepted 24 + rejected 0 + duplicates skipped 0 = 24 |
| mapping | accountant-ledger-v1: field values on accepted rows | PASS | 216/216 field values exactly right |
| missing-values | accountant-ledger-v1: planted defects caught | PASS | 0/0 defects rejected or skipped; 0 imported as if valid; 0 good rows wrongly rejected |
| missing-values | accountant-ledger-v1: rejection row numbers match the spreadsheet line | PASS | no rejections expected or reported |
| reconciliation | accountant-ledger-v1: control totals (count, invoiced, outstanding, overdue per currency) | PASS | INR: 24 invoices, invoiced 6613371.58, outstanding 4208775.13, overdue 4208775.13 — exact match |
| privacy | accountant-ledger-v1: unneeded columns are dropped from the invoice records | PASS | no PII canary in normalised records |
| read-only | preview of all 4 exports writes nothing to the database | PASS | database row writes before 11963, after 11963 |
| duplicates | bills already synced from Tally are not imported again from a Zoho file | PASS | 3 of 3 Tally-synced bills skipped |
| reconciliation | tally-bills-receivable: committed rows match the preview | PASS | inserted 21, expected 21 |
| reconciliation | zoho-books-invoices: committed rows match the preview | PASS | inserted 32, expected 32 (35 valid − 3 already from Tally) |
| reconciliation | quickbooks-invoice-list: committed rows match the preview | PASS | inserted 26, expected 26 |
| reconciliation | accountant-ledger-v1: committed rows match the preview | PASS | inserted 24, expected 24 |
| reconciliation | database totals after commit equal the independent control totals | PASS | INR: 102 invoices, invoiced 25409791.19, open 18157422.8 / USD: 1 invoices, invoiced 12500, open 12500 |
| duplicates | re-uploading the exact same file is a no-op | PASS | alreadyImported=true, invoices 106 → 106 |
| duplicates | the same export re-saved (different bytes) adds no invoices | PASS | inserted 0, unchanged 21, invoices 106 → 106 |
| duplicates | a newer export of the same ledger updates invoices instead of adding them | PASS | inserted 0, updated 3 (expected 3 newly paid), now Paid 3, invoices 106 → 106 |
| isolation | a second business importing the identical file gets its own rows and does not touch the first | PASS | tenant B inserted 35 (expected 35, no Tally rows for B), tenant A invoices 106 → 106 |
| duplicates | the same file submitted twice at once (double-click) is stored once | PASS | invoices 26 (expected 26); outcomes: inserted 26 / alreadyImported |
| duplicates | two exports of the same invoices submitted at once are stored once | PASS | invoices 26 (expected 26); 0 invoices stored twice; outcomes: inserted 26 / inserted 0 |
| privacy | PII canaries (email, GSTIN, PAN, phone, address) stored nowhere — scanned 937 text/json columns | PASS | zero matches |
| privacy | phone numbers are stored only where the owner mapped a phone column | INFO | 32 invoices for tenant A carry a phone (from the Zoho "Phone" column the mapping confirmed). Phones are needed for reminders; sending stays behind FEATURE_EXTERNAL_MESSAGE_SENDING_ENABLED and owner approval. |
| privacy | HTTP preview/commit responses (incl. error responses) contain no canary identifier | PASS | 8 responses, statuses 200,200,200,400,200,200,200,400; found: none |
| privacy | server log during those imports contains no canary identifier | PASS | 25 log lines scanned; found: none |
| privacy | written reports (latest.json, latest.md) contain no canary identifier | PASS | scanned both files after redaction |

## Mapping proposed with no human help

- **Tally Prime — Bills Receivable (Display > Statements of Accounts > Outstandings)**: 5/5 right; missed none; asks a human for nothing; extra none
- **Zoho Books — Sales > Invoices > Export (CSV)**: 9/9 right; missed none; asks a human for status; extra none
- **QuickBooks Online — Reports > Invoice List (export to CSV)**: 6/6 right; missed none; asks a human for customer, outstanding; extra none
- **Accountant spreadsheet (.xlsx with real date cells), October export**: 8/8 right; missed none; asks a human for nothing; extra none

## Failures and warnings in detail

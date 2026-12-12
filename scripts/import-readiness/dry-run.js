#!/usr/bin/env node
// FILE: scripts/import-readiness/dry-run.js
// Read-only check of a real accounting export BEFORE anything is imported.
// Use it on a file the business has authorised you to look at, on your own
// machine:
//
//   node scripts/import-readiness/dry-run.js <export.csv|xlsx> [--mapping confirmed.json] [--as-of YYYY-MM-DD] [--show-names] [--json out.json]
//
// What it guarantees:
//   - It writes nothing but the optional --json report. No database, no
//     Starlane server, no network: every outbound socket is blocked before
//     the file is read, so the data cannot leave this machine through it.
//   - The report masks customer names and invoice numbers (short hashes)
//     unless --show-names is given, never prints a row's other columns, and
//     hides email, GSTIN, PAN, IFSC, Aadhaar and phone numbers anywhere in
//     its text. It is safe to paste into a ticket.
//
// It runs the same code the app runs on upload (ledgerImport.previewLedger
// and normalizeRows), so what it reports is what an import would do.
// --mapping takes the confirmed choice, e.g.
//   {"mapping":{"customer":"Party's Name","invoice_date":"Date","outstanding":"Pending Amount"},"dateOrders":{"Date":"DMY"}}

const net = require('net');
const tls = require('tls');
const blocked = () => { throw new Error('dry-run is offline: network access is blocked'); };
net.Socket.prototype.connect = blocked;
tls.connect = blocked;

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const L = require('../../lib/domain/decisions/ledgerImport');
const { redactDeep } = require('../../lib/privacy/identifiers');

const argv = process.argv.slice(2);
const opt = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : null);
const file = argv.find((a, i) => !a.startsWith('--') && !(i > 0 && argv[i - 1].startsWith('--') && ['--mapping', '--as-of', '--json'].includes(argv[i - 1])));
if (!file) {
  console.error('usage: node scripts/import-readiness/dry-run.js <export.csv|xlsx> [--mapping confirmed.json] [--as-of YYYY-MM-DD] [--show-names] [--json out.json]');
  process.exit(2);
}
const showNames = argv.includes('--show-names');
const asOf = opt('--as-of') ? Date.parse(`${opt('--as-of')}T00:00:00Z`) : Date.now();
const salt = crypto.randomBytes(8); // per run: masked labels cannot be joined across reports
const mask = (s) => (s == null || s === '' ? s : showNames ? s : `#${crypto.createHash('sha256').update(salt).update(String(s).toLowerCase()).digest('hex').slice(0, 6)}`);

(async () => {
const buffer = fs.readFileSync(file);
await require('../../lib/import/xlsxGate').prepareWorkbook(buffer);
const preview = L.previewLedger(buffer, path.basename(file), { asOf });
if (!preview.ok) { console.error(`Cannot read: ${preview.error}`); process.exit(1); }

const mappingInput = opt('--mapping') ? JSON.parse(fs.readFileSync(opt('--mapping'), 'utf8')) : preview.suggestedInput;
const parsed = L.readLedgerFile(buffer, path.basename(file));
const v = L.validateMapping(parsed.headers, mappingInput);

const report = {
  file: { name: showNames ? path.basename(file) : '(hidden)', type: preview.file.type, sheet: preview.file.sheet, dataRows: preview.file.rows, columns: preview.file.columns, sha256: preview.file.hash.slice(0, 16) },
  asOf: new Date(asOf).toISOString().slice(0, 10),
  mapping: {
    usingConfirmedMapping: !!opt('--mapping'),
    proposed: Object.fromEntries(Object.entries(preview.proposal.fields).map(([f, m]) => [f, { column: m.header, verdict: m.verdict }])),
    unmappedColumns: preview.proposal.unmapped,
    needsConfirmation: preview.proposal.needsConfirmation.map((n) => n.message),
    dateOrders: preview.proposal.dateOrders,
    errors: v.ok ? [] : v.errors,
  },
};

if (v.ok) {
  const norm = L.normalizeRows(parsed.headers, parsed.rows, v, { asOf, rowLines: parsed.rowLines });
  const profile = L.profileLedger(norm.records, { asOf, rejected: norm.rejected, warnings: norm.warnings, possibleSameCustomer: norm.possibleSameCustomer });

  // Reconciliation against the export's own totals line, when it has one.
  const amountCol = parsed.headers.indexOf(v.fields.amount || v.fields.outstanding);
  const custCol = parsed.headers.indexOf(v.fields.customer);
  const totalsRows = parsed.rows.filter((r) => /^(grand )?total$|^sub ?total$/i.test(String(r[custCol] || '').trim()));
  const fileTotal = totalsRows.length ? L.parseMoney(totalsRows[totalsRows.length - 1][amountCol]).value : null;
  const importedSum = norm.records.reduce((s, r) => s + (v.fields.amount ? r.invoice_amount : r.invoice_amount - (r.payment_amount || 0)), 0);
  const rejectedLines = new Set(norm.rejected.map((x) => x.row));
  let rejectedSum = 0;
  parsed.rows.forEach((r, i) => {
    if (!rejectedLines.has(parsed.rowLines[i])) return;
    if (/^(grand )?total$|^sub ?total$/i.test(String(r[custCol] || '').trim())) return;
    const p = L.parseMoney(r[amountCol]);
    if (!p.error && p.value != null) rejectedSum += p.side === 'cr' ? -Math.abs(p.value) : p.value;
  });
  const dupes = norm.warnings.duplicateRow ? norm.warnings.duplicateRow.count : 0;
  report.result = {
    rowAccounting: { dataRows: parsed.rows.length, accepted: norm.records.length, rejected: norm.rejected.length, duplicateRowsSkipped: dupes, balanced: parsed.rows.length === norm.records.length + norm.rejected.length + dupes },
    controlTotals: profile.byCurrency,
    fileTotalsLine: fileTotal == null ? 'none found' : { fileSays: fileTotal, imported: Math.round(importedSum * 100) / 100, rejectedRows: Math.round(rejectedSum * 100) / 100, unexplained: Math.round((fileTotal - importedSum - rejectedSum) * 100) / 100 },
    counts: profile.counts,
    period: profile.period,
    rejectedByReason: profile.rejectedByReason.map((g) => ({ reason: g.reason, count: g.count, lines: g.rows })),
    warnings: Object.fromEntries(Object.entries(norm.warnings).map(([k, w]) => [k, { count: w.count, lines: w.rows }])),
    possibleSameCustomer: norm.possibleSameCustomer.map((g) => g.map(mask)),
    limitations: profile.limitations.map((l) => `${l.severity}: ${l.message}`),
    sample: norm.records.slice(0, 5).map((r) => ({ line: r._row, customer: mask(r.customer_name), invoice: mask(r.invoice_number), invoice_date: r.invoice_date, due_date: r.due_date, amount: r.invoice_amount, paid: r.payment_amount, status: r.payment_status, currency: r.currency })),
  };
}

// Identifiers (email, GSTIN, PAN, phone...) are hidden even with --show-names.
const out = JSON.stringify(redactDeep(report), null, 2);
if (opt('--json')) fs.writeFileSync(opt('--json'), out);
console.log(out);
console.log(v.ok ? '\nDry run only: nothing was imported or sent anywhere.' : '\nMapping needs attention (see mapping.errors). Pass --mapping with the confirmed choice. Nothing was imported.');
})().catch((e) => { console.error(e.message); process.exit(1); });

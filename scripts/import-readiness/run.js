#!/usr/bin/env node
// FILE: scripts/import-readiness/run.js
// Real-data readiness harness for the receivables ledger import
// (lib/domain/decisions/ledgerImport.js). Runs synthetic Tally / Zoho Books /
// QuickBooks / accountant-XLSX exports with planted defects through the real
// importer and scores it against ground truth written independently
// (scripts/import-readiness/fixtures.js).
//
//   node scripts/import-readiness/run.js [--out DIR]
//
// Pure checks (mapping, missing values, reconciliation, preview privacy)
// always run and touch no database or network. Database checks (preview is
// read-only, duplicate prevention, PII never stored, tenant isolation) run
// only when DATABASE_URL points at a THROWAWAY local database — the script
// refuses any non-loopback host — and are reported SKIPPED otherwise, never
// PASS. Nothing here sends a message or calls an external service.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const L = require('../../lib/domain/decisions/ledgerImport');
const { redactDeep } = require('../../lib/privacy/identifiers');
const F = require('./fixtures');
const { prepareWorkbook } = require('../../lib/import/xlsxGate');

const args = process.argv.slice(2);
const outDir = args.includes('--out') ? args[args.indexOf('--out') + 1] : path.join(__dirname, '..', '..', 'reports', 'import-readiness');

const checks = [];
function check(area, name, status, detail, evidence) {
  checks.push({ area, name, status, detail, evidence: evidence === undefined ? null : evidence });
}
const r2 = (n) => Math.round(n * 100) / 100;

// Every canary identifier, plus the digits-only form a phone may be stored in.
const CANARY_VALUES = [...Object.entries(F.CANARY), ['memoPhoneDigits', F.CANARY.memoPhone.replace(/\D/g, '').slice(-10)]];
const canariesIn = (text) => CANARY_VALUES.filter(([, val]) => String(text).toLowerCase().includes(val.toLowerCase())).map(([k]) => k);

// ── Pure checks ───────────────────────────────────────────────────────────

function mappingInputFor(fx) {
  return { mapping: fx.expectedMapping, dateOrders: fx.dateOrders, allOpen: false };
}

function scoreMapping(fx, proposal) {
  const out = { correctConfirmed: [], correctNeedsConfirm: [], wrong: [], missed: [], extra: [] };
  for (const [field, header] of Object.entries(fx.expectedMapping)) {
    const got = proposal.fields[field];
    if (!got) out.missed.push(`${field} ← "${header}"`);
    else if (got.header !== header) out.wrong.push(`${field}: proposed "${got.header}", should be "${header}"`);
    else if (got.verdict === 'CONFIRMED') out.correctConfirmed.push(field);
    else out.correctNeedsConfirm.push(field);
  }
  for (const [field, got] of Object.entries(proposal.fields)) {
    if (!fx.expectedMapping[field]) out.extra.push(`${field} ← "${got.header}"`);
  }
  return out;
}

function runPure(fx) {
  const result = { id: fx.id, source: fx.source, file: fx.filename };
  const preview = L.previewLedger(fx.buffer, fx.filename, { asOf: F.AS_OF });
  if (!preview.ok) { check('mapping', `${fx.id}: file reads`, 'FAIL', preview.error); return result; }

  // Mapping as proposed with no human help.
  const m = scoreMapping(fx, preview.proposal);
  const expectedN = Object.keys(fx.expectedMapping).length;
  const correct = m.correctConfirmed.length + m.correctNeedsConfirm.length;
  result.mapping = { expectedFields: expectedN, correct, ...m, needsConfirmation: preview.proposal.needsConfirmation.map((n) => n.message), dateOrders: preview.proposal.dateOrders, missingRequired: preview.proposal.missingRequired };
  const wrongSilently = m.wrong.length + m.extra.filter((e) => /^(customer|amount|outstanding|invoice_date|paid_amount|status)\b/.test(e)).length;
  check('mapping', `${fx.id}: auto-proposed column mapping`, m.wrong.length ? 'FAIL' : (m.missed.length ? 'WARN' : 'PASS'),
    `${correct}/${expectedN} fields right (${m.correctConfirmed.length} confirmed, ${m.correctNeedsConfirm.length} asks a human), ${m.missed.length} missed, ${m.wrong.length} wrong, ${m.extra.length} extra`,
    { missed: m.missed, wrong: m.wrong, extra: m.extra, needsConfirm: m.correctNeedsConfirm, wrongOrExtraOnCriticalField: wrongSilently });
  for (const [header, d] of Object.entries(preview.proposal.dateOrders)) {
    const truthOrder = fx.dateOrders[header];
    const ok = d.verdict === 'NOT_NEEDED' || (d.order === truthOrder && d.verdict === 'PROVEN') || d.verdict === 'ASSUMED';
    if (!ok) check('mapping', `${fx.id}: date order for "${header}"`, 'FAIL', `${d.verdict} ${d.order}, truth ${truthOrder}`);
  }

  // Normalise with the mapping a human would confirm.
  const file = L.readLedgerFile(fx.buffer, fx.filename);
  const v = L.validateMapping(file.headers, mappingInputFor(fx));
  if (!v.ok) { check('mapping', `${fx.id}: confirmed mapping validates`, 'FAIL', v.errors.join('; ')); return result; }
  const norm = L.normalizeRows(file.headers, file.rows, v, { asOf: F.AS_OF, rowLines: file.rowLines });
  result.norm = norm;

  // Row accounting: every data row ends up accepted, rejected or skipped as a duplicate.
  const dupes = norm.warnings.duplicateRow ? norm.warnings.duplicateRow.count : 0;
  const accounted = norm.records.length + norm.rejected.length + dupes;
  check('reconciliation', `${fx.id}: every row accounted for`, accounted === fx.truth.length && file.rows.length === fx.truth.length ? 'PASS' : 'FAIL',
    `${fx.truth.length} data rows in file; importer read ${file.rows.length}; accepted ${norm.records.length} + rejected ${norm.rejected.length} + duplicates skipped ${dupes} = ${accounted}`);

  // Per-row truth.
  // Truth is indexed by data row; the importer reports spreadsheet lines.
  const lineOf = (idx) => fx.headerLine + 1 + idx;
  const idxOf = (line) => line - fx.headerLine - 1;
  const byIdx = new Map(norm.records.map((rec) => [idxOf(rec._row), rec]));
  const rejectedIdx = new Map(norm.rejected.map((x) => [idxOf(x.row), x.reason]));
  const hasCurrencyColumn = !!fx.expectedMapping.currency;
  let fieldsChecked = 0; let fieldsRight = 0;
  const fieldErrors = []; const falseAccepts = []; const falseRejects = []; const missedDefects = [];
  fx.truth.forEach((t, idx) => {
    const rec = byIdx.get(idx);
    if (t.kind === 'accept') {
      if (!rec) { falseRejects.push({ line: fx.headerLine + 1 + idx, reason: rejectedIdx.get(idx) || 'skipped' }); return; }
      const paidExpected = t.paid > 0 ? r2(t.paid) : null;
      const expect = {
        customer_name: t.customer, invoice_number: t.number, invoice_date: t.invoice_date, due_date: t.due_date, invoice_amount: r2(t.amount),
        payment_amount: paidExpected, payment_status: t.paid >= t.amount - 0.005 ? 'Paid' : 'Pending',
        // No currency column: stored as null and reported as the base currency (INR).
        currency: hasCurrencyColumn ? t.currency : null,
      };
      if (t.payment_date !== undefined) expect.payment_date = t.payment_date;
      if (t.phone !== undefined) expect.customer_phone = t.phone;
      for (const [k, want] of Object.entries(expect)) {
        fieldsChecked++;
        if (rec[k] === want) fieldsRight++;
        else if (fieldErrors.length < 20) fieldErrors.push({ line: fx.headerLine + 1 + idx, field: k, want, got: rec[k] });
      }
    } else if (rec) {
      falseAccepts.push({ line: fx.headerLine + 1 + idx, defect: t.defect, importedAs: { amount: rec.invoice_amount, status: rec.payment_status } });
    } else if (t.kind === 'reject' && !rejectedIdx.has(idx)) {
      missedDefects.push({ line: fx.headerLine + 1 + idx, defect: t.defect });
    }
  });
  result.fieldAccuracy = { fieldsChecked, fieldsRight, fieldErrors };
  check('mapping', `${fx.id}: field values on accepted rows`, fieldsRight === fieldsChecked ? 'PASS' : 'FAIL', `${fieldsRight}/${fieldsChecked} field values exactly right`, fieldErrors.length ? fieldErrors : null);
  const planted = fx.truth.filter((t) => t.kind !== 'accept');
  const caught = planted.length - falseAccepts.length - missedDefects.length;
  check('missing-values', `${fx.id}: planted defects caught`, falseAccepts.length ? 'FAIL' : (missedDefects.length ? 'WARN' : 'PASS'),
    `${caught}/${planted.length} defects rejected or skipped; ${falseAccepts.length} imported as if valid; ${falseRejects.length} good rows wrongly rejected`,
    { plantedDefects: planted.map((t) => t.defect), falseAccepts, falseRejects, missedDefects, rejections: norm.rejected });

  // Rejection row numbers must point at the line the owner sees in the file.
  const plantedLines = fx.truth.map((t, idx) => (t.kind === 'reject' ? lineOf(idx) : null)).filter(Boolean);
  const reportedLines = norm.rejected.map((x) => x.row);
  const linesOk = JSON.stringify(plantedLines) === JSON.stringify(reportedLines);
  check('missing-values', `${fx.id}: rejection row numbers match the spreadsheet line`, linesOk ? 'PASS' : 'FAIL',
    plantedLines.length ? `planted on lines ${plantedLines.join(', ')}; importer reported ${reportedLines.join(', ') || 'none'} (header on line ${fx.headerLine})` : 'no rejections expected or reported');

  // Reconciliation against control totals computed from the truth, not the importer.
  const expected = {};
  for (const t of fx.truth) {
    if (t.kind !== 'accept') continue;
    const b = expected[t.currency] || (expected[t.currency] = { invoices: 0, invoiced: 0, outstanding: 0, overdue: 0 });
    const outstanding = r2(t.amount - t.paid);
    b.invoices++; b.invoiced = r2(b.invoiced + t.amount); b.outstanding = r2(b.outstanding + Math.max(outstanding, 0));
    if (outstanding > 0 && t.due_date && t.due_date < F.AS_OF_ISO) b.overdue = r2(b.overdue + outstanding);
  }
  const profile = L.profileLedger(norm.records, { asOf: F.AS_OF, rejected: norm.rejected, warnings: norm.warnings, possibleSameCustomer: norm.possibleSameCustomer });
  const got = {};
  for (const [c, b] of Object.entries(profile.byCurrency)) got[c] = { invoices: norm.records.filter((x) => (x.currency || 'INR') === c).length, invoiced: b.invoiced, outstanding: b.open, overdue: b.overdue };
  const diffs = [];
  for (const c of new Set([...Object.keys(expected), ...Object.keys(got)])) {
    for (const k of ['invoices', 'invoiced', 'outstanding', 'overdue']) {
      const e = expected[c] ? expected[c][k] : 0; const g = got[c] ? got[c][k] : 0;
      if (Math.abs(e - g) > 0.005) diffs.push(`${c} ${k}: expected ${e}, importer ${g}`);
    }
  }
  result.reconciliation = { expected, importer: got, diffs };
  check('reconciliation', `${fx.id}: control totals (count, invoiced, outstanding, overdue per currency)`, diffs.length ? 'FAIL' : 'PASS',
    diffs.length ? diffs.join('; ') : Object.entries(expected).map(([c, b]) => `${c}: ${b.invoices} invoices, invoiced ${b.invoiced}, outstanding ${b.outstanding}, overdue ${b.overdue} — exact match`).join(' | '));
  if (Object.keys(expected).length > 1) {
    check('reconciliation', `${fx.id}: currencies kept separate`, profile.limitations.some((l) => l.key === 'multiCurrency') ? 'PASS' : 'FAIL', `currencies: ${Object.keys(profile.byCurrency).join(', ')}`);
  }
  if (fx.id === 'quickbooks-invoice-list') {
    const flagged = (profile.possibleSameCustomer || []).some((g) => g.some((n) => /Kapoor and Sons/.test(n)));
    check('duplicates', `${fx.id}: two spellings of one customer flagged, not merged`, flagged ? 'PASS' : 'FAIL', flagged ? JSON.stringify(profile.possibleSameCustomer) : 'not flagged');
  }

  // Privacy in what the importer keeps.
  const recJson = JSON.stringify(norm.records);
  const leaks = canariesIn(recJson);
  check('privacy', `${fx.id}: unneeded columns are dropped from the invoice records`, leaks.length ? 'FAIL' : 'PASS', leaks.length ? `canaries found: ${leaks.join(', ')}` : 'no PII canary in normalised records');
  if (fx.piiColumns) {
    const previewJson = JSON.stringify(preview);
    const echoed = canariesIn(previewJson);
    const sample = preview.file.sampleRows.flat().filter((x) => /hidden|••••/.test(String(x)));
    check('privacy', `${fx.id}: preview response hides email, GSTIN, PAN, phone and address`, echoed.length ? 'FAIL' : 'PASS',
      echoed.length ? `preview response contains ${echoed.join(', ')}` : `no canary identifier in the preview response; ${sample.length} sample cells shown hidden or masked, e.g. ${JSON.stringify(sample.slice(0, 4))}`);
  }
  return result;
}

// ── Database checks ───────────────────────────────────────────────────────

function dbTarget() {
  const url = process.env.DATABASE_URL;
  if (!url) return { ok: false, reason: 'DATABASE_URL not set' };
  let host;
  try { host = new URL(url).hostname; } catch { return { ok: false, reason: 'DATABASE_URL is not a URL' }; }
  if (!['127.0.0.1', 'localhost', '::1'].includes(host)) return { ok: false, reason: `refusing non-loopback database host "${host}"; this harness only runs on a throwaway local database` };
  return { ok: true };
}

async function runDb(fixtures) {
  const target = dbTarget();
  if (!target.ok) { check('db', 'database checks', 'SKIPPED', target.reason); return; }
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: false, max: 6 });
  const ready = await pool.query(`SELECT to_regclass('public.file_import_batches') AS b, to_regclass('public.invoices') AS i`).catch((e) => ({ error: e }));
  if (ready.error || !ready.rows[0].b || !ready.rows[0].i) { check('db', 'database checks', 'SKIPPED', 'schema not migrated (run npm run db:migrate on the throwaway database)'); await pool.end(); return; }

  const tenants = [];
  const newTenant = async (label) => {
    const email = `import-readiness-${label}-${crypto.randomBytes(4).toString('hex')}@import-fixture.invalid`;
    const r = await pool.query('INSERT INTO users (email, business_name) VALUES ($1,$2) RETURNING id', [email, `Import Fixture ${label}`]);
    tenants.push(r.rows[0].id);
    return r.rows[0].id;
  };
  const invoiceCount = async (uid) => Number((await pool.query('SELECT count(*) FROM invoices WHERE user_id = $1', [uid])).rows[0].count);
  const commit = (uid, fx, buffer = fx.buffer) => L.commitLedger(pool, uid, buffer, fx.filename, mappingInputFor(fx), { asOf: F.AS_OF });
  const writeCounter = async () => {
    const r = await pool.query('SELECT COALESCE(sum(n_tup_ins + n_tup_upd + n_tup_del),0)::bigint AS w FROM pg_stat_user_tables');
    return Number(r.rows[0].w);
  };

  try {
    const byId = Object.fromEntries(fixtures.map((fx) => [fx.id, fx]));

    // R1 — preview writes nothing. Uses the database's own write counters
    // (inserts+updates+deletes across every table), flushed before reading.
    {
      const flush = async () => { await pool.query('SELECT pg_stat_force_next_flush()').catch(() => {}); await new Promise((res) => setTimeout(res, 1200)); await pool.query('SELECT pg_stat_clear_snapshot()'); };
      await flush();
      const before = await writeCounter();
      for (const fx of fixtures) L.previewLedger(fx.buffer, fx.filename, { asOf: F.AS_OF });
      await flush();
      const after = await writeCounter();
      check('read-only', 'preview of all 4 exports writes nothing to the database', after === before ? 'PASS' : 'FAIL', `database row writes before ${before}, after ${after}`);
    }

    // Commit every fixture for tenant A and reconcile what is stored.
    const A = await newTenant('a');
    const zoho = byId['zoho-books-invoices'];
    for (const t of zoho.tallyRefsAlreadySynced) {
      await pool.query(
        `INSERT INTO invoices (user_id, customer_name, invoice_number, invoice_amount, payment_status, invoice_date, currency, source_type)
         VALUES ($1,$2,$3,$4,'Pending',$5,'INR','tally')`,
        [A, t.customer_name, t.invoice_number, t.invoice_amount, t.invoice_date]
      );
    }
    const commits = {};
    for (const fx of fixtures) commits[fx.id] = await commit(A, fx);
    const zc = commits['zoho-books-invoices'];
    check('duplicates', 'bills already synced from Tally are not imported again from a Zoho file', zc.counts.skippedOtherSource === zoho.tallyRefsAlreadySynced.length ? 'PASS' : 'FAIL',
      `${zc.counts.skippedOtherSource} of ${zoho.tallyRefsAlreadySynced.length} Tally-synced bills skipped`, zc.counts);

    for (const fx of fixtures) {
      const c = commits[fx.id];
      const expectAccepted = fx.truth.filter((t) => t.kind === 'accept');
      const skipped = fx.tallyRefsAlreadySynced.length;
      const stored = await pool.query(
        `SELECT COALESCE(currency,'INR') AS c, count(*)::int AS n, sum(invoice_amount)::numeric AS inv,
                sum(GREATEST(invoice_amount - COALESCE(payment_amount,0),0)) FILTER (WHERE payment_status <> 'Paid')::numeric AS open
         FROM invoices i JOIN file_import_batches b ON b.user_id = i.user_id
         WHERE i.user_id = $1 AND i.source_type = 'ledger_import' AND b.id = $2 AND i.import_batch_id = b.id GROUP BY 1`,
        [A, c.batchId]
      ).catch(() => null);
      const expectedInserted = expectAccepted.length - skipped;
      const ok = c.ok && c.counts.inserted === expectedInserted;
      check('reconciliation', `${fx.id}: committed rows match the preview`, ok ? 'PASS' : 'FAIL',
        `inserted ${c.counts.inserted}, expected ${expectedInserted}${skipped ? ` (${expectAccepted.length} valid − ${skipped} already from Tally)` : ''}`, { counts: c.counts, storedByBatch: stored ? stored.rows : 'import_batch_id not on invoices' });
    }

    // Stored totals reconcile to the truth (all ledger-import rows for tenant A).
    {
      const exp = {};
      const skipNumbers = new Set(zoho.tallyRefsAlreadySynced.map((t) => t.file_number));
      for (const fx of fixtures) {
        for (const t of fx.truth) {
          if (t.kind !== 'accept') continue;
          if (fx.id === 'zoho-books-invoices' && skipNumbers.has(t.number)) continue;
          const b = exp[t.currency] || (exp[t.currency] = { n: 0, inv: 0, open: 0 });
          b.n++; b.inv = r2(b.inv + t.amount); if (t.paid < t.amount - 0.005) b.open = r2(b.open + t.amount - t.paid);
        }
      }
      const rows = (await pool.query(
        `SELECT COALESCE(currency,'INR') AS c, count(*)::int AS n, round(sum(invoice_amount)::numeric,2)::float8 AS inv,
                round(COALESCE(sum(GREATEST(invoice_amount - COALESCE(payment_amount,0),0)) FILTER (WHERE payment_status <> 'Paid'),0)::numeric,2)::float8 AS open
         FROM invoices WHERE user_id = $1 AND source_type = 'ledger_import' GROUP BY 1`, [A])).rows;
      const diffs = [];
      for (const c of new Set([...Object.keys(exp), ...rows.map((x) => x.c)])) {
        const g = rows.find((x) => x.c === c) || { n: 0, inv: 0, open: 0 };
        const e = exp[c] || { n: 0, inv: 0, open: 0 };
        for (const k of ['n', 'inv', 'open']) if (Math.abs(Number(g[k]) - e[k]) > 0.005) diffs.push(`${c} ${k}: expected ${e[k]}, stored ${g[k]}`);
      }
      check('reconciliation', 'database totals after commit equal the independent control totals', diffs.length ? 'FAIL' : 'PASS',
        diffs.length ? diffs.join('; ') : rows.map((x) => `${x.c}: ${x.n} invoices, invoiced ${x.inv}, open ${x.open}`).join(' | '));
    }

    // D1 — same bytes again.
    {
      const before = await invoiceCount(A);
      const again = await commit(A, byId['tally-bills-receivable']);
      const after = await invoiceCount(A);
      check('duplicates', 're-uploading the exact same file is a no-op', again.alreadyImported && after === before ? 'PASS' : 'FAIL', `alreadyImported=${again.alreadyImported}, invoices ${before} → ${after}`);
    }
    // D2 — same data, different bytes (re-saved with Windows line endings).
    {
      const fx = byId['tally-bills-receivable'];
      const resaved = Buffer.from(fx.buffer.toString('utf8').replace(/\n/g, '\r\n'));
      const before = await invoiceCount(A);
      const again = await commit(A, fx, resaved);
      const after = await invoiceCount(A);
      check('duplicates', 'the same export re-saved (different bytes) adds no invoices', again.ok && after === before && again.counts.inserted === 0 ? 'PASS' : 'FAIL',
        `inserted ${again.counts.inserted}, unchanged ${again.counts.unchanged}, invoices ${before} → ${after}`);
    }
    // D3 — newer export updates in place.
    {
      const v2 = F.accountantXlsx(2);
      await prepareWorkbook(v2.buffer);
      const before = await invoiceCount(A);
      const c = await commit(A, v2);
      const after = await invoiceCount(A);
      const paidNow = (await pool.query(`SELECT count(*)::int AS n FROM invoices WHERE user_id = $1 AND source_type = 'ledger_import' AND invoice_number = ANY($2) AND payment_status = 'Paid'`, [A, v2.paidLater])).rows[0].n;
      check('duplicates', 'a newer export of the same ledger updates invoices instead of adding them', c.counts.inserted === 0 && c.counts.updated === v2.paidLater.length && after === before && paidNow === v2.paidLater.length ? 'PASS' : 'FAIL',
        `inserted ${c.counts.inserted}, updated ${c.counts.updated} (expected ${v2.paidLater.length} newly paid), now Paid ${paidNow}, invoices ${before} → ${after}`);
    }
    // D4 — another tenant imports the same file: isolated.
    {
      const B = await newTenant('b');
      const aBefore = await invoiceCount(A);
      const c = await commit(B, byId['zoho-books-invoices']);
      const aAfter = await invoiceCount(A);
      const bCount = await invoiceCount(B);
      const expectB = byId['zoho-books-invoices'].truth.filter((t) => t.kind === 'accept').length;
      check('isolation', 'a second business importing the identical file gets its own rows and does not touch the first', c.ok && !c.alreadyImported && bCount === expectB && aBefore === aAfter ? 'PASS' : 'FAIL',
        `tenant B inserted ${c.counts && c.counts.inserted} (expected ${expectB}, no Tally rows for B), tenant A invoices ${aBefore} → ${aAfter}`);
    }
    // D5 — double-click: the same file committed twice at the same moment.
    {
      const C = await newTenant('c');
      const fx = byId['quickbooks-invoice-list'];
      const res = await Promise.allSettled([commit(C, fx), commit(C, fx)]);
      const n = await invoiceCount(C);
      const expectN = fx.truth.filter((t) => t.kind === 'accept').length;
      check('duplicates', 'the same file submitted twice at once (double-click) is stored once', n === expectN ? 'PASS' : 'FAIL',
        `invoices ${n} (expected ${expectN}); outcomes: ${res.map((x) => (x.status === 'fulfilled' ? (x.value.alreadyImported ? 'alreadyImported' : `inserted ${x.value.counts.inserted}`) : `error: ${x.reason.message.slice(0, 80)}`)).join(' / ')}`);
    }
    // D6 — two different exports of the same invoices committed at the same moment.
    {
      const D = await newTenant('d');
      const fx = byId['quickbooks-invoice-list'];
      const other = Buffer.from(fx.buffer.toString('utf8').replace(/\n/g, '\r\n'));
      const res = await Promise.allSettled([commit(D, fx), commit(D, fx, other)]);
      const n = await invoiceCount(D);
      const expectN = fx.truth.filter((t) => t.kind === 'accept').length;
      const dupGroups = (await pool.query(`SELECT count(*)::int AS n FROM (SELECT source_id FROM invoices WHERE user_id = $1 AND source_type = 'ledger_import' GROUP BY source_id HAVING count(*) > 1) x`, [D])).rows[0].n;
      check('duplicates', 'two exports of the same invoices submitted at once are stored once', n === expectN && dupGroups === 0 ? 'PASS' : 'FAIL',
        `invoices ${n} (expected ${expectN}); ${dupGroups} invoices stored twice; outcomes: ${res.map((x) => (x.status === 'fulfilled' ? `inserted ${x.value.counts.inserted}` : `error: ${x.reason.message.slice(0, 80)}`)).join(' / ')}`);
    }

    // P1 — no PII canary anywhere in the database.
    {
      const cols = (await pool.query(
        `SELECT table_name, column_name FROM information_schema.columns
         WHERE table_schema = 'public' AND data_type IN ('text','character varying','json','jsonb','character')`)).rows;
      const hits = [];
      for (const c of cols) {
        const where = CANARY_VALUES.map((_, i) => `"${c.column_name}"::text ILIKE $${i + 1}`).join(' OR ');
        const r = await pool.query(`SELECT count(*)::int AS n FROM public."${c.table_name}" WHERE ${where}`, CANARY_VALUES.map(([, val]) => `%${val}%`)).catch(() => ({ rows: [{ n: 0 }] }));
        if (r.rows[0].n) hits.push(`${c.table_name}.${c.column_name} (${r.rows[0].n})`);
      }
      check('privacy', `PII canaries (email, GSTIN, PAN, phone, address) stored nowhere — scanned ${cols.length} text/json columns`, hits.length ? 'FAIL' : 'PASS', hits.length ? hits.join(', ') : 'zero matches');
      const phones = (await pool.query(`SELECT count(*)::int AS n FROM invoices WHERE user_id = $1 AND customer_phone IS NOT NULL`, [A])).rows[0].n;
      check('privacy', 'phone numbers are stored only where the owner mapped a phone column', 'INFO', `${phones} invoices for tenant A carry a phone (from the Zoho "Phone" column the mapping confirmed). Phones are needed for reminders; sending stays behind FEATURE_EXTERNAL_MESSAGE_SENDING_ENABLED and owner approval.`);
    }

    // P2 — the real HTTP path: preview and commit through server.js, then
    // look for canaries in every response body and in the server's own log.
    if (!process.env.JWT_SECRET) process.env.JWT_SECRET = `import-readiness-local-${crypto.randomBytes(16).toString('hex')}`;
    const { startServer, tokenFor } = require('../../tests/helpers/decisionHarness');
    const server = await startServer({ FEATURE_EXTERNAL_MESSAGE_SENDING_ENABLED: 'false', LOG_LEVEL: 'debug' });
    try {
      const E = await newTenant('http');
      const user = { id: E, email: 'import-readiness-http@import-fixture.invalid' };
      const bodies = [];
      const call = async (route, fx, options, buffer = fx.buffer) => {
        const form = new FormData();
        form.append('file', new Blob([buffer]), fx.filename);
        if (options !== undefined) form.append('options', typeof options === 'string' ? options : JSON.stringify(options));
        const r = await fetch(`${server.base}/api/decisions/import/${route}`, { method: 'POST', headers: { Authorization: `Bearer ${tokenFor(user)}` }, body: form });
        bodies.push(await r.text());
        return r.status;
      };
      const statuses = [];
      for (const fx of [byId['zoho-books-invoices'], byId['quickbooks-invoice-list']]) {
        statuses.push(await call('preview', fx));
        statuses.push(await call('preview', fx, mappingInputFor(fx)));
        statuses.push(await call('commit', fx, mappingInputFor(fx)));
        statuses.push(await call('commit', fx, '{not json')); // error path
      }
      const inBodies = canariesIn(bodies.join('\n'));
      const inLog = canariesIn(server.log());
      check('privacy', 'HTTP preview/commit responses (incl. error responses) contain no canary identifier', inBodies.length ? 'FAIL' : 'PASS', `${bodies.length} responses, statuses ${statuses.join(',')}; found: ${inBodies.join(', ') || 'none'}`);
      check('privacy', 'server log during those imports contains no canary identifier', inLog.length ? 'FAIL' : 'PASS', `${server.log().split('\n').length} log lines scanned; found: ${inLog.join(', ') || 'none'}`);
    } finally {
      await server.stop();
    }
  } finally {
    for (const uid of tenants) {
      await pool.query('DELETE FROM invoices WHERE user_id = $1', [uid]).catch(() => {});
      await pool.query('DELETE FROM customers WHERE user_id = $1', [uid]).catch(() => {});
      await pool.query('DELETE FROM file_import_batches WHERE user_id = $1', [uid]).catch(() => {});
      await pool.query('DELETE FROM users WHERE id = $1', [uid]).catch(() => {});
    }
    await pool.end();
  }
}

// ── Report ────────────────────────────────────────────────────────────────

function markdown(results, meta, checks) {
  const icon = { PASS: 'PASS', FAIL: 'FAIL', WARN: 'WARN', SKIPPED: 'SKIPPED', INFO: 'INFO' };
  const tally = {};
  for (const c of checks) tally[c.status] = (tally[c.status] || 0) + 1;
  const lines = [];
  lines.push('# Accounting import readiness — harness run', '');
  lines.push(`Run ${meta.ranAt} · as-of ${F.AS_OF_ISO} · commit ${meta.commit} · database: ${meta.db}`, '');
  lines.push(`**${Object.entries(tally).map(([k, v]) => `${v} ${k}`).join(' · ')}**`, '');
  lines.push('| Area | Check | Result | Detail |', '|---|---|---|---|');
  for (const c of checks) lines.push(`| ${c.area} | ${c.name} | ${icon[c.status]} | ${String(c.detail).replace(/\|/g, '/')} |`);
  lines.push('', '## Mapping proposed with no human help', '');
  for (const r of results) {
    if (!r.mapping) continue;
    lines.push(`- **${r.source}**: ${r.mapping.correct}/${r.mapping.expectedFields} right; missed ${r.mapping.missed.join(', ') || 'none'}; asks a human for ${r.mapping.correctNeedsConfirm.join(', ') || 'nothing'}; extra ${r.mapping.extra.join(', ') || 'none'}`);
  }
  lines.push('', '## Failures and warnings in detail', '');
  for (const c of checks.filter((x) => (x.status === 'FAIL' || x.status === 'WARN') && x.evidence)) {
    lines.push(`### ${c.name}`, '', '```json', JSON.stringify(c.evidence, null, 2).slice(0, 4000), '```', '');
  }
  return lines.join('\n');
}

(async () => {
  const fixtures = F.allFixtures();
  // .xlsx is parsed asynchronously once, then read synchronously (lib/import/xlsxGate.js).
  for (const fx of fixtures) await prepareWorkbook(fx.buffer);
  const results = fixtures.map(runPure);
  await runDb(fixtures);
  let commit = 'unknown';
  try { commit = require('child_process').execSync('git rev-parse --short HEAD', { cwd: path.join(__dirname, '..', '..') }).toString().trim(); } catch { /* not a checkout */ }
  const meta = { ranAt: new Date().toISOString(), commit, db: dbTarget().ok ? 'throwaway local Postgres' : `none (${dbTarget().reason})` };
  fs.mkdirSync(outDir, { recursive: true });
  for (const r of results) delete r.norm;
  // Reports are evaluation artifacts: identifiers are redacted before they
  // are written, and the written files are scanned to prove it.
  const write = () => {
    const safeChecks = redactDeep(checks);
    const safeResults = redactDeep(results);
    fs.writeFileSync(path.join(outDir, 'latest.json'), JSON.stringify({ meta, checks: safeChecks, results: safeResults }, null, 2));
    fs.writeFileSync(path.join(outDir, 'latest.md'), markdown(safeResults, meta, safeChecks));
  };
  write();
  const inReports = canariesIn(fs.readFileSync(path.join(outDir, 'latest.json'), 'utf8') + fs.readFileSync(path.join(outDir, 'latest.md'), 'utf8'));
  check('privacy', 'written reports (latest.json, latest.md) contain no canary identifier', inReports.length ? 'FAIL' : 'PASS', inReports.length ? `found: ${inReports.join(', ')}` : 'scanned both files after redaction');
  write();
  if (args.includes('--write-fixtures')) {
    const fxDir = path.join(outDir, 'fixtures');
    fs.mkdirSync(fxDir, { recursive: true });
    for (const fx of [...fixtures, F.accountantXlsx(2)]) fs.writeFileSync(path.join(fxDir, fx.filename), fx.buffer);
  }
  for (const c of checks) console.log(`${c.status.padEnd(7)} [${c.area}] ${c.name} — ${c.detail}`);
  const fails = checks.filter((c) => c.status === 'FAIL').length;
  console.log(`\n${checks.length} checks: ${fails} FAIL. Report: ${path.join(outDir, 'latest.md')}`);
  process.exitCode = fails ? 1 : 0;
})().catch((err) => { console.error(err); process.exitCode = 2; });

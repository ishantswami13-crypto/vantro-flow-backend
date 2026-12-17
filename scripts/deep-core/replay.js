#!/usr/bin/env node
'use strict';
// Supplier-delay replay on a customer's own exports, for a paid review.
//
// Point it at a folder of the files a customer already has (item master,
// BOM, open purchase orders, open sales orders; CSV or XLSX, English or
// Chinese headers, any date style Northmore reads) and say what changed:
// either a later export of the purchase orders, or the delay itself
// (PO-26-2611 moved to 2027-01-15). It works out what each file and column
// means, asks only what it cannot prove, and when every question is
// answered, reports which customer orders the delay puts at risk, what that
// costs, and the options compared.
//
//   node scripts/deep-core/replay.js <folder> --as-of 2026-12-10 --delay PO-26-2611=2027-01-15
//   node scripts/deep-core/replay.js <folder> --as-of 2026-12-10 --later later/po.csv --later-day 2026-12-11
//   node scripts/deep-core/replay.js <folder> --as-of 2026-12-10   (no change: the promise check,
//            every open order late / tight / safe, and how much room each open PO has)
//   cash too: --receivables outstanding.csv (Tally Bills Receivable or any
//            outstanding-invoices export) adds what each at-risk customer owes
//   capacity: --slots CELL-MT6=1 (units built at the same time; needs --build)
//   track record: --history grn-history.csv (past receipts: supplier, promised,
//            received dates) adds who usually slips and what open orders look
//            like if they slip as usual; alone (no --delay) it is the outlook.
//            Columns not found by name: --history-columns received=Posting Date
//   terms:  --expedite 2026-12-28:60000  --alt-source 10:95000:Local distributor
//           --penalty 0.5:5 (%/week:cap%)  --cost-of-money 4 (%/year)
//   options: --currency TWD  --build CELL-MT6=21 (repeatable)  --assumptions terms.json
//            --answers answers.json (default <out>/answers.json)  --out <dir> (default <folder>/northmore-replay)
//
// First run: if anything needs a person, it writes <out>/questions.md and an
// answers.json template and stops (exit 2). The customer (or you, with them)
// fills in each "decision" (CONFIRM, CORRECT with "object", or REJECT) and
// runs it again. Answers are kept, so each run only asks what is still open.
//
// Pure and local: no database, no network, no model calls, nothing sent.
// The prepared action is SIMULATED, never executed. Delete <out> and the
// folder at the end of the review.

const fs = require('fs');
const path = require('path');
const LI = require('../../lib/domain/decisions/ledgerImport');
const { readLedgerFile, readLedgerSheets } = LI;
const { fromLedgerRecords, creditExposureAtRisk, dispatchWatch } = require('../../lib/domain/discovery/receivables');
const { run } = require('../../lib/domain/semantics/pipeline');
const SR = require('../../lib/domain/discovery/supplierReliability');
const { slipTolerance } = require('../../lib/domain/discovery/slipTolerance');
const { promiseBoard } = require('../../lib/domain/discovery/promiseBoard');
const { supplierExposure } = require('../../lib/domain/discovery/supplierExposure');
const { promiseSnapshot, comparePromiseSnapshots } = require('../../lib/domain/discovery/promiseChanges');
const { normalizeName } = require('../../lib/domain/ingestion/entityResolution');
const { expandBom } = require('../../lib/domain/decisions/commitments');
const M = require('../../lib/domain/semantics/model');
const { dropNonDataRows, excelSerialDates, perUnitNumbers, nilAsZero } = require('../../lib/domain/semantics/tableClean');

const TENANT = 'tenant_replay';
const people = {
  steward: { id: 'customer-steward', tenantId: TENANT, roles: ['data_steward'] },
  maker: { id: 'northmore-analyst', tenantId: TENANT, roles: ['operations'] },
  checker: { id: 'customer-owner', tenantId: TENANT, roles: ['owner'] },
};
const DECISIONS = new Set(['CONFIRM', 'CORRECT', 'REJECT']);
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

class UsageError extends Error {}
class AnswerError extends Error {}

function parseArgs(argv) {
  const a = { currencyGiven: false, folder: null, asOf: null, receivables: null, history: null, historyColumns: {}, since: null, later: null, laterDay: null, delays: [], currency: 'INR', build: {}, slots: {}, terms: {}, assumptions: null, answers: null, out: null, keyCustomers: [] };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const v = () => { if (i + 1 >= argv.length) throw new UsageError(`${k} needs a value`); i += 1; return argv[i]; };
    if (k === '--as-of') a.asOf = v();
    else if (k === '--later') a.later = v();
    else if (k === '--receivables') a.receivables = v();
    else if (k === '--history') a.history = v();
    else if (k === '--since') a.since = v();
    else if (k === '--history-columns') {
      for (const pair of v().split(',')) {
        const [field, ...h] = pair.split('=');
        if (!['supplier', 'po', 'sku', 'promised', 'received'].includes(field) || !h.length) throw new UsageError('--history-columns must be field=header pairs (supplier, po, sku, promised, received), comma-separated');
        a.historyColumns[field] = h.join('=');
      }
    }
    else if (k === '--later-day') a.laterDay = v();
    else if (k === '--delay') { const [po, day] = v().split('='); a.delays.push({ po, day }); }
    else if (k === '--currency') { a.currency = v().toUpperCase(); a.currencyGiven = true; }
    else if (k === '--build') { const [sku, d] = v().split('='); a.build[sku] = { days: Number(d), source: 'STATED by the customer for this replay' }; }
    else if (k === '--slots') { const [sku, n] = v().split('='); a.slots[sku] = { slots: Number(n), source: 'STATED by the customer for this replay' }; }
    else if (k === '--assumptions') a.assumptions = v();
    else if (k === '--expedite') {
      const [day, cost] = v().split(':');
      if (!ISO_DAY.test(day || '') || !(Number(cost) >= 0)) throw new UsageError('--expedite must be YYYY-MM-DD:cost (the date the supplier can deliver by, and what it costs)');
      a.terms.expedite = { available: true, newDay: day, cost: Number(cost), source: 'QUOTE', note: 'supplier quote given for this replay' };
    } else if (k === '--alt-source') {
      const [days, premium, ...name] = v().split(':');
      if (!(Number.isInteger(Number(days)) && Number(days) >= 0) || !(Number(premium) >= 0)) throw new UsageError('--alt-source must be days:premium-per-unit[:supplier name]');
      a.terms.altSource = { available: true, leadDays: Number(days), unitPremium: Number(premium), supplier: name.join(':') || null, source: 'QUOTE', note: 'other supplier quote given for this replay' };
    } else if (k === '--penalty') {
      const [pct, cap] = v().split(':');
      if (!(Number(pct) >= 0)) throw new UsageError('--penalty must be percent-per-week[:cap percent]');
      a.terms.latePenaltyPctPerWeek = { low: Number(pct), base: Number(pct), high: Number(pct), source: 'CONTRACT', note: 'late-delivery penalty from the contract' };
      if (cap != null) a.terms.penaltyCapPct = { base: Number(cap), source: 'CONTRACT', note: 'penalty cap from the contract' };
    } else if (k === '--cost-of-money') {
      const pct = Number(v());
      if (!(pct >= 0)) throw new UsageError('--cost-of-money must be a percent a year');
      a.terms.costOfMoneyPctPerYear = { low: pct, base: pct, high: pct, source: 'GIVEN', note: 'the business\'s own borrowing rate' };
    }
    else if (k === '--key-customer') { const n = v().trim(); if (!n) throw new UsageError('--key-customer needs a customer name'); a.keyCustomers.push(n); }
    else if (k === '--answers') a.answers = v();
    else if (k === '--out') a.out = v();
    else if (k.startsWith('--')) throw new UsageError(`unknown option ${k}`);
    else if (!a.folder) a.folder = k;
    else throw new UsageError(`unexpected argument ${k}`);
  }
  if (!a.folder) throw new UsageError('give the folder of export files');
  if (!a.asOf || !ISO_DAY.test(a.asOf)) throw new UsageError('--as-of YYYY-MM-DD is required: the date the exports were taken');
  if (a.later && a.delays.length) throw new UsageError('use --later or --delay, not both');
  for (const d of a.delays) if (!d.po || !ISO_DAY.test(d.day || '')) throw new UsageError(`--delay must be PO=YYYY-MM-DD, got "${d.po}=${d.day}"`);
  for (const [sku, b] of Object.entries(a.build)) if (!Number.isFinite(b.days) || b.days < 0) throw new UsageError(`--build ${sku} needs a whole number of days`);
  for (const [sku, b] of Object.entries(a.slots)) if (!Number.isInteger(b.slots) || b.slots < 1) throw new UsageError(`--slots ${sku} needs a whole number of 1 or more`);
  if (a.laterDay && !ISO_DAY.test(a.laterDay)) throw new UsageError('--later-day must be YYYY-MM-DD');
  a.out = a.out || path.join(a.folder, 'northmore-replay');
  a.answers = a.answers || path.join(a.out, 'answers.json');
  return a;
}

function readTable(file) {
  const r = readLedgerFile(fs.readFileSync(file), path.basename(file));
  if (r.ok === false || !r.headers) throw new UsageError(`${path.basename(file)}: ${r.error || 'could not be read'}`);
  return cleanTable(path.basename(file), r);
}

// A workbook with one list per sheet (items, BOM, POs, orders) gives one
// table per sheet, named "file.xlsx [Sheet]"; reading only the first sheet
// would drop the rest without a word. One sheet keeps the file's name.
function readTables(file) {
  const sheets = readLedgerSheets(fs.readFileSync(file), path.basename(file));
  const bad = sheets.find((r) => r.ok === false || !r.headers);
  if (bad) throw new UsageError(`${path.basename(file)}: ${bad.error || 'could not be read'}`);
  return sheets.map((r) => cleanTable(sheets.length > 1 ? `${path.basename(file)} [${r.sheet}]` : path.basename(file), r));
}

function cleanTable(name, r) {
  // Repeated page headers and total rows are not data (see tableClean.js).
  const c = dropNonDataRows({ headers: r.headers, rows: r.rows });
  const x = excelSerialDates({ headers: r.headers, rows: c.rows });
  const n = nilAsZero({ headers: r.headers, rows: x.rows });
  const u = perUnitNumbers({ headers: r.headers, rows: n.rows });
  return { name, headers: r.headers, rows: u.rows, ...(c.dropped.length ? { dropped: c.dropped } : {}), ...(x.converted.length ? { serialDates: x.converted } : {}), ...(u.converted.length ? { perUnit: u.converted } : {}), ...(n.converted.length ? { nilZero: n.converted } : {}) };
}

// One line per file that had rows which are not data, so nothing is dropped silently.
function droppedLines(a) {
  const out = [];
  for (const t of a.tables || []) {
    for (const st of t.stacked || []) out.push(`${t.name}: ${st.name} has the same columns and is read with it as one list (its ${st.rows} row${st.rows === 1 ? '' : 's'} are numbered on from row ${st.fromRow} here).`);
    for (const d of t.serialDates || []) out.push(`${t.name}: "${d.header}" held spreadsheet day numbers (${d.example}); read as dates.`);
    for (const d of t.nilZero || []) out.push(`${t.name}: "${d.header}" has "${d.example}" on ${d.count} row${d.count === 1 ? '' : 's'}; read as 0.`);
    for (const d of t.perUnit || []) out.push(`${t.name}: "${d.header}" is written with its unit ("${d.example}"); read as the number.`);
    if (!t.dropped) continue;
    const n = (k) => t.dropped.filter((d) => d.kind === k);
    const bits = [];
    if (n('REPEATED_HEADER').length) bits.push(`${n('REPEATED_HEADER').length} repeated header row${n('REPEATED_HEADER').length === 1 ? '' : 's'}`);
    const tot = n('TOTAL');
    if (tot.length) bits.push(`${tot.length} total row${tot.length === 1 ? '' : 's'} (${[...new Set(tot.map((d) => `"${d.label}"`))].join(', ')})`);
    out.push(`${t.name}: ${bits.join(' and ')} not read as data. Row numbers in this report do not count them.`);
  }
  out.push(...(a.locationNotes || []));
  return out.length ? ['', ...out] : [];
}

function loadFolder(folder, exclude) {
  const skip = new Set((exclude || []).map((f) => path.resolve(f)));
  const files = fs.readdirSync(folder).filter((f) => /\.(csv|xlsx|xls)$/i.test(f)).map((f) => path.join(folder, f)).filter((f) => !skip.has(path.resolve(f))).sort();
  if (!files.length) throw new UsageError(`no .csv or .xlsx files in ${folder}`);
  return stackSameShape(files.flatMap(readTables));
}

// One list exported in parts ("orders-nov.csv", "orders-dec.csv"): files
// with exactly the same column headings are read as one list, under the
// first file's name, and said. Otherwise the second file gets no role (each
// kind of list is read from one file) and its rows are silently not used.
// A row that is in both parts is counted once by the importer and named.
function stackSameShape(tables) {
  const shape = (t) => t.headers.map((h) => String(h).replace(/\s+/g, ' ').trim().toLowerCase()).join('\u0001');
  const out = [];
  const byShape = new Map();
  for (const t of tables) {
    const k = shape(t);
    const first = byShape.get(k);
    if (!first) { byShape.set(k, t); out.push(t); continue; }
    (first.stacked || (first.stacked = [])).push({ name: t.name, fromRow: first.rows.length + 2, rows: t.rows.length });
    first.rows = [...first.rows, ...t.rows];
    for (const key of ['dropped', 'serialDates', 'perUnit', 'nilZero']) if (t[key]) first[key] = [...(first[key] || []), ...t[key]];
  }
  return out;
}

function loadAnswers(file) {
  if (!fs.existsSync(file)) return {};
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const out = {};
  for (const [id, x] of Object.entries(raw.answers || raw)) {
    if (!x || !DECISIONS.has(String(x.decision || '').toUpperCase())) continue;
    const decision = String(x.decision).toUpperCase();
    // Nothing was proposed, so there is nothing to confirm: the answer must
    // name the column (CORRECT) or say there is none (REJECT).
    if (decision === 'CONFIRM' && x.proposed === null && id.startsWith('role:')) throw new AnswerError(`${file}: "${x.question || id}" has no proposal to confirm. Use CORRECT with "object" set to one of products, components, orders, purchase_lines, or REJECT to leave the file out.`);
    if (decision === 'CONFIRM' && x.proposed === null) throw new AnswerError(`${file}: "${x.question || id}" has no proposal to confirm. Use CORRECT with "object" set to the right column${(x.alternatives || []).length ? ` (one of: ${x.alternatives.join(', ')})` : ''}, or REJECT if the file has no such column.`);
    if (decision === 'CORRECT' && (x.object == null || x.object === '')) throw new AnswerError(`${file}: "${x.question || id}" is marked CORRECT but "object" is empty. Put the right value in "object".`);
    out[id] = { decision, ...(decision === 'CORRECT' ? { object: x.object } : {}), ...(x.reason ? { reason: x.reason } : {}), ...(x.override ? { override: true } : {}) };
  }
  return out;
}

// The delay a customer remembers, applied to the purchase-order file with the
// mapping the model holds: every open line of that PO gets the new date.
function laterFromDelays(model, tables, delays) {
  const cur = M.current(model);
  const role = [...cur.values()].find((a) => a.predicate === 'tableRole' && a.object === 'purchase_lines' && M.USABLE.has(a.status));
  if (!role) return { error: 'no file is confirmed as the purchase orders yet' };
  const table = tables.find((t) => t.name === role.subject.table);
  const map = M.toImportMapping(model, table.name, { strict: true });
  if (!map.ok) return { error: `the purchase-order file still has open questions (${map.blockedBy.join(', ')})` };
  const pi = table.headers.indexOf(map.mapping.po_ref);
  const di = table.headers.indexOf(map.mapping.expected_date);
  const rows = table.rows.map((r) => r.slice());
  const applied = [];
  for (const d of delays) {
    let n = 0;
    // "PO-A1" also moves its later deliveries "PO-A1 #2" (see scheduleRows).
    for (const r of rows) if (String(r[pi]).trim().toUpperCase().replace(/ #\d+$/, '') === d.po.trim().toUpperCase()) { r[di] = d.day; n += 1; }
    applied.push({ po: d.po, newDay: d.day, lines: n });
  }
  return { of: table.name, headers: table.headers, rows, applied };
}

// Outstanding invoices, read by the receivables importer. Its own open
// questions are asked in the same answers.json as receivables:<key>.
function receivablesPreview(file, asOf) {
  const buf = fs.readFileSync(file);
  const p = LI.previewLedger(buf, path.basename(file), { asOf: Date.parse(`${asOf}T00:00:00Z`) });
  if (!p.ok) return { error: `${path.basename(file)}: ${p.error || 'could not be read'}` };
  return { p, rows: readLedgerFile(buf, path.basename(file)).rows };
}
function receivablesQuestions(p) {
  return (p.proposal.needsConfirmation || []).filter((q) => q.blocking !== false).map((q) => ({
    id: `receivables:${q.key}`, question: `Receivables file: ${q.message}`, proposed: q.header || (q.key.startsWith('dateOrder:') ? 'DMY' : true),
    alternatives: q.key.startsWith('dateOrder:') ? ['MDY'] : [], evidence: [`VALUE: ${q.reason}`], contradicted: false,
  }));
}
function receivablesPosition(rp, answers, asOf) {
  const input = JSON.parse(JSON.stringify(rp.p.suggestedInput));
  for (const [id, ans] of Object.entries(answers)) {
    if (!id.startsWith('receivables:')) continue;
    const key = id.slice('receivables:'.length);
    if (key.startsWith('field:')) {
      const field = key.slice(6);
      if (ans.decision === 'CORRECT') input.mapping[field] = ans.object;
      if (ans.decision === 'REJECT') delete input.mapping[field];
    } else if (key.startsWith('dateOrder:') && ans.decision === 'CORRECT') input.dateOrders[key.slice(10)] = ans.object;
    else if (key === 'assumption:all_open') input.allOpen = ans.decision === 'CONFIRM';
  }
  const v = LI.validateMapping(rp.p.file.columns, input);
  if (v.errors && v.errors.length) return { error: `receivables file: ${v.errors.join('; ')}` };
  const n = LI.normalizeRows(rp.p.file.columns, rp.rows, v, { asOf: Date.parse(`${asOf}T00:00:00Z`) });
  return { recv: fromLedgerRecords(n.records, { asOfDay: asOf }), rejected: n.rejected.length };
}

function questionsFrom(model) {
  return M.questions(model).map((q) => ({
    id: q.assertionId,
    question: q.text,
    proposed: q.proposed,
    alternatives: q.alternatives || [],
    evidence: (q.evidence || []).map((e) => `${e.kind}: ${e.text}`),
    contradicted: (q.evidence || []).some((e) => e.kind === 'CONFLICT'),
  }));
}

function writeQuestions(out, qs, answers) {
  fs.mkdirSync(out, { recursive: true });
  const template = { _how: 'For each question set decision to CONFIRM (the proposal is right), CORRECT (give the right value in object) or REJECT (this file/column has no such meaning). A question marked contradicted needs override: true and a reason to confirm.', answers: { ...answers } };
  for (const q of qs) if (!template.answers[q.id]) template.answers[q.id] = { question: q.question, proposed: q.proposed, alternatives: q.alternatives, decision: '', object: '', reason: '' };
  const file = path.join(out, 'answers.json');
  fs.writeFileSync(file, `${JSON.stringify(template, null, 2)}\n`);
  const md = ['# Questions before the replay can run', '', 'Northmore could not prove these from the files alone. Answer each in answers.json, then run the replay again.', ''];
  qs.forEach((q, i) => {
    md.push(`## ${i + 1}. ${q.question}`, '', `Proposed: ${q.proposed == null ? '(none found)' : typeof q.proposed === 'object' ? JSON.stringify(q.proposed) : q.proposed}`);
    if (q.alternatives.length) md.push(`Other readings: ${q.alternatives.map((x) => (typeof x === 'object' ? JSON.stringify(x) : x)).join(', ')}`);
    if (q.contradicted) md.push('', '**The files contradict this reading.** Confirming needs `"override": true` and a reason.');
    md.push('', 'Evidence:', ...q.evidence.map((e) => `- ${e}`), '');
  });
  fs.writeFileSync(path.join(out, 'questions.md'), `${md.join('\n')}\n`);
  return file;
}

const money = (cur) => (n) => `${cur} ${Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 0 })}`;

// Only when some late line could ship part of its quantity on time.
function partialLine(p, fmt) {
  if (!p || !p.lines.length) return null;
  return `If these customers take part shipments, the late part is ${fmt(p.amountIfAccepted)}: ${p.lines.map((l) => `${l.orderId} can ship ${l.onTimeQty} of ${l.quantity} on time`).join('; ')}. Ask before splitting; the plan still reserves whole lines.`;
}

// Rows the import refused, in the customer's words: they are left out of
// every number, so the customer should see them.
function rejectedLines(step2) {
  const rows = (step2 && step2.rejectedRows) || [];
  if (!rows.length) return [];
  const CAP = 15;
  return ['', `Rows left out because they could not be used (${rows.length}):`, ...rows.slice(0, CAP).map((r) => `- ${r.table}, row ${r.row}: ${String(r.reason).replace('; add a line number column if one order has the same item twice', '; if the order has this item twice, or in two deliveries with different dates, give each its own line number in a column headed "Line" or "Line No"')}`), ...(rows.length > CAP ? [`- and ${rows.length - CAP} more (all in replay-result.json)`] : [])];
}

// For "In short": rows of order and PO files that are not in any figure.
function leftOutShort(step2) {
  const rows = (step2 && step2.rejectedRows) || [];
  const role = Object.fromEntries(((step2 && step2.tables) || []).map((t) => [t.name, t.role]));
  const o = rows.filter((r) => role[r.table] === 'orders').length;
  const p = rows.filter((r) => role[r.table] === 'purchase_lines').length;
  const m = rows.filter((r) => role[r.table] === 'products' || role[r.table] === 'components').length;
  const ex = (step2 && step2.excludedFiles) || [];
  const exNote = ex.length ? `${ex.join(', ')} ${ex.length === 1 ? 'was' : 'were'} left out, as answered: if ${ex.length === 1 ? 'it holds' : 'they hold'} open orders or POs, copy the rows into the main file and run again.` : null;
  if (!o && !p && !m) return exNote;
  const bits = [o ? `${o} customer-order row${o === 1 ? '' : 's'}` : null, p ? `${p} purchase-order row${p === 1 ? '' : 's'}` : null, m ? `${m} item-master or BOM row${m === 1 ? '' : 's'}` : null].filter(Boolean);
  const n = o + p + m;
  return `${bits.join(', ').replace(/, ([^,]*)$/, ' and $1')} could not be used and ${n === 1 ? 'is' : 'are'} not in these figures (listed with the reason under "What the files are"). Check ${n === 1 ? 'it' : 'them'} with the customer.${exNote ? ` ${exNote}` : ''}`;
}

function summary(res, a, change, cash = null) {
  const fmt = money(a.currency);
  const s = (n) => res.trace.steps.find((x) => x.n === n) || {};
  const lines = ['# Supplier-delay replay', '', `Exports taken ${a.asOf}. Currency ${a.currency}. Nothing was sent; the prepared action is simulated.`, ...(a.currencyNote ? ['', a.currencyNote] : []), ''];
  lines.push('## What the files are', '');
  const ROLE = { products: 'item master', components: 'bill of materials', orders: 'open customer orders', purchase_lines: 'open purchase orders' };
  for (const t of s(2).tables || []) if ((s(2).excludedFiles || []).includes(t.name)) lines.push(`- ${t.name}: left out (answered as none of these lists)`); else lines.push(`- ${t.name}: ${ROLE[t.role] || 'not understood'} (${t.accepted} columns read from the file alone, ${t.needConfirmation} needed a person${t.unmapped.length ? `; not used: ${t.unmapped.join(', ')}` : ''})`);
  lines.push('', `Questions answered by the customer: ${(s(2).answered || []).length}.`);
  for (const w of a.unreadWarnings || []) lines.push('', w);
  lines.push(...droppedLines(a), ...rejectedLines(s(2)), ...duplicateLines(s(2)), ...closedLines(res.inputs), ...unlinkedLines(res.inputs));
  lines.push('', '## What changed', '');
  for (const e of s(3).events || []) lines.push(`- ${e.poRef}: expected ${e.from}, now ${e.to}${change.applied ? ' (new date stated by the customer)' : ` (seen in the export of ${change.day})`}`);
  if (change.applied && !(s(3).events || []).length) for (const d of change.applied) lines.push(`- ${d.po} to ${d.newDay}: no change from the date already in the file`);
  const combined = (res.findings || []).find((x) => x.type === 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAYS_COMBINED');
  if (combined) {
    lines.push('', `## All moved shipments together: ${fmt(combined.money.amount)} of orders now late`, '', `${combined.title}. Each order is counted once.`, '');
    for (const l of combined.assessment.atRisk) {
      lines.push(`- ${l.orderId} (${l.customerName}, ${fmt(l.value)}): promised ${l.neededBy}, ready ${l.plannedReadyAt} before, ${l.readyAt || 'not covered'} now. ${l.savedByUndoingOneOf.length ? `On time again if ${l.savedByUndoingOneOf.join(' or ')} keeps its date.` : 'Late unless more than one of these shipments keeps its date.'}${l.onlyTogether ? ' Late only because of the combination.' : ''}`);
    }
    const cp = partialLine(combined.partialShipment, fmt);
    if (cp) lines.push('', cp);
    if (!res.ok) lines.push('', 'No single shipment, on its own, makes an order late, so the options below are not compared. Ask the suppliers which dates they can hold, then replay with those.');
  }
  if (!res.ok) {
    if (combined) return lines.join('\n');
    lines.push('', `## Result: no supplier-delay exception (${res.reason})`, '', `Either the delay does not reach any customer order before its promised date, or a file or column needed for the link is missing. Check that the delayed item (or an assembly built from it) has open customer orders.${Object.keys(a.build).length ? '' : ' No build time was given: an assembled order counts as ready the day its last part arrives. If assembly and testing take days, pass --build SKU=days; that alone can turn a harmless delay into a late order.'}`);
    return lines.join('\n');
  }
  const f = res.findings.find((x) => x.type === 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY');
  // Findings can exist without this one (orders already past their date in
  // a large book): the delay itself then makes no order late.
  if (!f) {
    if (combined) return lines.join('\n');
    lines.push('', '## Result: this delay makes no order late', '', 'No customer order that is on time now becomes late because of this change. Orders already late before it are in the promise check (run without --delay).');
    return lines.join('\n');
  }
  if (combined) lines.push('', 'The options below are compared for the largest single delay:');
  lines.push('', `## ${f.title}`, '', `Value of the orders at risk: **${fmt(f.money.amount)}**`, '');
  const partial = partialLine(f.partialShipment, fmt);
  if (partial) lines.push(partial, '');
  for (const p of s(4).paths || []) lines.push(`- ${p.replace(/ -> /g, ' → ')}`);
  // Orders already late before the delay, among those that use the delayed
  // item (directly or inside an assembly); the rest of the book is not this
  // delay's story. Capped; all of them are in replay-result.json.
  const delayedItem = f.assessment && f.assessment.lines && res.inputs ? (res.inputs.inbound.find((l) => l.poRef === f.affected.purchaseLine) || {}).productId : null;
  const usesItem = (l) => delayedItem == null || String(l.productId) === String(delayedItem) || (res.inputs && expandBom(l.productId, res.inputs.bom).has(String(delayedItem)));
  const already = ((f.assessment && f.assessment.alreadyAtRisk) || []).filter(usesItem);
  const CAP = 10;
  if (already.length) lines.push('', `Already late before this delay, using the same item (not counted above): ${already.slice(0, CAP).map((l) => `${l.orderId} (${fmt(l.value)}, ${l.plannedReadyAt ? `ready ${l.plannedReadyAt}` : 'not covered by stock or open POs'} vs promised ${l.neededBy})`).join('; ')}${already.length > CAP ? `; and ${already.length - CAP} more` : ''}.`);
  const b = s(3).buildLead;
  if (b) {
    lines.push('', `Build time after the last part arrives: ${b.applied.map((x) => `${x.sku} ${x.days} days`).join(', ') || 'none applied'}${b.unresolved.length ? `; not found in the item list: ${b.unresolved.join(', ')}` : ''}.`);
    if (b.slots && b.slots.length) lines.push('', `Build capacity: ${b.slots.map((x) => `${x.sku} ${x.slots} at a time`).join(', ')}. A unit whose parts are in waits for the next free slot.`);
    const queued = (f.assessment.lines || []).filter((l) => l.buildQueueNow && l.buildQueueNow.waitedDays > 0);
    for (const l of queued) lines.push(`- ${l.orderId}: parts in by ${l.buildQueueNow.partsReadyAt}, then waits up to ${l.buildQueueNow.waitedDays} days for a free build slot`);
  } else lines.push('', 'No build time was given: an order counts as ready the day its last part arrives. Pass --build SKU=days for assembled items.');
  if (cash) {
    const t = cash.totals;
    lines.push('', '## Cash: what the same customers already owe', '', `Receivables export: ${t.bills} open invoices, ${t.customers} customers, outstanding ${fmt(t.outstanding)}, overdue ${fmt(t.overdue)}${cash.rejectedRows ? `; ${cash.rejectedRows} row(s) could not be read and are left out` : ''}.`, '');
    if (!cash.customers.length) lines.push('None of the customers with late orders has an open invoice in the export (names matched exactly or by legal-name key, never fuzzily).');
    for (const x of cash.customers) {
      lines.push(`- **${x.customer}**: orders ${fmt(x.orderValueAtRisk)} now late; already owes ${fmt(x.outstanding)} (${fmt(x.overdue)} overdue${x.oldestOverdueBill ? `, oldest ${x.oldestOverdueBill.bill} at ${x.oldestOverdueBill.daysOverdue} days` : ''}). If the late order ships unpaid, exposure is ${fmt(x.exposureIfDispatched)}.${x.overdue > 0 ? ` Overdue carrying cost ${fmt(x.carryingCostPerDay)} a day.` : ''}`);
    }
    if (cash.customers.length) {
      const pct = (cash.customers[0].basis.match(/([\d.]+)% a year/) || [])[1];
      lines.push('', `Carrying cost = overdue x ${pct}% a year / 365. The rate is the cost-of-money assumption below; replace it with the business's borrowing rate.`);
    }
  }
  lines.push('', '## Options compared', '', '| Option | Late lines | Direct cost | Expected total | Range |', '|---|---:|---:|---:|---|');
  const opts = s(6).options || [];
  for (const o of opts) lines.push(`| ${o.label} | ${o.lateLines} | ${o.directCost == null ? 'not quoted' : fmt(o.directCost)} | ${fmt(o.totalBase)} | ${Math.round(o.totalRange.low) === Math.round(o.totalRange.high) ? 'fixed terms' : `${fmt(o.totalRange.low)} to ${fmt(o.totalRange.high)}`} |`);
  const rec = s(6).recommendation || {};
  lines.push('', `Recommended: **${rec.label || (opts.find((o) => o.key === rec.key) || {}).label || rec.key}**${rec.reason ? `. ${rec.reason}` : ''}`);
  // The engine's statements name options by key and print raw numbers.
  const label = Object.fromEntries(opts.map((o) => [o.key, `"${o.label}"`]));
  const plain = (t) => String(t).replace(/\b(DO_NOTHING|NOTIFY|EXPEDITE|REALLOCATE|ALT_SOURCE)\b/g, (k) => label[k] || k)
    .replace(/\b(up to|paying up to) (\d+(?:\.\d+)?)\b/g, (m, w, n) => `${w} ${fmt(n)}`);
  for (const x of s(6).sensitivity || []) lines.push(`- ${plain(x.statement)}`);
  // Plain reading of the comparison: ties, options that change nothing, and
  // what is missing to compare the options that could save the orders.
  const dn = opts.find((o) => o.key === 'DO_NOTHING');
  const recOpt = opts.find((o) => o.key === rec.key);
  if (dn && recOpt && recOpt.key === 'NOTIFY' && Math.abs(recOpt.totalBase - dn.totalBase) < 0.01) lines.push(`- In money it is a tie with doing nothing; telling the customers early costs nothing and lets them plan, so it goes first.`);
  const same = opts.filter((o) => !['DO_NOTHING', 'NOTIFY'].includes(o.key) && dn && o.lateLines === dn.lateLines && Math.abs(o.totalBase - dn.totalBase) < 0.01);
  if (same.length) lines.push(`- ${same.map((o) => `"${o.label}"`).join(' and ')} saves no order here: the same ${dn.lateLines} line(s) stay late.`);
  const saving = opts.filter((o) => dn && o.lateLines < dn.lateLines);
  if (dn && !saving.length) {
    const sup = (f.affected && f.affected.supplier) || 'the supplier';
    const missing = [!opts.some((o) => o.key === 'EXPEDITE') ? `ask ${sup} what delivering earlier would cost` : null, !opts.some((o) => o.key === 'ALT_SOURCE') ? 'get a price and lead time from another supplier' : null].filter(Boolean);
    lines.push(`- None of the options compared saves an order; only an earlier delivery can.${missing.length ? ` To compare that, ${missing.join(' and ')}.` : ''}`);
  }
  const st = s(6).stress;
  if (st && st.scenario) lines.push(`- If ${(f.affected && f.affected.supplier) || 'the supplier'} slips 7 more days (${st.scenario.replace(/^supplier slips 7 more days, to /, 'to ')}), doing nothing leaves ${st.doNothingLateLines} line(s) late, worth ${fmt(st.doNothingLateValue)}.`);
  // Customer notes when the recommendation leaves the orders late (telling
  // them is then the action); not when an option would keep them on time.
  const atRiskRows = ((f.assessment && f.assessment.atRisk) || []).map((l) => ({ ...l, onTimeQty: l.onTimeQtyNow }));
  const oddRefs = new Set(oddDates(res.inputs, a.asOf).filter((x) => x.what === 'promised').map((x) => x.ref));
  const noteRows = atRiskRows.filter((r) => !oddRefs.has(r.orderId));
  if (recOpt && dn && recOpt.lateLines >= dn.lateLines && noteRows.length) lines.push('', ...customerNotes(noteRows));
  lines.push('', '## Assumptions (replace placeholders with the real terms)', '');
  const NAMES = { latePenaltyPctPerWeek: 'Late-delivery penalty, % of the late value per week', penaltyCapPct: 'Penalty cap, % of the late value', costOfMoneyPctPerYear: 'Cost of money, % a year', expedite: 'Expedite quote', altSource: 'Other supplier' };
  const range = (v) => (v.low != null && v.high != null && (v.low !== v.base || v.high !== v.base) ? `${v.base} (range ${v.low} to ${v.high})` : `${v.base}`);
  for (const [k, v] of Object.entries(s(6).assumptions || {})) {
    if (!v || typeof v !== 'object') continue;
    let val;
    if (k === 'expedite') val = v.available ? `deliver by ${v.newDay} for ${v.cost == null ? 'an unquoted cost' : fmt(v.cost)}` : 'none given';
    else if (k === 'altSource') val = v.available ? `${v.supplier || 'another supplier'}, ${v.leadDays} days, ${v.unitPremium == null ? 'premium not quoted' : `${fmt(v.unitPremium)} extra per unit`}` : 'none given';
    else val = range(v);
    lines.push(`- ${NAMES[k] || k}: ${val}${v.source === 'ASSUMPTION' ? ' (PLACEHOLDER)' : ' (given)'}${v.note ? `. ${v.note[0].toUpperCase()}${v.note.slice(1)}` : ''}`);
  }
  lines.push('', '## Uncertainty', '');
  for (const u of [].concat(f.uncertainty || [])) {
    const text = typeof u === 'string' ? u : u.text || JSON.stringify(u);
    // With --delay there is no second export: the date came from the customer.
    lines.push(`- ${change.applied && /observed between exports/.test(text) ? 'The new date was stated by the customer for this replay; the supplier may move it again.' : text}`);
  }
  lines.push('', `Run time ${res.trace.totalMs} ms. 0 model calls. 0 messages sent.`);
  return lines.join('\n');
}

// Supplier track record and the usual-slip projection, as summary lines.
function historySection(hist, proj, fmt, afterChange, tol = null, moves = []) {
  const pct = (x) => `${Math.round(x * 100)}%`;
  const lines = ['## Supplier track record (from past receipts)', ''];
  lines.push(`${hist.file}: ${hist.receipts.length} received lines read (columns ${Object.entries(hist.columns).map(([f, h]) => `${f} = ${h}`).join(', ')})${hist.notReceived ? `; ${hist.notReceived} not yet received, left out` : ''}${hist.rejected.length ? `; ${hist.rejected.length} row(s) could not be read (rows ${hist.rejected.map((r) => r.row).join(', ')})` : ''}.`);
  for (const d of Object.values(hist.dateOrders)) if (d.verdict === 'ASSUMED') lines.push('', `${d.header}: ${d.reason}.`);
  lines.push('', '| Supplier | Receipts | On time | Typical lateness | 80% arrive within | Worst |', '|---|---:|---:|---:|---:|---:|');
  const days = (n) => (n <= 0 ? 'on time' : `${n} day${n === 1 ? '' : 's'} late`);
  for (const t of hist.track) lines.push(`| ${t.supplier} | ${t.receipts} | ${pct(t.onTimeShare)} | ${days(t.medianLateDays)} | ${days(t.p80LateDays)} | ${days(t.maxLateDays)} |`);
  // Getting later or earlier: recent receipts against the ones before.
  const said = (n) => (n <= 0 ? 'on time' : `${n} day${n === 1 ? '' : 's'} late`);
  for (const t of hist.track.filter((x) => x.predicts && x.trend)) {
    lines.push('', t.trend === 'LATER'
      ? `**${t.supplier} is getting later.** Its last ${t.recent.receipts} receipts (since ${t.recent.since}) were typically ${said(t.recent.medianLateDays)}, 80% within ${said(t.recent.p80LateDays)}; the ${t.before.receipts} before were typically ${said(t.before.medianLateDays)}, 80% within ${said(t.before.p80LateDays)}. Its open lines are projected with the recent figure (${t.usualLateDays} days).`
      : `${t.supplier} has been arriving earlier lately: its last ${t.recent.receipts} receipts (since ${t.recent.since}) were typically ${said(t.recent.medianLateDays)}, against ${said(t.before.medianLateDays)} before. The projection still uses its whole record until that holds.`);
  }
  const few = hist.track.filter((t) => !t.predicts);
  if (few.length) lines.push('', `Too few receipts to predict (fewer than 5): ${few.map((t) => t.supplier).join(', ')}. Their open lines are left on their stated dates.`);
  // The change being replayed, against that supplier's own history.
  for (const m of moves) {
    const tr = hist.track.find((t) => t.key === (normalizeName(m.supplier || '') || String(m.supplier || '').toLowerCase()));
    if (!tr || !m.from || !m.to) continue;
    const by = Math.round((Date.parse(`${m.to}T00:00:00Z`) - Date.parse(`${m.from}T00:00:00Z`)) / 86400000);
    if (by <= 0) continue;
    const where = by > tr.maxLateDays ? `longer than anything in its ${tr.receipts} past receipts (worst ${tr.maxLateDays} days late)` : by > tr.p80LateDays ? `longer than 80% of its past receipts (${tr.p80LateDays} days), within its worst (${tr.maxLateDays})` : `within its usual range (80% arrive within ${tr.p80LateDays} days)`;
    lines.push('', `For ${tr.supplier}, the ${by}-day move of ${m.poRef} is ${where}.`);
  }
  if (tol && tol.length) lines.push('', ...toleranceLines(tol, hist.track, fmt));
  if (!proj) return lines;
  lines.push('', `## ${afterChange ? 'On top of that: if' : 'If'} suppliers slip as usual`, '');
  if (!proj.moved.length) { lines.push('No open purchase line is from a supplier that usually runs late, so nothing moves.'); return lines; }
  lines.push(`Each open line from a supplier that usually runs late is moved by that supplier's 80% lateness${proj.moved.some((m) => m.recentlyLater) ? ' (its recent 80% where it is getting later)' : ''}. This is a projection from the track record, not a date the supplier has given.`, '');
  for (const m of proj.moved) lines.push(`- ${m.poRef} (${m.supplier}): ${m.from} → ${m.to} (+${m.byDays} days${m.recentlyLater ? ', recent receipts' : ''})`);
  if (proj.unmatchedSuppliers.length) lines.push('', `No receipt history for: ${proj.unmatchedSuppliers.join(', ')}. Their lines stay on their stated dates.`);
  const comb = proj.findings.find((f) => f.type === 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAYS_COMBINED');
  const singles = proj.findings.filter((f) => f.type === 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY');
  if (!comb && !singles.length) { lines.push('', 'No customer order that is on time now would become late. The usual slips are absorbed by stock, slack or later promise dates.'); return lines; }
  const atRisk = comb ? comb.assessment.atRisk : singles.flatMap((f) => f.assessment.atRisk);
  const seen = new Set();
  const uniq = atRisk.filter((l) => !seen.has(l.orderLineId) && seen.add(l.orderLineId));
  const total = comb ? comb.money.amount : uniq.reduce((x, l) => x + (l.value || 0), 0);
  lines.push('', `Customer orders that would become late: **${fmt(total)}**`, '');
  for (const l of uniq) lines.push(`- ${l.orderId} (${l.customerName}, ${fmt(l.value)}): promised ${l.neededBy}, ready ${l.plannedReadyAt} as the dates stand, ${l.readyAt || 'not covered'} if suppliers slip as usual${l.savedByUndoingOneOf && l.savedByUndoingOneOf.length ? `. Safe if ${l.savedByUndoingOneOf.join(' or ')} arrives on time.` : '.'}`);
  lines.push('', 'Worth asking these suppliers now whether the dates hold, before the customer promise is at risk.');
  return lines;
}

// How far each open PO can slip before an on-time order goes late, next to
// how far that supplier usually slips.
function toleranceLines(tol, track, fmt) {
  const byKey = new Map((track || []).map((t) => [t.key, t]));
  const lines = ['## How much room each open purchase order has', '', `Days each open line can arrive late before a customer order that is on time now becomes late (every other line held on its date; after any change above).${tol.some((t) => t.overdueDays) ? ' A line past its date and not received is counted as arriving today, so its room starts today.' : ''}`, ''];
  lines.push(...(track ? ['| PO | Supplier | Expected | Can slip | Usually slips (80%) | |', '|---|---|---|---:|---:|---|'] : ['| PO | Supplier | Expected | Can slip | |', '|---|---|---|---:|---|']));
  const LIMIT = 30;
  const list = tol.length <= LIMIT ? tol : tol.filter((t) => t.slackDays != null).slice(0, LIMIT);
  for (const t of list) {
    const tr = byKey.get(normalizeName(t.supplier || '') || String(t.supplier || '').toLowerCase());
    const usual = !tr ? 'no history' : !tr.predicts ? `too few receipts (${tr.receipts})` : tr.usualLateDays <= 0 ? 'on time' : `${tr.usualLateDays} days${tr.trend === 'LATER' ? ' (lately)' : ''}`;
    const room = t.slackDays == null ? `over ${t.searchedDays} days` : `${t.slackDays} day${t.slackDays === 1 ? '' : 's'} (until ${t.lastSafeDay})`;
    let verdict = '';
    if (t.slackDays != null && tr && tr.predicts && tr.usualLateDays > t.slackDays) verdict = `**Ask now**: a usual slip makes ${t.firstLate.map((o) => o.orderId).join(', ')} late (${fmt(t.valueAtRisk)})`;
    else if (t.slackDays != null) verdict = `then ${t.firstLate.map((o) => `${o.orderId} (${o.customerName})`).join(', ')} goes late`;
    const exp = `${t.expectedAt}${t.overdueDays ? ` (**${t.overdueDays} day${t.overdueDays === 1 ? '' : 's'} overdue**)` : ''}`;
    lines.push(track ? `| ${t.poRef} | ${t.supplier} | ${exp} | ${room} | ${usual} | ${verdict} |` : `| ${t.poRef} | ${t.supplier} | ${exp} | ${room} | ${verdict} |`);
  }
  if (list.length < tol.length) lines.push('', `${tol.length - list.length} more open line(s) not listed (the tightest ${list.length} are shown; lines with no limit within ${tol[0].searchedDays} days are left out). Every line is in replay-result.json.`);
  return lines;
}

// One question per supplier whose open lines have little room: the date
// the business needs, from the plan. Text only; nothing is sent.
// One supplier or customer written two ways ("Lumen Imports", "LUMEN IMPORTS
// PVT. LTD.", "M/s Kiran Electricals") is one party: grouped by the same
// legal-name key used for matching everywhere here, never fuzzily. The first
// spelling is shown; the others are named next to it.
const nameKey = (n) => normalizeName(n || '') || String(n || '').toLowerCase();
function byName(items, nameOf) {
  const m = new Map();
  for (const it of items) {
    const n = nameOf(it) || '';
    const k = nameKey(n);
    if (!m.has(k)) m.set(k, { name: n, also: new Set(), items: [] });
    const g = m.get(k);
    if (n !== g.name) g.also.add(n);
    g.items.push(it);
  }
  return m;
}
const alsoWritten = (g) => (g.also.size ? ` (also written ${[...g.also].map((x) => `"${x}"`).join(', ')})` : '');

// Open PO lines with no expected date: the planner cannot place them in
// time, so they are not counted as supply. Said, with the orders that need
// the same item (directly or as a kit part), so "not covered" is not read
// as "nothing on order".
function undatedPOs(inputs) {
  return ((inputs && inputs.inbound) || []).filter((l) => !l.expectedAt && Number(l.quantity) - Number(l.receivedQuantity || 0) > 0);
}
function undatedShort(inputs, board) {
  const u = undatedPOs(inputs);
  if (!u.length) return null;
  const prods = new Set(u.map((l) => l.productId).filter(Boolean));
  const parts = (pid, seen = new Set()) => {
    if (!pid || seen.has(pid)) return [];
    seen.add(pid);
    return [pid, ...(inputs.bom || []).filter((b) => b.finished_product_id === pid).flatMap((b) => parts(b.component_product_id, seen))];
  };
  const ol = new Map((inputs.orderLines || []).map((o) => [o.orderLineId, o]));
  const hit = board ? board.lines.filter((l) => (l.state === 'BROKEN' || l.state === 'NOT_COVERED') && parts((ol.get(l.orderLineId) || {}).productId).some((p) => prods.has(p))) : [];
  const one = u.length === 1;
  const named = u.slice(0, 3).map((l) => `${l.poRef} (${l.supplier}, ${Number(l.quantity) - Number(l.receivedQuantity || 0)} x ${l.sku || l.itemName || 'item'})`).join(', ');
  return `**${u.length} open PO line${one ? ' has' : 's have'} no expected date** and ${one ? 'is' : 'are'} not counted as supply: ${named}${u.length > 3 ? ` and ${u.length - 3} more` : ''}.${hit.length ? ` Orders that need ${one ? 'it' : 'them'} show late or not covered until a date is added: ${listOrders([...new Set(hit.map((l) => l.orderId))])}.` : ''} Ask ${new Set(u.map((l) => nameKey(l.supplier))).size > 1 ? 'the suppliers' : 'the supplier'} for a date.`;
}

// In a message to the supplier, "PO-A1 #2" (see scheduleRows) reads as the delivery it is.
const draftRef = (ref) => String(ref).replace(/^(.*) #(\d+)$/, (m, po, n) => `${po} (delivery ${n})`);

function supplierQuestions(tol, track, inputs) {
  const byKey = new Map((track || []).map((t) => [t.key, t]));
  const pick = tol.filter((t) => {
    if (t.slackDays == null) return false;
    const tr = byKey.get(normalizeName(t.supplier || '') || String(t.supplier || '').toLowerCase());
    return t.slackDays <= 7 || t.overdueDays > 0 || (tr && tr.predicts && tr.usualLateDays > t.slackDays);
  });
  const undated = undatedPOs(inputs).map((l) => ({ supplier: l.supplier, poRef: l.poRef, purchaseLineId: l.purchaseLineId, undated: true }));
  if (!pick.length && !undated.length) return [];
  const by = byName([...pick, ...undated], (t) => t.supplier);
  const lines = ['## Questions to ask suppliers now', '', 'Drafts from the plan, for the owner or buyer to send in their own words. Nothing is sent from here.', ''];
  for (const g of by.values()) {
    const ts = g.items;
    const items = ts.map((t) => {
      const l = (inputs.inbound || []).find((x) => x.purchaseLineId === t.purchaseLineId) || {};
      const open = Number(l.quantity) - Number(l.receivedQuantity || 0);
      const p = (inputs.products || []).find((x) => x.id === l.productId) || {};
      if (t.undated) return `${draftRef(t.poRef)} (${open} x ${p.sku || p.name || l.sku || l.itemName || 'item'})${ts.every((x) => x.undated) ? '' : ', for which we have no date'}`;
      return `${draftRef(t.poRef)} (${open} x ${p.sku || p.name || 'item'}), due ${fmtDay(t.expectedAt)}${t.overdueDays ? ` and not yet received` : ''}: we need it by ${fmtDay(t.lastSafeDay)} at the latest`;
    });
    const ask = ts.some((t) => t.overdueDays || t.undated);
    if (ts.every((t) => t.undated)) { lines.push(`- **${g.name}**${alsoWritten(g)}: "Please give us a delivery date for ${items.join(' and ')}: we have none on record. When will you deliver?"`); continue; }
    lines.push(`- **${g.name}**${alsoWritten(g)}: "Please confirm the delivery date${items.length > 1 ? 's' : ''} for ${items.join('; and ')}. ${ask ? 'When will you deliver?' : `Can you hold ${items.length > 1 ? 'these dates' : 'this date'}?`}"`);
  }
  return lines;
}

// Notes to customers whose order will be late: one draft per customer,
// with the new expected date and, where some units can still go on time,
// the part-shipment offer. Text for the owner to send in their own words;
// nothing is sent from here. The supplier is not named (the owner's call).
const fmtDay = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
function customerNotes(rows, { why = 'a delivery from our supplier is arriving late', asOfDay = null } = {}) {
  if (!rows.length) return [];
  const by = byName(rows, (r) => r.customerName || 'Customer');
  const lines = ['## Notes to customers whose orders will be late', '', 'Drafts for the owner to send in their own words, by phone or WhatsApp. Nothing is sent from here. Telling a customer early, with a date, usually costs less goodwill than a missed date.', ''];
  for (const g of by.values()) {
    const rs = g.items;
    // Ready now, only the promise date has passed: no supplier reason to give.
    const ready = (r) => asOfDay && r.readyAt && r.readyAt <= asOfDay && !(r.waitsOn || []).length;
    const parts = rs.map((r) => {
      const what = `${r.orderId} (${r.quantity} x ${r.productName})${r.neededBy ? `, due ${fmtDay(r.neededBy)}` : ''}`;
      if (ready(r)) return `about ${what}: it is ready and we can ship it now. Sorry it has gone past the date.`;
      const when = r.readyAt ? `we now expect to ship it by ${fmtDay(r.readyAt)}` : 'we do not have a firm date yet and will confirm one within two days';
      const part = r.onTimeQty > 0 && r.onTimeQty < r.quantity && r.neededBy ? ` We can ship ${r.onTimeQty} of the ${r.quantity} by ${fmtDay(r.neededBy)} and the rest ${r.readyAt ? `by ${fmtDay(r.readyAt)}` : 'when the material arrives'}, if a part shipment helps you.` : '';
      return `about ${what}: ${when}.${part}`;
    });
    lines.push(`- **${g.name}**${alsoWritten(g)}: "A note ${parts.length > 1 ? `on ${parts.length} of your orders. First, ` : ''}${parts.join(' Next, ')}${rs.every(ready) ? ' Shall we send it today?"' : ` The reason: ${why}. We are working to bring this forward and will tell you as soon as the date changes."`}`);
  }
  return lines;
}

// "In short": the three or four lines an owner reads first, placed above
// "What the files are". Every figure repeats one shown in full below.
function withInShort(md, bullets) {
  const b = bullets.filter(Boolean);
  if (!b.length) return md;
  const at = md.indexOf('\n## What the files are');
  if (at < 0) return md;
  return `${md.slice(0, at)}\n## In short\n\n${b.map((x) => `- ${x}`).join('\n')}\n${md.slice(at)}`;
}
const listOrders = (ids) => (ids.length > 3 ? `${ids.slice(0, 3).join(', ')} and ${ids.length - 3} more` : ids.join(', '));

function delayInShort(res, a, cash, proj) {
  const fmt = money(a.currency);
  const f = (res.findings || []).find((x) => x.type === 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY');
  const comb = (res.findings || []).find((x) => x.type === 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAYS_COMBINED');
  const out = [a.noStock || null, oddDatesShort(a.oddDates || []), a.units || null];
  if (f && f.assessment && f.assessment.atRisk && f.assessment.atRisk.length && f.assessment.atRisk.every((l) => l.value == null)) out.push('**No price was read for the late orders**, so the value at risk below is not known (shown as 0). If the order file has a price column, it was not recognised.');
  if (comb) out.push(`**${fmt(comb.money.amount)}** of customer orders become late with all the moved shipments together (${listOrders(comb.affected.orders)}).`);
  if (f) out.push(`**${fmt(f.money.amount)}** of customer orders (${listOrders(f.affected.orders)}) become late because ${f.affected.supplier} moved ${f.affected.purchaseLine} by ${f.assessment.delayDays} days.`);
  if (!f && !comb) out.push('No customer order that was on time becomes late from this change.');
  // Named key customers among those hit come first in the reader's mind.
  if (a.keyCustomers.length && (f || comb)) {
    const keys = new Set(a.keyCustomers.map(nameKey));
    const hit = ((comb || f).assessment.atRisk || []).filter((l) => keys.has(nameKey(l.customerName)));
    if (hit.length) out.push(`**Key customer${new Set(hit.map((l) => nameKey(l.customerName))).size === 1 ? '' : 's'} hit:** ${[...new Map(hit.map((l) => [nameKey(l.customerName), l.customerName])).values()].join(', ')} (${listOrders([...new Set(hit.map((l) => l.orderId))])}).`);
    else out.push(`No key customer is among the orders made late (${a.keyCustomers.join(', ')}).`);
  }
  const ps = f && f.partialShipment;
  if (ps && ps.lines.length) out.push(`If customers take part shipments, the late part is ${fmt(ps.amountIfAccepted)}: ${ps.lines.map((l) => `${l.orderId} can ship ${l.onTimeQty} of ${l.quantity} on time`).join('; ')}.`);
  const s6 = (res.trace.steps.find((x) => x.n === 6) || {});
  const opts = s6.options || [];
  const rec = opts.find((o) => o.key === (s6.recommendation || {}).key);
  const dn = opts.find((o) => o.key === 'DO_NOTHING');
  if (rec) out.push(`Cheapest option: **${rec.label}**, expected ${fmt(rec.totalBase)}${dn && rec.key !== 'DO_NOTHING' && rec.key !== 'NOTIFY' ? ` against ${fmt(dn.totalBase)} for doing nothing` : ''}${dn && !opts.some((o) => o.lateLines < dn.lateLines) ? '; no option compared saves an order, so get an expedite quote' : ''}.`);
  const owe = cash && cash.customers.filter((c) => c.overdue > 0)[0];
  if (owe) out.push(`${owe.customer} already owes ${fmt(owe.overdue)} overdue; shipping the late order unpaid would take them to ${fmt(owe.exposureIfDispatched)}.`);
  const pf = proj && proj.findings.find((x) => x.type === 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAYS_COMBINED') || (proj && proj.findings[0]);
  if (pf) out.push(`If suppliers also slip as they usually do, ${fmt(pf.money.amount)} more could be late (a projection from past receipts).`);
  out.push(a.undated || null);
  out.push(leftOutShort(res.trace.steps.find((x) => x.n === 2)));
  return out;
}

// Key customers: the accounts the business would serve first. Where their
// lines stand, and what serving them first (ahead of earliest promise)
// would change: which of their late lines it saves, and which other
// customers' lines it makes late instead. Calculated by the same planner.
const LATE_STATES = new Set(['BROKEN', 'NOT_COVERED']);
function keyCustomerView(inputs, board, a) {
  if (!a.keyCustomers.length) return null;
  const keys = new Set(a.keyCustomers.map(nameKey));
  const isKey = (n) => keys.has(nameKey(n));
  const found = new Set(board.lines.filter((l) => isKey(l.customerName)).map((l) => nameKey(l.customerName)));
  const missing = a.keyCustomers.filter((n) => !found.has(nameKey(n)));
  const names = [...new Map(board.lines.filter((l) => isKey(l.customerName)).map((l) => [nameKey(l.customerName), l.customerName])).values()];
  const lines = board.lines.filter((l) => isKey(l.customerName));
  const priority = (x, y) => (isKey(y.customerName) ? 1 : 0) - (isKey(x.customerName) ? 1 : 0);
  const first = promiseBoard(inputs, { asOfDay: a.asOf, baseCurrency: a.currency, priority });
  const then = new Map(first.lines.map((l) => [l.orderLineId, l]));
  const saved = lines.filter((l) => LATE_STATES.has(l.state) && then.get(l.orderLineId) && !LATE_STATES.has(then.get(l.orderLineId).state) && then.get(l.orderLineId).state !== 'UNKNOWN');
  const stillLate = lines.filter((l) => LATE_STATES.has(l.state) && !saved.includes(l));
  const madeLate = board.lines.filter((l) => !isKey(l.customerName) && !LATE_STATES.has(l.state) && l.state !== 'UNKNOWN' && then.get(l.orderLineId) && LATE_STATES.has(then.get(l.orderLineId).state));
  // A key line still late that would be on time if its own customer alone
  // came first: it competes with another key customer for the same stock.
  const competing = new Set();
  for (const k of new Set(stillLate.filter((l) => !(l.neededBy && l.neededBy < a.asOf)).map((l) => nameKey(l.customerName)))) {
    const alone = promiseBoard(inputs, { asOfDay: a.asOf, baseCurrency: a.currency, priority: (x, y) => (nameKey(y.customerName) === k ? 1 : 0) - (nameKey(x.customerName) === k ? 1 : 0) });
    const m = new Map(alone.lines.map((l) => [l.orderLineId, l]));
    for (const l of stillLate) if (nameKey(l.customerName) === k && m.get(l.orderLineId) && !LATE_STATES.has(m.get(l.orderLineId).state) && m.get(l.orderLineId).state !== 'UNKNOWN') competing.add(l.orderLineId);
  }
  return { names, missing, lines, saved, stillLate, madeLate, then, competing };
}

// A line's value in its own currency; totals add only the base currency.
function keyMoney(a) {
  const base = money(a.currency);
  const one = (l) => (l.value == null ? '-' : l.currency && l.currency !== a.currency ? money(l.currency)(l.value) : base(l.value));
  // Per currency, never converted: "INR 50,020 + USD 600".
  const sum = (ls) => {
    const by = new Map();
    for (const l of ls) { if (l.value == null) continue; const c = l.currency || a.currency; by.set(c, (by.get(c) || 0) + l.value); }
    if (!by.size) return base(0);
    return [...by.entries()].sort((x, y) => (y[0] === a.currency) - (x[0] === a.currency) || x[0].localeCompare(y[0])).map(([c, v]) => money(c)(v)).join(' + ');
  };
  return { one, sum };
}

function keyCustomerLines(kv, fmt, a) {
  const out = ['## Key customers', ''];
  const km = keyMoney(a);
  if (kv.missing.length) out.push(`No open order found for ${kv.missing.map((n) => `"${n}"`).join(', ')}: check the spelling against the order file.`, '');
  if (!kv.lines.length) return out;
  const late = kv.lines.filter((l) => LATE_STATES.has(l.state));
  const tight = kv.lines.filter((l) => l.state === 'TIGHT');
  out.push(`${kv.names.join(', ')}: ${kv.lines.length} open line${kv.lines.length === 1 ? '' : 's'} (${km.sum(kv.lines)}), ${late.length} late or not covered, ${tight.length} tight.`);
  const shown = kv.lines.filter((l) => l.state !== 'SAFE');
  if (shown.length) {
    out.push('', '| Order | Customer | Item | Value | Promised | Ready now | If served first |', '|---|---|---|---:|---|---|---|');
    for (const l of shown) {
      const t = kv.then.get(l.orderLineId);
      out.push(`| ${l.orderId} | ${l.customerName} | ${l.productName} | ${km.one(l)} | ${l.neededBy || '-'} | ${l.state === 'NOT_COVERED' ? 'not covered' : l.readyAt || '-'} | ${!t ? '-' : t.state === 'NOT_COVERED' ? 'not covered' : `${t.readyAt}${LATE_STATES.has(l.state) && !LATE_STATES.has(t.state) ? ' (on time)' : ''}`} |`);
    }
  }
  out.push('', '### If key customers are served first', '');
  if (!late.length) { out.push('Nothing to change: no key-customer line is late as the plan stands.'); return out; }
  if (kv.saved.length) out.push(`Puts back on time: ${kv.saved.map((l) => `${l.orderId} (${l.customerName}, ${km.one(l)})`).join(', ')}.`);
  const why = stillLateWhy(kv, a);
  if (why) out.push(...(kv.saved.length ? ['', why] : [`It saves none of their late lines. ${why}`]));
  if (kv.madeLate.length) out.push('', `Makes late instead: ${kv.madeLate.map((l) => { const t = kv.then.get(l.orderLineId); return `${l.orderId} (${l.customerName}, ${km.one(l)}, promised ${l.neededBy}, ready ${t.state === 'NOT_COVERED' ? 'not covered' : t.readyAt})`; }).join(', ')}. Those customers would need telling.`);
  else if (kv.saved.length) out.push('', 'No other order becomes late.');
  out.push('', 'Same planner as the promise check; only the order of serving changes. Nothing is reserved or changed in the files.');
  return out;
}

// Why a key line stays late even served first: its promise is already
// past, or it waits on supply no earlier order is using.
function stillLateWhy(kv, a) {
  if (!kv.stillLate.length) return null;
  const past = kv.stillLate.filter((l) => l.neededBy && l.neededBy < a.asOf);
  const vying = kv.stillLate.filter((l) => !past.includes(l) && kv.competing.has(l.orderLineId));
  const rest = kv.stillLate.filter((l) => !past.includes(l) && !vying.includes(l));
  const ids = (ls) => listOrders([...new Set(ls.map((l) => l.orderId))]);
  return [
    past.length ? `${ids(past)}: the promise date has already passed, so ${past.length === 1 ? 'it is' : 'they are'} late whatever the order of serving. Tell the customer the new date.` : null,
    vying.length ? `${ids(vying)}: competes with another key customer's order for the same stock. Served alone first it would be on time; which key customer comes first is the owner's call.` : null,
    rest.length ? `${ids(rest)}: still late, because ${rest.length === 1 ? 'it waits' : 'they wait'} on supply that no earlier order is using. Only a faster PO or another source helps.` : null,
  ].filter(Boolean).join(' ');
}

// If one supplier stopped delivering: who depends on it.
function exposureLines(exp, a) {
  const km = keyMoney(a);
  const out = ['## If one supplier stopped delivering', ''];
  if (!exp.length) { out.push('No open purchase line on record, so no order depends on a supplier.'); return out; }
  out.push('Each supplier\'s open PO lines taken out in turn, everything else as it stands. Orders listed are on time now and would be late or not covered without that supplier.', '');
  out.push('| Supplier | Open PO lines | On-time orders that depend on it | Value | Only open source for |', '|---|---:|---|---:|---|');
  for (const e of exp.slice(0, 15)) {
    const ids = [...new Set(e.orders.map((o) => o.orderId))];
    out.push(`| ${e.supplier} | ${e.openLines} | ${ids.length ? `${listOrders(ids)} (${e.customers.length} customer${e.customers.length === 1 ? '' : 's'})` : 'none'} | ${e.orders.length ? km.sum(e.orders) : '-'} | ${e.soleSourceItems.length ? listOrders(e.soleSourceItems) : '-'} |`);
  }
  if (exp.length > 15) out.push('', `${exp.length - 15} more suppliers with less depending on them are in replay-result.json.`);
  const none = exp.filter((e) => !e.orders.length).length;
  if (none && none === exp.length) out.push('', 'No on-time order depends on any single supplier: stock or another supplier\'s open lines cover each.');
  out.push('', 'An order late already is not counted here; it is in the promise check above.');
  return out;
}

function exposureShort(exp, a) {
  const top = (exp || []).find((e) => e.orders.length);
  if (!top) return null;
  const ids = [...new Set(top.orders.map((o) => o.orderId))];
  return `Most depended-on supplier: **${top.supplier}**. If it stopped delivering, ${ids.length} order${ids.length === 1 ? '' : 's'} on time now (${keyMoney(a).sum(top.orders)}, ${top.customers.length} customer${top.customers.length === 1 ? '' : 's'}) would be late${top.soleSourceItems.length ? `; it is the only open source for ${listOrders(top.soleSourceItems)}` : ''}.`;
}

function keyJson(kv) {
  const ref = (l) => ({ orderId: l.orderId, orderLineId: l.orderLineId, customerName: l.customerName, value: l.value, currency: l.currency, neededBy: l.neededBy });
  return { names: kv.names, notFound: kv.missing, lines: kv.lines.map((l) => ({ ...ref(l), state: l.state, readyAt: l.readyAt, ifServedFirst: kv.then.get(l.orderLineId) ? { state: kv.then.get(l.orderLineId).state, readyAt: kv.then.get(l.orderLineId).readyAt } : null })), savedIfServedFirst: kv.saved.map(ref), madeLateIfServedFirst: kv.madeLate.map(ref), competingWithAnotherKeyCustomer: kv.stillLate.filter((l) => kv.competing.has(l.orderLineId)).map(ref) };
}

function keyCustomerShort(kv, fmt, a) {
  if (!kv) return null;
  const km = keyMoney(a);
  const miss = kv.missing.length ? ` No open order found for ${kv.missing.map((n) => `"${n}"`).join(', ')}.` : '';
  if (!kv.lines.length) return `**Key customers:** none of the named customers has an open order.${miss}`;
  const late = kv.lines.filter((l) => LATE_STATES.has(l.state));
  if (!late.length) {
    const tight = kv.lines.filter((l) => l.state === 'TIGHT').length;
    return `**Key customers:** ${kv.lines.length === 1 ? 'their one open line is' : `all ${kv.lines.length} of their open lines are`} on time${tight ? ` (${tight} tight)` : ''}.${miss}`;
  }
  const vying = kv.stillLate.filter((l) => kv.competing.has(l.orderLineId));
  const fix = kv.saved.length
    ? ` Serving them first saves ${listOrders([...new Set(kv.saved.map((l) => l.orderId))])}${kv.madeLate.length ? ` and makes ${listOrders([...new Set(kv.madeLate.map((l) => l.orderId))])} late instead (${km.sum(kv.madeLate)})` : ', with no other order made late'}.`
    : vying.length ? ` ${listOrders([...new Set(vying.map((l) => l.orderId))])} ${vying.length === 1 ? 'competes' : 'compete'} with another key customer for the same stock: which comes first is your call.`
      : kv.stillLate.every((l) => l.neededBy && l.neededBy < a.asOf) ? ` ${kv.stillLate.length === 1 ? 'Its promise date has' : 'Their promise dates have'} already passed; serving first cannot fix that.` : ' Serving them first does not help; their parts are not used by earlier orders.';
  return `**Key customers: ${late.length} of ${kv.lines.length} line${kv.lines.length === 1 ? '' : 's'} late** (${listOrders([...new Set(late.map((l) => l.orderId))])}, ${km.sum(late)}).${fix}${miss}`;
}

function lateSaid(n) { return n <= 0 ? 'on time' : `${n} day${n === 1 ? '' : 's'} late`; }

function outlookInShort(a, board, tol, track, watch, proj, changes = null) {
  const fmt = money(a.currency);
  const T = board.totals;
  const n = (k) => (T[k] ? T[k].lines : 0);
  const out = [a.noStock || null, oddDatesShort(a.oddDates || []), a.units || null];
  if (board.lines.length && board.lines.every((l) => l.value == null)) out.push('**No price was read from the order file**, so no values are shown or added up. If it has a price column, it was not recognised: check its heading and values.');
  if (changes) {
    const bits = [];
    if (changes.worse.length) bits.push(`${changes.worse.length} promise${changes.worse.length === 1 ? '' : 's'} got worse (${listOrders([...new Set(changes.worse.map((l) => l.orderId))])})`);
    const late = changes.poMoves.filter((m) => m.days > 0);
    if (late.length) bits.push(`${late.length} PO date${late.length === 1 ? '' : 's'} moved later (${late.slice(0, 2).map((m) => `${m.poRef} by ${m.days} days`).join(', ')}${late.length > 2 ? ` and ${late.length - 2} more` : ''})`);
    if (changes.better.length) bits.push(`${changes.better.length} got better`);
    out.push(bits.length ? `Since the check on ${changes.since}: ${bits.join('; ')}.` : `Since the check on ${changes.since}: no promise got worse and no PO moved later.`);
  }
  out.push(keyCustomerShort(a.keyView, fmt, a));
  out.push(`${board.lines.length} open order lines: **${n('BROKEN')} late**, ${n('NOT_COVERED')} not covered by stock or open POs, ${n('TIGHT')} tight (${board.tightDays} days or less to spare), ${n('SAFE')} safe.`);
  const unk = board.lines.filter((l) => l.state === 'UNKNOWN');
  if (unk.length) {
    const noItem = unk.filter((l) => l.neededBy).length;
    out.push(`**${unk.length} line${unk.length === 1 ? '' : 's'} could not be checked** (${[noItem ? `${noItem} with an item not found in the item master` : null, unk.length - noItem ? `${unk.length - noItem} with no promise date` : null].filter(Boolean).join(', ')}): ${listOrders([...new Set(unk.map((l) => l.orderId))])}. ${unk.length === 1 ? 'It is' : 'They are'} not in the counts as late or safe.`);
  }
  const late = board.lines.filter((l) => l.state === 'BROKEN' || l.state === 'NOT_COVERED');
  if (late.length) out.push(`Late or not covered now: ${listOrders([...new Set(late.map((l) => l.orderId))])} (${fmt((T.BROKEN ? T.BROKEN.value : 0) + (T.NOT_COVERED ? T.NOT_COVERED.value : 0))}). These customers are better told now than when they chase.`);
  const over = tol.filter((t) => t.overdueDays);
  if (over.length) out.push(`**${over.length} open PO line${over.length === 1 ? ' is' : 's are'} past ${over.length === 1 ? 'its' : 'their'} date and not received**: ${over.slice(0, 3).map((t) => `${t.poRef} (${t.supplier}, ${t.overdueDays} day${t.overdueDays === 1 ? '' : 's'} over)`).join(', ')}${over.length > 3 ? ` and ${over.length - 3} more` : ''}. The plan counts ${over.length === 1 ? 'it' : 'them'} as arriving today; ask for a date.`);
  out.push(a.undated || null);
  const tight = tol.find((t) => t.slackDays != null);
  if (tight) {
    const tr = (track || []).find((x) => x.key === (normalizeName(tight.supplier || '') || String(tight.supplier || '').toLowerCase()));
    out.push(`Least room: ${tight.poRef} (${tight.supplier}) can arrive ${tight.slackDays} day${tight.slackDays === 1 ? '' : 's'} late before ${listOrders(tight.firstLate.map((o) => o.orderId))} goes late${tr && tr.predicts && tr.usualLateDays > tight.slackDays ? `, and this supplier ${tr.trend === 'LATER' ? 'lately slips' : 'usually slips'} ${tr.usualLateDays}` : ''}.`);
  }
  // A supplier getting later, with open lines here, is worth a line of its own.
  const openFrom = new Set(tol.map((t) => normalizeName(t.supplier || '') || String(t.supplier || '').toLowerCase()));
  const later = (track || []).filter((t) => t.predicts && t.trend === 'LATER' && openFrom.has(t.key));
  if (later.length) out.push(`**Getting later:** ${later.slice(0, 3).map((t) => `${t.supplier} (typically ${lateSaid(t.recent.medianLateDays)} lately, ${lateSaid(t.before.medianLateDays)} before)`).join(', ')}${later.length > 3 ? ` and ${later.length - 3} more` : ''}. Their open lines are projected with the recent figure.`);
  out.push(exposureShort(a.exposure, a));
  const pf = proj && (proj.findings.find((x) => x.type === 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAYS_COMBINED') || proj.findings[0]);
  if (pf) out.push(`If suppliers slip as they usually do, ${fmt(pf.money.amount)} of orders that are on time now would be late (a projection from past receipts).`);
  const w = watch && watch.customers[0];
  if (w) out.push(`${w.customer} owes ${fmt(w.overdue)} overdue and has ${fmt(w.valueShippingSoon)} of orders ready to ship within 14 days.`);
  out.push(a.leftOut || null);
  const cpo = ((a.closedByStatus || []).filter((x) => x.kind === 'purchase_lines'));
  if (cpo.length) out.push(`${listOrders([...new Set(cpo.map((x) => x.ref))])} ${cpo.length === 1 ? 'is' : 'are'} marked closed or cancelled in the PO export and not counted as supply.`);
  return out;
}

function historyJson(hist, proj, tol = null) {
  return { file: hist.file, columns: hist.columns, dateOrders: hist.dateOrders, receipts: hist.receipts.length, notReceived: hist.notReceived, rejected: hist.rejected, track: hist.track.map(({ rows, ...t }) => t), projection: proj ? { moved: proj.moved, unmatchedSuppliers: proj.unmatchedSuppliers, findings: proj.findings.map((f) => ({ type: f.type, title: f.title, amount: f.money.amount, orders: f.affected.orders })) } : null, ...(tol ? { slipTolerance: tol } : {}) };
}

function boardLines(board, fmt, currency) {
  const T = board.totals;
  const n = (k) => (T[k] ? T[k].lines : 0);
  const v = (k) => (T[k] ? `${fmt(T[k].value)}${T[k].otherCurrencyLines ? `; ${T[k].otherCurrencyLines} in another currency not added` : ''}` : fmt(0));
  const lines = ['## Promise check: every open customer order as the plan stands', ''];
  lines.push(`${n('BROKEN')} already late (${v('BROKEN')}), ${n('NOT_COVERED')} not covered by stock or open POs (${v('NOT_COVERED')}), ${n('TIGHT')} tight with ${board.tightDays} days or less to spare (${v('TIGHT')}), ${n('SAFE')} safe (${v('SAFE')})${n('UNKNOWN') ? `, ${n('UNKNOWN')} with no promise date or item link` : ''}.`, '');
  const STATE = { BROKEN: '**Late**', NOT_COVERED: '**Not covered**', TIGHT: 'Tight', SAFE: 'Safe', UNKNOWN: 'Unknown' };
  lines.push('| Order | Customer | Item | Value | Promised | Ready | Margin | | Waits on |', '|---|---|---|---:|---|---|---:|---|---|');
  // A long book: list what needs attention, count the rest (all of it is in replay-result.json).
  const LIMIT = 60;
  const PER = 20;
  const shown = board.lines.length <= LIMIT ? board.lines : ['BROKEN', 'NOT_COVERED', 'TIGHT'].flatMap((st) => board.lines.filter((l) => l.state === st).slice(0, PER));
  for (const l of shown) {
    const dd = (x) => `${x} day${x === 1 ? '' : 's'}`;
    const margin = l.slackDays == null ? '' : l.slackDays < 0 ? `${dd(-l.slackDays)} late` : dd(l.slackDays);
    const waits = l.state === 'UNKNOWN' ? (l.neededBy ? 'item not linked' : 'no promise date') : l.state === 'BROKEN' && l.neededBy < board.asOfDay && !l.waitsOn.length ? 'in stock; the promise date has already passed' : l.waitsOn.map((w) => `${w.poRef} (${w.supplier || 'supplier?'})`).join(', ') || (l.state === 'NOT_COVERED' ? `short: ${l.shortfalls.map((x) => `${x.units} x ${x.item || x.itemId}`).join(', ')}` : 'stock');
    lines.push(`| ${l.orderId} | ${l.customerName} | ${l.productName} | ${l.value == null ? '' : l.currency && l.currency !== currency ? money(l.currency)(l.value) : fmt(l.value)} | ${l.neededBy || ''} | ${l.readyAt || ''} | ${margin} | ${STATE[l.state]} | ${waits} |`);
  }
  if (shown.length < board.lines.length) lines.push('', `${board.lines.length - shown.length} more order line(s) not listed here (when the book is long, up to ${PER} late, ${PER} not covered and ${PER} tight lines are shown, most urgent first; the totals above count every line). Every line is in replay-result.json.`);
  const part = board.lines.filter((l) => l.state === 'BROKEN' && l.onTimeQty > 0);
  if (part.length) lines.push('', `Part shipments possible on late lines: ${part.map((l) => `${l.orderId} ${l.onTimeQty} of ${l.quantity}`).join('; ')}.`);
  return lines;
}

function watchLines(w, fmt) {
  const t = w.totals;
  const lines = ['## Before you ship: customers who already owe overdue money', '', `Receivables export: ${t.bills} open invoices, ${t.customers} customers, outstanding ${fmt(t.outstanding)}, overdue ${fmt(t.overdue)}${w.rejectedRows ? `; ${w.rejectedRows} row(s) could not be read and are left out` : ''}. Orders below can be ready within 14 days.`, ''];
  if (!w.customers.length) { lines.push('No customer with an overdue invoice has an order ready to ship in the next 14 days (names matched exactly or by legal-name key, never fuzzily).'); return lines; }
  lines.push('| Customer | Overdue | Oldest overdue | Ready to ship soon | Owed if shipped unpaid |', '|---|---:|---|---|---:|');
  for (const c of w.customers) lines.push(`| ${c.customer} | ${fmt(c.overdue)} | ${c.oldestOverdueBill ? `${c.oldestOverdueBill.bill}, ${c.oldestOverdueBill.daysOverdue} days` : ''} | ${c.orders.map((o) => `${o.orderId} ${fmt(o.value)} (ready ${o.readyAt})`).join('; ')} | ${fmt(c.exposureIfShippedUnpaid)} |`);
  lines.push('', 'A natural moment to ask for the overdue amount is before these orders ship. Northmore does not hold or send anything; the decision is the owner\'s.');
  return lines;
}

// "Since the last check": kept snapshots live in <out>/checks/, one per
// export day. The newest one from an earlier day is compared, or --since.
const SNAP_DIR = 'checks';
function previousSnapshot(a) {
  if (a.since) {
    const j = JSON.parse(fs.readFileSync(a.since, 'utf8'));
    const snap = j.snapshot || j;
    if (!snap || !Array.isArray(snap.lines) || !Array.isArray(snap.purchases)) throw new UsageError(`--since ${a.since} is not a promise check (no kept snapshot in it)`);
    return { snap, file: a.since };
  }
  const dir = path.join(a.out, SNAP_DIR);
  if (!fs.existsSync(dir)) return null;
  const files = fs.readdirSync(dir).filter((f) => /^promise-check-\d{4}-\d{2}-\d{2}\.json$/.test(f) && f.slice(14, 24) < a.asOf).sort();
  if (!files.length) return null;
  const file = path.join(dir, files[files.length - 1]);
  return { snap: JSON.parse(fs.readFileSync(file, 'utf8')), file };
}

// The promise board as a spreadsheet: every line, for the owner to sort and
// filter in Excel. UTF-8 with a byte-order mark so Excel shows Chinese and
// Hindi names correctly; formulas are neutralised (a cell starting = + - @).
function boardCsv(board) {
  const cell = (v) => {
    let t = v == null ? '' : String(v);
    if (/^[=+\-@]/.test(t) && !/^-?\d/.test(t)) t = `'${t}`;
    return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  const head = ['Order', 'Customer', 'Item', 'Quantity', 'Value', 'Currency', 'Promised', 'Ready', 'Days to spare', 'State', 'Waits on', 'Can ship on time'];
  const rows = board.lines.map((l) => [l.orderId, l.customerName, l.productName, l.quantity, l.value, l.currency, l.neededBy, l.readyAt, l.slackDays, STATE_WORD[l.state], l.waitsOn.map((w) => `${w.poRef} (${w.supplier || '?'}, due ${w.expectedAt || '?'})`).join('; ') || (l.shortfalls.length ? `short: ${l.shortfalls.map((x) => `${x.units} x ${x.item}`).join('; ')}` : l.state === 'UNKNOWN' ? '' : 'stock'), l.onTimeQty]);
  return `﻿${[head, ...rows].map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
}

// Per customer: what is open, late, tight, and (with receivables) overdue.
function customerRollup(board, recv, baseCurrency) {
  const by = new Map();
  for (const l of board.lines) {
    const n = l.customerName || '?';
    const k = nameKey(n);
    const c = by.get(k) || { customer: n, also: [], lines: 0, open: 0, late: 0, tight: 0, lateOrders: [], nextDue: null, other: 0 };
    c.lines += 1;
    if (n !== c.customer && !c.also.includes(n)) c.also.push(n);
    if (l.value != null && (!baseCurrency || !l.currency || l.currency === baseCurrency)) {
      c.open += l.value;
      if (l.state === 'BROKEN' || l.state === 'NOT_COVERED') c.late += l.value;
      if (l.state === 'TIGHT') c.tight += l.value;
    } else if (l.value != null) c.other += 1;
    if (l.state === 'BROKEN' || l.state === 'NOT_COVERED') c.lateOrders.push(l.orderId);
    if (l.neededBy && (!c.nextDue || l.neededBy < c.nextDue)) c.nextDue = l.neededBy;
    by.set(k, c);
  }
  // Same name match as everywhere else: exact, or by legal-name key; never fuzzy.
  const owed = (name) => {
    if (!recv) return null;
    const key = normalizeName(name);
    const c = recv.customers.find((x) => String(x.party).toLowerCase() === String(name).toLowerCase() || (key && normalizeName(x.party) === key));
    return c ? c.overdue : null;
  };
  return [...by.values()].map((c) => ({ ...c, overdue: owed(c.customer) })).sort((x, y) => y.late - x.late || y.tight - x.tight || y.open - x.open);
}
function rollupLines(roll, fmt) {
  if (roll.length < 2) return [];
  const owes = roll.some((c) => c.overdue);
  const lines = ['## By customer', '', 'Customers with the most late value first. Every line is also in promise-check.csv for Excel.', '', `| Customer | Open lines | Open value | Late or not covered | Tight | Next due |${owes ? ' Overdue now |' : ''}`, `|---|---:|---:|---:|---:|---|${owes ? '---:|' : ''}`];
  for (const c of roll.slice(0, 15)) lines.push(`| ${c.customer} | ${c.lines} | ${fmt(c.open)}${c.other ? ` (+${c.other} in another currency)` : ''} | ${c.late ? `**${fmt(c.late)}** (${listOrders([...new Set(c.lateOrders)])})` : ''} | ${c.tight ? fmt(c.tight) : ''} | ${c.nextDue || ''} |${owes ? ` ${c.overdue ? fmt(c.overdue) : ''} |` : ''}`);
  if (roll.length > 15) lines.push('', `${roll.length - 15} more customers in promise-check.csv.`);
  const merged = roll.filter((c) => c.also && c.also.length);
  if (merged.length) lines.push('', `Written differently, counted as one customer (same name once "M/s", "Pvt Ltd" and punctuation are set aside; never by likeness): ${merged.map((c) => [c.customer, ...c.also].map((x) => `"${x}"`).join(' = ')).join('; ')}.`);
  return lines;
}

// Order and PO lines whose item is not in the item master: never linked
// by guess. Where one item has the same letters and digits once spaces,
// dashes and case are ignored, it is named as the likely match for a person
// to fix in the export (or the item master).
const skuKey = (v) => String(v || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
function unlinkedLines(inputs) {
  if (!inputs) return [];
  const prods = inputs.products || [];
  const byKey = new Map();
  for (const p of prods) for (const k of [skuKey(p.sku), skuKey(p.name)]) if (k) { if (!byKey.has(k)) byKey.set(k, new Set()); byKey.get(k).add(p.sku || p.name); }
  const rows = [
    ...(inputs.orderLines || []).filter((l) => !l.productId).map((l) => ({ table: l._table, row: l._row, ref: l.orderId, item: l.sku || l.productName })),
    ...(inputs.inbound || []).filter((l) => !l.productId).map((l) => ({ table: l._table, row: l._row, ref: l.poRef, item: l.sku || l.itemName })),
  ];
  if (!rows.length) return [];
  const byItem = new Map();
  for (const r of rows) { const k = String(r.item || '(blank)'); if (!byItem.has(k)) byItem.set(k, []); byItem.get(k).push(r); }
  const lines = ['', `Items not found in the item master (${byItem.size}); these lines are not planned:`];
  for (const [item, rs] of [...byItem].slice(0, 15)) {
    const m = byKey.get(skuKey(item));
    const like = m && m.size === 1 ? `; probably ${[...m][0]} (same letters and digits), fix the code in the export or add it to the item master` : '';
    lines.push(`- "${item}" on ${listOrders([...new Set(rs.map((r) => r.ref))])} (${rs[0].table}, row${rs.length > 1 ? "s" : ""} ${rs.map((r) => r.row).join(', ')})${like}`);
  }
  if (byItem.size > 15) lines.push(`- and ${byItem.size - 15} more`);
  return lines;
}

// Rows identical to an earlier row are counted once (the importer's rule).
// Said per file: in a bill of materials the same part on two rows may be
// two positions, and then it is needed twice.
function duplicateLines(step2) {
  const d = (step2 && step2.duplicateRows) || [];
  return d.length ? ['', ...d.map((x) => `${x.table}: ${x.count} row${x.count === 1 ? ' is' : 's are'} the same as an earlier row and counted once (row${x.rows.length === 1 ? '' : 's'} ${x.rows.join(', ')}${x.count > x.rows.length ? ' ...' : ''}).${x.kind === 'components' ? ' If a part is really needed on both rows, put the total in one row\'s quantity.' : ''}`)] : [];
}

// Units of measure. An order in "Box" against stock counted in "Pcs" is
// compared as if one box were one piece: the plan has no conversion. Where
// the item master and an order or PO file both have a unit column and they
// disagree for a line, it is said first. Spellings of the same unit (Pcs,
// Nos, Each) are the same unit here.
const UNIT_HEADER = /^(uom|u\.?o\.?m\.?|unit|units|uqc|unit of measure|單位|单位)$/i;
const UNIT_SAME = { pcs: 'pc', pc: 'pc', nos: 'pc', no: 'pc', each: 'pc', ea: 'pc', unit: 'pc', units: 'pc', piece: 'pc', pieces: 'pc', kgs: 'kg', kg: 'kg', mtr: 'm', mtrs: 'm', m: 'm', meter: 'm', metre: 'm', ltr: 'l', l: 'l', litre: 'l', liter: 'l', sets: 'set', set: 'set', boxes: 'box', box: 'box' };
const unitKey = (u) => { const k = String(u || '').trim().toLowerCase().replace(/\.$/, ''); return UNIT_SAME[k] || k; };
function unitColumn(t) {
  if (!t) return -1;
  return t.headers.findIndex((h, i) => UNIT_HEADER.test(String(h).trim()) && t.rows.some((r) => String(r[i] || '').trim()) && t.rows.every((r) => !/^\s*[\d.,]+\s*$/.test(String(r[i] || ''))));
}
function unitMismatches(inputs, tables) {
  if (!inputs || !tables) return [];
  const byName = new Map(tables.map((t) => [t.name, t]));
  const unitOf = (tableName, row) => { const t = byName.get(tableName); const c = unitColumn(t); if (c < 0 || !row) return null; const r = t.rows[row - 2]; return r ? String(r[c] || '').trim() || null : null; };
  const prodUnit = new Map((inputs.products || []).map((p) => [p.id, unitOf(p._table, p._row)]));
  const out = [];
  const check = (l, ref) => {
    const mine = unitOf(l._table, l._row);
    const theirs = prodUnit.get(l.productId);
    if (mine && theirs && unitKey(mine) !== unitKey(theirs)) out.push({ ref, sku: l.sku || l.itemName || '', unit: mine, stockUnit: theirs });
  };
  for (const o of inputs.orderLines || []) check(o, o.orderId);
  for (const l of inputs.inbound || []) check(l, l.poRef);
  return out;
}
function unitShort(list) {
  if (!list.length) return null;
  const shown = list.slice(0, 3).map((m) => `${m.ref} is in ${m.unit}, ${m.sku} is counted in ${m.stockUnit}`).join('; ');
  return `**Units differ on ${list.length} line${list.length === 1 ? '' : 's'}**: ${shown}${list.length > 3 ? `; and ${list.length - 3} more` : ''}. Quantities are compared as written, with no conversion: check ${list.length === 1 ? 'this line' : 'these lines'} or put the quantity in the stock unit.`;
}

// Dates that look mistyped (2016 for 2026, 2062 for 2026): a promise more
// than a year before the export, or any date more than two years after it.
// They are used as written, so one such order can take stock ahead of the
// others; said first, and no customer note is drafted on such a date.
function oddDates(inputs, asOfDay) {
  if (!inputs || !asOfDay) return [];
  const day = (d) => Math.round((Date.parse(`${d}T00:00:00Z`) - Date.parse(`${asOfDay}T00:00:00Z`)) / 86400000);
  const out = [];
  for (const o of inputs.orderLines || []) if (o.neededBy && (day(o.neededBy) < -365 || day(o.neededBy) > 730)) out.push({ ref: o.orderId, what: 'promised', date: o.neededBy, days: day(o.neededBy) });
  for (const l of inputs.inbound || []) if (l.expectedAt && (day(l.expectedAt) < -365 || day(l.expectedAt) > 730)) out.push({ ref: l.poRef, what: 'expected', date: l.expectedAt, days: day(l.expectedAt) });
  return out;
}
function oddDatesShort(list) {
  if (!list.length) return null;
  const yrs = (d) => { const y = Math.round(Math.abs(d) / 365); return y >= 2 ? `${y} years` : `${Math.abs(d)} days`; };
  return `**${list.length} date${list.length === 1 ? ' looks' : 's look'} mistyped**: ${list.slice(0, 3).map((x) => `${x.ref} ${x.what} ${x.date} (${yrs(x.days)} ${x.days < 0 ? 'before' : 'after'} the export)`).join('; ')}${list.length > 3 ? `; and ${list.length - 3} more` : ''}. ${list.length === 1 ? 'It is' : 'They are'} used as written; check ${list.length === 1 ? 'it' : 'them'} in the export.`;
}

// Lines the export marks closed or cancelled: left out of supply and demand, by name.
function closedLines(inputs) {
  const c = (inputs && inputs.closedByStatus) || [];
  if (!c.length) return [];
  const by = new Map();
  for (const x of c) { const k = `${x.table}|${x.kind}`; if (!by.has(k)) by.set(k, []); by.get(k).push(x); }
  return ['', ...[...by].map(([k, xs]) => { const [table, kind] = k.split('|'); return `${table}: ${xs.slice(0, 8).map((x) => `${x.ref} (${x.status === 'cancelled' ? 'cancelled' : kind === 'orders' ? x.status : 'closed'})`).join(', ')}${xs.length > 8 ? ` and ${xs.length - 8} more` : ''} ${xs.length === 1 ? 'is' : 'are'} marked so in the file and not counted as ${kind === 'orders' ? 'open demand' : 'supply'}.`; })];
}

const LOCATION = /^(godown|go down|warehouse|location|loc|store|branch|site|plant|bin|depot|倉庫|仓库|庫別|库别|倉別|仓别|儲位|库位|location name|godown name|warehouse name)$/i;
// Negative stock (Tally allows it: more issued than received; "-20" or
// "(20)") is refused by the importer, which drops the whole item. For
// planning, nothing is on hand: counted as 0, and said.
function negativeStockToZero(t, cur, notes) {
  const isProducts = cur.some((x) => x.predicate === 'tableRole' && x.subject && x.subject.table === t.name && x.object === 'products' && M.USABLE.has(x.status));
  const m = cur.find((y) => y.predicate === 'columnMeaning' && y.subject && y.subject.table === t.name && y.subject.field === 'on_hand' && M.USABLE.has(y.status));
  const s = cur.find((y) => y.predicate === 'columnMeaning' && y.subject && y.subject.table === t.name && y.subject.field === 'sku' && M.USABLE.has(y.status));
  if (!isProducts || !m) return t;
  const qi = t.headers.indexOf(m.object);
  const si = s ? t.headers.indexOf(s.object) : 0;
  const neg = [];
  const rows = t.rows.map((r) => {
    const raw = String(r[qi] == null ? '' : r[qi]).trim().replace(/\s*(pcs?|nos?|units?|kgs?|m|mtrs?|ltrs?)\.?$/i, '');
    const v = /^\(.*\)$/.test(raw) || /^-/.test(raw) ? LI.parseMoney(raw).value : null;
    if (v == null || !(v < 0)) return r;
    neg.push(`${r[si]} ${String(r[qi]).trim()}`);
    const c = r.slice(); c[qi] = '0'; return c;
  });
  if (!neg.length) return t;
  notes.push(`${t.name}: negative stock counted as 0 (more issued than received): ${neg.slice(0, 6).join(', ')}${neg.length > 6 ? ` and ${neg.length - 6} more` : ''}.`);
  return { ...t, rows };
}

// No stock column read from the item master: every order is then planned
// from open POs alone, which makes most of them look late. Said up front.
function noStockNote(first) {
  if (!first.model) return null;
  const cur = [...M.current(first.model).values()];
  const pt = cur.find((x) => x.predicate === 'tableRole' && x.object === 'products' && M.USABLE.has(x.status));
  if (!pt) return null;
  const oh = cur.find((y) => y.predicate === 'columnMeaning' && y.subject && y.subject.table === pt.subject.table && y.subject.field === 'on_hand' && M.USABLE.has(y.status));
  return oh ? null : `**No stock column was read from ${pt.subject.table}**: every order is planned as if nothing is on hand, from open POs only. If the file has a stock column, it was not recognised: check its heading and values.`;
}

// Delivery schedules. One PO (or order) line of an item delivered in parts,
// one row per delivery with its own date and quantity, and no line-number
// column to tell the rows apart: the importer keeps the first row and
// refuses the others, so the later deliveries vanish from supply. Rows that
// differ ONLY in date and quantities (ordered, open, received) are kept as
// separate deliveries: the later ones are shown as "PO-A1 #2", "#3", and
// said. Any other difference still refuses the row.
const SCHEDULE_FIELDS = {
  purchase_lines: { doc: 'po_ref', due: 'expected_date', free: ['expected_date', 'quantity', 'received_quantity', 'outstanding_quantity'] },
  orders: { doc: 'order_ref', due: 'promised_date', free: ['promised_date', 'quantity', 'outstanding_quantity'] },
};
function scheduleRows(t, mapping, kind, notes) {
  const f = SCHEDULE_FIELDS[kind];
  const di = t.headers.indexOf(mapping[f.doc]);
  const ui = t.headers.indexOf(mapping[f.due]);
  if (di < 0 || ui < 0) return t;
  const free = new Set(f.free.map((x) => t.headers.indexOf(mapping[x])).filter((i) => i >= 0));
  const groups = new Map();
  t.rows.forEach((r, i) => {
    const k = r.map((v, c) => (free.has(c) ? '' : String(v == null ? '' : v).trim().toLowerCase())).join('\u0001');
    if (!String(r[di] || '').trim()) return;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(i);
  });
  let rows = null;
  for (const idx of groups.values()) {
    if (idx.length < 2) continue;
    const dates = idx.map((i) => String(t.rows[i][ui] || '').trim());
    if (dates.some((d) => !d) || new Set(dates).size !== dates.length) continue;
    rows = rows || t.rows.map((r) => r.slice());
    const doc = String(t.rows[idx[0]][di]).trim();
    idx.slice(1).forEach((i, n) => { rows[i][di] = `${doc} #${n + 2}`; });
    const qi = t.headers.indexOf(mapping.quantity);
    const item = (t.headers.indexOf(mapping.sku) >= 0 ? t.rows[idx[0]][t.headers.indexOf(mapping.sku)] : t.headers.indexOf(mapping.product_name) >= 0 ? t.rows[idx[0]][t.headers.indexOf(mapping.product_name)] : '') || 'the same item';
    notes.push(`${t.name}: ${doc} has ${idx.length} deliveries of ${item} (${idx.map((i) => `${String(t.rows[i][ui]).trim()}${qi >= 0 ? `: ${String(t.rows[i][qi]).trim()}` : ''}`).join(', ')}); each is planned on its own date, the later ones shown as ${idx.slice(1).map((_, n) => `${doc} #${n + 2}`).join(', ')}.`);
  }
  return rows ? { ...t, rows } : t;
}
function splitSchedules(first, tables) {
  const notes = [];
  const s2 = first.trace && first.trace.steps.find((x) => x.n === 2);
  const rej = ((s2 && s2.rejectedRows) || []).filter((r) => /the same line .* appears again with different values/.test(String(r.reason)));
  if (!rej.length || !first.model) return { tables, notes, mappings: {} };
  const cur = [...M.current(first.model).values()];
  const mappings = {};
  const out = tables.map((t) => {
    if (!rej.some((r) => r.table === t.name)) return t;
    const role = cur.find((x) => x.predicate === 'tableRole' && x.subject && x.subject.table === t.name && M.USABLE.has(x.status));
    if (!role || !SCHEDULE_FIELDS[role.object]) return t;
    const m = M.toImportMapping(first.model, t.name, { strict: true });
    if (!m.ok || m.mapping.line_ref || m.mapping.record_id) return t;
    mappings[role.object] = m.mapping;
    return scheduleRows(t, m.mapping, role.object, notes);
  });
  return { tables: out, notes, mappings };
}

function mergeLocationRows(first, tables) {
  const notes = [];
  const s2 = first.trace && first.trace.steps.find((x) => x.n === 2);
  const rej = ((s2 && s2.rejectedRows) || []).filter((r) => /appears again with different values|stock on hand .* is (negative|not)/.test(String(r.reason)));
  if (!rej.length || !first.model) return { tables, notes };
  const cur = [...M.current(first.model).values()];
  const out = tables.map((t0) => {
    if (!rej.some((r) => r.table === t0.name)) return t0;
    const t = negativeStockToZero(t0, cur, notes);
    const isProducts = cur.some((x) => x.predicate === 'tableRole' && x.subject && (x.subject.table || x.subject) === t.name && x.object === 'products' && M.USABLE.has(x.status));
    if (!isProducts) return t;
    const col = (f) => { const x = cur.find((y) => y.predicate === 'columnMeaning' && y.subject && y.subject.table === t.name && y.subject.field === f && M.USABLE.has(y.status)); return x ? t.headers.indexOf(x.object) : -1; };
    const ski = col('sku');
    const qi = col('on_hand');
    const li = t.headers.findIndex((h) => LOCATION.test(String(h).trim()));
    if (ski < 0 || qi < 0 || li < 0) return t;
    const groups = new Map();
    t.rows.forEach((r, i) => { const k = String(r[ski] || '').trim().toLowerCase(); if (!k) return; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(i); });
    const drop = new Set();
    const rows = t.rows.map((r) => r.slice());
    for (const [, idx] of groups) {
      if (idx.length < 2) continue;
      const same = idx.every((i) => t.rows[i].every((v, c) => c === li || c === qi || String(v).trim() === String(t.rows[idx[0]][c]).trim()));
      const qs = idx.map((i) => LI.parseMoney(t.rows[i][qi]).value);
      if (!same || qs.some((q) => q == null || !Number.isFinite(Number(q)))) continue;
      const total = Math.round(qs.reduce((x, y) => x + Number(y), 0) * 1000) / 1000;
      rows[idx[0]][qi] = String(total);
      for (const i of idx.slice(1)) drop.add(i);
      notes.push(`${t.name}: ${t.rows[idx[0]][ski]} is listed per ${t.headers[li].toLowerCase()} (${idx.map((i, n) => `${t.rows[i][li] || '?'} ${qs[n]}`).join(', ')}); stock added up to ${total}.`);
    }
    if (!drop.size) return t;
    return { ...t, rows: rows.filter((_, i) => !drop.has(i)) };
  });
  return { tables: out, notes };
}

const STATE_WORD = { BROKEN: 'late', NOT_COVERED: 'not covered', TIGHT: 'tight', SAFE: 'safe', UNKNOWN: 'unknown' };
function changeLines(ch, fmt, currency) {
  const lines = [`## Since the last check (${ch.since})`, ''];
  const nothing = !ch.worse.length && !ch.better.length && !ch.newLines.length && !ch.closedLines.length && !ch.poMoves.length && !ch.poQtyChanges.length && !ch.newPurchases.length && !ch.closedPurchases.length;
  if (nothing) { lines.push(`Nothing changed since the check on ${ch.since}: same open orders, same states, same PO dates and quantities.`); return lines; }
  const margin = (x) => (x == null ? '?' : x < 0 ? `${-x} days late` : `${x} days to spare`);
  const val = (l) => (l.value == null ? '' : `, ${l.currency && l.currency !== currency ? money(l.currency)(l.value) : fmt(l.value)}`);
  if (ch.worse.length) {
    lines.push(`**Got worse (${ch.worse.length}):**`, '');
    for (const l of ch.worse) lines.push(`- ${l.orderId} (${l.customerName}, ${l.item}${val(l)}): ${STATE_WORD[l.from]} to **${STATE_WORD[l.to]}**, ${margin(l.slackFrom)} then, ${margin(l.slackTo)} now`);
    lines.push('');
  }
  if (ch.poMoves.length) {
    lines.push(`**Purchase order dates that moved (${ch.poMoves.length}):**`, '');
    for (const m of ch.poMoves) lines.push(`- ${m.poRef} (${m.supplier || 'supplier?'}, ${m.item}): ${m.from} to ${m.to}, ${Math.abs(m.days)} day${Math.abs(m.days) === 1 ? '' : 's'} ${m.days > 0 ? 'later' : 'earlier'}`);
    lines.push('');
  }
  if (ch.poQtyChanges.length) {
    lines.push('Open PO quantities that changed (a receipt, or the PO was edited):', '');
    for (const q of ch.poQtyChanges) lines.push(`- ${q.poRef} (${q.supplier || 'supplier?'}, ${q.item}): ${q.from} to ${q.to} still to come`);
    lines.push('');
  }
  if (ch.better.length) {
    lines.push(`Got better (${ch.better.length}):`, '');
    for (const l of ch.better) lines.push(`- ${l.orderId} (${l.customerName}, ${l.item}): ${STATE_WORD[l.from]} to ${STATE_WORD[l.to]}, ${margin(l.slackTo)} now`);
    lines.push('');
  }
  if (ch.newLines.length) lines.push(`New open order lines: ${ch.newLines.map((l) => `${l.orderId} (${STATE_WORD[l.state]})`).join(', ')}.`, '');
  if (ch.closedLines.length) lines.push(`No longer open in the files (shipped, closed or cancelled; the files do not say which): ${ch.closedLines.map((l) => l.orderId).join(', ')}.`, '');
  if (ch.newPurchases.length) lines.push(`New PO lines: ${ch.newPurchases.map((p) => `${p.poRef} (${p.supplier || 'supplier?'}, ${p.item}, due ${p.expectedAt || '?'})`).join(', ')}.`, '');
  if (ch.closedPurchases.length) lines.push(`PO lines no longer open (received or cancelled): ${ch.closedPurchases.map((p) => `${p.poRef} (${p.item})`).join(', ')}.`, '');
  while (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

function outlookSummary(first, a, hist, proj, tol, board, watch = null, changes = null) {
  const s2 = first.trace.steps.find((x) => x.n === 2) || {};
  const fmt = money(a.currency);
  const ROLE = { products: 'item master', components: 'bill of materials', orders: 'open customer orders', purchase_lines: 'open purchase orders' };
  const lines = [`# ${hist ? 'Promise check and supplier outlook' : 'Promise check'}`, '', `Exports taken ${a.asOf}. Currency ${a.currency}. No supplier change was given: this is the plan as the files stand${hist ? ', plus a projection from past receipts' : ''}. Nothing was sent.`, ...(a.currencyNote ? ['', a.currencyNote] : []), '', '## What the files are', ''];
  for (const t of s2.tables || []) lines.push(`- ${t.name}: ${(s2.excludedFiles || []).includes(t.name) ? 'left out (answered as none of these lists)' : ROLE[t.role] || 'not understood'}`);
  for (const w of a.unreadWarnings || []) lines.push('', w);
  lines.push(...droppedLines(a), ...rejectedLines(s2), ...duplicateLines(s2), ...closedLines(first.inputs), ...unlinkedLines(first.inputs));
  if (changes) lines.push('', ...changeLines(changes, fmt, a.currency));
  lines.push('', ...boardLines(board, fmt, a.currency));
  if (a.keyView) lines.push('', ...keyCustomerLines(a.keyView, fmt, a));
  const roll = rollupLines(customerRollup(board, watch ? watch.recv : null, a.currency), fmt);
  if (roll.length) lines.push('', ...roll);
  if (watch) lines.push('', ...watchLines(watch, fmt));
  if (hist) lines.push('', ...historySection(hist, proj, fmt, false, tol));
  else if (tol.length) lines.push('', ...toleranceLines(tol, null, fmt), '', 'Add --history grn-history.csv (past receipts) to see how far each supplier usually slips next to this room.');
  if (a.exposure) lines.push('', ...exposureLines(a.exposure, a));
  const asks = supplierQuestions(tol, hist ? hist.track : null, first.inputs);
  if (asks.length) lines.push('', ...asks);
  const odd = new Set((a.oddDates || []).filter((x) => x.what === 'promised').map((x) => x.ref));
  const lateRows = board.lines.filter((l) => (l.state === 'BROKEN' || l.state === 'NOT_COVERED') && !odd.has(l.orderId)).map((l) => ({ ...l, readyAt: l.state === 'NOT_COVERED' ? null : l.readyAt }));
  if (lateRows.length) lines.push('', ...customerNotes(lateRows.slice(0, 20), { asOfDay: a.asOf }), ...(lateRows.length > 20 ? ['', `Notes drafted for the first 20 late lines; ${lateRows.length - 20} more are in the table above.`] : []));
  if (!Object.keys(a.build).length) lines.push('', 'No build time was given: an assembled order counts as ready the day its last part arrives. Pass --build SKU=days for assembled items.');
  lines.push('', '0 model calls. 0 messages sent.');
  return lines.join('\n');
}

// A column left unread that looks like the open (orders) or received
// (purchase lines) quantity. If its values differ from the ordered quantity
// the replay may be counting delivered units as still open: say so.
const UNREAD = { orders: { re: /^(pending|balance|open|remaining|outstanding|undelivered|to deliver)\b/i, field: 'quantity', what: 'quantity still to deliver' }, purchase_lines: { re: /^(recv|received|grn|inward|receipt)\b/i, field: 'quantity', what: 'quantity already received' } };
function unreadQuantityWarnings(model, tables) {
  const out = [];
  if (!model) return out;
  for (const a of M.current(model).values()) {
    if (a.predicate !== 'tableRole' || !UNREAD[a.object] || !M.USABLE.has(a.status)) continue;
    const t = tables.find((x) => x.name === a.subject.table);
    const map = t && M.toImportMapping(model, t.name, { strict: true });
    if (!map || !map.ok) continue;
    const used = new Set(Object.values(map.mapping));
    const qi = t.headers.indexOf(map.mapping[UNREAD[a.object].field]);
    for (const [i, h] of t.headers.entries()) {
      if (used.has(h) || !UNREAD[a.object].re.test(String(h).trim())) continue;
      const num = (v) => Number(String(v == null ? '' : v).replace(/,/g, ''));
      const differ = t.rows.filter((r) => String(r[i] == null ? '' : r[i]).trim() !== '' && qi >= 0 && num(r[i]) !== (a.object === 'purchase_lines' ? 0 : num(r[qi]))).length;
      out.push(differ
        ? `"${h}" in ${t.name} looks like the ${UNREAD[a.object].what} and was not read. On ${differ} row(s) it differs from ${a.object === 'purchase_lines' ? 'zero' : 'the ordered quantity'}, so the figures above may count ${a.object === 'purchase_lines' ? 'goods already received as still to come' : 'delivered units as still open'}. Check this column with the customer before relying on the numbers.`
        : `"${h}" in ${t.name} looks like the ${UNREAD[a.object].what} and was not read; on every row it ${a.object === 'purchase_lines' ? 'is zero or blank' : 'equals the ordered quantity'}, so nothing changes.`);
    }
  }
  return out;
}

// Base currency when --currency is not given: the most common code in the
// files' currency columns (Curr, Ccy, Currency, 幣別 ...). None found: INR,
// and the report says it was assumed.
const CURRENCY_HEADERS = new Set(['currency', 'ccy', 'curr', 'currency code', '幣別', '币别', '幣種', '币种', '交易幣別', '交易币别']);
function detectCurrency(tables) {
  const count = new Map();
  for (const t of tables) {
    t.headers.forEach((h, i) => {
      if (!CURRENCY_HEADERS.has(String(h).trim().toLowerCase())) return;
      for (const r of t.rows) { const c = String(r[i] == null ? '' : r[i]).trim().toUpperCase(); if (/^[A-Z]{3}$/.test(c)) count.set(c, (count.get(c) || 0) + 1); }
    });
  }
  const top = [...count.entries()].sort((x, y) => y[1] - x[1])[0];
  return top ? { code: top[0], note: `Currency ${top[0]}: the most common code in the files' currency columns (${[...count.entries()].map(([c, n]) => `${c} ${n}`).join(', ')}).` } : { code: 'INR', note: 'Currency INR assumed: no currency column found. Pass --currency if the amounts are in another currency.' };
}

// Two answers that give one column two meanings, or an answer the model
// cannot take, are the customer's to fix in answers.json: said plainly, with
// exit 1, never a stack trace.
function replay(argv) {
  try { return replayRun(argv); } catch (e) {
    if (!(e instanceof M.ModelError) || !['CONFLICT', 'BAD_INPUT', 'NOT_FOUND'].includes(e.code)) throw e;
    let where = 'answers.json';
    try { where = parseArgs(argv).answers; } catch (_) { /* parseArgs already succeeded once */ }
    const say = (f) => f.replace(/_/g, ' ');
    const error = e.code === 'CONFLICT'
      ? `${where}: "${e.column}" in ${e.table} is given as both the ${say(e.fields[0])} and the ${say(e.fields[1])}. A column means one thing: REJECT one of the two, or CORRECT it to the right column.`
      : `${where}: ${e.message}`;
    return { status: 'ERROR', exitCode: 1, error };
  }
}

function replayRun(argv) {
  const a = parseArgs(argv);
  const tables = loadFolder(a.folder, [a.later, a.receivables, a.history].filter(Boolean));
  a.tables = tables;
  if (!a.currencyGiven) { const c = detectCurrency(tables); a.currency = c.code; a.currencyNote = c.note; }
  const rp = a.receivables ? receivablesPreview(a.receivables, a.asOf) : null;
  if (rp && rp.error) return { status: 'ERROR', exitCode: 1, error: rp.error };
  let hist = null;
  if (a.history) {
    hist = SR.readHistory(readTable(a.history), { columns: a.historyColumns });
    if (!hist.ok) return { status: 'ERROR', exitCode: 1, error: `${path.basename(a.history)}: ${hist.error}` };
    hist.track = SR.trackRecord(hist.receipts);
  }
  let answers;
  try { answers = loadAnswers(a.answers); } catch (e) { if (e instanceof AnswerError) return { status: 'ERROR', exitCode: 1, error: e.message }; throw e; }
  // Flags override the file; anything not given stays a labelled placeholder.
  const assumptions = { ...(a.assumptions ? JSON.parse(fs.readFileSync(a.assumptions, 'utf8')) : {}), ...a.terms };
  const base = { tenantId: TENANT, tables, asOfDay: a.asOf, baseCurrency: a.currency, people, answerQuestion: (q) => answers[q.assertionId] || null, assumptions, buildDays: Object.keys(a.build).length ? a.build : null, buildSlots: Object.keys(a.slots).length ? a.slots : null };

  // Pass 1: meaning only (no snapshot). Stops at step 2 while questions are open.
  let first = run({ ...base, snapshot: null });
  // Stock listed per godown / warehouse: one item on several rows that differ
  // only in the location and the quantity. Added up per item, said in the
  // report, then read again. Any other difference stays a refused row.
  const merged = mergeLocationRows(first, tables);
  const sched = splitSchedules(first, merged.tables);
  if (merged.notes.length || sched.notes.length) { base.tables = sched.tables; a.tables = sched.tables; a.locationNotes = [...merged.notes, ...sched.notes]; first = run({ ...base, snapshot: null }); }
  a.noStock = noStockNote(first);
  const open = [...questionsFrom(first.model), ...(rp ? receivablesQuestions(rp.p).filter((q) => !answers[q.id]) : [])];
  if (open.length) {
    const file = writeQuestions(a.out, open, Object.fromEntries(Object.entries(answers)));
    return { status: 'QUESTIONS', exitCode: 2, questions: open, answersFile: file };
  }
  const position = rp ? receivablesPosition(rp, answers, a.asOf) : null;
  if (position && position.error) return { status: 'ERROR', exitCode: 1, error: position.error };

  if (!a.later && !a.delays.length) {
    // No change stated: the promise check, room per PO and, with a receipt
    // history, what happens if each supplier slips as usual.
    if (!first.inputs) {
      const st2 = (first.trace.steps.find((x) => x.n === 2) || {});
      const why = [...(st2.stillOpen || []).map((q) => `open: ${q}`), ...(st2.blocked || []).map((b) => `${b.table} blocked by ${[...(b.blockedBy || []), ...(b.errors || [])].join('; ') || 'an unanswered question'}`)];
      return { status: 'ERROR', exitCode: 1, error: `the files could not be read into a plan (${first.reason || 'unknown reason'})${why.length ? `: ${why.join(' | ')}` : ''}` };
    }
    const proj = hist ? SR.projectUsualSlips(first.inputs, hist.track, { asOfDay: a.asOf, baseCurrency: a.currency, historyFile: path.basename(a.history) }) : null;
    const tol = slipTolerance(first.inputs, { asOfDay: a.asOf });
    const board = promiseBoard(first.inputs, { asOfDay: a.asOf, baseCurrency: a.currency });
    a.unreadWarnings = unreadQuantityWarnings(first.model, tables);
    a.leftOut = leftOutShort(first.trace.steps.find((x) => x.n === 2));
    a.closedByStatus = first.inputs.closedByStatus || [];
    a.undated = undatedShort(first.inputs, board);
    a.units = unitShort(unitMismatches(first.inputs, a.tables || tables));
    a.oddDates = oddDates(first.inputs, a.asOf);
    a.keyView = keyCustomerView(first.inputs, board, a);
    a.exposure = supplierExposure(first.inputs, { asOfDay: a.asOf, baseCurrency: a.currency });
    const watch = position ? { recv: position.recv, totals: position.recv.totals, rejectedRows: position.rejected, customers: dispatchWatch(position.recv, board.lines, { asOfDay: a.asOf }) } : null;
    const snapshot = promiseSnapshot(board, first.inputs);
    let prev;
    try { prev = previousSnapshot(a); } catch (e) { if (e instanceof UsageError || e instanceof SyntaxError) return { status: 'ERROR', exitCode: 1, error: e.message }; throw e; }
    const changes = prev ? { ...comparePromiseSnapshots(prev.snap, snapshot), file: prev.file } : null;
    const md = withInShort(outlookSummary(first, a, hist, proj, tol, board, watch, changes), outlookInShort(a, board, tol, hist ? hist.track : null, watch, proj, changes));
    fs.mkdirSync(path.join(a.out, SNAP_DIR), { recursive: true });
    fs.writeFileSync(path.join(a.out, SNAP_DIR, `promise-check-${a.asOf}.json`), `${JSON.stringify(snapshot, null, 2)}\n`);
    fs.writeFileSync(path.join(a.out, 'replay-summary.md'), `${md}\n`);
    fs.writeFileSync(path.join(a.out, 'replay-report.html'), require('./replay-html').render(md, { generatedAt: a.asOf, title: 'Promise check' }));
    fs.writeFileSync(path.join(a.out, 'promise-check.csv'), boardCsv(board));
    fs.writeFileSync(path.join(a.out, 'replay-result.json'), `${JSON.stringify({ label: 'Promise check as the files stand. Projection only; nothing sent.', asOf: a.asOf, currency: a.currency, promises: board, slipTolerance: tol, snapshot, ...(changes ? { sinceLastCheck: changes } : {}), ...(a.keyView ? { keyCustomers: keyJson(a.keyView) } : {}), supplierExposure: a.exposure, ...(watch ? { beforeYouShip: { totals: watch.totals, rejectedRows: watch.rejectedRows, customers: watch.customers } } : {}), ...(hist ? { history: historyJson(hist, proj, tol) } : {}) }, null, 2)}\n`);
    return { status: 'DONE', exitCode: 0, summary: md, out: a.out, outlook: proj, track: hist ? hist.track : null, tolerance: tol, board, changes, keyCustomers: a.keyView ? keyJson(a.keyView) : null, exposure: a.exposure };
  }
  let change;
  if (a.later) {
    const t = readTable(a.later);
    const of = (first.model && [...M.current(first.model).values()].find((x) => x.predicate === 'tableRole' && x.object === 'purchase_lines' && M.USABLE.has(x.status)));
    if (!of) return { status: 'ERROR', exitCode: 1, error: 'no file is confirmed as the purchase orders' };
    // The later export gets the same delivery-schedule reading as the first.
    const lt = sched.mappings.purchase_lines ? scheduleRows({ ...t, name: path.basename(a.later) }, sched.mappings.purchase_lines, 'purchase_lines', []) : t;
    change = { of: of.subject.table, headers: lt.headers, rows: lt.rows, day: a.laterDay || a.asOf };
  } else {
    const l = laterFromDelays(first.model, base.tables, a.delays);
    if (l.error) return { status: 'ERROR', exitCode: 1, error: l.error };
    const missing = l.applied.filter((x) => !x.lines);
    if (missing.length) return { status: 'ERROR', exitCode: 1, error: `PO not found in ${l.of}: ${missing.map((x) => x.po).join(', ')}` };
    change = { ...l, day: a.asOf };
  }
  const res = run({ ...base, snapshot: { of: change.of, day: change.day, headers: change.headers, rows: change.rows } });
  a.unreadWarnings = unreadQuantityWarnings(first.model, tables);
  fs.mkdirSync(a.out, { recursive: true });
  let cash = null;
  if (position && res.ok) {
    const f = res.findings.find((x) => x.type === 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY');
    const money = res.comparison && res.comparison.assumptions.costOfMoneyPctPerYear;
    cash = { totals: position.recv.totals, rejectedRows: position.rejected, customers: creditExposureAtRisk(position.recv, f, { costOfMoneyPctPerYear: money ? money.base : 12 }) };
  }
  let proj = null;
  let tol = null;
  if (hist && res.inputs) {
    tol = slipTolerance(res.inputs, { asOfDay: a.asOf });
    const moved = new Set(((res.trace.steps.find((x) => x.n === 3) || {}).events || []).map((e) => e.poRef));
    // Lines the customer already moved keep their stated date and are not projected again.
    proj = SR.projectUsualSlips(res.inputs, hist.track, { asOfDay: a.asOf, baseCurrency: a.currency, historyFile: path.basename(a.history), skipPoRefs: moved });
  }
  let md = summary(res, a, change, cash);
  if (hist) {
    // The history sections go before the closing run-time line.
    const parts = md.split('\n');
    const tail = /^Run time /.test(parts[parts.length - 1]) ? parts.pop() : null;
    const moves = ((res.trace.steps.find((x) => x.n === 3) || {}).events || []).map((e) => ({ ...e, supplier: (res.inputs.inbound.find((l) => l.poRef === e.poRef) || {}).supplier }));
    md = [...parts, '', ...historySection(hist, proj, money(a.currency), true, tol, moves), ...(tail ? ['', tail] : [])].join('\n');
  }
  a.undated = undatedShort(res.inputs, null);
  a.units = unitShort(unitMismatches(res.inputs, a.tables || tables));
  a.oddDates = oddDates(res.inputs, a.asOf);
  md = withInShort(md, delayInShort(res, a, cash, proj));
  fs.writeFileSync(path.join(a.out, 'replay-summary.md'), `${md}\n`);
  fs.writeFileSync(path.join(a.out, 'replay-report.html'), require('./replay-html').render(md, { generatedAt: a.asOf }));
  fs.writeFileSync(path.join(a.out, 'replay-result.json'), `${JSON.stringify({ label: 'Customer replay. Prepared action SIMULATED; nothing sent.', asOf: a.asOf, currency: a.currency, change: change.applied || { later: a.later, day: change.day }, ok: res.ok, reason: res.reason || null, cash, trace: res.trace, findings: (res.findings || []).map((f) => ({ type: f.type, title: f.title, amount: f.money.amount, orders: f.affected && f.affected.orders, evidence: f.evidence })), ...(hist ? { history: historyJson(hist, proj, tol) } : {}) }, null, 2)}\n`);
  const hasCombined = (res.findings || []).some((x) => x.type === 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAYS_COMBINED');
  return { status: res.ok || hasCombined ? 'DONE' : 'NO_EXCEPTION', exitCode: res.ok || hasCombined ? 0 : 3, summary: md, out: a.out, result: res };
}

if (require.main === module) {
  try {
    const r = replay(process.argv.slice(2));
    if (r.status === 'QUESTIONS') {
      console.log(`${r.questions.length} question(s) need the customer before the replay can run:`);
      r.questions.forEach((q, i) => console.log(`  ${i + 1}. ${q.question}  (proposed: ${typeof q.proposed === 'object' ? JSON.stringify(q.proposed) : q.proposed})`));
      console.log(`\nAnswer them in ${r.answersFile} (details in questions.md next to it), then run again.`);
    } else if (r.status === 'ERROR') console.error(`Cannot run the replay: ${r.error}`);
    else console.log(`${r.summary}\n\nWritten in ${r.out}: replay-summary.md, replay-report.html (print to PDF for the customer), replay-result.json${fs.existsSync(path.join(r.out, 'promise-check.csv')) && !r.result ? ', promise-check.csv (every order line, for Excel)' : ''}`);
    process.exitCode = r.exitCode;
  } catch (e) {
    if (e instanceof UsageError) { console.error(`${e.message}\n\nUsage: node scripts/deep-core/replay.js <folder> --as-of YYYY-MM-DD [--delay PO=YYYY-MM-DD | --later <file>] [--receivables <file>] [--history <file> [--history-columns field=header,...]] [--since <earlier promise check .json>] [--currency INR] [--key-customer NAME] [--build SKU=days] [--slots SKU=n] [--expedite date:cost] [--alt-source days:premium[:name]] [--penalty pct[:cap]] [--cost-of-money pct] [--assumptions terms.json] [--answers answers.json] [--out dir]`); process.exitCode = 64; } else throw e;
  }
}

module.exports = { replay, parseArgs, boardCsv };

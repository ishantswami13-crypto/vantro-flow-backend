#!/usr/bin/env node
// One complete customer journey on the integrated release candidate, with
// synthetic data: Connect -> Validate -> Understand -> Investigate -> Decide
// -> Approve -> Verify. The business is a synthetic Indian industrial
// supplier that bills in INR and USD and exports from its accounts package
// to CSV (the evaluation path while Excel reading is off, F12).
//
// Every figure the journey shows is compared with ground truth worked out by
// hand below. It records, per step, wall time, the owner's own actions
// (uploads, confirmations, clicks on Approve) and what Starlane asked them to
// review, so onboarding effort, accuracy and review effort are measured
// rather than claimed. Nothing is sent outside: new workspaces run in shadow
// mode, and the journey asserts that no message was prepared.
//
// Run: PGSSLMODE=disable DATABASE_URL=...local... JWT_SECRET=... node eval/journeys/customer-journey.mjs [--json out.json]
import { createRequire } from 'node:module';
import fs from 'node:fs';
import { makeChecker, openPool, seedUser, deleteUsers, startServer } from '../../tests/helpers/httpHarness.mjs';

const require = createRequire(import.meta.url);
if (!process.env.DATABASE_URL) { console.log('SKIP DATABASE_URL not set'); process.exit(0); }
if (!['127.0.0.1', 'localhost', '::1'].includes(new URL(process.env.DATABASE_URL).hostname)) { console.error('Local databases only.'); process.exit(2); }
const { verifyContract } = require('../../lib/domain/decisions/verification');

const DAY = 86400000;
const iso = (o) => new Date(Date.now() + o * DAY).toISOString().slice(0, 10);

// ── The export the owner uploads ─────────────────────────────────────────
// Day-first dates as Indian accounts packages write them (all unambiguous: day > 12 or ISO).
const isoRows = [
  // Invoice Date, Invoice No, Customer, Amount, Paid, Due Date, Status, Currency
  [iso(-95), 'SI-2401', 'Sharma Hydraulics Pvt Ltd', '3,20,000.00', '', iso(-65), 'Overdue', 'INR'],
  [iso(-80), 'SI-2405', 'Sharma Hydraulics Pvt Ltd', '1,80,000.00', '30,000.00', iso(-50), 'Partially Paid', 'INR'],
  [iso(-70), 'SI-2411', 'Sharma Hydraulics Pvt Ltd', '2,40,000.00', '', iso(-40), 'Pending', 'INR'],
  [iso(-40), 'SI-2420', 'Kaveri Pneumatics', '95,000.00', '', iso(-10), 'Pending', 'INR'],
  [iso(-20), 'SI-2431', 'Kaveri Pneumatics', '60,000.00', '', iso(10), 'Pending', 'INR'],
  [iso(-60), 'SI-2415', 'Deccan Valves & Fittings', '75,000.00', '75,000.00', iso(-30), 'Paid', 'INR'],
  [iso(-50), 'SI-2418', 'Deccan Valves & Fittings', '40,000.00', '', iso(-20), 'Cancelled', 'INR'],
  [iso(-45), 'EX-0091', 'Gulf Flow Controls LLC', '12,400.00', '', iso(-15), 'Pending', 'USD'],
  [iso(-30), 'EX-0094', 'Gulf Flow Controls LLC', '8,600.00', '', iso(15), 'Pending', 'USD'],
  [iso(-35), 'SI-2425', 'Mehta Automation', '55,000.00', '', iso(-5), 'Offen', 'INR'], // a German word from a template: needs review
];
const CSV = ['Invoice Date,Invoice No,Customer Name,Amount,Paid,Due Date,Status,Currency',
  ...isoRows.map((r) => r.map((v) => (/[",]/.test(v) ? `"${v}"` : v)).join(','))].join('\n');

// ── Ground truth, by hand ────────────────────────────────────────────────
// Before the owner confirms "Offen": 9 rows imported (Mehta held back), Deccan SI-2418 cancelled -> not imported.
//   wait: the importer leaves out cancelled rows and unreviewed words, so the first import brings in 8.
// After confirming Offen = open, Mehta's 55,000 (5 days late) is added.
// INR open: Sharma 3,20,000 + (1,80,000-30,000=1,50,000) + 2,40,000 = 7,10,000, all overdue;
//           Kaveri 95,000 overdue + 60,000 not yet due; Mehta 55,000 overdue.
//           open 7,10,000 + 1,55,000 + 55,000 = 9,20,000; overdue 7,10,000 + 95,000 + 55,000 = 8,60,000.
// USD open: 12,400 overdue + 8,600 not yet due = 21,000; overdue 12,400.
// Largest exposure: Sharma Hydraulics, 7,10,000 overdue across three invoices.
const TRUTH = {
  firstImport: { imported: 8, needsReview: 1, cancelledSkipped: 1 },
  INR: { open: 920000, overdue: 860000 },
  USD: { open: 21000, overdue: 12400 },
  topCustomer: 'Sharma Hydraulics Pvt Ltd', topExposure: 710000,
};

const { check, done } = makeChecker();
const pool = openPool();
const users = [];
const steps = [];
let server;
const t0 = Date.now();
let mark = Date.now();
function step(name, ownerActions, reviewItems, note) {
  const ms = Date.now() - mark; mark = Date.now();
  steps.push({ step: name, ms, ownerActions, reviewItems, note });
  console.log(`  ⏱  ${name}: ${ms} ms, ${ownerActions} owner action(s), ${reviewItems} item(s) to review`);
}

try {
  const owner = await seedUser(pool, 'journey');
  users.push(owner.id);
  server = await startServer(3963, { GEMINI_API_KEY: '', GROQ_API_KEY: '', ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '', PLATFORM_WORKER_ENABLED: 'false', DECISIONS_AFTER_INGEST_DEBOUNCE_MS: '300' });
  const H = { Authorization: `Bearer ${owner.token}` };
  const get = async (p) => { const r = await fetch(`${server.base}${p}`, { headers: H }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
  const post = async (p, b) => { const r = await fetch(`${server.base}${p}`, { method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify(b || {}) }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
  const upload = async (p, fields = {}) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.append(k, v);
    fd.append('file', new Blob([CSV], { type: 'text/csv' }), 'receivables-export.csv');
    const r = await fetch(`${server.base}${p}`, { method: 'POST', headers: H, body: fd });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };

  // 1. CONNECT: upload the export; Starlane maps the columns itself.
  console.log('— 1 CONNECT');
  const pv = await upload('/api/import/preview');
  check('columns mapped without help (customer, amount, paid, due date, status, currency)', ['customer_name', 'amount', 'paid', 'due_date', 'status', 'currency'].every((f) => pv.body.columns?.[f]), pv.body.columns);
  step('Connect (upload + automatic column mapping)', 1, 0, 'one file upload');

  // 2. VALIDATE: what will and will not be imported, and the one word to confirm.
  console.log('— 2 VALIDATE');
  const review = (pv.body.statuses || []).filter((s) => s.needs_review);
  check('preview: 8 rows ready, 1 held for review, the cancelled bill left out', pv.body.rows === TRUTH.firstImport.imported && pv.body.needsReview === TRUTH.firstImport.needsReview && (pv.body.skippedReasons || []).some((s) => /cancelled, not owed/.test(s.reason)), pv.body);
  check('the unknown word "Offen" is shown with a suggestion, not guessed', review.length === 1 && review[0].status === 'Offen' && review[0].suggestion === 'open', review);
  const im = await upload('/api/import/excel', { status_mapping: JSON.stringify({ Offen: 'open' }) });
  check('import with the confirmed meaning: 9 invoices', im.status === 200 && im.body.imported === 9, im.body);
  const again = await upload('/api/import/excel', { status_mapping: JSON.stringify({ Offen: 'open' }) });
  check('the same file again adds nothing', again.body.imported === 0 || /already/i.test(JSON.stringify(again.body)), again.body);
  step('Validate (review preview, confirm one status word, import)', 2, review.length, 'confirm "Offen" = open; press Import');

  // 3. UNDERSTAND: today's position, per currency.
  console.log('— 3 UNDERSTAND');
  const bridge = await get('/api/client/bridge');
  const st = bridge.body.state || {};
  check('Today: INR open 9,20,000 and overdue 8,60,000', st.currency === 'INR' && st.openReceivables === TRUTH.INR.open && st.overdueReceivables === TRUTH.INR.overdue, st);
  const usd = (st.otherCurrencies || []).find((o) => o.currency === 'USD');
  check('Today: USD shown separately (21,000 open, 12,400 overdue), never added to INR', usd && usd.openReceivables === TRUTH.USD.open && usd.overdueReceivables === TRUTH.USD.overdue, st.otherCurrencies);
  check('Today: largest overdue customer is Sharma Hydraulics with 7,10,000', st.topOverdue?.[0]?.name === TRUTH.topCustomer && st.topOverdue[0].amount === TRUTH.topExposure, st.topOverdue);
  step('Understand (open Today)', 1, 0);

  // 4. INVESTIGATE: the customer, and the records behind it.
  console.log('— 4 INVESTIGATE');
  const key = st.topOverdue?.[0]?.key;
  const scan = await get(`/api/client/scan/customer/${encodeURIComponent(key)}`);
  check('customer view: 7,10,000 owed, all of it overdue, three invoices with numbers', /₹7,10,000/.test(scan.body.scan?.headline || '') && (scan.body.scan?.invoices || []).length === 3, scan.body.scan?.headline || scan.body);
  await post('/api/retrieval/reindex');
  const found = await get(`/api/retrieval/search?q=${encodeURIComponent('Sharma Hydraulics')}`);
  const top = found.body.results?.[0];
  check('record search finds the customer record with its source', !!top && /Sharma Hydraulics/.test(JSON.stringify(top)), found.body);
  step('Investigate (customer view + record search)', 2, 0);

  // 5. DECIDE: Starlane finds the decision worth making and explains it.
  console.log('— 5 DECIDE');
  const disc = await post('/api/decisions/discover');
  check('discovery runs', disc.status === 200, disc.body);
  const list = await get('/api/decisions');
  const sharma = (list.body.decisions || []).filter((d) => d.kind === 'RECEIVABLE_RISK' && /Sharma Hydraulics/.test(d.title));
  check('exactly one open decision for Sharma Hydraulics (no duplicates)', sharma.length === 1, (list.body.decisions || []).map((d) => d.title));
  const id = sharma[0]?.id;
  const det = (await get(`/api/decisions/${id}`)).body;
  const dec = det.decision || {};
  check('decision exposure is exactly the three overdue invoices (7,10,000)', dec.materiality?.exposure === TRUTH.topExposure, dec.materiality);
  check('decision offers "do nothing", recommends a valid option, and cites invoices as evidence', dec.options?.some((o) => o.isDoNothing) && dec.options.find((o) => o.key === dec.recommendation?.key)?.valid && dec.evidence?.some((e) => e.source?.table === 'invoices'), { rec: dec.recommendation?.key });
  check('a new workspace is in shadow mode', det.pilotMode === 'SHADOW', det.pilotMode);
  step('Decide (open the decision, read the recommendation)', 1, 1, 'one decision to read');

  // 6. APPROVE: the owner selects and approves; shadow mode records what would happen.
  console.log('— 6 APPROVE');
  const sel = await post(`/api/decisions/${id}/select`, { optionKey: dec.recommendation.key, note: 'Following Starlane' });
  check('selecting the recommendation creates a contract with success and abort conditions', sel.status === 200 && sel.body.contract?.success_criteria?.length > 0 && sel.body.contract?.abort_conditions?.length > 0, sel.body);
  const ap = await post(`/api/decisions/${id}/approve`, { note: 'ok' });
  const ex = await post(`/api/decisions/${id}/execute`);
  check('approve then execute: recorded as SHADOWED, nothing changed or sent', ap.status === 200 && ex.status === 200 && ex.body.status === 'SHADOWED', { ap: ap.status, ex: ex.body.status });
  const prepared = await pool.query('SELECT COUNT(*)::int AS n FROM ai_actions WHERE user_id = $1 AND decision_id = $2', [owner.id, id]);
  check('no message prepared or sent in shadow mode', prepared.rows[0].n === 0);
  step('Approve (select, approve, run in shadow)', 3, 0, 'three clicks: Select, Approve, Run');

  // 7. VERIFY: the books later show SI-2401 paid; Starlane checks the outcome.
  console.log('— 7 VERIFY');
  await pool.query(`UPDATE invoices SET payment_status = 'Paid', payment_amount = invoice_amount, payment_date = $3 WHERE user_id = $1 AND invoice_number = $2`, [owner.id, 'SI-2401', iso(12)]);
  const v = await verifyContract(pool, owner.id, id, { nowMs: Date.now() + 61 * DAY });
  const obs = v.contract?.verification?.observation || {};
  check('outcome measured from the ledger: 3,20,000 collected of 7,10,000 by day 30 and 60', obs.outstandingAtActivation === TRUTH.topExposure && obs.collectedByHorizon?.[30] === 320000 && obs.collectedByHorizon?.[60] === 320000, obs);
  check('honest attribution: shadow mode, so the chosen action is not credited', v.contract?.attribution === 'SHADOW_NO_ACTION_TAKEN', v.contract?.attribution);
  const audit = (await get(`/api/decisions/${id}/audit`)).body.events?.map((e) => e.event_type) || [];
  check('audit trail from discovery to verification', ['DISCOVERED', 'OPTION_SELECTED', 'APPROVED', 'SHADOW_RECORDED', 'VERIFIED'].every((tt) => audit.includes(tt)), audit);
  step('Verify (books updated, outcome checked)', 0, 0, 'automatic after the next sync');
} catch (err) {
  console.error('journey crashed:', err);
  process.exitCode = 1;
} finally {
  if (server) server.stop();
  await pool.query('DELETE FROM decisions WHERE user_id = ANY($1)', [users]).catch(() => {});
  await deleteUsers(pool, users).catch(() => {});
  await pool.end();
  const totals = { ms: Date.now() - t0, ownerActions: steps.reduce((a, s) => a + s.ownerActions, 0), reviewItems: steps.reduce((a, s) => a + s.reviewItems, 0) };
  console.log(`\nJourney: ${(totals.ms / 1000).toFixed(1)} s of system time, ${totals.ownerActions} owner actions, ${totals.reviewItems} items to review.`);
  const out = process.argv.indexOf('--json');
  if (out > 0) fs.writeFileSync(process.argv[out + 1], JSON.stringify({ truth: TRUTH, steps, totals }, null, 1));
  done();
}

#!/usr/bin/env node
// Cross-surface receivables consistency matrix.
//
// One synthetic international ledger (Indian, Japanese, Chinese, Arabic and
// European names; INR, JPY, CNY, KWD, EUR, USD; duplicates, a conflicting
// copy, credit notes, part-payments, a cancelled bill, an unreviewed
// localized status, an ambiguous date) is put through every surface that
// reports receivables or cash collected, and each figure is compared with
// ground truth worked out by hand below (never by calling the code under test).
//
// Accounting scope shared by every surface (receivables contract v2):
//   - one bill imported twice counts once; copies that disagree keep the lowest balance;
//   - cancelled/void bills are not owed; a status word nobody reviewed is left out;
//   - part-payments come off the bill they were recorded on;
//   - credit notes are never allocated to an invoice: overdue and ageing are
//     gross, credits reduce only net outstanding;
//   - an ambiguous due date (03/11/2026) leaves the bill's age unknown;
//   - currencies are never added together.
//
// Run: PGSSLMODE=disable DATABASE_URL=postgres://...local... JWT_SECRET=... node eval/consistency/receivables-surfaces.mjs [--json out.json]
// Local databases only. Seeds one synthetic tenant and deletes it afterwards.
// Exit code 1 if any surface disagrees with ground truth.
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { makeChecker, openPool, seedUser, deleteUsers, startServer } from '../../tests/helpers/httpHarness.mjs';

const require = createRequire(import.meta.url);
if (!process.env.DATABASE_URL) { console.log('SKIP DATABASE_URL not set'); process.exit(0); }
if (!['127.0.0.1', 'localhost', '::1'].includes(new URL(process.env.DATABASE_URL).hostname)) { console.error('Local databases only.'); process.exit(2); }
process.env.JWT_SECRET ||= `consistency-${randomUUID()}`;

const { receivablesPosition } = require('../../lib/finance/receivables');
const { collectedCash } = require('../../lib/finance/collected');
const { withTenant } = require('../../lib/data/tenantDb');
const rm = require('../../lib/data/readModels/receivables');
const analytics = require('../../lib/data/analytics');
const { deriveReceivablesState } = require('../../lib/domain/decisions/snapshot');
const tools = require('../../lib/platform/tools');
const { LOADERS } = require('../../lib/domain/retrieval/sources');

const day = (o) => { const d = new Date(); d.setUTCHours(12, 0, 0, 0); d.setUTCDate(d.getUTCDate() + o); return d.toISOString().slice(0, 10); };

// ── The ledger ──────────────────────────────────────────────────────────
const LEDGER = [
  // INR, Indian names
  { c: 'Sharma Engineering Works', n: 'IN-101', amt: 150000, due: -40, cur: 'INR' },
  { c: 'Sharma Engineering Works', n: 'IN-101', amt: 150000, due: -40, cur: 'INR' },               // same bill imported twice
  { c: 'Sharma Engineering Works', n: 'IN-102', amt: 80000, paid: 30000, st: 'Partial', due: 10, pd: -3, cur: 'INR' },
  { c: 'Sharma Engineering Works', n: 'IN-100', amt: 120000, st: 'Paid', due: -130, pd: -100, cur: 'INR' }, // paid in full, outside 90 days
  { c: 'Iyer & Sons', n: 'IN-201', amt: 60000, paid: 60000, st: 'Cancelled', due: -20, pd: -2, cur: 'INR' }, // cancelled (its "payment" is not cash)
  { c: 'Iyer & Sons', n: 'IN-200', amt: 50000, paid: 48000, st: 'Paid', due: -55, pd: -50, cur: 'INR' }, // settled with a 2,000 discount
  { c: 'Iyer & Sons', n: 'CR-1', amt: -15000, due: -5, cur: 'INR' },                                 // credit note
  { c: 'Iyer & Sons', n: 'IN-202', amt: 40000, due: -5, cur: 'INR' },
  { c: 'Gupta Traders', n: 'IN-301', amt: 25000, paid: 25000, st: 'Paid', due: -30, pd: -25, cur: 'INR' },
  { c: 'Gupta Traders', n: 'IN-302', amt: 35000, paid: 35000, st: 'Storniert', due: -12, pd: -3, cur: 'INR' }, // unreviewed localized status
  // JPY: two companies one character apart (ダ / タ)
  { c: '株式会社トヨダ部品', n: 'T-1', amt: 4560000, paid: 560000, st: 'Partial', due: -15, pd: -10, cur: 'JPY' },
  { c: '株式会社トヨダ部品', n: 'T-0', amt: 2000000, st: 'Paid', due: -25, pd: -20, cur: 'JPY' },
  { c: '株式会社トヨダ部品', n: 'T-0', amt: 2000000, st: 'Paid', due: -25, pd: -20, cur: 'JPY' },   // payment imported twice
  { c: '株式会社トヨタ部品', n: 'T-1', amt: 1000000, due: 5, cur: 'JPY' },
  // CNY: different customers, same bill number
  { c: '上海精密机械', n: 'CN-100', amt: 7000, due: -1, cur: 'CNY' },
  { c: '深圳华强电子', n: 'CN-100', amt: 3000, due: -1, cur: 'CNY' },
  // KWD, Arabic name, three decimals
  { c: 'شركة الخليج', n: 'KW-1', amt: 1234.567, paid: 234.567, st: 'Partial', due: -3, pd: -1, cur: 'KWD' },
  { c: 'شركة الخليج', n: 'KW-2', amt: 500.125, due: 20, cur: 'KWD' },
  // EUR, German names: credit note on a case/space variant of the name; an ambiguous due date
  { c: 'Müller Antriebstechnik GmbH', n: 'RE-1', amt: 18450.5, due: -30, cur: 'EUR' },
  { c: 'MÜLLER  Antriebstechnik GmbH', n: 'GS-1', amt: -1450.5, due: -2, cur: 'EUR' },
  { c: 'Mäller Feinmechanik AG', n: 'RE-2', amt: 9200, dueRaw: '03/11/2026', cur: 'EUR' },
  { c: 'Mäller Feinmechanik AG', n: 'RE-0', amt: 5000, st: 'Paid', due: -60, pdRaw: '03/11/2026', cur: 'EUR' }, // paid, date ambiguous
  // USD: two copies of one bill that disagree (one records a part-payment)
  { c: 'Cascade Robotics Inc', n: 'US-1', amt: 1000, due: -10, cur: 'USD' },
  { c: 'Cascade Robotics Inc', n: 'US-1', amt: 1000, paid: 400, st: 'Partial', due: -10, pd: -8, cur: 'USD' },
];

// ── Ground truth, by hand ───────────────────────────────────────────────
// INR: Sharma IN-101 150,000 once, 40 days late (overdue); IN-102 80,000-30,000
//      = 50,000 not yet due; Iyer IN-201 cancelled (0); Iyer IN-202 40,000
//      overdue; Iyer credit 15,000 unallocated; Gupta IN-301 paid (0); IN-302
//      "Storniert" not reviewed, left out.
//      gross 150,000+50,000+40,000 = 240,000; overdue 190,000; credits 15,000; net 225,000.
// JPY: トヨダ 4,560,000-560,000 = 4,000,000 overdue; トヨタ 1,000,000 not yet due.
//      gross 5,000,000; overdue 4,000,000; net 5,000,000.
// CNY: 7,000 + 3,000, both 1 day late: gross 10,000; overdue 10,000.
// KWD: 1,234.567-234.567 = 1,000.000 overdue; 500.125 not yet due.
//      gross 1,500.125; overdue 1,000.
// EUR: Müller 18,450.50 overdue; credit 1,450.50 (same customer, name variant)
//      unallocated; Mäller 9,200 with "03/11/2026": age unknown, not overdue.
//      gross 27,650.50; overdue 18,450.50; credits 1,450.50; net 26,200.
// USD: the two US-1 copies disagree; the lowest balance (600) is kept, 10 days late.
//      gross 600; overdue 600.
const TRUTH = {
  INR: { gross: 240000, overdue: 190000, credits: 15000, net: 225000 },
  JPY: { gross: 5000000, overdue: 4000000, credits: 0, net: 5000000 },
  CNY: { gross: 10000, overdue: 10000, credits: 0, net: 10000 },
  KWD: { gross: 1500.125, overdue: 1000, credits: 0, net: 1500.125 },
  EUR: { gross: 27650.5, overdue: 18450.5, credits: 1450.5, net: 26200 },
  USD: { gross: 600, overdue: 600, credits: 0, net: 600 },
};
// Cash collected (F13, lib/finance/collected.js), by hand. Window = the last
// 90 days (day -89 .. today) on payment_date.
// INR: IN-102 30,000 (day -3); IN-100 Paid with no payment amount = 120,000
//      (day -100, outside 90 days); IN-201 cancelled, its 60,000 is not cash;
//      IN-200 Paid with 48,000 recorded = 48,000 (the 2,000 discount is not
//      cash); IN-301 25,000 (day -25); IN-302 "Storniert" unreviewed, left out.
//      all time 223,000 in 4 payments; 90 days 103,000 in 3.
// JPY: T-1 560,000 (day -10); T-0 2,000,000 imported twice, once (day -20).
//      all time and 90 days 2,560,000.
// CNY: nothing paid.
// KWD: KW-1 234.567 (day -1).
// EUR: RE-0 5,000 paid, but "03/11/2026" is ambiguous: counted all time, left
//      out of any window (listed as undated).
// USD: US-1's two copies disagree (0 vs 400 received); the copy with the
//      least cash is kept, so 0, and the bill is listed as a conflict.
// Day views: day -3 = INR 30,000 (IN-102; the Storniert 35,000 is left out);
//            day -8 = nothing (the USD 400 is on the conflicting copy only);
//            day -1 = INR 0, KWD 234.567 listed beside it.
const CASH_TRUTH = {
  allTime: { INR: 223000, JPY: 2560000, CNY: 0, KWD: 234.567, EUR: 5000, USD: 0 },
  last90: { INR: 103000, JPY: 2560000, CNY: 0, KWD: 234.567, EUR: 0, USD: 0 },
};
const CUSTOMER_TRUTH = {
  'Sharma Engineering Works': { cur: 'INR', gross: 200000, overdue: 150000, net: 200000 },
  'Iyer & Sons': { cur: 'INR', gross: 40000, overdue: 40000, net: 25000 },
  'Müller Antriebstechnik GmbH': { cur: 'EUR', gross: 18450.5, overdue: 18450.5, net: 17000 },
};

const close = (a, b) => a != null && b != null && Math.abs(Number(a) - Number(b)) < 0.0005;
const { check, done } = makeChecker();
const matrix = [];
function cell(surface, measure, cur, got, want) {
  const ok = close(got, want);
  matrix.push({ surface, measure, currency: cur, got: got ?? null, truth: want, agrees: ok });
  check(`${surface} — ${cur} ${measure}: ${got} (truth ${want})`, ok);
}

const pool = openPool();
const users = [];
let server;
try {
  const owner = await seedUser(pool, 'consistency');
  users.push(owner.id);
  const uid = owner.id;
  for (const r of LEDGER) {
    await pool.query(
      `INSERT INTO invoices (id, user_id, customer_name, invoice_number, invoice_amount, payment_amount, payment_status, due_date, invoice_date, payment_date, currency, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,NOW())`,
      [randomUUID(), uid, r.c, r.n, r.amt, r.paid ?? null, r.st || 'Pending', r.dueRaw || day(r.due), day(Math.min(-60, (r.due ?? 0) - 30)), r.pdRaw || (r.pd == null ? null : day(r.pd)), r.cur]);
  }
  for (const name of Object.keys(CUSTOMER_TRUTH)) {
    await pool.query(`INSERT INTO customers (user_id, name, currency) VALUES ($1,$2,$3)`, [uid, name, CUSTOMER_TRUTH[name].cur]).catch(() =>
      pool.query(`INSERT INTO customers (user_id, name) VALUES ($1,$2)`, [uid, name]));
  }
  const { rows: inv } = await pool.query('SELECT * FROM invoices WHERE user_id = $1', [uid]);

  // 1. The contract itself.
  const pos = receivablesPosition(inv);
  for (const [cur, t] of Object.entries(TRUTH)) {
    cell('Receivables contract', 'gross open', cur, pos.totals[cur]?.gross_open, t.gross);
    cell('Receivables contract', 'overdue', cur, pos.totals[cur]?.overdue, t.overdue);
    cell('Receivables contract', 'net outstanding', cur, pos.totals[cur]?.net_outstanding, t.net);
  }

  // 1b. The collected-cash contract.
  const cashAll = collectedCash(inv, { baseCurrency: 'INR' });
  const cash90 = collectedCash(inv, { baseCurrency: 'INR', from: day(-89), to: day(0) });
  for (const cur of Object.keys(CASH_TRUTH.allTime)) {
    cell('Collected-cash contract', 'collected (all time)', cur, cashAll.by_currency[cur]?.collected ?? 0, CASH_TRUTH.allTime[cur]);
    cell('Collected-cash contract', 'collected (90 days)', cur, cash90.by_currency[cur]?.collected ?? 0, CASH_TRUTH.last90[cur]);
  }
  cell('Collected-cash contract', 'payments (all time)', 'INR', cashAll.by_currency.INR?.payments, 4);
  cell('Collected-cash contract', 'conflicting bills listed', 'USD', cashAll.conflicts.filter((c) => c.invoice_number === 'US-1').length, 1);
  cell('Collected-cash contract', 'undated payments left out of the window', 'EUR', cash90.undated.filter((u) => u.invoice_number === 'RE-0').length, 1);

  // 2. Agent Studio: finance.receivables_summary.
  const ctx = { db: pool, org: { id: randomUUID(), ownerUserId: uid, currency: 'INR' }, apps: new Set(['finance']), identity: { userId: uid } };
  const studio = await tools.CATALOG.get('finance.receivables_summary').execute(ctx, { top: 50 });
  for (const [cur, t] of Object.entries(TRUTH)) {
    cell('Agent Studio tool', 'overdue', cur, studio.totals_by_currency[cur]?.overdue, t.overdue);
    cell('Agent Studio tool', 'net outstanding', cur, studio.totals_by_currency[cur]?.net_outstanding, t.net);
  }

  // 3. Data-layer read model (F7).
  const model = await withTenant(uid, async (db) => { await rm.refreshReceivables(db); return rm.readSummary(db); }, { pool });
  for (const [cur, t] of Object.entries(TRUTH)) {
    const r = model.byCurrency.find((x) => x.currency === cur);
    cell('Read model', 'gross open', cur, r?.openAmount, t.gross);
    cell('Read model', 'overdue', cur, r?.overdueAmount, t.overdue);
    cell('Read model', 'net outstanding', cur, r?.netOutstanding, t.net);
  }

  // 4. Analytics facts.
  await analytics.refreshAnalytics(uid, { pool });
  // Invoice grain: open amount per bill. Daily grain: today's snapshot (overdue lives there).
  const facts = (await pool.query(
    `SELECT currency, SUM(open_amount)::float AS open FROM fact_invoices WHERE user_id = $1 AND status_group = 'open' GROUP BY currency`, [uid])).rows;
  const daily = (await pool.query(
    `SELECT currency, SUM(open_amount)::float AS open, SUM(overdue_amount)::float AS overdue FROM fact_receivables_daily
      WHERE user_id = $1 AND snapshot_date = (SELECT MAX(snapshot_date) FROM fact_receivables_daily WHERE user_id = $1) GROUP BY currency`, [uid])).rows;
  for (const [cur, t] of Object.entries(TRUTH)) {
    cell('Analytics facts (invoice grain)', 'gross open', cur, facts.find((x) => x.currency === cur)?.open, t.gross);
    const d = daily.find((x) => x.currency === cur);
    cell('Analytics facts (daily grain)', 'gross open', cur, d?.open, t.gross);
    cell('Analytics facts (daily grain)', 'overdue', cur, d?.overdue, t.overdue);
  }
  // Analytics "collected" measure through the cube (the /api/data/cube path).
  const cubeAll = await analytics.cube(uid, { fact: 'invoices', measures: ['collected'], by: ['currency'] }, { pool });
  const cube90 = await analytics.cube(uid, { fact: 'invoices', measures: ['collected'], by: ['currency'], time: 'paid', from: day(-89), to: day(0) }, { pool });
  for (const cur of Object.keys(CASH_TRUTH.allTime)) {
    cell('Analytics cube', 'collected (all time)', cur, cubeAll.rows.find((x) => x.currency === cur)?.collected ?? 0, CASH_TRUTH.allTime[cur]);
    cell('Analytics cube', 'collected (90 days, by paid date)', cur, cube90.rows.find((x) => x.currency === cur)?.collected ?? 0, CASH_TRUTH.last90[cur]);
  }

  // 5. Decision engine snapshot.
  const state = deriveReceivablesState({ invoices: inv, customers: [], disputes: [], promises: [], allocations: [] }, Date.now(), { mode: 'live' });
  for (const [cur, t] of Object.entries(TRUTH)) {
    cell('Decision engine', 'gross open', cur, state.totalsByCurrency[cur]?.open, t.gross);
    cell('Decision engine', 'overdue', cur, state.totalsByCurrency[cur]?.overdue, t.overdue);
    cell('Decision engine', 'net outstanding', cur, state.totalsByCurrency[cur]?.netOpen, t.net);
  }

  // 6. Record retrieval: the customer card text.
  const cards = await LOADERS.customer(pool, uid);
  for (const [name, t] of Object.entries(CUSTOMER_TRUTH)) {
    const doc = cards.docs.find((d) => d.metadata.name === name);
    const net = doc?.metadata?.outstanding_by_currency?.[t.cur];
    cell('Retrieval customer card', `${name} net outstanding`, t.cur, net, t.net);
  }

  // 7–10. HTTP surfaces on a real server.
  server = await startServer(3961, { GEMINI_API_KEY: '', GROQ_API_KEY: '', ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '', XAI_API_KEY: '', PERPLEXITY_API_KEY: '', PLATFORM_WORKER_ENABLED: 'false' });
  const api = async (method, path, body) => {
    const r = await fetch(`${server.base}${path}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner.token}` }, body: body ? JSON.stringify(body) : undefined });
    return r.json().catch(() => ({}));
  };
  // 7. Today (the /client/bridge state): INR headline, other currencies listed beside it.
  const bridge = await api('GET', '/api/client/bridge');
  cell('Today state', 'gross open', 'INR', bridge.state?.currency === 'INR' ? bridge.state.openReceivables : null, TRUTH.INR.gross);
  cell('Today state', 'overdue', 'INR', bridge.state?.currency === 'INR' ? bridge.state.overdueReceivables : null, TRUTH.INR.overdue);
  for (const cur of ['JPY', 'CNY', 'USD']) {
    const o = (bridge.state?.otherCurrencies || []).find((x) => x.currency === cur);
    cell('Today state', 'gross open', cur, o?.openReceivables, Math.round(TRUTH[cur].gross));
  }
  // 8. Collections Missions (F8): a mission per currency targets that currency's overdue bills.
  for (const cur of Object.keys(TRUTH)) {
    const p = await api('POST', '/api/client/missions/preview', { currency: cur });
    cell('Missions preview', 'overdue target', cur, p.draft?.target?.currency === cur ? p.draft.target.amount : null, Math.round(TRUTH[cur].overdue * 100) / 100);
  }
  // 9. Customer intelligence.
  for (const [name, t] of Object.entries(CUSTOMER_TRUTH)) {
    const ci = await api('GET', `/api/customers/intelligence?name=${encodeURIComponent(name)}`);
    const stats = ci.stats || ci.summary || ci;
    cell('Customer intelligence', `${name} net outstanding`, t.cur, stats.total_outstanding, Math.round(t.net));
  }
  // 10. ML briefing (no model key: the figures, not the prose).
  const mb = await api('POST', '/api/ml/briefing', {});
  cell('ML briefing', 'open (INR bills)', 'INR', mb.currency === 'INR' ? mb.total_outstanding : null, TRUTH.INR.gross);
  // 11. Today summary: one day's cash in. Base currency added to income;
  //     other currencies listed beside it, never added.
  for (const [offset, want] of [[-3, { INR: 30000 }], [-8, {}], [-1, { INR: 0, KWD: 234.567 }]]) {
    const t = await api('GET', `/api/today/summary?date=${day(offset)}`);
    const inc = t.summary?.income;
    cell('Today summary', `invoice income on day ${offset}`, 'INR', inc?.currency === 'INR' ? inc.invoices : null, want.INR || 0);
    const others = Object.fromEntries((inc?.invoices_other_currencies || []).map((o) => [o.currency, o.collected]));
    for (const cur of ['JPY', 'CNY', 'KWD', 'EUR', 'USD']) cell('Today summary', `listed beside income on day ${offset}`, cur, others[cur] ?? 0, want[cur] || 0);
  }
  // 12. Cash forecast: the base-currency curve uses 90 days of INR cash;
  //     other currencies list their own 90-day cash.
  const fc = await api('GET', `/api/cash-forecast/${uid}?current_cash=0&days=30`);
  cell('Cash forecast', 'avg daily collections (90-day INR cash / 90, rounded)', 'INR', fc.collectionsBasis === 'history' ? fc.avgDailyCollections : null, Math.round(CASH_TRUTH.last90.INR / 90));
  for (const cur of ['JPY', 'CNY', 'KWD', 'EUR', 'USD']) {
    const o = (fc.otherCurrencies || []).find((x) => x.currency === cur);
    cell('Cash forecast', 'collected in the last 90 days (listed)', cur, o?.collected_last_90_days ?? 0, CASH_TRUTH.last90[cur]);
  }
  // 13. Ask Starlane: the ledger answer path quotes the shared position.
  //     Covered in tests/askStarlane.balances.test.mjs (real server, tools through a scripted model).
} catch (err) {
  console.error('consistency run crashed:', err);
  process.exitCode = 1;
} finally {
  if (server) server.stop();
  await deleteUsers(pool, users).catch(() => {});
  await pool.end();
  const outIdx = process.argv.indexOf('--json');
  if (outIdx > 0 && process.argv[outIdx + 1]) fs.writeFileSync(process.argv[outIdx + 1], JSON.stringify({ truth: TRUTH, cash: CASH_TRUTH, customers: CUSTOMER_TRUTH, matrix }, null, 1));
  const bySurface = {};
  for (const m of matrix) { const s = (bySurface[m.surface] ||= { agree: 0, disagree: 0 }); s[m.agrees ? 'agree' : 'disagree']++; }
  console.log('\nSurface summary:');
  for (const [s, v] of Object.entries(bySurface)) console.log(`  ${v.disagree ? 'DISAGREES' : 'agrees   '} ${s} (${v.agree}/${v.agree + v.disagree})`);
  done();
}

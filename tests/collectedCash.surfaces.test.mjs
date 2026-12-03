// F13: every surface that reports cash collected agrees with the collected-
// cash contract and never adds currencies together. Runs the real server.
//
// Ledger (base currency INR), expected by hand:
//   today:  Sharma IN-1 Paid 150,000 (imported twice: once)       INR 150,000
//           Iyer   IN-2 Partial, 30,000 received                  INR  30,000
//           Iyer   IN-3 Cancelled with 60,000 "paid"              not cash
//           Cascade US-1 Paid USD 2,000                           USD   2,000
//           Gupta  IN-5 'Bezahlt' (unreviewed) 35,000             left out
//   => today invoice income INR 180,000 (USD 2,000 listed separately, never added)
//   40 days ago: Old Payer IN-6 Paid 90,000 INR                   (in 90-day history)
//   200 days ago: Ancient IN-7 Paid 500,000 INR                   (outside 90 days)
//   open: Pending IN-9 70,000 INR, Tokyo JP-1 1,000,000 JPY
//   90-day INR cash = 150,000 + 30,000 + 90,000 = 270,000 -> 3,000/day
import { randomUUID } from 'node:crypto';
import { makeChecker, openPool, seedUser, deleteUsers, startServer } from './helpers/httpHarness.mjs';

if (!process.env.DATABASE_URL) { console.log('SKIP DATABASE_URL not set'); process.exit(0); }
process.env.JWT_SECRET ||= `collected-test-${randomUUID()}`;

const { check, done } = makeChecker();
const pool = openPool();
const created = [];
const day = (o) => new Date(Date.now() + o * 86_400_000).toISOString().slice(0, 10);
const ins = (uid, o) => pool.query(
  `INSERT INTO invoices (id, user_id, customer_name, invoice_number, invoice_amount, payment_amount, payment_status, due_date, invoice_date, payment_date, currency, created_at)
   VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8,$9,$10,NOW())`,
  [randomUUID(), uid, o.c, o.n, o.amt, o.paid ?? null, o.st || 'Pending', o.inv ?? day(-10), o.pd ?? null, o.cur || 'INR'],
);

let server;
try {
  const owner = await seedUser(pool, 'collected');
  const other = await seedUser(pool, 'collected-other');
  created.push(owner.id, other.id);
  const today = day(0);
  await ins(owner.id, { c: 'Sharma Engineering', n: 'IN-1', amt: 150000, st: 'Paid', pd: today, inv: today });
  await ins(owner.id, { c: 'Sharma Engineering', n: 'IN-1', amt: 150000, st: 'Paid', pd: today, inv: today });
  await ins(owner.id, { c: 'Iyer & Sons', n: 'IN-2', amt: 80000, paid: 30000, st: 'Partial', pd: today });
  await ins(owner.id, { c: 'Iyer & Sons', n: 'IN-3', amt: 60000, paid: 60000, st: 'Cancelled', pd: today, inv: today });
  await ins(owner.id, { c: 'Cascade Robotics', n: 'US-1', amt: 2000, st: 'Paid', pd: today, cur: 'USD', inv: today });
  await ins(owner.id, { c: 'Gupta Traders', n: 'IN-5', amt: 35000, paid: 35000, st: 'Bezahlt', pd: today });
  await ins(owner.id, { c: 'Old Payer', n: 'IN-6', amt: 90000, st: 'Paid', pd: day(-40), inv: day(-60) });
  await ins(owner.id, { c: 'Ancient Ltd', n: 'IN-7', amt: 500000, st: 'Paid', pd: day(-200), inv: day(-230) });
  await ins(owner.id, { c: 'Pending Pvt', n: 'IN-9', amt: 70000, inv: today });
  await ins(owner.id, { c: '東京精密', n: 'JP-1', amt: 1000000, cur: 'JPY', inv: today });
  await ins(other.id, { c: 'Someone Else', n: 'X-1', amt: 999999, st: 'Paid', pd: today });

  const port = 4300 + Math.floor(Math.random() * 400);
  server = await startServer(port, { GEMINI_API_KEY: '', GROQ_API_KEY: '', ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '', XAI_API_KEY: '', PERPLEXITY_API_KEY: '', PLATFORM_WORKER_ENABLED: 'false' });
  const get = async (p) => { const r = await fetch(`${server.base}${p}`, { headers: { Authorization: `Bearer ${owner.token}` } }); return { status: r.status, body: await r.json().catch(() => ({})) }; };

  // ── Today summary ────────────────────────────────────────────────────
  const t = await get(`/api/today/summary?date=${today}`);
  const inc = t.body.summary?.income;
  check('today: invoice income is INR 180,000 (duplicate once, cancelled and unreviewed out)', t.status === 200 && inc?.invoices === 180000 && inc.currency === 'INR', inc);
  check('today: USD 2,000 listed separately', inc?.invoices_other_currencies?.length === 1 && inc.invoices_other_currencies[0].currency === 'USD' && inc.invoices_other_currencies[0].collected === 2000, inc?.invoices_other_currencies);
  check('today: total income does not add USD', inc?.total === inc?.orders + (t.body.summary.sales_total || 0) + 180000, inc);
  check('today: payments counted once (3)', t.body.summary?.invoices_collected === 3, t.body.summary?.invoices_collected);
  check('today: notes disclose duplicate and unreviewed status', inc?.invoice_notes?.some((n) => /more than once/.test(n)) && inc.invoice_notes.some((n) => /does not understand/.test(n)), inc?.invoice_notes);
  check('today: another tenant invisible', !JSON.stringify(t.body).includes('999999'));

  // ── Metrics trend ────────────────────────────────────────────────────
  const tr = await get(`/api/metrics/${owner.id}/trend`);
  const td = tr.body.days?.find((d) => d.date === today);
  // Sales issued today: Sharma IN-1 150,000 x2 rows (trend is booked activity by row) + Pending 70,000; Cancelled IN-3 excluded; USD and JPY listed.
  check('trend: currency named, cancelled bill not a sale, other currencies listed not added', tr.body.currency === 'INR' && td && td.sales === 370000 && td.salesOtherCurrencies?.USD === 2000 && td.salesOtherCurrencies?.JPY === 1000000, td);

  // ── Cash forecast (base currency curve) ──────────────────────────────
  const f = await get(`/api/cash-forecast/${owner.id}?current_cash=0&days=30`);
  check('forecast: collections history is INR cash in the last 90 days (3,000/day)', f.status === 200 && f.body.avgDailyCollections === 3000 && f.body.collectionsBasis === 'history', { avg: f.body.avgDailyCollections, basis: f.body.collectionsBasis });
  check('forecast: currency stated and JPY outstanding listed separately', f.body.currency === 'INR' && f.body.otherCurrencies?.some((o) => o.currency === 'JPY' && o.outstanding === 1000000), f.body.otherCurrencies);
  // INR outstanding: Iyer IN-2 50,000 + Pending IN-9 70,000 = 120,000 (Gupta unreviewed left out by the contract)
  check('forecast: INR outstanding 120,000 from the receivables contract', f.body.totalOutstanding === 120000, f.body.totalOutstanding);
} finally {
  if (server) server.stop();
  await deleteUsers(pool, created);
  await pool.end();
  done();
}

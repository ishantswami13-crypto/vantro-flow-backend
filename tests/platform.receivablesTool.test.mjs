// Agent Studio's finance.receivables_summary tool against a real Postgres.
// Checks it never adds currencies together, counts a duplicate import once,
// ignores a cancelled bill, applies a credit note, keeps two CJK customers
// apart, and only ever reads the organization owner's own invoices.
// Expected figures are worked out by hand in the comments.
//
// Run: DATABASE_URL=... JWT_SECRET=... node tests/platform.receivablesTool.test.mjs
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { makeChecker, openPool, seedUser, deleteUsers } from './helpers/httpHarness.mjs';

const require = createRequire(import.meta.url);
const tools = require('../lib/platform/tools');

const { check, done } = makeChecker();
const pool = openPool();
const day = (o) => { const d = new Date(); d.setUTCHours(12, 0, 0, 0); d.setUTCDate(d.getUTCDate() + o); return d.toISOString().slice(0, 10); };

const owner = await seedUser(pool, 'rcv-tool');
const other = await seedUser(pool, 'rcv-other');
const ins = (uid, o) => pool.query(
  `INSERT INTO invoices (id, user_id, customer_name, invoice_number, invoice_amount, payment_amount, payment_status, due_date, currency, created_at)
   VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NOW())`,
  [randomUUID(), uid, o.c, o.n, o.amt, o.paid ?? null, o.status || 'Pending', day(o.due), o.cur],
);
try {
  await ins(owner.id, { c: 'Cascade Robotics Inc', n: 'US-1', amt: 1000, due: -10, cur: 'USD' });
  await ins(owner.id, { c: 'Cascade Robotics Inc', n: 'US-1', amt: 1000, due: -10, cur: 'USD' }); // duplicate import
  await ins(owner.id, { c: 'Cascade Robotics Inc', n: 'US-2', amt: 500, paid: 200, due: 5, status: 'Partial', cur: 'USD' });
  await ins(owner.id, { c: 'Kestrel Supplies', n: 'US-3', amt: 900, due: -3, status: 'Cancelled', cur: 'USD' });
  await ins(owner.id, { c: 'Harbour Pte Ltd', n: 'SG-1', amt: 2000, due: -8, cur: 'SGD' });
  await ins(owner.id, { c: 'Harbour Pte Ltd', n: 'CN-1', amt: -300, due: -2, cur: 'SGD' }); // credit note
  await ins(owner.id, { c: '上海精密机械', n: 'CN-100', amt: 7000, due: -1, cur: 'CNY' });
  await ins(owner.id, { c: '深圳华强电子', n: 'CN-100', amt: 3000, due: -1, cur: 'CNY' }); // different customer, same number
  await ins(other.id, { c: 'Someone Else Ltd', n: 'X-1', amt: 999999, due: -30, cur: 'USD' }); // another tenant

  const ctx = { db: pool, org: { id: randomUUID(), ownerUserId: owner.id, currency: 'SGD' }, apps: new Set(['finance']), identity: { userId: owner.id } };
  const out = await tools.CATALOG.get('finance.receivables_summary').execute(ctx, { top: 10 });

  check('no top-level total mixes currencies', !('outstanding' in out) && !('overdue_amount' in out), Object.keys(out));
  check('currencies listed separately', JSON.stringify([...out.currencies].sort()) === '["CNY","SGD","USD"]', out.currencies);
  // USD: 1,000 (once) overdue + 300 not yet due = 1,300; Kestrel cancelled.
  check('USD outstanding 1300', out.totals_by_currency.USD?.outstanding === 1300, out.totals_by_currency.USD);
  check('USD overdue 1000 (duplicate counted once)', out.totals_by_currency.USD?.overdue === 1000, out.totals_by_currency.USD);
  check('duplicate reported', out.duplicates_counted_once.length === 1, out.duplicates_counted_once);
  check('cancelled bill absent', !out.customers.some((c) => /Kestrel/.test(c.customer)), out.customers.map((c) => c.customer));
  // SGD: 2,000 overdue (gross); the 300 credit note is unallocated and nets the position to 1,700.
  check('SGD overdue 2000 gross, credit 300 unallocated, net 1700', out.totals_by_currency.SGD?.overdue === 2000 && out.totals_by_currency.SGD?.unallocated_credits === 300 && out.totals_by_currency.SGD?.net_outstanding === 1700, out.totals_by_currency.SGD);
  check('two CJK customers kept apart', out.customers.filter((c) => c.currency === 'CNY').length === 2 && out.totals_by_currency.CNY?.outstanding === 10000, out.customers.filter((c) => c.currency === 'CNY'));
  check('Cascade row has currency and not-yet-due', (() => { const r = out.customers.find((c) => c.customer === 'Cascade Robotics Inc'); return r && r.currency === 'USD' && r.not_yet_due === 300 && r.overdue === 1000; })(), out.customers);
  check('other tenant invisible', !JSON.stringify(out).includes('Someone Else') && !JSON.stringify(out).includes('999999'));
  check('notes say currencies must not be added', out.notes.some((n) => /must not be added/.test(n)), out.notes);
} finally {
  await deleteUsers(pool, [owner.id, other.id]);
  await pool.end();
  done();
}

'use strict';
// lib/data/readModels/receivables.js — L3 read model: open receivables per
// tenant and per customer, with ageing buckets (migration 092).
//
// Correctness first: readers check the model's watermark against invoices and
// rebuild the tenant's rows before answering if anything changed, so a reader
// never sees stale numbers even when no background refresh is running. The
// event consumer and the sweep only make that rebuild happen ahead of time.
//
// Definitions (match the rest of the codebase):
//   settled      payment_status is Paid / Cancelled / Void / Written off (any case)
//   open amount  invoice_amount - payment_amount, never below 0, for unsettled rows
//   overdue      due_date before the as-of date (default: today in
//                BUSINESS_TIMEZONE, Asia/Kolkata unless set)
//   ageing       days past due: current (not yet due), 1-30, 31-60, 61-90,
//                90+; an unreadable due date is overdue_unknown, not current
//   figures      computed by lib/finance/receivables.js (contract v2) — see
//                refreshReceivables
//   currency     upper-cased; '' means the account's base currency (no currency set)
// Amounts in different currencies are never added together.

const MODEL = 'receivables';
const SETTLED = ['paid', 'cancelled', 'canceled', 'void', 'written_off', 'written off'];
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

function utcToday() {
  return new Date().toISOString().slice(0, 10);
}

// The owner's calendar day, not UTC's: before 05:30 IST the UTC date is still
// yesterday, which would age invoices a day late and file the day's receivables
// snapshot under the wrong date. Same rule as businessToday() in server.js;
// BUSINESS_TIMEZONE overrides the default for non-Indian tenants.
function businessToday(now = new Date(), tz = process.env.BUSINESS_TIMEZONE || 'Asia/Kolkata') {
  try { return new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(now); } catch { return now.toISOString().slice(0, 10); }
}

function asOfDay(asOf) {
  const d = asOf || businessToday();
  if (!ISO_DAY.test(d) || Number.isNaN(Date.parse(`${d}T00:00:00Z`))) throw new TypeError(`receivables: asOf must be YYYY-MM-DD, got "${asOf}"`);
  return d;
}

function requireTenant(db) {
  if (!db || typeof db.query !== 'function' || !db.userId) {
    throw new TypeError('receivables: pass the tenant handle from withTenant() as the first argument');
  }
  return db.userId;
}

// Changes whenever any of the tenant's invoice rows is inserted, updated or
// deleted: an order-independent sum of md5(id, xmin) per row. updated_at alone
// is not enough, because many writers do not set it and invoices has no
// trigger for it.
const FINGERPRINT = "COALESCE(sum(('x' || substr(md5(id::text || ':' || xmin::text), 1, 8))::bit(32)::bigint), 0)::text";

async function sourceWatermark(db) {
  const r = await db.query(`SELECT ${FINGERPRINT} AS fp, count(*)::bigint AS n FROM invoices WHERE user_id = $1`, [requireTenant(db)]);
  return { fingerprint: r.rows[0].fp, rows: String(r.rows[0].n) };
}

// Rebuild this tenant's rows from invoices. Serialised per tenant with an
// advisory lock so two servers refreshing at once cannot collide.
//
// The figures come from the shared receivables contract
// (lib/finance/receivables.js), not from SQL of their own, so this model can
// never disagree with Ask Starlane, Agent Studio or Missions: duplicates count
// once, credits are listed per customer and never allocated to invoices,
// cancelled bills and unknown statuses are left out (and counted), and an
// unreadable due date is "overdue unknown", never "current".
const { receivablesPosition, dayOf, fromMilli } = require('../../finance/receivables');
const { customerIdentity } = require('../../identity/customer');

const bucketOf = (days) => (days == null ? 'unknown' : days <= 0 ? 'current' : days <= 30 ? 'd1_30' : days <= 60 ? 'd31_60' : days <= 90 ? 'd61_90' : 'd90');
const isoDay = (ms) => (ms == null ? null : new Date(ms).toISOString().slice(0, 10));

async function refreshReceivables(db, { asOf } = {}) {
  const tenant = requireTenant(db);
  const day = asOfDay(asOf);
  const started = Date.now();
  await db.query("SELECT pg_advisory_xact_lock(hashtext('rm:receivables'), hashtext($1))", [tenant]);
  const mark = await sourceWatermark(db);
  const { rows: src } = await db.query(
    `SELECT id, customer_id, customer_name, invoice_number, invoice_amount, payment_amount, payment_status,
            due_date, invoice_date, payment_date, currency
       FROM invoices WHERE user_id = $1`, [tenant]);
  // The contract counts a row with no currency in the base currency; the read
  // model keeps its historical '' for "account base currency".
  const pos = receivablesPosition(src.map((r) => ({ ...r, currency: String(r.currency || '').trim() ? r.currency : '__BASE__' })), { asOf: Date.parse(`${day}T12:00:00Z`) });
  const cur = (c) => (c === '__BASE__' ? '' : c);

  // Last payment per customer and currency, from rows the contract kept or not
  // (a paid bill still says when the customer last paid).
  const lastPaid = new Map();
  for (const r of src) {
    const d = dayOf(r.payment_date);
    if (d == null) continue;
    const k = `${customerIdentity(r)}|${String(r.currency || '').trim() ? String(r.currency).trim().toUpperCase() : '__BASE__'}`;
    if (!lastPaid.has(k) || lastPaid.get(k) < d) lastPaid.set(k, d);
  }

  // Ageing per customer, from the contract's invoice-level bills.
  const empty = () => ({ current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90: 0, unknown: 0, oldestDue: null, open: 0, overdue: 0 });
  const ageing = new Map();
  for (const b of pos.bills) {
    const k = `${b.customer_identity}|${b.currency}`;
    const a = ageing.get(k) || empty();
    a[bucketOf(b.days_overdue)] += b.open_milli;
    a.open += 1; if (b.days_overdue > 0) a.overdue += 1;
    if (b.due_day != null && (a.oldestDue == null || b.due_day < a.oldestDue)) a.oldestDue = b.due_day;
    ageing.set(k, a);
  }

  await db.query('DELETE FROM rm_receivables_customer WHERE user_id = $1', [tenant]);
  await db.query('DELETE FROM rm_receivables_tenant WHERE user_id = $1', [tenant]);
  const tenantBuckets = new Map();
  let customers = 0;
  for (const c of pos.customers) {
    if (c.gross_open <= 0 && c.unallocated_credit <= 0) continue;
    const k = `${c.customer_identity}|${c.currency}`;
    const a = ageing.get(k) || empty();
    const tb = tenantBuckets.get(c.currency) || empty();
    for (const f of ['current', 'd1_30', 'd31_60', 'd61_90', 'd90', 'unknown']) tb[f] += a[f];
    tb.undatedInvoices = (tb.undatedInvoices || 0) + 0;
    tenantBuckets.set(c.currency, tb);
    await db.query(
      `INSERT INTO rm_receivables_customer
         (user_id, customer_key, currency, customer_id, customer_name, open_amount, overdue_amount,
          bucket_current, bucket_1_30, bucket_31_60, bucket_61_90, bucket_90_plus,
          open_invoices, overdue_invoices, oldest_due_date, max_days_overdue, last_payment_date, as_of,
          unallocated_credit, net_outstanding, overdue_unknown)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
      [tenant, c.customer_identity, cur(c.currency), c.customer_id, c.customer, c.gross_open, c.overdue,
        fromMilli(a.current), fromMilli(a.d1_30), fromMilli(a.d31_60), fromMilli(a.d61_90), fromMilli(a.d90),
        c.open_invoices, c.overdue_invoices, isoDay(a.oldestDue), c.oldest_days_overdue, isoDay(lastPaid.get(k) ?? null), day,
        c.unallocated_credit, c.net_outstanding, c.overdue_unknown]);
    customers += 1;
  }
  for (const [currency, t] of Object.entries(pos.totals)) {
    const tb = tenantBuckets.get(currency) || empty();
    const undated = pos.undated.filter((u) => u.currency === currency).length;
    await db.query(
      `INSERT INTO rm_receivables_tenant
         (user_id, currency, open_amount, overdue_amount, bucket_current, bucket_1_30, bucket_31_60, bucket_61_90, bucket_90_plus,
          open_invoices, overdue_invoices, customers_open, customers_overdue, undated_invoices, as_of,
          unallocated_credit, net_outstanding, owed_to_customers, overdue_unknown, contract_version)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
      [tenant, cur(currency), t.gross_open, t.overdue, fromMilli(tb.current), fromMilli(tb.d1_30), fromMilli(tb.d31_60), fromMilli(tb.d61_90), fromMilli(tb.d90),
        t.open_invoices, t.overdue_invoices, t.customers_owing, t.customers_overdue, undated, day,
        t.unallocated_credits, t.net_outstanding, t.owed_to_customers, t.overdue_unknown, pos.contract]);
  }
  const exclusions = {
    duplicates_counted_once: pos.duplicates.length, conflicting_copies: pos.conflicts.length,
    incomplete_rows: pos.incomplete.length, unrecognized_status_rows: pos.unrecognized_statuses.length,
    assumed_currency_rows: pos.assumed_currency_rows,
  };
  const ms = Date.now() - started;
  await db.query(
    `INSERT INTO rm_refresh_state (user_id, model, source_fingerprint, source_rows, as_of, refreshed_at, duration_ms, exclusions)
     VALUES ($1, $2, $3, $4, $5, now(), $6, $7)
     ON CONFLICT (user_id, model) DO UPDATE
       SET source_fingerprint = EXCLUDED.source_fingerprint, source_rows = EXCLUDED.source_rows,
           as_of = EXCLUDED.as_of, refreshed_at = EXCLUDED.refreshed_at, duration_ms = EXCLUDED.duration_ms,
           exclusions = EXCLUDED.exclusions`,
    [tenant, MODEL, mark.fingerprint, mark.rows, day, ms, JSON.stringify(exclusions)]
  );
  return { customers, asOf: day, durationMs: ms, exclusions };
}

// True when the rows no longer match invoices or the as-of day has moved on.
async function isStale(db, { asOf } = {}) {
  const tenant = requireTenant(db);
  const day = asOfDay(asOf);
  const state = await db.query('SELECT source_fingerprint, source_rows::text AS source_rows, as_of::text AS as_of FROM rm_refresh_state WHERE user_id = $1 AND model = $2', [tenant, MODEL]);
  const mark = await sourceWatermark(db);
  const s = state.rows[0];
  if (!s) return true;
  if (s.as_of !== day) return true;
  if (s.source_rows !== mark.rows) return true;
  return s.source_fingerprint !== mark.fingerprint;
}

const num = (v) => (v === null || v === undefined ? 0 : Number(v));
function shapeAmounts(r) {
  return {
    currency: r.currency || null,
    openAmount: num(r.open_amount),
    overdueAmount: num(r.overdue_amount),
    ageing: {
      current: num(r.bucket_current), d1_30: num(r.bucket_1_30), d31_60: num(r.bucket_31_60),
      d61_90: num(r.bucket_61_90), d90Plus: num(r.bucket_90_plus),
    },
    openInvoices: r.open_invoices,
    overdueInvoices: r.overdue_invoices,
    // Contract v2 (migration 097): credits are listed, never allocated to invoices.
    overdueUnknown: num(r.overdue_unknown),
    unallocatedCredit: num(r.unallocated_credit),
    netOutstanding: num(r.net_outstanding),
  };
}

async function readSummary(db) {
  const tenant = requireTenant(db);
  const rows = await db.query('SELECT * FROM rm_receivables_tenant WHERE user_id = $1 ORDER BY open_amount DESC', [tenant]);
  const state = await db.query('SELECT as_of::text AS as_of, refreshed_at, duration_ms, exclusions FROM rm_refresh_state WHERE user_id = $1 AND model = $2', [tenant, MODEL]);
  const s = state.rows[0] || null;
  return {
    asOf: s ? s.as_of : null,
    refreshedAt: s ? s.refreshed_at : null,
    excluded: s ? s.exclusions || null : null,
    byCurrency: rows.rows.map((r) => ({
      ...shapeAmounts(r),
      customersOpen: r.customers_open,
      customersOverdue: r.customers_overdue,
      undatedInvoices: r.undated_invoices,
      owedToCustomers: num(r.owed_to_customers),
      contract: r.contract_version || null,
    })),
  };
}

const SORTS = {
  overdue: 'overdue_amount DESC, open_amount DESC',
  open: 'open_amount DESC, overdue_amount DESC',
  age: 'max_days_overdue DESC, overdue_amount DESC',
  name: 'customer_name ASC',
};

async function readCustomers(db, { currency, sort = 'overdue', limit = 50, offset = 0 } = {}) {
  const tenant = requireTenant(db);
  const order = SORTS[sort];
  if (!order) throw new TypeError(`receivables: sort must be one of ${Object.keys(SORTS).join(', ')}`);
  const n = Math.min(Math.max(1, Math.floor(Number(limit)) || 50), 500);
  const skip = Math.max(0, Math.floor(Number(offset)) || 0);
  const params = [tenant, n, skip];
  let filter = '';
  if (currency !== undefined && currency !== null) { params.push(String(currency).toUpperCase()); filter = ' AND currency = $4'; }
  const r = await db.query(
    `SELECT *, oldest_due_date::text AS oldest_due, last_payment_date::text AS last_paid, count(*) OVER ()::int AS total
       FROM rm_receivables_customer
      WHERE user_id = $1${filter} ORDER BY ${order}, customer_key LIMIT $2 OFFSET $3`,
    params
  );
  return {
    total: r.rows.length ? r.rows[0].total : 0,
    customers: r.rows.map((row) => ({
      customerKey: row.customer_key,
      customerId: row.customer_id,
      name: row.customer_name,
      ...shapeAmounts(row),
      // Dates go out as the stored YYYY-MM-DD text: node-pg turns a DATE into a
      // local-midnight Date, which shifts a day on servers east of UTC.
      oldestDueDate: row.oldest_due,
      maxDaysOverdue: row.max_days_overdue,
      lastPaymentDate: row.last_paid,
    })),
  };
}

module.exports = { sourceWatermark, FINGERPRINT, MODEL, SETTLED, refreshReceivables, isStale, readSummary, readCustomers, asOfDay, utcToday, businessToday, SORTS };

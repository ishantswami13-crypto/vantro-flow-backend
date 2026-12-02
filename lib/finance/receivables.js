'use strict';
// lib/finance/receivables.js — the one place that decides how much a customer
// still owes. Ask Starlane's tools, its no-model ledger answers and anything
// else that quotes an outstanding balance should read it from here, so every
// surface says the same number.
//
// Rules (deterministic, no guessing):
//   - Void: a bill marked Cancelled/Void/Written off is never owed.
//   - Paid: a bill marked Paid is owed nothing, whatever payment_amount says.
//   - Part-paid: owed = invoice_amount - payment_amount (to the paisa).
//   - Overpaid: the excess (payment_amount > invoice_amount) is an advance the
//     customer holds with us; it is reported as a credit, never as a negative
//     balance on the bill.
//   - Credit notes / advances recorded as negative-amount rows are credits.
//   - A customer's credits reduce what that customer owes, never below zero.
//     Credit left over after that is money we owe the customer and is reported
//     separately, never subtracted from other customers' balances.
//   - Duplicates: two rows with the same invoice number for the same customer
//     (number and name compared case- and space-insensitively) are one bill.
//     If the copies agree, it counts once. If they disagree on amount or
//     payment, the balance cannot be known: the bill is counted once using
//     the copy with the least still owed (never overstating what is owed) and
//     listed under `conflicts` so the answer can say so. Rows without an
//     invoice number are never merged: there is no safe key.
//   - Currencies are never added together. Totals are per currency.
//   - Overdue is worked out live from the due date (or invoice date) against
//     today, never read from the stored days_overdue column, which goes stale.
//
//   - Customers are identified by customer_id when the row has one, else by
//     their name compared Unicode-safely (NFKC, case-folded, punctuation and
//     spacing ignored; letters of every script kept). Two names in Chinese,
//     Arabic or any other script are never collapsed into one customer.
//   - Money is added in integer thousandths of a unit, so currencies with 0,
//     2 or 3 minor digits (JPY, INR, KWD) are exact.
//   - Missing is never zero: a row whose invoice amount is blank or not a
//     number is left out of every total and listed under `incomplete`; a
//     due date that cannot be read unambiguously (e.g. 03/04/2026) leaves the
//     bill owed but with overdue unknown, listed under `undated`; a row with
//     no currency is counted in the base currency and counted in
//     `assumed_currency_rows` so the answer can say so.
//
// Pure: callers pass rows already scoped to one tenant. Nothing here touches
// a database or the network.

const DAY = 86_400_000;
const VOID = new Set(['cancelled', 'canceled', 'void', 'voided', 'written off', 'write off', 'reversed', 'deleted']);

// Internal unit: thousandths of a currency unit ("milli"). Names kept as
// *P for history; values are exact for 0-, 2- and 3-decimal currencies.
const SCALE = 1000;
const toPaise = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * SCALE) : 0;
};
const fromPaise = (p) => p / SCALE;
const statusOf = (s) => String(s || '').trim().toLowerCase();
// Unicode-safe name key: every script's letters and marks survive.
const customerKey = (name) => String(name || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
// Stable identity for grouping: the customer id when present, else the name key.
const customerIdentity = (r) => (r.customer_id ? `id:${r.customer_id}` : `name:${customerKey(r.customer_name)}`);
const numberKey = (n) => String(n || '').normalize('NFKC').toUpperCase().replace(/\s+/g, '').trim();
const amountMissing = (v) => v == null || (typeof v === 'string' && v.trim() === '') || !Number.isFinite(Number(v));

function startOfUtcDay(ms) {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}
const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11 };
/**
 * A calendar day (UTC ms) from an unambiguous date, else null.
 * Accepted: Date objects, ISO 8601 (2026-03-04, with or without time),
 * 2026/03/04, and day-month-name-year (4-Mar-2026, 4 March 2026). Rejected
 * on purpose: 03/04/2026 and similar, which mean different days in
 * different countries.
 */
function dayOf(value) {
  if (value == null || value === '') return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : startOfUtcDay(value.getTime());
  const s = String(value).trim();
  let m = /^(\d{4})[-/](\d{2})[-/](\d{2})$/.exec(s);
  if (m) {
    const t = Date.UTC(+m[1], +m[2] - 1, +m[3]);
    const d = new Date(t);
    return d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] ? t : null;
  }
  if (/^\d{4}-\d{2}-\d{2}[T ]/.test(s)) { const t = Date.parse(s); return Number.isNaN(t) ? null : startOfUtcDay(t); }
  m = /^(\d{1,2})[-\s]([A-Za-z]{3,9})[-\s,]+(\d{4})$/.exec(s);
  if (m) {
    const mon = MONTHS[m[2].toLowerCase()] ?? MONTHS[m[2].toLowerCase().slice(0, 3)];
    if (mon == null) return null;
    const t = Date.UTC(+m[3], mon, +m[1]);
    return new Date(t).getUTCDate() === +m[1] ? t : null;
  }
  return null;
}

/**
 * One row's effect on the ledger, in paise.
 * { kind: 'void'|'paid'|'open'|'credit', owedP, creditP }
 */
function rowBalanceMilli(inv) {
  const status = statusOf(inv.payment_status);
  const amountP = toPaise(inv.invoice_amount);
  const paidP = Math.max(toPaise(inv.payment_amount), 0);
  if (VOID.has(status)) return { kind: 'void', owedP: 0, creditP: 0 };
  if (amountP < 0) return { kind: 'credit', owedP: 0, creditP: -amountP + paidP };
  if (status === 'paid') return { kind: 'paid', owedP: 0, creditP: Math.max(paidP - amountP, 0) };
  const owedP = Math.max(amountP - paidP, 0);
  const creditP = Math.max(paidP - amountP, 0);
  return { kind: owedP > 0 ? 'open' : creditP > 0 ? 'credit' : 'paid', owedP, creditP };
}

/**
 * Public, backward-compatible form: owedP/creditP in hundredths of a unit
 * (paise for INR), plus owed/credit in whole units.
 */
function rowBalance(inv) {
  const b = rowBalanceMilli(inv);
  return { kind: b.kind, owedP: b.owedP / 10, creditP: b.creditP / 10, owed: fromPaise(b.owedP), credit: fromPaise(b.creditP) };
}

/** Collapse duplicate copies of one bill (see rules above). */
function dedupe(rows) {
  const groups = new Map();
  const singles = [];
  for (const r of rows) {
    const num = numberKey(r.invoice_number);
    if (!num) { singles.push(r); continue; }
    const key = `${customerIdentity(r)}|${num}|${String(r.currency || '').toUpperCase()}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  const kept = [...singles];
  const duplicates = [];
  const conflicts = [];
  for (const copies of groups.values()) {
    if (copies.length === 1) { kept.push(copies[0]); continue; }
    const sig = (r) => `${toPaise(r.invoice_amount)}|${toPaise(r.payment_amount)}|${statusOf(r.payment_status)}`;
    const agree = new Set(copies.map(sig)).size === 1;
    const best = [...copies].sort((a, b) => rowBalanceMilli(a).owedP - rowBalanceMilli(b).owedP)[0];
    kept.push(best);
    const entry = { customer: copies[0].customer_name, invoice_number: copies[0].invoice_number, copies: copies.length };
    if (agree) duplicates.push(entry);
    else conflicts.push({ ...entry, amounts: copies.map((r) => ({ invoice_amount: Number(r.invoice_amount) || 0, payment_amount: Number(r.payment_amount) || 0, status: r.payment_status || null })) });
  }
  return { kept, duplicates, conflicts };
}

/**
 * The authoritative receivables position for one tenant.
 * @param {Array<object>} invoices rows with customer_name, invoice_number, invoice_amount,
 *   payment_amount, payment_status, due_date, invoice_date, currency
 * @param {{ asOf?: number, baseCurrency?: string }} [opts]
 */
function receivablesPosition(invoices, { asOf = Date.now(), baseCurrency = 'INR' } = {}) {
  const today = startOfUtcDay(asOf);
  const incomplete = [];
  const undated = [];
  let assumedCurrencyRows = 0;
  const usable = [];
  for (const r of (invoices || []).filter(Boolean)) {
    if (amountMissing(r.invoice_amount) || (r.payment_amount != null && r.payment_amount !== '' && !Number.isFinite(Number(r.payment_amount)))) {
      incomplete.push({ id: r.id || null, customer: r.customer_name || null, invoice_number: r.invoice_number || null, reason: amountMissing(r.invoice_amount) ? 'invoice amount missing or not a number' : 'payment amount not a number' });
    } else usable.push(r);
  }
  const { kept, duplicates, conflicts } = dedupe(usable);
  const bills = [];
  const customers = new Map();
  for (const r of kept) {
    const b = rowBalanceMilli(r);
    if (b.kind === 'void') continue;
    if (!String(r.currency || '').trim()) assumedCurrencyRows += 1;
    const currency = String(r.currency || baseCurrency).trim().toUpperCase();
    const name = String(r.customer_name || '').replace(/\s+/g, ' ').trim() || 'Unnamed customer';
    const ckey = `${customerIdentity(r)}|${currency}`;
    const c = customers.get(ckey) || { customer: name, customer_id: r.customer_id || null, currency, owedP: 0, overdueP: 0, undatedP: 0, creditP: 0, invoices: 0, oldestDaysOverdue: 0 };
    // A due date that is present but unreadable is NOT replaced by the invoice
    // date: that would invent a deadline. Overdue is then unknown.
    const dueRaw = r.due_date != null && String(r.due_date).trim() !== '' ? r.due_date : null;
    const due = dueRaw != null ? dayOf(dueRaw) : dayOf(r.invoice_date);
    const dateUnknown = b.owedP > 0 && due == null;
    const daysOverdue = b.owedP > 0 && due != null && due < today ? Math.floor((today - due) / DAY) : 0;
    if (dateUnknown) undated.push({ id: r.id || null, customer: name, invoice_number: r.invoice_number || null, currency, open_amount: fromPaise(b.owedP), due_date_as_recorded: dueRaw ?? r.invoice_date ?? null });
    if (b.owedP > 0) {
      c.owedP += b.owedP;
      c.invoices += 1;
      if (daysOverdue > 0) c.overdueP += b.owedP;
      if (dateUnknown) c.undatedP += b.owedP;
      c.oldestDaysOverdue = Math.max(c.oldestDaysOverdue, daysOverdue);
      bills.push({
        id: r.id || null, customer: name, invoice_number: r.invoice_number || null, currency,
        invoice_amount: Number(r.invoice_amount) || 0, paid_amount: Math.max(Number(r.payment_amount) || 0, 0),
        open_amount: fromPaise(b.owedP), due_date: r.due_date || null, days_overdue: dateUnknown ? null : daysOverdue, status: r.payment_status || null,
        customer_phone: r.customer_phone || null,
      });
    }
    c.creditP += b.creditP;
    customers.set(ckey, c);
  }

  const byCurrency = {};
  const customerRows = [];
  for (const c of customers.values()) {
    // A customer's own credit settles their own bills first: oldest overdue
    // first is how it would be allocated, so it reduces overdue before current.
    const appliedP = Math.min(c.creditP, c.owedP);
    const appliedToOverdueP = Math.min(appliedP, c.overdueP);
    const netP = c.owedP - appliedP;
    const netOverdueP = c.overdueP - appliedToOverdueP;
    const unappliedP = c.creditP - appliedP;
    // Owed but with an unreadable due date: neither overdue nor "not yet due".
    const netUndatedP = Math.min(c.undatedP, netP - netOverdueP);
    const notYetDueP = netP - netOverdueP - netUndatedP;
    const t = byCurrency[c.currency] ||= { grossOpenP: 0, creditAppliedP: 0, outstandingP: 0, overdueP: 0, notYetDueP: 0, undatedP: 0, owedToCustomersP: 0, openInvoices: 0, overdueInvoices: 0, customersOwing: 0 };
    t.grossOpenP += c.owedP; t.creditAppliedP += appliedP; t.outstandingP += netP; t.overdueP += netOverdueP; t.owedToCustomersP += unappliedP;
    t.notYetDueP += notYetDueP; t.undatedP += netUndatedP;
    t.openInvoices += c.invoices; if (netP > 0) t.customersOwing += 1;
    if (c.owedP > 0 || c.creditP > 0) {
      customerRows.push({
        customer: c.customer, customer_id: c.customer_id, currency: c.currency, open_invoices: c.invoices,
        gross_open: fromPaise(c.owedP), credit_applied: fromPaise(appliedP), outstanding: fromPaise(netP),
        overdue: fromPaise(netOverdueP), not_yet_due: fromPaise(notYetDueP), overdue_unknown: fromPaise(netUndatedP),
        unapplied_credit: fromPaise(unappliedP), oldest_days_overdue: c.oldestDaysOverdue,
      });
    }
  }
  for (const b of bills) if (b.days_overdue > 0) byCurrency[b.currency].overdueInvoices += 1;
  customerRows.sort((a, b) => b.outstanding - a.outstanding || b.overdue - a.overdue || a.customer.localeCompare(b.customer));
  bills.sort((a, b) => (b.days_overdue ?? 0) - (a.days_overdue ?? 0) || b.open_amount - a.open_amount);

  const totals = {};
  for (const [cur, t] of Object.entries(byCurrency)) {
    totals[cur] = {
      outstanding: fromPaise(t.outstandingP), overdue: fromPaise(t.overdueP), not_yet_due: fromPaise(t.notYetDueP), overdue_unknown: fromPaise(t.undatedP), gross_open: fromPaise(t.grossOpenP),
      credit_applied: fromPaise(t.creditAppliedP), owed_to_customers: fromPaise(t.owedToCustomersP),
      open_invoices: t.openInvoices, overdue_invoices: t.overdueInvoices, customers_owing: t.customersOwing,
    };
  }
  const currencies = Object.keys(totals);
  return {
    currencies,
    singleCurrency: currencies.length <= 1 ? (currencies[0] || String(baseCurrency).toUpperCase()) : null,
    totals,
    customers: customerRows,
    bills,
    duplicates,
    conflicts,
    incomplete,
    undated,
    assumed_currency_rows: assumedCurrencyRows,
  };
}

module.exports = { receivablesPosition, rowBalance, customerKey, customerIdentity, dayOf };

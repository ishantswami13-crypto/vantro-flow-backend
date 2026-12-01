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
// Pure: callers pass rows already scoped to one tenant. Nothing here touches
// a database or the network.

const DAY = 86_400_000;
const VOID = new Set(['cancelled', 'canceled', 'void', 'voided', 'written off', 'write off', 'reversed', 'deleted']);

const toPaise = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
};
const fromPaise = (p) => p / 100;
const statusOf = (s) => String(s || '').trim().toLowerCase();
const customerKey = (name) => String(name || '').toLowerCase().replace(/[^a-z0-9ऀ-ॿ]+/g, ' ').trim();
const numberKey = (n) => String(n || '').toUpperCase().replace(/\s+/g, '').trim();

function startOfUtcDay(ms) {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}
function dayOf(value) {
  if (!value) return null;
  const s = String(value);
  const t = Date.parse(s.length === 10 ? `${s}T00:00:00Z` : s);
  return Number.isNaN(t) ? null : startOfUtcDay(t);
}

/**
 * One row's effect on the ledger, in paise.
 * { kind: 'void'|'paid'|'open'|'credit', owedP, creditP }
 */
function rowBalance(inv) {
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

/** Collapse duplicate copies of one bill (see rules above). */
function dedupe(rows) {
  const groups = new Map();
  const singles = [];
  for (const r of rows) {
    const num = numberKey(r.invoice_number);
    if (!num) { singles.push(r); continue; }
    const key = `${customerKey(r.customer_name)}|${num}|${String(r.currency || '').toUpperCase()}`;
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
    const best = [...copies].sort((a, b) => rowBalance(a).owedP - rowBalance(b).owedP)[0];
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
  const { kept, duplicates, conflicts } = dedupe((invoices || []).filter(Boolean));
  const bills = [];
  const customers = new Map();
  for (const r of kept) {
    const b = rowBalance(r);
    if (b.kind === 'void') continue;
    const currency = String(r.currency || baseCurrency).toUpperCase();
    const name = String(r.customer_name || '').replace(/\s+/g, ' ').trim() || 'Unnamed customer';
    const ckey = `${customerKey(name)}|${currency}`;
    const c = customers.get(ckey) || { customer: name, currency, owedP: 0, overdueP: 0, creditP: 0, invoices: 0, oldestDaysOverdue: 0 };
    const due = dayOf(r.due_date) ?? dayOf(r.invoice_date);
    const daysOverdue = b.owedP > 0 && due != null && due < today ? Math.floor((today - due) / DAY) : 0;
    if (b.owedP > 0) {
      c.owedP += b.owedP;
      c.invoices += 1;
      if (daysOverdue > 0) c.overdueP += b.owedP;
      c.oldestDaysOverdue = Math.max(c.oldestDaysOverdue, daysOverdue);
      bills.push({
        id: r.id || null, customer: name, invoice_number: r.invoice_number || null, currency,
        invoice_amount: Number(r.invoice_amount) || 0, paid_amount: Math.max(Number(r.payment_amount) || 0, 0),
        open_amount: fromPaise(b.owedP), due_date: r.due_date || null, days_overdue: daysOverdue, status: r.payment_status || null,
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
    const t = byCurrency[c.currency] ||= { grossOpenP: 0, creditAppliedP: 0, outstandingP: 0, overdueP: 0, owedToCustomersP: 0, openInvoices: 0, overdueInvoices: 0, customersOwing: 0 };
    t.grossOpenP += c.owedP; t.creditAppliedP += appliedP; t.outstandingP += netP; t.overdueP += netOverdueP; t.owedToCustomersP += unappliedP;
    t.openInvoices += c.invoices; if (netP > 0) t.customersOwing += 1;
    if (c.owedP > 0 || c.creditP > 0) {
      customerRows.push({
        customer: c.customer, currency: c.currency, open_invoices: c.invoices,
        gross_open: fromPaise(c.owedP), credit_applied: fromPaise(appliedP), outstanding: fromPaise(netP),
        overdue: fromPaise(netOverdueP), unapplied_credit: fromPaise(unappliedP), oldest_days_overdue: c.oldestDaysOverdue,
      });
    }
  }
  for (const b of bills) if (b.days_overdue > 0) byCurrency[b.currency].overdueInvoices += 1;
  customerRows.sort((a, b) => b.outstanding - a.outstanding || b.overdue - a.overdue || a.customer.localeCompare(b.customer));
  bills.sort((a, b) => b.days_overdue - a.days_overdue || b.open_amount - a.open_amount);

  const totals = {};
  for (const [cur, t] of Object.entries(byCurrency)) {
    totals[cur] = {
      outstanding: fromPaise(t.outstandingP), overdue: fromPaise(t.overdueP), gross_open: fromPaise(t.grossOpenP),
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
  };
}

module.exports = { receivablesPosition, rowBalance, customerKey };

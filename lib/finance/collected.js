'use strict';
// lib/finance/collected.js — F13: how much cash customers actually paid us,
// per currency. The companion of lib/finance/receivables.js (what is still
// owed); every surface that says "collected", "recovered" or "cash in from
// invoices" reads it from here.
//
// Rules (deterministic, same vocabulary as the receivables contract):
//   - Cash is what was received: payment_amount when it is recorded. A bill
//     marked Paid with no payment_amount was paid in full (invoice_amount).
//     A bill marked Paid with a smaller payment_amount collected that smaller
//     amount (the rest was a discount or write-off, not cash).
//   - Part-paid and open bills collected their payment_amount, if any.
//   - Cancelled/void bills and credit notes (negative amounts) are not cash in.
//   - A status word nobody reviewed is left out and listed (unrecognized).
//   - One bill imported twice counts once. Copies that disagree count the
//     copy with the LEAST cash collected (never overstating cash) and are
//     listed under conflicts.
//   - A date window applies to payment_date. A payment with no readable
//     payment date is left out of a windowed total and listed (undated);
//     an ambiguous date such as 03/04/2026 is unreadable on purpose.
//   - Currencies are never added together. A row with no currency counts in
//     the base currency and is counted in assumed_currency_rows.
//   - Money is added in integer thousandths (exact for JPY, INR, KWD).
//
// Pure: callers pass rows already scoped to one tenant.

const { canonicalStatus } = require('./statusVocabulary');
const { customerIdentity, dayOf, toMilli, fromMilli } = require('./receivables');

const DAY = 86_400_000;
const numberKey = (n) => String(n || '').normalize('NFKC').toUpperCase().replace(/\s+/g, '').trim();
const amountMissing = (v) => v == null || (typeof v === 'string' && v.trim() === '') || !Number.isFinite(Number(v));

/** Cash collected on one row, in thousandths. { kind, milli } */
function rowCollectedMilli(r) {
  const status = canonicalStatus(r.payment_status);
  if (status === null) return { kind: 'unrecognized', milli: 0 };
  if (status === 'void') return { kind: 'void', milli: 0 };
  const paidRecorded = !amountMissing(r.payment_amount) && Number(r.payment_amount) > 0;
  if (!amountMissing(r.invoice_amount) && Number(r.invoice_amount) < 0) return { kind: 'credit', milli: 0 };
  if (status === 'paid') {
    if (paidRecorded) return { kind: 'collected', milli: toMilli(r.payment_amount) };
    if (amountMissing(r.invoice_amount)) return { kind: 'incomplete', milli: 0 };
    return { kind: 'collected', milli: toMilli(r.invoice_amount) };
  }
  return paidRecorded ? { kind: 'collected', milli: toMilli(r.payment_amount) } : { kind: 'none', milli: 0 };
}

function collapseDuplicates(rows) {
  const groups = new Map();
  const kept = [];
  for (const r of rows) {
    const num = numberKey(r.invoice_number);
    if (!num) { kept.push(r); continue; }
    const key = `${customerIdentity(r)}|${num}|${String(r.currency || '').toUpperCase()}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  const duplicates = [];
  const conflicts = [];
  for (const copies of groups.values()) {
    if (copies.length === 1) { kept.push(copies[0]); continue; }
    const sig = (r) => `${toMilli(r.invoice_amount)}|${toMilli(r.payment_amount)}|${canonicalStatus(r.payment_status)}|${dayOf(r.payment_date)}`;
    const least = [...copies].sort((a, b) => rowCollectedMilli(a).milli - rowCollectedMilli(b).milli)[0];
    kept.push(least);
    const entry = { customer: copies[0].customer_name, invoice_number: copies[0].invoice_number, copies: copies.length, kept_id: least.id || null };
    if (new Set(copies.map(sig)).size === 1) duplicates.push(entry);
    else conflicts.push({ ...entry, collected: copies.map((r) => fromMilli(rowCollectedMilli(r).milli)) });
  }
  return { kept, duplicates, conflicts };
}

/**
 * Cash collected per currency.
 * @param {Array<object>} rows invoices (customer_name, invoice_number, invoice_amount,
 *   payment_amount, payment_status, payment_date, currency)
 * @param {{ baseCurrency?: string, from?: string|Date, to?: string|Date }} [opts]
 *   from/to are inclusive calendar days applied to payment_date.
 */
function collectedCash(rows, { baseCurrency = 'INR', from = null, to = null } = {}) {
  const base = String(baseCurrency || 'INR').toUpperCase();
  const fromDay = from == null ? null : dayOf(from);
  const toDay = to == null ? null : dayOf(to);
  if ((from != null && fromDay == null) || (to != null && toDay == null)) throw new Error('collectedCash: from/to must be unambiguous dates (YYYY-MM-DD)');
  const windowed = fromDay != null || toDay != null;

  const { kept, duplicates, conflicts } = collapseDuplicates(rows || []);
  const milli = new Map();
  const payments = new Map();
  const undated = [];
  const unrecognized = [];
  const incomplete = [];
  let assumed = 0;
  for (const r of kept) {
    const c = rowCollectedMilli(r);
    if (c.kind === 'unrecognized') { unrecognized.push({ id: r.id || null, invoice_number: r.invoice_number || null, status: r.payment_status }); continue; }
    if (c.kind === 'incomplete') { incomplete.push({ id: r.id || null, invoice_number: r.invoice_number || null }); continue; }
    if (c.milli <= 0) continue;
    if (windowed) {
      const d = dayOf(r.payment_date);
      if (d == null) { undated.push({ id: r.id || null, invoice_number: r.invoice_number || null, payment_date: r.payment_date ?? null }); continue; }
      if ((fromDay != null && d < fromDay) || (toDay != null && d > toDay)) continue;
    }
    let cur = String(r.currency || '').trim().toUpperCase();
    if (!cur) { cur = base; assumed += 1; }
    milli.set(cur, (milli.get(cur) || 0) + c.milli);
    payments.set(cur, (payments.get(cur) || 0) + 1);
  }
  const byCurrency = {};
  for (const [cur, m] of [...milli.entries()].sort((a, b) => a[0].localeCompare(b[0]))) byCurrency[cur] = { collected: fromMilli(m), payments: payments.get(cur) };
  const currencies = Object.keys(byCurrency);
  return {
    base_currency: base,
    window: windowed ? { from: fromDay == null ? null : new Date(fromDay).toISOString().slice(0, 10), to: toDay == null ? null : new Date(toDay).toISOString().slice(0, 10) } : null,
    by_currency: byCurrency,
    currencies,
    // The base-currency figure a single-number screen may show; other
    // currencies are listed beside it, never added to it.
    base_collected: byCurrency[base]?.collected || 0,
    other_currencies: currencies.filter((c) => c !== base).map((c) => ({ currency: c, collected: byCurrency[c].collected, payments: byCurrency[c].payments })),
    duplicates, conflicts, undated, unrecognized, incomplete,
    assumed_currency_rows: assumed,
  };
}

/**
 * Cash each row contributes, for per-row stores such as analytics facts.
 * Same rules as collectedCash (no window): a dropped duplicate copy, a void
 * bill, a credit note or an unreviewed status contributes 0.
 * @returns {Map<string, number>} row id -> amount collected (only rows that count)
 */
function collectedByRow(rows) {
  const { kept } = collapseDuplicates(rows || []);
  const out = new Map();
  for (const r of kept) {
    const c = rowCollectedMilli(r);
    if (c.kind === 'collected' && c.milli > 0 && r.id != null) out.set(String(r.id), fromMilli(c.milli));
  }
  return out;
}

/** "₹1,20,000; USD 2,500": base currency first, one entry per currency, or the zero amount. */
function collectedText(result) {
  const { money } = require('./openBills');
  const order = [...result.currencies].sort((a, b) => (a === result.base_currency ? -1 : b === result.base_currency ? 1 : a.localeCompare(b)));
  const parts = order.map((c) => money(result.by_currency[c].collected, c));
  return parts.length ? parts.join('; ') : money(0, result.base_currency);
}

/** Days ago → YYYY-MM-DD (UTC), for windows such as "last 90 days". */
function daysAgo(n, now = Date.now()) {
  const d = new Date(now - n * DAY);
  return d.toISOString().slice(0, 10);
}

/**
 * Collections forecast from the last 90 days of cash actually received,
 * per currency. Replaces sums that mixed currencies and divided an all-time
 * total by 90.
 */
function collectionsForecast(rows, { baseCurrency = 'INR', days = 30, now = Date.now() } = {}) {
  const window = collectedCash(rows, { baseCurrency, from: daysAgo(89, now), to: daysAgo(0, now) });
  const per = window.currencies.map((cur) => {
    const total = window.by_currency[cur].collected;
    const avgDaily = Math.round((total / 90) * 1000) / 1000;
    return {
      currency: cur,
      collected_last_90_days: total,
      avg_daily_collections: avgDaily,
      pessimistic: Math.round(avgDaily * 0.5 * days),
      expected: Math.round(avgDaily * 0.8 * days),
      optimistic: Math.round(avgDaily * 0.95 * days),
    };
  });
  return { days, basis: 'cash received in the last 90 days, per currency (lib/finance/collected.js)', per_currency: per, window, notes: notesFor(window) };
}

function notesFor(r) {
  const notes = [];
  if (r.currencies.length > 1) notes.push(`Several currencies (${r.currencies.join(', ')}): each is reported separately and never added together.`);
  if (r.duplicates.length) notes.push(`${r.duplicates.length} payment(s) were imported more than once and are counted once.`);
  if (r.conflicts.length) notes.push(`${r.conflicts.length} bill(s) have copies that disagree; the smallest collected amount was used.`);
  if (r.undated.length) notes.push(`${r.undated.length} payment(s) have no readable payment date and are left out of this period.`);
  if (r.unrecognized.length) notes.push(`${r.unrecognized.length} row(s) have a status Starlane does not understand and are left out.`);
  if (r.assumed_currency_rows) notes.push(`${r.assumed_currency_rows} payment(s) have no currency and were counted as ${r.base_currency}.`);
  return notes;
}

module.exports = { collectedCash, collectedByRow, collectedText, collectionsForecast, notesFor, rowCollectedMilli, daysAgo };

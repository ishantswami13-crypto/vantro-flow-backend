'use strict';
// Row-shaped open bills and a per-currency headline, both from the
// receivables contract (./receivables.js). For older screens that work on
// invoice rows: they get the contract's verdict (cancelled and unreviewed
// statuses out, duplicate imports once, part-payments taken off, credits not
// allocated) without each re-deriving it, and they never add currencies.

const { receivablesPosition } = require('./receivables');

/**
 * rows: invoice rows (any extra columns are carried through).
 * Returns one row per open bill: invoice_amount is the amount still open,
 * days_overdue comes from an unambiguous due date (0 and overdue_unknown=true
 * when the date cannot be read).
 */
function openBills(rows, opts = {}) {
  const list = rows || [];
  const byId = new Map(list.map((r) => [String(r.id), r]));
  const pos = receivablesPosition(list, opts);
  const bills = pos.bills.map((b) => ({
    ...byId.get(String(b.id)),
    invoice_amount: b.open_amount,
    currency: b.currency,
    days_overdue: b.days_overdue == null ? 0 : b.days_overdue,
    overdue_unknown: b.days_overdue == null,
  }));
  return { bills, position: pos };
}

function money(v, cur) {
  const n = Math.round(Number(v) || 0);
  return !cur || cur === 'INR' ? `₹${n.toLocaleString('en-IN')}` : `${cur} ${n.toLocaleString('en-US')}`;
}

/**
 * Per-currency headline. `outstanding`/`overdue` are numbers only when every
 * open bill is in one currency; otherwise null, and `text` lists each currency.
 */
function headline(rows, opts = {}) {
  const { position } = openBills(rows, opts);
  const cur = position.singleCurrency;
  const per = Object.entries(position.totals).filter(([, t]) => t.gross_open || t.unallocated_credits);
  // Separate amounts per currency ("₹1,00,000; USD 2,500"), never one sum.
  const line = (field) => per.filter(([, t]) => t[field]).map(([c, t]) => money(t[field], c)).join('; ') || money(0, cur || opts.baseCurrency || 'INR');
  return {
    currencies: position.currencies,
    singleCurrency: cur,
    outstanding: cur ? position.totals[cur].net_outstanding : null,
    gross_open: cur ? position.totals[cur].gross_open : null,
    overdue: cur ? position.totals[cur].overdue : null,
    unallocated_credits: cur ? position.totals[cur].unallocated_credits : null,
    text: {
      outstanding: line('net_outstanding'),
      overdue: line('overdue'),
      credits: per.some(([, t]) => t.unallocated_credits) ? line('unallocated_credits') : '',
    },
    excluded: position.duplicates.length + position.conflicts.length + position.incomplete.length + position.unrecognized_statuses.length,
  };
}

/**
 * The currency a single-number screen should show: the only one, else INR
 * when present, else the one with most open bills. Bills in other currencies
 * are returned separately so the screen can list them, never add them.
 */
function splitByPrimary(bills, preferred = 'INR') {
  const counts = new Map();
  for (const b of bills) counts.set(b.currency, (counts.get(b.currency) || 0) + 1);
  const primary = counts.size <= 1 ? ([...counts.keys()][0] || preferred) : counts.has(preferred) ? preferred : [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
  return { primary, bills: bills.filter((b) => b.currency === primary), others: bills.filter((b) => b.currency !== primary) };
}

module.exports = { openBills, headline, money, splitByPrimary };

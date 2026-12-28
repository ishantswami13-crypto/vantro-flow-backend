'use strict';
// lib/domain/modelInventory/vintage.js — loans by the quarter they were given
// in, and the share of each that had gone bad after 3, 6 and 12 months. A new
// cohort that turns bad faster is hidden inside an older book, and a young loan
// has had no time to go bad. Also how long before that an early warning came.
// Pure functions.

const { zShared } = require('./chance');

const AGES = [3, 6, 12], MIN_LOANS = 100, KEEP = 8, FASTER = 1.25;
const pc = (x) => `${(x * 100).toFixed(1)}%`;
const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const quarter = (iso) => `${iso.slice(0, 4)}-${Math.floor((Number(iso.slice(5, 7)) - 1) / 3)}`;
const called = (k) => { const [y, q] = k.split('-').map(Number); return `${MONTH[q * 3]} to ${MONTH[q * 3 + 2]} ${y}`; };

/** Months after a date, as text that sorts like a date. Kept per value, because a file holds few different days. */
function adder(addMonths) { const seen = new Map(); return (iso, n) => { const k = `${iso}+${n}`; let v = seen.get(k); if (!v) seen.set(k, v = addMonths(iso, n)); return v; }; }

/** { rows: [{ name, loans, bad: [share or null for each age] }], ages, why, state }. `loans` is [{ on, bad_on }]. */
function byQuarter(loans, dataTo, addMonths) {
  const add = adder(addMonths), by = new Map();
  for (const l of loans) {
    if (l.on > dataTo) continue;
    const k = quarter(l.on);
    if (!by.has(k)) by.set(k, { k, last: l.on, loans: 0, bad: AGES.map(() => 0) });
    const c = by.get(k);
    c.loans++; if (l.on > c.last) c.last = l.on;
    if (l.bad_on && l.bad_on <= dataTo) AGES.forEach((a, i) => { if (l.bad_on <= add(l.on, a)) c.bad[i]++; });
  }
  const all = [...by.values()].sort((a, b) => a.k.localeCompare(b.k)).filter((c) => c.loans >= MIN_LOANS), old = (c, a) => add(c.last, a) <= dataTo;
  const rows = all.slice(-KEEP).map((c) => ({ name: called(c.k), loans: c.loans, bad: AGES.map((a, i) => (old(c, a) ? Math.round((c.bad[i] / c.loans) * 1e4) / 1e4 : null)) }));
  const why = [], z = zShared(AGES.length);
  AGES.forEach((a, i) => {
    const ripe = all.filter((c) => old(c, a)), now = ripe.at(-1), before = ripe.slice(0, -1);
    if (!before.length) return;
    const n = before.reduce((t, c) => t + c.loans, 0), was = before.reduce((t, c) => t + c.bad[i], 0) / n, is = now.bad[i] / now.loans;
    if (now.bad[i] >= 10 && is >= was * FASTER && is - was > z * Math.sqrt((is * (1 - is)) / now.loans + (was * (1 - was)) / n)) why.push(`Loans given from ${called(now.k)} go bad faster: ${pc(is)} within ${a} months, against ${pc(was)} of those given before.`);
  });
  return { ages: AGES, rows, why: why.slice(-1) };
}

/** How long before a loan went bad the warning came: { bads, before, share, days } or null. */
function notice(loans) {
  const bads = loans.filter((l) => l.bad_on), days = bads.filter((l) => l.warned_on && l.warned_on < l.bad_on).map((l) => (Date.parse(l.bad_on) - Date.parse(l.warned_on)) / 864e5).sort((a, b) => a - b);
  return bads.length ? { bads: bads.length, before: days.length, share: Math.round((days.length / bads.length) * 1e4) / 1e4, days: days.length ? days[Math.floor((days.length - 1) / 2)] : null } : null;
}

module.exports = { byQuarter, notice, AGES, MIN_LOANS };

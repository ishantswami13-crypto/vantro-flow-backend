'use strict';
// lib/domain/modelInventory/deep/rupees.js — amounts of money in a lender's
// file. Some systems write 2.5 for two and a half lakh, so the unit is read
// from the heading, or a person says it. Shared by the deep tests.

const { toNumber } = require('./caseFile');

const UNITS = { 'Rs crore': 1e7, 'Rs million': 1e6, 'Rs lakh': 1e5, 'Rs thousand': 1e3, Rs: 1 };
// No loan is this small in rupees. Half the amounts under it means that another unit is likely.
const SMALL = 1000;

const grp = (x, d) => x.toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d });
/** Rupees → "Rs 43.6 crore". An amount that rounds up to the next unit is said in that unit. */
const money = (rs, places = 1) => { const a = Math.abs(rs), s = rs < 0 && a >= 0.5 ? '-' : '', near = 1 - 0.5 / (100 * 10 ** places); return a >= near * 1e7 ? `${s}Rs ${grp(a / 1e7, places)} crore` : a >= near * 1e5 ? `${s}Rs ${grp(a / 1e5, places)} lakh` : `${s}Rs ${grp(a, 0)}`; };
/** The unit that a heading names, or null. */
const guessUnit = (h) => { const w = String(h || '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/[^a-z0-9]+/g, ' '); return /\b(cr|crs|crore|crores)\b/.test(w) ? 'Rs crore' : /\b(lakh|lakhs|lac|lacs)\b/.test(w) ? 'Rs lakh' : /\b(mn|mln|mio|millions?)\b/.test(w) ? 'Rs million' : /\b(thousands?|000s?|k)\b/.test(w) ? 'Rs thousand' : /\b(rs|inr|rupees)\b/.test(w) ? 'Rs' : null; };

const nothing = (v) => /^([-–]*|na|n\/a|#n\/a|nan|null|none|nil)$/i.test(v);
/** "Rs. 2,50,000/-" is an amount too. */
const amountOf = (v) => { const s = String(v).trim(); return nothing(s) ? null : toNumber(s.replace(/\s*\/\s*-?$/, '')); };
/** The middle amount of a column as it is written, or null. */
function middle(values) { const x = values.map(amountOf).filter((v) => v !== null && v > 0).sort((a, b) => a - b); return x.length ? x[Math.floor(x.length / 2)] : null; }

/** What the screen asks about the amount column: { unit, sizes } or null. The unit is empty when only a person can say it. */
function askUnit(values, name) {
  const m = middle(values), said = guessUnit(name);
  if (m === null) return null;
  return { unit: said || (m >= SMALL ? 'Rs' : null), sizes: Object.entries(UNITS).map(([unit, u]) => ({ unit, text: money(m * u) })) };
}

/** The question for every column that a person may choose as the amount. */
const askAll = (f) => Object.fromEntries(f.headings.map((h) => [h, askUnit(f.col(h), h)]).filter(([, a]) => a));

/** Amounts in rupees, NaN where the cell is empty. { values, unit, empty } or { error }. */
function readAmounts(values, name, unit) {
  if (unit && !UNITS[unit]) return { error: 'The unit of the amount must be Rs crore, Rs million, Rs lakh, Rs thousand or Rs.' };
  const found = unit || askUnit(values, name)?.unit;
  const out = new Float64Array(values.length); let empty = 0;
  for (let i = 0; i < values.length; i++) {
    const s = String(values[i]).trim(), x = amountOf(s);
    if (x === null) { if (!nothing(s)) return { error: `Row ${i + 1}: "${name}" does not hold an amount that Halvor can read. Write it as a plain number.` }; out[i] = NaN; empty++; continue; }
    out[i] = x * (UNITS[found] || 1);
  }
  if (!found && empty < values.length) return { error: `Say if "${name}" is in Rs, thousands, lakh, millions or crore. Its middle amount is ${middle(values).toLocaleString('en-IN')}, which is small for a loan in rupees.`, ask_unit: true };
  return { values: out, unit: found || 'Rs', empty };
}

module.exports = { UNITS, money, guessUnit, askUnit, askAll, readAmounts };

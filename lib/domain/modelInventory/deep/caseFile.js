'use strict';
// lib/domain/modelInventory/deep/caseFile.js — reads a lender's CSV export for
// the deep tests (score replay, weak spots, vendor re-test, provisions).
// Nothing is guessed in silence: codes that look like a blank are shown for the
// person to confirm, dates are read day first and an unclear one is refused,
// and a file that seems to hold names or identity numbers is turned away.
// Pure functions, no database. Error texts never repeat what a cell holds.

const { openCsv } = require('../performance');

const MAX_ROWS = 300_000, MAX_COLS = 200, SAMPLE = 2000;

// Whole words in a heading that point to a person.
const PERSON = [
  [/\b(aadhaar|aadhar|adhaar|uidai)\b/, 'Aadhaar numbers'], [/\b(voter ?id|epic (no|number)|passport|driving licen[cs]e|dl (no|number))\b/, 'identity numbers'], [/\b(pan|pan no|pan number|pancard)\b/, 'PAN'], [/\b(phone|mobile|msisdn|whatsapp|contact no|contact number)\b/, 'phone numbers'],
  [/\b(e ?mail)\b/, 'email addresses'], [/\b(dob|date of birth|birth date)\b/, 'dates of birth'], [/\b(address|addr)\b/, 'addresses'],
  [/\b(customer|cust|applicant|borrower|client|first|last|middle|full|father|fathers|mother|spouse|guarantor|co applicant|nominee|member) ?(names?|nm)\b/, 'names'], [/\bnames? of (the )?(customer|cust|applicant|borrower|client|guarantor|member)\b/, 'names'], [/^names?$/, 'names'], [/\b(account no|account number|bank account|ifsc)\b/, 'bank accounts'],
];
const words = (h) => h.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const D5 = [[0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 2, 3, 4, 0, 6, 7, 8, 9, 5], [2, 3, 4, 0, 1, 7, 8, 9, 5, 6], [3, 4, 0, 1, 2, 8, 9, 5, 6, 7], [4, 0, 1, 2, 3, 9, 5, 6, 7, 8], [5, 9, 8, 7, 6, 0, 4, 3, 2, 1], [6, 5, 9, 8, 7, 1, 0, 4, 3, 2], [7, 6, 5, 9, 8, 2, 1, 0, 4, 3], [8, 7, 6, 5, 9, 3, 2, 1, 0, 4], [9, 8, 7, 6, 5, 4, 3, 2, 1, 0]];
const P5 = [[0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 5, 7, 6, 2, 8, 3, 0, 9, 4], [5, 8, 0, 3, 7, 9, 6, 1, 4, 2], [8, 9, 1, 6, 0, 4, 3, 5, 2, 7], [9, 4, 5, 3, 1, 2, 6, 8, 7, 0], [4, 2, 8, 6, 5, 7, 3, 9, 0, 1], [2, 7, 9, 3, 8, 0, 6, 4, 1, 5], [7, 0, 4, 6, 9, 1, 3, 2, 5, 8]];
/** The check digit every Aadhaar number carries. One random number in ten passes, so it is only counted over many. */
const aadhaar = (v) => { const s = v.replace(/[ -]/g, ''); if (!/^[2-9]\d{11}$/.test(s)) return false; let c = 0; for (let i = 0; i < 12; i++) c = D5[c][P5[i % 8][Number(s[11 - i])]]; return c === 0; };

function personal(headings, sample) {
  for (let i = 0; i < headings.length; i++) {
    const w = words(headings[i]);
    const hit = PERSON.find(([re]) => re.test(w));
    if (hit) return { column: headings[i], what: hit[1] };
    const v = sample.map((r) => (r[i] || '').trim()).filter(Boolean);
    if (v.length < 5) continue;
    const share = (f) => v.filter(f).length / v.length;
    // "Borrower" can head a kind of borrower too, so what is in the cells decides.
    if (/^(applicant|borrower|customer|client|nominee|guarantor)$/.test(w) && share((x) => /^[\p{L}.' -]+$/u.test(x) && /\S\s+\S/.test(x)) > 0.5 && new Set(v.map((x) => x.toLowerCase())).size > v.length / 2) return { column: headings[i], what: 'names' };
    if (share((x) => /^[A-Z]{3}[ABCFGHJLPT][A-Z]\d{4}[A-Z]$/i.test(x)) > 0.3) return { column: headings[i], what: 'PAN' };
    if (share(aadhaar) > 0.4) return { column: headings[i], what: 'Aadhaar numbers' };
    if (share((x) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x)) > 0.3) return { column: headings[i], what: 'email addresses' };
    // Loan numbers can be ten digits too, but they do not start with three different digits.
    if (share((x) => /^(\+?91[ -]?)?[6-9]\d{9}$/.test(x)) > 0.9 && new Set(v.map((x) => x.replace(/^\+?91[ -]?(?=\d{10}$)/, '')[0])).size >= 3) return { column: headings[i], what: 'phone numbers' };
  }
  return null;
}

/** Excel exports often carry a title above the headings. Lines at the top with one filled cell, or not half the cells of the line below, are left out, and how many is said. */
function pastTitle(buffer) {
  const lines = [];
  for (let at = 0; at < buffer.length && lines.length < 12;) { let end = buffer.indexOf(10, at); if (end < 0) end = buffer.length; lines.push({ at, text: buffer.toString('utf8', at, end).replace(/\r$/, '') }); at = end + 1; }
  const split = (t, c) => t.replace(/"[^"]*"/g, 'x').split(c);
  const sep = [',', ';', '\t'].map((c) => [c, Math.max(0, ...lines.map((l) => split(l.text, c).length))]).sort((a, b) => b[1] - a[1])[0][0];
  const size = lines.map((l) => { const c = split(l.text, sep); return { cells: c.length, full: c.filter((v) => v.trim()).length }; });
  for (let i = 0; i < Math.min(6, lines.length - 1); i++) if (size[i].full > 1 && size[i].cells > (size.slice(i + 1).find((x) => x.full)?.cells ?? 0) / 2) return { buffer: buffer.subarray(lines[i].at), skipped: i };
  return { buffer, skipped: 0 };
}

/**
 * { headings, count, skipped, col(name) → array of trimmed text, has(name), sha? } or { error }.
 * `label` names the file in error texts when a test takes more than one.
 */
function openCases(whole, { label = 'The file', minRows = 1 } = {}) {
  if (whole.length > 3 && whole[0] === 0x50 && whole[1] === 0x4b) return { error: `${label} is an Excel file. Save the sheet as CSV and choose that.` };
  if (whole.includes(0)) return { error: `${label} is not a plain CSV file. Save it as "CSV UTF-8" and try again.` };
  const { buffer, skipped } = pastTitle(whole), { headings, rows } = openCsv(buffer);
  const say = (s) => ({ error: `${label}${s}` });
  if (headings.length < 2) return say(' needs a first line with column names, separated by commas.');
  if (headings.length > MAX_COLS) return say(` has more than ${MAX_COLS} columns.`);
  const low = headings.map((h) => h.toLowerCase());
  if (low.some((h) => !h)) return say(' has a column without a name in its first line.');
  const twice = low.findIndex((h, i) => low.indexOf(h) !== i);
  if (twice >= 0) return say(` has two columns named "${headings[twice].slice(0, 60)}".`);
  const cols = headings.map(() => []);
  let n = 0;
  const first = [];
  for (const r of rows) {
    if (r.every((c) => !c.trim())) continue;
    if (++n > MAX_ROWS) return say(` has more than ${MAX_ROWS.toLocaleString('en-IN')} rows. Split it by period.`);
    if (r.length !== headings.length) return say(`: row ${n} has ${r.length} columns and the first line has ${headings.length}.`);
    for (let i = 0; i < headings.length; i++) cols[i].push(r[i].trim());
    if (first.length < SAMPLE) first.push(r);
  }
  const p = personal(headings, first);
  if (p) return { ...say(`: the column "${p.column.slice(0, 60)}" seems to hold ${p.what}. Remove it and try again. This test never needs to know who a customer is.`), personal: true };
  if (n < minRows) return say(` has ${n} rows. At least ${minRows} are needed.`);
  const at = (name) => low.indexOf(String(name ?? '').trim().toLowerCase());
  return { headings, count: n, skipped, has: (name) => at(name) >= 0, col: (name) => (at(name) < 0 ? null : cols[at(name)]) };
}

const BLANK_WORDS = new Set(['na', 'n/a', '#n/a', 'null', 'none', 'nan', 'nil', '-', '--', 'missing', 'not available', 'unknown', 'no hit', 'nohit', 'nh']);
const BLANK_NUMBERS = new Set(['-1', '-9', '-99', '-999', '-9999', '0', '000', '99', '999', '9999', '99999']);
/**
 * Codes in a column that may stand for "no value": [{ code, rows, sure }].
 * Words are sure. A number is only listed when it stands apart from the rest
 * of the column, and is never sure: a person says whether it means blank.
 */
function blankCodes(values) {
  const by = new Map();
  let empty = 0;
  for (const v of values) { if (v === '') { empty++; continue; } const k = v.toLowerCase(); if (BLANK_WORDS.has(k) || BLANK_NUMBERS.has(k)) by.set(k, (by.get(k) || 0) + 1); }
  const out = empty ? [{ code: '', rows: empty, sure: true }] : [];
  const rest = values.filter((v) => v !== '' && !BLANK_NUMBERS.has(v.toLowerCase())).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
  for (const [code, rows] of by) {
    if (BLANK_WORDS.has(code)) { out.push({ code, rows, sure: true }); continue; }
    if (rest.length < 10) continue;
    const x = Number(code), lo = rest[Math.floor(rest.length * 0.01)], hi = rest[Math.ceil(rest.length * 0.99) - 1], span = Math.max(hi - lo, 1e-9);
    if (x < lo - span * 0.25 || x > hi + span * 0.25) out.push({ code, rows, sure: false });
  }
  return out;
}
/** Text → text or null, using the codes a person confirmed as blank. */
const blankWith = (codes) => { const set = new Set(['', ...(codes || []).map((c) => String(c).trim().toLowerCase())]); return (v) => (set.has(v.toLowerCase()) ? null : v); };

/** "1,25,000", "45%", "₹ 3,00,000" → number, or null when it is not a number. 45% becomes 0.45. */
function toNumber(v) {
  const s = v.replace(/^(₹|rs\.?|inr)\s*/i, '').replace(/,(?=\d{2,3}(\D|$))/g, '').trim();
  const m = /^([-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?)\s*(%?)$/i.exec(s);
  return m ? Number(m[1]) / (m[4] ? 100 : 1) : null;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const iso = (y, m, d) => { const t = new Date(Date.UTC(y, m - 1, d)); return y >= 1990 && y <= 2100 && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` : null; };
const year = (y) => (y.length === 2 ? 2000 + Number(y) : Number(y));
/** One date as YYYY-MM-DD, or null. Day first, as Indian systems write it. */
function toDate(v) {
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T ].*)?$/.exec(v);
  if (m) return iso(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(\d{1,2})[-/. ]([A-Za-z]{3,9})[-/. ,]+(\d{4}|\d{2})(?:[T ].*)?$/.exec(v);
  if (m) { const k = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()); return k < 0 ? null : iso(year(m[3]), k + 1, Number(m[1])); }
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?:[T ].*)?$/.exec(v);
  return m ? iso(year(m[3]), Number(m[2]), Number(m[1])) : null;
}
/** A whole column of dates: { values } or { error }. A month above 12 means the file is month first, which is refused, not swapped. */
function readDates(values, name, blank = blankWith()) {
  const out = new Array(values.length);
  for (let i = 0; i < values.length; i++) {
    const v = blank(values[i]);
    if (v === null) { out[i] = null; continue; }
    out[i] = toDate(v);
    if (out[i]) continue;
    const m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})/.exec(v);
    if (m && Number(m[2]) > 12 && Number(m[1]) <= 12) return { error: `Row ${i + 1}: the dates in "${name}" seem to have the month first. Write them day first or as 2026-03-31.` };
    return { error: `Row ${i + 1}: "${name}" does not hold a date that can be read. Use 2026-03-31 or 31-03-2026.` };
  }
  return { values: out };
}

const YES = new Set(['1', '1.0', 'yes', 'y', 'true', 'bad', 'default', 'defaulted']), NO = new Set(['0', '0.0', 'no', 'n', 'false', 'good', 'paid', 'current']);
/** "Went bad" columns: true, false or null when not known yet; { values } or { error }. */
function readOutcomes(values, name, blank = blankWith()) {
  const out = new Array(values.length);
  for (let i = 0; i < values.length; i++) {
    const v = blank(values[i]);
    if (v === null) { out[i] = null; continue; }
    const k = v.toLowerCase();
    if (!YES.has(k) && !NO.has(k)) return { error: `Row ${i + 1}: "${name}" must be 1 (went bad) or 0 (did not), or empty when it is not known yet.` };
    out[i] = YES.has(k);
  }
  return { values: out };
}

/** The first value that appears twice, as a row number, or 0. */
function firstRepeat(values) { const seen = new Set(); for (let i = 0; i < values.length; i++) { if (values[i] === '') continue; if (seen.has(values[i])) return i + 1; seen.add(values[i]); } return 0; }

module.exports = { personal, openCases, blankCodes, blankWith, toNumber, toDate, readDates, readOutcomes, firstRepeat, MAX_ROWS };

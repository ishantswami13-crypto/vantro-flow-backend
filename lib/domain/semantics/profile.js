// FILE: lib/domain/semantics/profile.js
// Column profiles: what the values in a column look like, measured, not
// guessed. Pure. Everything semantic discovery says about a column that is
// not a name match comes from here, and each number is reported as evidence.

const { parseQuantity, parsePrice } = require('../operations/operationalImport');
const { parseDateWithOrder, detectDateOrder, halfWidth } = require('../decisions/ledgerImport');
const { fromMicro } = require('../operations/decimal');

const SAMPLE = 2000;

// Tally (and most Indian ledgers) print amounts as "24,900.00 Dr" / "Cr".
// The suffix is a side, not a unit: the magnitude is profiled, the side is
// counted so discovery can ask which convention the file uses.
const DR_CR = /^(.*\d)\s*(Dr|Cr)\.?$/i;
function splitDrCr(v) {
  const m = String(v == null ? '' : v).trim().match(DR_CR);
  return m ? { value: m[1].trim(), side: m[2].toLowerCase() === 'dr' ? 'DR' : 'CR' } : { value: v, side: null };
}

function nonEmpty(values) {
  return values.map((v) => (v == null ? '' : String(v).trim())).filter((v) => v !== '' && v !== '-' && v !== '—');
}

function keyValue(v) {
  return String(v == null ? '' : v).trim().toUpperCase().replace(/\s+/g, ' ');
}

// Also Taiwan ROC years (115/12/18) and CJK 年月日 dates; see
// ledgerImport.parseDateWithOrder for why those are unambiguous.
const DATE_SHAPE_ASCII = /^(\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|1\d{2}[-/.]\d{1,2}[-/.]\d{1,2}|\d{3,4}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日?|\d{1,2}[-/. ][A-Za-z]{3,9}[-/. ,]*\d{2,4}|[A-Za-z]{3,9}[ -]\d{1,2},?[ -]\d{2,4}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4})(?:[T\s].*)?$/;
// Codes: contain a digit (SO-7001, 105, P/44) or are capitals joined by a
// separator (KIT-OFF, RM_STEEL). At most one space, so descriptions are not codes.
const ID_SHAPE = /^(?!.* .* )(?:(?=.*\d)[A-Za-z0-9][A-Za-z0-9\-/._ ]{1,40}|[A-Z][A-Z0-9]*[-_/.][A-Z0-9][A-Z0-9\-_/.]*)$/;

// Full-width CJK digits (１１５／１２／１８) are read as their ASCII forms.
const DATE_SHAPE = { test: (v) => DATE_SHAPE_ASCII.test(halfWidth(v)) };
const HAN = /\p{Script=Han}{2,}/u;
const HAN4 = /\p{Script=Han}{4,}/u;

function commonPrefix(values) {
  if (!values.length) return '';
  let p = values[0];
  for (const v of values) {
    let i = 0;
    while (i < p.length && i < v.length && p[i] === v[i]) i++;
    p = p.slice(0, i);
    if (!p) break;
  }
  return p.replace(/\d+$/, '');
}

/**
 * Profile one column. Returns shares in [0,1] for each value shape, and
 * numeric/date summaries where they apply.
 */
function profileColumn(header, rawValues, { asOfDay = null } = {}) {
  const all = rawValues.length;
  const vals = nonEmpty(rawValues).slice(0, SAMPLE);
  const n = vals.length;
  const distinct = new Set(vals.map(keyValue));
  const share = (pred) => (n ? vals.filter(pred).length / n : 0);

  const nums = [];
  let decimals = 0;
  let moneyMarks = 0;
  let drCount = 0;
  let crCount = 0;
  for (const raw0 of vals) {
    const dc = splitDrCr(raw0);
    if (dc.side === 'DR') drCount++;
    if (dc.side === 'CR') crCount++;
    const v0 = dc.value;
    // Negatives are numbers too (the importer refuses them per row; the
    // profile must still see the column as numeric).
    // Accounting style "(20)" is a negative too.
    const paren = /^\(\s*[\d.,]+\s*\)$/.test(v0);
    const neg = /^-\s*\d/.test(v0) || paren;
    const v = paren ? v0.replace(/^\(\s*|\s*\)$/g, '') : neg ? v0.replace(/^-\s*/, '') : v0;
    const q = parseQuantity(v);
    const p = q.micro != null ? null : parsePrice(v);
    const micro = q.micro != null ? q.micro : p && p.micro != null ? p.micro : null;
    if (micro == null) continue;
    const num = Number(fromMicro(micro)) * (neg ? -1 : 1);
    nums.push(num);
    if (!Number.isInteger(num)) decimals++;
    if (/[₹$€£]|\brs\.?|\binr\b|,\d{2}(?:,\d{2})*,\d{3}|\.\d{2}$/i.test(v)) moneyMarks++;
  }
  const numericShare = n ? nums.length / n : 0;

  const dateLike = vals.filter((v) => DATE_SHAPE.test(v));
  const dateOrder = dateLike.length ? detectDateOrder(dateLike) : null;
  const order = dateOrder && dateOrder.order ? dateOrder.order : 'DMY';
  const days = [];
  for (const v of dateLike) {
    const t = parseDateWithOrder(v, order);
    if (t != null) days.push(new Date(t).toISOString().slice(0, 10));
  }
  const dateShare = n ? days.length / n : 0;

  // Letters in any script: Latin, Devanagari, and CJK names (台灣精機股份有限公司)
  // are text. A CJK name has no spaces, so four or more Han characters count
  // as a multi-word name (company and product names); shorter ones do not.
  const alphaShare = share((v) => (/[A-Za-zऀ-ॿ]{2,}/.test(v) || HAN.test(v)) && !DATE_SHAPE.test(v));
  const idShare = share((v) => ID_SHAPE.test(v) && !DATE_SHAPE.test(v) && !/^\d+(\.\d+)?$/.test(v.replace(/,/g, '')));
  const multiWordShare = share((v) => /[A-Za-z]{2,}\s+[A-Za-z]{2,}/.test(v) || HAN4.test(v));
  const upperVals = [...distinct];
  const prefix = idShare > 0.8 ? commonPrefix(upperVals.slice(0, 200)) : '';

  const sortedNums = nums.slice().sort((a, b) => a - b);
  return {
    header,
    rows: all,
    filled: n,
    fillShare: all ? n / all : 0,
    distinct: distinct.size,
    uniqueShare: n ? distinct.size / n : 0,
    numericShare,
    integerShare: nums.length ? (nums.length - decimals) / nums.length : 0,
    moneyMarkShare: nums.length ? moneyMarks / nums.length : 0,
    dateShare,
    dateOrder,
    futureShare: asOfDay && days.length ? days.filter((d) => d > asOfDay).length / days.length : null,
    alphaShare,
    idShare,
    multiWordShare,
    idPrefix: prefix,
    min: sortedNums.length ? sortedNums[0] : null,
    max: sortedNums.length ? sortedNums[sortedNums.length - 1] : null,
    median: sortedNums.length ? sortedNums[Math.floor(sortedNums.length / 2)] : null,
    nonNegative: nums.every((x) => x >= 0),
    drCount,
    crCount,
    _keys: distinct,
    _nums: nums,
    _days: days,
  };
}

function profileTable(table, opts = {}) {
  const cols = table.headers.map((h, i) => profileColumn(h, table.rows.map((r) => r[i]), opts));
  return { name: table.name, headers: table.headers, rowCount: table.rows.length, columns: cols };
}

/** Public, JSON-safe view of a profile (drops the value sets). */
function publicProfile(p) {
  // eslint-disable-next-line no-unused-vars
  const { _keys, _nums, _days, ...rest } = p;
  const r = (x) => (typeof x === 'number' ? Math.round(x * 1000) / 1000 : x);
  return Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, r(v)]));
}

module.exports = { splitDrCr, DR_CR, profileColumn, profileTable, publicProfile, keyValue, nonEmpty, DATE_SHAPE };

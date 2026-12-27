'use strict';
// lib/domain/modelInventory/deep/provisions.js — were the defaults seen in each
// grade higher than the PD used for stage 1 provisions, could that be just a bad
// year, and what would the difference be in rupees? Reads one CSV with a row per
// grade and keeps results only. Pure functions, no database.
//
//   Counts   exact binomial test per grade and for the book, with the 5% chance
//            of a false alarm split over all of them
//   Bad year one-factor model of Vasicek: all grades share the same year, and
//            the asset correlation says how hard a bad one hits. It is assumed.
//   Rupees   exposure x (seen rate - PD) x LGD over ALL grades, also where the
//            PD was too high. No rupee figure until a person confirms that both
//            sides speak of the same loans, months and default.
//
// Every limit here is Halvor's own. The RBI gives no number.

const { openCases, toNumber, toDate } = require('./caseFile');

const LEVEL = 0.05, MIN_EXPECTED = 10, MAX_GRADES = 40, DRAWS = 20000, SEED = 20261203;
const DEFAULT_CORRELATION = 0.12, BESIDE = [0.05, 0.2], ABOVE_YEAR = 1.1, CARD_APART = 1.5;
const UNITS = { 'Rs crore': 1e7, 'Rs lakh': 1e5, Rs: 1 };
const FIELDS = ['grade', 'loans', 'exposure', 'pd', 'lgd', 'defaults'];
const ASKS = { grade: 'the grade', loans: 'the number of loans', exposure: 'the exposure', pd: 'the PD used for provisions', lgd: 'the LGD', defaults: 'the number of defaults seen' };
const CONFIRM = {
  same_definition: '"Default" in this file means the same as in the PD used for provisions.',
  same_window: 'The defaults were counted over the same kind of period that the PD is for.',
  same_loans: 'The loans and defaults counted belong to the same loans as the exposure.',
  stage_one: 'The file holds stage 1 loans only.',
};

// ---------- words
const int = (x) => Math.round(x).toLocaleString('en-IN');
const pct = (x) => (x > 0 && x < 0.001 ? `${(x * 100).toFixed(3)}%` : `${(x * 100).toFixed(x < 0.1 ? 2 : 1)}%`);
const list = (a) => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);
const grades = (a) => `grade${a.length > 1 ? 's' : ''} ${list(a)}`;
const grp = (x, d) => x.toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d });
/** Rupees → "Rs 43.6 crore". */
const money = (rs) => { const a = Math.abs(rs), s = rs < 0 && a >= 0.5 ? '-' : ''; return a >= 0.995e7 ? `${s}Rs ${grp(a / 1e7, 1)} crore` : a >= 0.995e5 ? `${s}Rs ${grp(a / 1e5, 1)} lakh` : `${s}Rs ${grp(a, 0)}`; };
const oneIn = (p) => (p >= 0.5 ? 'more than 1 year in 2' : p < 0.001 ? 'less than 1 year in 1,000' : `about 1 year in ${int(1 / p)}`);

// ---------- probability
function lgamma(x) {
  const c = [676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lgamma(1 - x);
  let s = 0.99999999999980993; const y = x - 1, t = y + 7.5;
  for (let i = 0; i < 8; i++) s += c[i] / (y + i + 1);
  return 0.5 * Math.log(2 * Math.PI) + (y + 0.5) * Math.log(t) - t + Math.log(s);
}
/** Area of the beta curve left of x. */
function betaCdf(x, a, b) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  if (x > (a + 1) / (a + b + 2)) return 1 - betaCdf(1 - x, b, a);
  const front = Math.exp(lgamma(a + b) - lgamma(a) - lgamma(b) + a * Math.log(x) + b * Math.log1p(-x)) / a, tiny = 1e-300;
  let c = 1, d = 1 / Math.max(1 - (a + b) * x / (a + 1), tiny), h = d;
  for (let m = 1; m < 20000; m++) {
    for (const k of [m * (b - m) * x / ((a + 2 * m - 1) * (a + 2 * m)), -(a + m) * (a + b + m) * x / ((a + 2 * m) * (a + 2 * m + 1))]) {
      d = 1 / (Math.abs(1 + k * d) < tiny ? tiny : 1 + k * d); c = Math.abs(1 + k / c) < tiny ? tiny : 1 + k / c; h *= c * d;
    }
    if (Math.abs(c * d - 1) < 1e-13) break;
  }
  return front * h;
}
function betaQuantile(q, a, b) { let lo = 0, hi = 1; for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (betaCdf(m, a, b) < q) lo = m; else hi = m; } return (lo + hi) / 2; }
/** Jeffreys range for a rate, whose end is 0 or 1 when nobody or everybody defaulted. */
const jeffreys = (k, n) => [k === 0 ? 0 : betaQuantile(0.025, k + 0.5, n - k + 0.5), k === n ? 1 : betaQuantile(0.975, k + 0.5, n - k + 0.5)];
/** Chance of k or more defaults among n loans that each default with chance p. */
const atLeast = (k, n, p) => (k <= 0 ? 1 : k > n ? 0 : betaCdf(p, k, n - k + 1));
const atMost = (k, n, p) => 1 - atLeast(k + 1, n, p);

const density = (z) => Math.exp(-z * z / 2) / Math.sqrt(2 * Math.PI);
/** Area of the normal curve left of z. */
function normal(z) {
  const x = Math.abs(z) / Math.SQRT2, t = 1 / (1 + 0.5 * x);
  const e = t * Math.exp(-x * x - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
  return z < 0 ? e / 2 : 1 - e / 2;
}
function normalQuantile(p) { let lo = -9, hi = 9; for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (normal(m) < p) lo = m; else hi = m; } return (lo + hi) / 2; }

/** Chance of k or more defaults over grades with different PDs: counted out when small, normal curve with skew when large. */
function bookAtLeast(k, ns, ps) {
  if (k <= 0) return 1;
  let mean = 0, v = 0, w = 0;
  for (let i = 0; i < ns.length; i++) { const p = ps[i], s = ns[i] * p * (1 - p); mean += ns[i] * p; v += s; w += s * (1 - 2 * p); }
  if (v < 1e-9) return k <= mean + 1e-6 ? 1 : 0;
  if (v >= 400) { const x = (k - 0.5 - mean) / Math.sqrt(v), y = 1 - normal(x) + density(x) * (w / v ** 1.5) * (x * x - 1) / 6; return Math.min(1, Math.max(0, y)); }
  let from = 0, all = [1];
  for (let i = 0; i < ns.length; i++) {
    const n = ns[i], p = ps[i], reach = 10 * Math.sqrt(n * p * (1 - p)) + 12, lo = Math.max(0, Math.floor(n * p - reach)), hi = Math.min(n, Math.ceil(n * p + reach));
    const one = []; for (let j = lo; j <= hi; j++) one.push(Math.exp(lgamma(n + 1) - lgamma(j + 1) - lgamma(n - j + 1) + j * Math.log(p) + (n - j) * Math.log1p(-p)));
    const next = new Array(all.length + one.length - 1).fill(0);
    for (let a = 0; a < all.length; a++) for (let b = 0; b < one.length; b++) next[a + b] += all[a] * one[b];
    all = next; from += lo;
  }
  let s = 0; for (let j = 0; j < all.length; j++) if (from + j >= k) s += all[j];
  return Math.min(1, s);
}

// ---------- a bad year. y is the year in standard deviations, bad is up; "1 in 20" is y = 1.645.
const pdInYear = (pd, rho) => { const t = normalQuantile(pd), r = Math.sqrt(rho), s = Math.sqrt(1 - rho); return (y) => Math.min(1 - 1e-12, Math.max(1e-12, normal((t + r * y) / s))); };
/** The average over all years of a chance that only rises as the year gets worse. */
function overYears(chance) {
  const cross = (v) => { let lo = -9, hi = 9; for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (chance(m) < v) lo = m; else hi = m; } return (lo + hi) / 2; };
  const lo = cross(1e-9), hi = cross(1 - 1e-9), N = 120, h = (hi - lo) / N;
  let s = 0; for (let i = 0; i <= N; i++) { const y = lo + i * h; s += (i === 0 || i === N ? 1 : i % 2 ? 4 : 2) * density(y) * chance(y); }
  return Math.min(1, s * h / 3 + 1 - normal(hi));
}
/**
 * Every grade lives through the same year, so the other grades say how bad it
 * was. { p, rate }: the chance of so many defaults in grade g in such a year,
 * and the default rate that year would bring.
 */
function givenOthers(g, all, year) {
  const like = (y) => { let s = -y * y / 2; for (let i = 0; i < all.length; i++) if (i !== g) { const p = year[i](y); s += all[i].defaults * Math.log(p) + (all[i].loans - all[i].defaults) * Math.log1p(-p); } return s; };
  let lo = -9, hi = 9; for (let i = 0; i < 80; i++) { const a = lo + (hi - lo) / 3, b = hi - (hi - lo) / 3; if (like(a) < like(b)) lo = a; else hi = b; }
  const top = (lo + hi) / 2, best = like(top), e = 1e-3, bend = -(like(top + e) - 2 * best + like(top - e)) / e / e, sd = 1 / Math.sqrt(Math.max(bend, 1)), N = 240;
  let w = 0, p = 0, rate = 0;
  for (let i = 0; i <= N; i++) { const y = top + sd * (i / N * 16 - 8), v = Math.exp(like(y) - best), q = year[g](y); w += v; p += v * atLeast(all[g].defaults, all[g].loans, q); rate += v * q; }
  return { p: p / w, rate: rate / w };
}

/** Chance that the riskier of two grades shows so few of their joint defaults when the two are alike (Fisher). */
function swapped(low, high) {
  const N = low.loans + high.loans, K = low.defaults + high.defaults, n = high.loans, c = (a, b) => lgamma(a + 1) - lgamma(b + 1) - lgamma(a - b + 1), all = c(N, K);
  let s = 0; for (let x = Math.max(0, K - low.loans); x <= high.defaults; x++) s += Math.exp(c(n, x) + c(low.loans, K - x) - all);
  return Math.min(1, s);
}

// ---------- the range in rupees, two ways
/** 95% range of the sum of weight x (rate - PD), each rate drawn from its Jeffreys curve. The seed is fixed, so it repeats. */
function rangeByDraws(rows) {
  let s = SEED;
  const rnd = () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const gauss = () => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
  const gamma = (a) => {
    if (a < 1) return gamma(a + 1) * (1 - rnd()) ** (1 / a);
    const d = a - 1 / 3, c = 1 / Math.sqrt(9 * d);
    for (;;) { const x = gauss(), v = (1 + c * x) ** 3; if (v > 0 && Math.log(1 - rnd()) < 0.5 * x * x + d - d * v + d * Math.log(v)) return d * v; }
  };
  const out = new Float64Array(DRAWS);
  for (let i = 0; i < DRAWS; i++) for (const g of rows) { const a = gamma(g.defaults + 0.5), b = gamma(g.loans - g.defaults + 0.5); out[i] += g.weight * (a / (a + b) - g.pd); }
  out.sort();
  return [out[Math.round(DRAWS * 0.025)], out[Math.round(DRAWS * 0.975) - 1]];
}
/** The same range with no draws: mean, spread, skew and tails of the sum, by the Cornish-Fisher formula. */
function rangeByFormula(rows) {
  let mean = 0, k2 = 0, k3 = 0, k4 = 0;
  for (const g of rows) {
    const a = g.defaults + 0.5, b = g.loans - g.defaults + 0.5, t = a + b, v = a * b / (t * t * (t + 1)), sk = 2 * (b - a) * Math.sqrt(t + 1) / ((t + 2) * Math.sqrt(a * b)), ku = 6 * ((a - b) ** 2 * (t + 1) - a * b * (t + 2)) / (a * b * (t + 2) * (t + 3));
    mean += g.weight * (a / t - g.pd); k2 += g.weight ** 2 * v; k3 += g.weight ** 3 * v ** 1.5 * sk; k4 += g.weight ** 4 * v * v * ku;
  }
  if (!(k2 > 0)) return [mean, mean];
  const s = k3 / k2 ** 1.5, k = k4 / k2 ** 2, at = (z) => mean + Math.sqrt(k2) * (z + (z * z - 1) * s / 6 + (z ** 3 - 3 * z) * k / 24 - (2 * z ** 3 - 5 * z) * s * s / 36);
  return [at(-1.959964), at(1.959964)];
}

// ---------- reading the file
const find = (headings, tests) => { for (const re of tests) { const h = headings.find((x) => re.test(x.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim())); if (h) return h; } return null; };
const LOOK_FOR = {
  grade: [/^(risk |rating |score )?(grade|band|bucket|rating|pool)( name| code)?$/, /\b(grade|bucket|rating|segment|pool)\b/],
  loans: [/^(no of |number of |count of )?(loans|accounts)( count)?$/, /\b(loans|accounts|loan count)\b/],
  exposure: [/^(exposure|ead|outstanding)\b/, /\b(exposure|ead|outstanding|balance|pos|aum)\b/],
  pd: [/^(model )?pd\b/, /\bpd\b/, /probability of default/], lgd: [/\blgd\b/, /loss given default/],
  defaults: [/^(no of |number of )?defaults?\b/, /\b(defaults|defaulted|default count)\b/],
};
const guessUnit = (h) => { const w = String(h || '').toLowerCase().replace(/[^a-z]+/g, ' '); return /\b(cr|crs|crore|crores)\b/.test(w) ? 'Rs crore' : /\b(lakh|lakhs|lac|lacs)\b/.test(w) ? 'Rs lakh' : /\b(rs|inr|rupees)\b/.test(w) ? 'Rs' : null; };
const TOTAL = /^(grand |sub ?)?totals?$|^(all|sum|overall|book)$/i;

function open(files) {
  if (!files || !files.grades) return { error: 'Choose the file with one row per grade.' };
  const f = openCases(files.grades, { label: 'The grades file' });
  if (!f.error && f.count > MAX_GRADES) return { error: `The grades file has ${int(f.count)} rows. This test needs one row per grade, at most ${MAX_GRADES}. Add the loans up by grade first.` };
  return f;
}
/** Text → numbers, or the first row that is not one. Percent signs are left to `rates`. */
function numbers(values, name, whole) {
  const out = [];
  for (let i = 0; i < values.length; i++) {
    const x = values[i].includes('%') ? null : toNumber(values[i]);
    if (x === null || x < 0) return { error: `Row ${i + 1}: "${name}" must hold a number of 0 or more.` };
    if (whole && !Number.isInteger(x)) return { error: `Row ${i + 1}: "${name}" must be a count, a whole number, not a rate.` };
    out.push(x);
  }
  return { values: out };
}
/**
 * PD or LGD as shares. 0.052, 5.2% and 5.2 are all in use, so the column as a
 * whole decides. { values, as } or { ask } when both readings fit, or { error }.
 * `seen` (the default rate per grade) helps to tell 0.8 = 0.8% from 0.8 = 80%.
 */
function rates(values, name, { written, seen }) {
  const raw = [];
  let signs = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i], sign = v.endsWith('%'), x = v.includes(',') ? null : toNumber(sign ? v.slice(0, -1).trim() : v);
    if (x === null || x < 0 || x > 100) return { error: `Row ${i + 1}: "${name}" must be a share such as 0.052, or a percentage such as 5.2 or 5.2%.` };
    if (sign) signs++;
    raw.push(x);
  }
  const mixed = { error: `"${name}" mixes shares such as 0.052 and percentages such as 5.2. Write every row the same way; a % sign on each row is the clearest.` };
  if (signs && signs < raw.length) return mixed;
  if (signs) return written === 'fraction' ? mixed : { as: 'percent', values: raw.map((x) => x / 100) };
  const far = (rate, s) => Math.abs(Math.log(Math.max(rate, 1e-9) / s)), over = raw.some((x) => x > 1);
  if (over) {
    if (raw.some((x, i) => x > 0 && x <= 1 && (!seen || far(x, seen[i]) < far(x / 100, seen[i])))) return mixed;
    return written === 'fraction' ? { error: `"${name}" holds numbers above 1, so it cannot be a share.` } : { as: 'percent', values: raw.map((x) => x / 100) };
  }
  const total = (d) => raw.reduce((s, x) => s + x / d, 0), base = seen ? seen.reduce((s, x) => s + x, 0) : null;
  if (!written && (seen ? far(total(100), base) < far(total(1), base) : raw.every((x) => x === 1))) return { ask: `Is "${name}" written as a share (0.05 is 5%) or as a percentage (0.05 is 0.05%)?` };
  return written === 'percent' ? { as: 'percent', values: raw.map((x) => x / 100) } : { as: 'fraction', values: raw };
}
const seenRates = (loans, defaults) => loans.map((n, i) => (defaults[i] + 0.5) / (n + 1));

/** What a person must confirm before the run: headings, guesses, how PD and LGD are written, the unit. */
function look(files, options = {}) {
  const f = open(files);
  if (f.error) return { error: f.error };
  const guess = {};
  for (const k of FIELDS) guess[k] = options[k] && f.has(options[k]) ? options[k] : find(f.headings, LOOK_FOR[k]);
  const out = { headings: f.headings, count: f.count, guess, unit: guessUnit(guess.exposure), units: Object.keys(UNITS), pd_written: null, lgd_written: null, average_exposure: [], ask: [], confirm: Object.entries(CONFIRM).map(([key, text]) => ({ key, text })), correlation: DEFAULT_CORRELATION };
  const num = (k) => { const r = guess[k] ? numbers(f.col(guess[k]), guess[k]) : {}; return r.values || null; };
  const loans = num('loans'), defaults = num('defaults'), exposure = num('exposure'), seen = loans && defaults ? seenRates(loans, defaults) : undefined;
  for (const k of ['pd', 'lgd']) {
    if (!guess[k]) continue;
    const r = rates(f.col(guess[k]), guess[k], { written: options[`${k}_written`], seen: k === 'pd' ? seen : undefined });
    if (r.as) out[`${k}_written`] = r.as; else out.ask.push(r.ask || r.error);
  }
  for (const k of FIELDS) if (!guess[k]) out.ask.push(`Which column holds ${ASKS[k]}?`);
  if (loans && exposure) { const n = loans.reduce((a, b) => a + b, 0), e = exposure.reduce((a, b) => a + b, 0); if (n > 0) out.average_exposure = Object.entries(UNITS).map(([unit, u]) => ({ unit, text: `${money(e * u / n)} per loan` })); }
  if (loans && exposure && guess.grade) { const names = f.col(guess.grade), odd = oddSizes(names.map((grade, i) => ({ grade, loans: loans[i], exposure: exposure[i] }))); if (odd.length) out.confirm.push({ key: 'grade_sizes', text: saySize(odd) }); }
  if (!out.unit) out.ask.push('Is the exposure in Rs crore, Rs lakh or Rs?');
  out.ask.push('Over how many months were the defaults counted, and how many months does the PD cover?');
  return out;
}

const months = (v) => { const x = v === '' || v === null || v === undefined ? NaN : Number(v); return Number.isInteger(x) && x >= 1 && x <= 60 ? x : null; };

function read(files, o) {
  const f = open(files);
  if (f.error) return { error: f.error };
  for (const k of FIELDS) if (!o[k] || !f.has(o[k])) return { error: `Choose the column that holds ${ASKS[k]}.` };
  if (new Set(FIELDS.map((k) => String(o[k]).trim().toLowerCase())).size < FIELDS.length) return { error: 'Each of the six columns must be a different one.' };
  const names = f.col(o.grade), seenName = new Set();
  for (let i = 0; i < names.length; i++) {
    const n = names[i].toLowerCase();
    if (!n) return { error: `Row ${i + 1} has no grade.` };
    if (TOTAL.test(n)) return { error: `Row ${i + 1} looks like a total. Remove it, or every loan is counted twice.` };
    if (n.length > 40 || /\d{6}/.test(n)) return { error: `Row ${i + 1}: the grade looks like a loan number or a long text. This test needs a short grade name.` };
    if (seenName.has(n)) return { error: `Row ${i + 1}: this grade appears twice. Add the rows up, or give each its own name.` };
    seenName.add(n);
  }
  const c = {};
  for (const k of ['loans', 'exposure', 'defaults']) { const r = numbers(f.col(o[k]), o[k], k !== 'exposure'); if (r.error) return r; c[k] = r.values; }
  for (let i = 0; i < names.length; i++) {
    if (c.defaults[i] > c.loans[i]) return { error: `Row ${i + 1} has more defaults than loans.` };
    if (!c.loans[i] && c.exposure[i]) return { error: `Row ${i + 1} has exposure but no loans.` };
  }
  for (const k of ['pd', 'lgd']) {
    const w = o[`${k}_written`];
    if (w && w !== 'fraction' && w !== 'percent') return { error: `${k}_written must be "fraction" or "percent".` };
    const r = rates(f.col(o[k]), o[k], { written: w, seen: k === 'pd' ? seenRates(c.loans, c.defaults) : undefined });
    if (r.error || r.ask) return { error: r.error || r.ask };
    c[k] = r.values; c[`${k}_as`] = r.as;
  }
  const bad = c.pd.findIndex((p) => p <= 0 || p >= 1);
  if (bad >= 0) return { error: `Row ${bad + 1}: the PD must be above 0% and below 100%. A PD of 100% means loans already in default (stage 3), which this test does not cover.` };
  const rows = names.map((name, i) => ({ grade: name, loans: c.loans[i], exposure: c.exposure[i], pd: c.pd[i], lgd: c.lgd[i], defaults: c.defaults[i], row: i })).filter((g) => g.loans > 0);
  if (!rows.length) return { error: 'No grade has any loans.' };
  return { f, rows, empty: names.length - rows.length, pd_as: c.pd_as, lgd_as: c.lgd_as };
}

const SIZE_APART = 50;
/** Grades whose loans are many times larger or smaller than in the other grades: most often one cell in another unit. */
function oddSizes(rows) {
  const size = rows.filter((g) => g.loans > 0 && g.exposure > 0).map((g) => ({ grade: g.grade, x: g.exposure / g.loans }));
  if (size.length < 3) return [];
  return size.map((g) => { const rest = size.filter((o) => o !== g).map((o) => o.x).sort((a, b) => a - b), mid = rest[Math.floor(rest.length / 2)]; return { grade: g.grade, times: g.x / mid }; }).filter((g) => g.times >= SIZE_APART || g.times <= 1 / SIZE_APART);
}
const saySize = (odd) => `${odd.map(({ grade, times }) => `In grade ${grade} a loan is about ${int(times >= 1 ? times : 1 / times)} times ${times >= 1 ? 'larger' : 'smaller'} than in the other grades`).join('. ')}. The exposure there is in the same unit as the rest, and this is right.`;

/** What stops a rupee figure, as sentences; and what the dates say. */
function gate(o, rows) {
  const yes = o.confirmed || {}, missing = [], notes = [];
  const w = months(o.window_months), p = months(o.pd_months);
  if (!w || !p) return { error: 'Give the number of months over which the defaults were counted, and the number of months the PD covers.' };
  if (o.unit && !UNITS[o.unit]) return { error: 'The unit must be Rs crore, Rs lakh or Rs.' };
  const d = {};
  for (const [k, label] of [['exposure_on', 'date of the exposure'], ['defaults_from', 'first day of the defaults'], ['defaults_to', 'last day of the defaults']]) {
    if (o[k] === undefined || o[k] === null || o[k] === '') continue;
    d[k] = toDate(String(o[k]).trim());
    if (!d[k]) return { error: `The ${label} is not a date that can be read. Use 2026-03-31 or 31-03-2026.` };
  }
  const days = (a, b) => (Date.parse(b) - Date.parse(a)) / 864e5;
  if (d.defaults_from && d.defaults_to) {
    const long = days(d.defaults_from, d.defaults_to) + 1;
    if (long < 1) return { error: 'The last day of the defaults is before the first day.' };
    if (Math.abs(long / 30.44 - w) > 0.7) missing.push(`The dates given for the defaults cover about ${Math.round(long / 30.44)} months, but ${w} months were entered.`);
  }
  if (w !== p) missing.push(`The defaults cover ${w} months and the PD covers ${p}. They must cover the same number of months.`);
  if (p !== 12) missing.push(`The PD covers ${p} months. Stage 1 provisions rest on losses over the next 12 months, so there is no stage 1 figure from this PD. Use the 12-month PD, with defaults counted over 12 months.`);
  for (const [k, text] of Object.entries(CONFIRM)) if (yes[k] !== true) missing.push(`Not confirmed: ${text}`);
  const odd = oddSizes(rows);
  if (odd.length && yes.grade_sizes !== true) missing.push(`Not confirmed: ${saySize(odd)}`);
  if (!o.unit) missing.push('Say if the exposure is in Rs crore, Rs lakh or Rs.');
  else {
    const n = rows.reduce((s, g) => s + g.loans, 0), avg = rows.reduce((s, g) => s + g.exposure, 0) * UNITS[o.unit] / n;
    if (avg < 500 || avg > 1e10) missing.push('With this unit the average exposure per loan is not believable. Check the unit.');
  }
  if (d.exposure_on && d.defaults_to && d.defaults_from) {
    if (d.exposure_on > d.defaults_from) notes.push(`The exposure is of ${d.exposure_on} and the defaults were counted from ${d.defaults_from} to ${d.defaults_to}: last period's default rate is applied to a later book. If the mix inside a grade has changed, the figure changes too.`);
  } else notes.push('Not all dates were given, so this test cannot see if the exposure and the defaults belong together.');
  return { missing, notes, dates: d, window: w, pd: p };
}

/** The scorecard's own PD at the ends of each grade's score range, beside the PD used for provisions. */
function cardCheck(s, f, rows, pdMonths) {
  if (!s) return null;
  if (!s.from || !s.to || !f.has(s.from) || !f.has(s.to)) return { error: 'For the scorecard check, choose the columns with the lowest and the highest score of each grade.' };
  const offset = Number(s.offset ?? NaN), scale = Number(s.scale ?? NaN), m = s.months === undefined || s.months === null || s.months === '' ? null : months(s.months);
  if (!Number.isFinite(offset) || !Number.isFinite(scale) || !scale) return { error: 'For the scorecard check, give the two numbers of its PD formula: 1 / (1 + exp((score - offset) / scale)).' };
  if (m === null && s.months) return { error: 'For the scorecard check, the months must be a whole number from 1 to 60.' };
  const ends = [];
  for (const h of [s.from, s.to]) { const r = numbers(f.col(h), h); if (r.error) return r; ends.push(r.values); }
  const pd = (x) => 1 / (1 + Math.exp((x - offset) / scale)), clocks = m === null || m === pdMonths;
  const out = rows.map((g) => {
    const a = ends[0][g.row], b = ends[1][g.row], lo = Math.min(pd(a), pd(b)), hi = Math.max(pd(a), pd(b));
    return { grade: g.grade, from: a, to: b, low: lo, high: hi, pd: g.pd, apart: clocks && (g.pd * CARD_APART < lo || g.pd > hi * CARD_APART) };
  });
  return { rows: out, months: m, clocks, apart: out.filter((x) => x.apart).map((x) => x.grade) };
}

// ---------- the test
function yearTest(rows, book, rho, m) {
  const year = rows.map((g) => pdInYear(g.pd, rho)), ns = rows.map((g) => g.loans);
  const own = rows.map((g, i) => (g.p * m <= LEVEL ? overYears((y) => atLeast(g.defaults, g.loans, year[i](y))) : 1));
  // With two grades nobody can say which of them is the odd one out.
  const rest = rows.map((g, i) => (g.p * m <= LEVEL && rows.length >= 3 ? givenOthers(i, rows, year) : null));
  const chance = overYears((y) => bookAtLeast(book.defaults, ns, year.map((f) => f(y))));
  return {
    correlation: rho, chance, bad_year: rows.reduce((s, g, i) => s + g.loans * year[i](1.644854), 0), book_firm: book.p * m <= LEVEL && chance * m <= LEVEL,
    firm: rows.map((g, i) => own[i] * m <= LEVEL || (rest[i] !== null && rest[i].p * m <= LEVEL && g.seen >= rest[i].rate * ABOVE_YEAR)), own, rest,
  };
}

function run(files, options = {}) {
  const o = options || {}, r = read(files, o);
  if (r.error) return { error: r.error };
  const { rows } = r, g8 = gate(o, rows);
  if (g8.error) return { error: g8.error };
  const rho = o.correlation === undefined || o.correlation === null || o.correlation === '' ? DEFAULT_CORRELATION : Number(o.correlation);
  if (!(rho > 0 && rho <= 0.5)) return { error: 'The asset correlation must be above 0 and at most 0.5.' };
  const card = cardCheck(o.score_check, r.f, rows, g8.pd);
  if (card && card.error) return { error: card.error };

  // Counts. The 5% is shared by every grade and the book, so one alarm in twenty clean files, not one in twenty grades.
  const k = rows.length, m = k > 1 ? k + 1 : 1, ns = rows.map((g) => g.loans);
  for (const g of rows) {
    g.expected = g.loans * g.pd; g.seen = g.defaults / g.loans; g.range = jeffreys(g.defaults, g.loans);
    g.p = atLeast(g.defaults, g.loans, g.pd); g.higher = g.p * m <= LEVEL;
    g.lower = !g.higher && atMost(g.defaults, g.loans, g.pd) * m <= LEVEL;
    let lo = 0, hi = g.loans + 1; while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (atLeast(mid, g.loans, g.pd) * m <= LEVEL) hi = mid; else lo = mid; }
    g.firm_from = hi;
    g.few = !g.higher && !g.lower && g.expected < MIN_EXPECTED;
  }
  const book = { loans: ns.reduce((a, b) => a + b, 0), defaults: 0, expected: 0 };
  for (const g of rows) { book.defaults += g.defaults; book.expected += g.expected; }
  book.p = bookAtLeast(book.defaults, ns, rows.map((g) => g.pd)); book.higher = book.p * m <= LEVEL;

  const years = [...new Set([rho, ...BESIDE])].sort((a, b) => a - b).map((x) => yearTest(rows, book, x, m)), main = years.find((y) => y.correlation === rho);
  rows.forEach((g, i) => { g.firm = main.firm[i]; });
  const sorted = [...rows].sort((a, b) => a.pd - b.pd), pairs = [];
  for (let i = 1; i < k; i++) if (sorted[i].pd > sorted[i - 1].pd) pairs.push([sorted[i - 1], sorted[i]]);
  const falls = pairs.filter(([a, b]) => b.seen < a.seen).map(([a, b]) => ({ low: a.grade, high: b.grade, low_seen: a.seen, high_seen: b.seen, sure: swapped(a, b) * pairs.length <= LEVEL })), swap = falls.filter((x) => x.sure);

  const higher = rows.filter((g) => g.higher).map((g) => g.grade), firm = rows.filter((g) => g.firm).map((g) => g.grade), few = rows.filter((g) => g.few).map((g) => g.grade), lower = rows.filter((g) => g.lower).map((g) => g.grade);
  const loansFew = rows.filter((g) => g.few).reduce((s, g) => s + g.loans, 0);
  let counts = 'Within';
  if (firm.length || main.book_firm) counts = 'Over';
  else if (higher.length || book.higher || swap.length) counts = 'Watch';
  else if (book.expected < MIN_EXPECTED || loansFew > book.loans / 2) counts = 'Cannot tell';
  const ok = !g8.missing.length, state = ok ? counts : 'Cannot tell';

  // Rupees. Only here, and only when nothing is missing.
  let rs = null;
  if (ok) {
    const u = UNITS[o.unit];
    const w = rows.map((g) => ({ ...g, weight: g.exposure * u * g.lgd }));
    const total = w.reduce((s, g) => s + g.weight * (g.seen - g.pd), 0), held = w.reduce((s, g) => s + g.weight * g.pd, 0), exposure = rows.reduce((s, g) => s + g.exposure * u, 0);
    const a = rangeByDraws(w), b = rangeByFormula(w), wide = Math.max(b[1] - b[0], 1e-9), agree = Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])) <= wide * 0.1;
    // When the two ways differ (very few defaults) the wider ends are used and the result says so.
    const range = [Math.min(total, a[0], agree ? a[0] : b[0]), Math.max(total, a[1], agree ? a[1] : b[1])];
    rs = {
      unit: o.unit, exposure, held, question: total, range, range_second: b, agree, average_exposure: exposure / book.loans,
      grades: w.map((g) => ({ grade: g.grade, exposure: g.exposure * u, held: g.weight * g.pd, at_seen: g.weight * g.seen, question: g.weight * (g.seen - g.pd), range: g.range.map((x) => g.weight * (x - g.pd)), average_exposure: g.exposure * u / g.loans })),
    };
  }

  // Words.
  const what = higher.length ? `Defaults seen were higher than the PD in ${higher.length} of ${k} grade${k > 1 ? 's' : ''} (${list(higher)})` : book.higher ? 'Defaults seen over the whole book were higher than the PDs say, though no single grade stands out' : counts === 'Cannot tell' ? `Too few defaults to judge: ${int(book.defaults)} seen, ${book.expected.toFixed(1)} expected` : `Defaults seen were not higher than the PD says in ${k === 1 ? 'the one grade' : `any of ${k} grades`}`;
  const yearText = counts === 'Over' ? (firm.length ? `; in ${grades(firm)} a bad year alone would not explain it` : '; a bad year alone would not explain it') : higher.length || book.higher ? '; a bad year could explain it' : '';
  const range = rs && `chance alone: ${money(rs.range[0])} to ${money(rs.range[1])}`;
  const headline = !ok ? `No rupee figure and no verdict yet: ${g8.missing.length} point${g8.missing.length > 1 ? 's' : ''} must be settled first. By counts alone: ${what[0].toLowerCase()}${what.slice(1)}${yearText}.`
    : counts === 'Cannot tell' ? `${what}. The figures below are not firm.`
      : `At the defaults seen, provisions for stage 1 would be ${money(Math.abs(rs.question))} ${rs.question < 0 ? 'lower' : 'higher'} (${range})${counts === 'Within' ? '' : ': a question for the CFO'}. ${what}${yearText}.`;

  const numbersOut = [];
  if (rs) numbersOut.push(
    { label: 'Provisions by the PD in the file', value: money(rs.held) }, { label: 'At the defaults seen', value: money(rs.held + rs.question) },
    { label: 'Difference over all grades', value: money(rs.question), note: `95% range for chance alone: ${money(rs.range[0])} to ${money(rs.range[1])}` },
    { label: 'Average exposure per loan', value: money(rs.average_exposure), note: 'Is this what you expect? If not, the unit or the loan count does not fit.' });
  numbersOut.push({ label: 'Defaults seen', value: int(book.defaults), note: `${book.expected >= 100 ? int(book.expected) : book.expected.toFixed(1)} expected from the PDs, over ${int(book.loans)} loans` },
    { label: 'Chance of a year this bad or worse', value: oneIn(main.chance), note: `If the PDs are right and the asset correlation is ${rho}. That number is an assumption${o.correlation === undefined || o.correlation === null || o.correlation === '' ? " of Halvor's" : ''}.` });

  const reading = (g) => (g.firm ? 'Higher, more than a bad year explains' : g.higher ? 'Higher, could be a bad year' : g.lower ? 'Lower' : g.few ? 'Too few to say' : 'In line');
  const tables = [{
    title: 'Defaults seen against the PD', note: `"Higher from" is the smallest number of defaults that chance alone would hardly bring. The 5% chance of a false alarm is split over ${m} tests.`,
    columns: ['Grade', 'Loans', 'PD used', 'Defaults expected', 'Defaults seen', 'Seen rate', '95% range', 'Higher from', 'Reading'],
    rows: rows.map((g) => [g.grade, int(g.loans), pct(g.pd), g.expected.toFixed(1), int(g.defaults), pct(g.seen), `${pct(g.range[0])} to ${pct(g.range[1])}`, g.firm_from > g.loans ? 'Not possible' : int(g.firm_from), reading(g)]),
  }];
  if (rs) {
    const [u, d, name] = rs.exposure >= 1e8 ? [1e7, 2, 'Rs crore'] : rs.exposure >= 1e6 ? [1e5, 2, 'Rs lakh'] : [1, 0, 'Rs'], t = (x) => { const v = grp(x / u, d); return /[1-9]/.test(v) ? v : v.replace('-', ''); };
    tables.push({
      title: `In rupees (${name})`, note: `Difference = exposure x (seen rate - PD) x LGD. All grades are in the total, also those where the PD was too high. The total's range is not the sum of the ranges. A second way to work out the range gives ${t(rs.range_second[0])} to ${t(rs.range_second[1])}${rs.agree ? '' : '; the two differ, so the wider ends are used'}.`,
      columns: ['Grade', 'Exposure', 'LGD', 'By the PD', 'At the defaults seen', 'Difference', '95% range', 'Average exposure per loan'],
      rows: [...rs.grades.map((g, i) => [g.grade, t(g.exposure), pct(rows[i].lgd), t(g.held), t(g.at_seen), t(g.question), `${t(g.range[0])} to ${t(g.range[1])}`, money(g.average_exposure)]), ['Total', t(rs.exposure), '', t(rs.held), t(rs.held + rs.question), t(rs.question), `${t(rs.range[0])} to ${t(rs.range[1])}`, money(rs.average_exposure)]].slice(0, 41),
    });
    // The contract allows 40 rows. With 40 grades the total row is the one a reader needs in the notes, not a 41st row.
    if (tables[1].rows.length > 40) { tables[1].rows.pop(); tables[1].note += ` Total: ${t(rs.question)}.`; }
  }
  tables.push({
    title: 'Just a bad year?', note: `All grades share the same year. The higher the asset correlation, the more a bad year can explain. ${rho} is used for the result; the others are shown beside it.`,
    columns: ['Asset correlation', 'Defaults in a 1-in-20 bad year', 'Defaults seen', 'A year this bad or worse', 'Higher than the year explains'],
    rows: years.map((y) => [`${y.correlation}${y === main ? ' (used)' : ''}`, int(y.bad_year), int(book.defaults), oneIn(y.chance), list(rows.filter((_, i) => y.firm[i]).map((g) => g.grade)) || (y.book_firm ? 'The whole book' : 'None')]),
  });
  if (card) tables.push({
    title: 'The scorecard against the provisions', note: "The scorecard's own PD formula at both ends of each grade's scores, beside the PD used for provisions.",
    columns: ['Grade', 'Scores', 'Scorecard says', 'PD used', 'Defaults seen'], rows: card.rows.map((c, i) => [c.grade, `${c.from} to ${c.to}`, `${pct(c.low)} to ${pct(c.high)}`, pct(c.pd), pct(rows[i].seen)]),
  });

  const points = [...g8.missing];
  rows.forEach((g, i) => {
    if (!g.higher) return;
    const rest = main.rest[i];
    points.push(`Grade ${g.grade}: ${int(g.defaults)} defaults seen, ${g.expected.toFixed(1)} expected (${pct(g.seen)} against a PD of ${pct(g.pd)}). ${!g.firm ? 'A bad year could explain this.' : main.own[i] * m <= LEVEL ? 'Even a bad year would hardly bring this.' : `Judged by the other grades, the year would bring about ${pct(rest.rate)} here.`}`);
  });
  const biggest = rs && [...rs.grades].filter((g) => g.question > 0).sort((a, b) => b.question - a.question)[0];
  if (biggest && higher.includes(biggest.grade) && k > 1) points.push(`Grade ${biggest.grade} makes the largest difference: ${money(biggest.question)}.`);
  if (lower.length) points.push(`In ${grades(lower)} defaults were lower than the PD says. ${rs ? 'This is in the total too.' : ''}`.trim());
  for (const x of falls) points.push(`Grade ${x.high} has a higher PD than grade ${x.low} but fewer defaults per loan (${pct(x.high_seen)} against ${pct(x.low_seen)}).${x.sure ? '' : ' This could be chance.'}`);
  if (k > 1 && pairs.length && !falls.length) points.push('Defaults rise from grade to grade in the same order as the PDs.');
  if (few.length) points.push(`Too few to say in ${grades(few)}: fewer than ${MIN_EXPECTED} defaults were expected, which is Halvor's own minimum. ${list(rows.filter((g) => g.few).map((g) => `Grade ${g.grade} would need about ${int(Math.ceil(MIN_EXPECTED / g.pd))} loans`))}.`);
  if (r.empty) points.push(`${r.empty} grade${r.empty > 1 ? 's' : ''} without loans left out.`);
  if (card && card.apart.length) { const c = card.rows.find((x) => x.apart && higher.includes(x.grade)) || card.rows.find((x) => x.apart); points.push(`Question to settle first: for scores ${c.from} to ${c.to} the scorecard says ${pct(c.low)} to ${pct(c.high)}, but provisions use ${pct(c.pd)}. The two may mean different things by "bad" and "default".`); }
  if (card && !card.clocks) points.push(`The scorecard speaks of ${card.months} months and the PD of ${g8.pd}, so the two are shown side by side but not judged.`);
  const bk = o.book ? Number(o.book.crore) : null;
  if (o.book && !(bk > 0)) return { error: 'The size of the book must be a number in Rs crore.' };
  if (rs && bk && Math.abs(rs.exposure / 1e7 / bk - 1) > 0.1) points.push(`This file covers ${money(rs.exposure)}, but the model inventory gives ${money(bk * 1e7)} for this model. Whose loans are the rest?`);
  points.push(...g8.notes);

  const cannot = [
    'It does not cover stages 2 and 3, forward-looking overlays, or the comparison with the RBI\'s IRAC provisions.',
    'It uses counts of loans, not rupees that defaulted. If the large loans default more often, or less often, than the small ones, the figure changes.',
    'It takes the LGD and the exposure as given, and does not test them.',
    'The range is for chance only. It does not allow for a bad year or for a different year ahead.',
    `One year cannot show that a PD is right. The asset correlation of ${rho} and every limit here are Halvor's own choices; the RBI gives no number.`,
    'It is not a verdict on the provisions. The CFO and the auditor decide what the difference means.',
  ];
  const r6 = (x) => Math.round(x * 1e6) / 1e6, money2 = (x) => Math.round(x);
  const data = {
    counts_state: counts, rupees: ok, missing: g8.missing, window_months: g8.window, pd_months: g8.pd, dates: g8.dates, correlation: rho, tests: m, pd_written: r.pd_as, lgd_written: r.lgd_as,
    grades: rows.map((g, i) => ({ grade: g.grade, loans: g.loans, pd: r6(g.pd), lgd: r6(g.lgd), expected: r6(g.expected), defaults: g.defaults, seen: r6(g.seen), range: g.range.map(r6), p: g.p, higher: g.higher, firm: g.firm, lower: g.lower, few: g.few, higher_from: g.firm_from, year_rate: main.rest[i] ? r6(main.rest[i].rate) : null })),
    book: { loans: book.loans, defaults: book.defaults, expected: r6(book.expected), p: book.p, higher: book.higher, firm: main.book_firm }, higher, firm_grades: firm, few, lower, falls,
    years: years.map((y) => ({ correlation: y.correlation, chance: r6(y.chance), bad_year: r6(y.bad_year), firm_grades: rows.filter((_, i) => y.firm[i]).map((g) => g.grade), book_firm: y.book_firm })),
    in_rs: rs && { unit: rs.unit, exposure: money2(rs.exposure), held: money2(rs.held), at_seen: money2(rs.held + rs.question), question: money2(rs.question), range: rs.range.map(money2), range_second: rs.range_second.map(money2), ranges_agree: rs.agree, average_exposure: money2(rs.average_exposure), grades: rs.grades.map((g) => ({ grade: g.grade, exposure: money2(g.exposure), held: money2(g.held), question: money2(g.question), range: g.range.map(money2), average_exposure: money2(g.average_exposure) })) },
    card: card && { apart: card.apart, rows: card.rows.map((c) => ({ grade: c.grade, low: r6(c.low), high: r6(c.high), pd: r6(c.pd), apart: c.apart })) },
  };
  return { state, result: { headline, numbers: numbersOut, tables, points, cannot, data } };
}

/** At most two proposals, each a question. A person raises or turns down each one. */
function findings(test, model = {}) {
  const { state, result } = test || {}, d = result && result.data, out = [];
  if (!d) return out;
  const tail = `\n${result.cannot[0]} ${result.cannot[1]}`, add = (title, severity, detail) => out.push({ title: title.slice(0, 300), severity, detail, source: 'Performance check', owner: (model && model.owner) || null });
  const high = model && model.tier === 'High', what = d.higher.length ? `in ${grades(d.higher)}` : 'over the whole book';
  if ((d.counts_state === 'Over' || d.counts_state === 'Watch') && (d.higher.length || d.book.higher)) {
    if (state === 'Cannot tell') add(`Question for the CFO: do the PD and the defaults counted ${what} speak of the same thing?`, 'Low', `${result.headline}\n${d.missing.join('\n')}${tail}`);
    else add(`Question for the CFO: why were defaults higher than the PD used for provisions ${what}?`, state === 'Over' ? (high ? 'High' : 'Medium') : 'Low', `${result.headline}\n${result.points.filter((p) => /^Grade .*expected/.test(p)).join('\n')}${tail}`.replace(/\n\n/g, '\n'));
  }
  const swap = d.falls.filter((x) => x.sure);
  if (d.card && d.card.apart.length) add(`Question for the CFO: why do the scorecard and the provisions use different PDs in ${grades(d.card.apart)}?`, 'Medium', `${result.points.find((p) => p.startsWith('Question to settle first'))}\nSettle this before the default rates are compared.`);
  else if (swap.length) add(`Question for the CFO: why does grade ${swap[0].high} show fewer defaults per loan than grade ${swap[0].low}?`, 'Medium', `${result.points.filter((p) => /^Grade .* has a higher PD than grade /.test(p) && !p.endsWith('chance.')).join('\n')}\nThe grades may not sort risk as they should.${tail}`);
  return out.slice(0, 2);
}

module.exports = { gate, look, run, findings, CONFIRM, UNITS, DEFAULT_CORRELATION, atLeast, bookAtLeast, jeffreys, pdInYear, overYears, rangeByDraws, rangeByFormula };

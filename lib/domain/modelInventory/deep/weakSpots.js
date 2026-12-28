'use strict';
// lib/domain/modelInventory/deep/weakSpots.js — where did the bad loans come
// from, and which groups go bad more often than their score says?
//
//   Split  every finished bad loan gets exactly one cause, in an order the
//          lender wrote down, so the parts add up to the whole.
//   Hunt   each group, and each pair of groups, is compared with other loans at
//          the same score. Groups are found in the earlier months and must show
//          again in the later months, which the search never saw.
//
// Only the lender's own outcomes are used, never a PD: a PD runs for 12 months
// and the outcome often for 6, so the two may not be compared.
//
// Test: Mantel-Haenszel over narrow score bands. Its bad loans are, by chance
// alone, a sum of independent yes/no draws, so the tail is read from a binomial
// with the same mean and spread. The normal curve gives false alarms when few
// loans go bad. Second method: logistic regression on score, month and group.
// Many tries: Holm at 5%, not Benjamini-Hochberg. Each group named goes to a
// committee as a statement of its own, so even one false name in twenty clean
// files is the most we accept.
//
// Every limit here is Halvor's own. The RBI gives no number.
// Pure functions, no database.

const { openCases, blankCodes, blankWith, toNumber, toDate, readDates, readOutcomes, firstRepeat } = require('./caseFile');
const rupees = require('./rupees');

const ALPHA = 0.05, OVERRIDE_ALPHA = 0.01, POWER_Z = 0.8416, DOUBLE = 2;
const MAX_VALUES = 30, MAX_GROUP_COLS = 20, MIN_LOANS = 30, MIN_EXPECTED = 4, MIN_PART_BAD = 20, MAX_ROUNDS = 10, MAX_FINDINGS = 5;
const MIN_BANDS = 10, MAX_BANDS = 200, LOANS_PER_BAND = 50;
const SMALL_ODDS = 1.3, SMALL_EXTRA = 10, OVERRIDE_RATIO = 1.5, OVERRIDE_EXTRA = 10, ODD_RATE = 0.3, LATE_COLUMN_ODDS = 20;
// A neighbour within this much of the log-likelihood fits as well as the group that was named (about 85% range, one step).
const RIVAL_LL = 1, RIVAL_SHARE = 0.2, MAX_RIVALS = 8;
const CAUSES = ['override', 'scope', 'weak', 'ordinary'];
const CAUSE_TEXT = { override: "Approved against the system's refusal", scope: 'Outside the approved purpose', weak: 'In a confirmed weak spot', ordinary: 'Ordinary risk' };

// ---------------------------------------------------------------- texts
const num = (x) => Math.round(x).toLocaleString('en-IN');
const pct = (x) => (Number.isFinite(x) ? `${(x * 100).toFixed(1)}%` : '-');
const r4 = (x) => (Number.isFinite(x) ? Math.round(x * 1e4) / 1e4 : null);
const small = (x) => x.toLocaleString('en-IN', { maximumFractionDigits: 4 });
const money = (x) => rupees.money(x, 2);
const odds = (x) => (x > 99 ? 'over 99' : x.toFixed(2));
const plural = (n, one, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;
const clean = (v) => v.replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim();
const day = (s) => `${s.slice(8)}-${s.slice(5, 7)}-${s.slice(0, 4)}`;

// ---------------------------------------------------------------- arithmetic
function lnGamma(x) {
  if (x < 10) { let f = 1; while (x < 10) f *= x++; return lnGamma(x) - Math.log(f); }
  const y = 1 / (x * x);
  return (x - 0.5) * Math.log(x) - x + 0.9189385332046727 + (1 / 12 - y * (1 / 360 - y * (1 / 1260 - y / 1680))) / x;
}
/** Share of a beta(a, b) curve below x, by its continued fraction. */
function betaBelow(x, a, b) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  if (x > (a + 1) / (a + b + 2)) return 1 - betaBelow(1 - x, b, a);
  const TINY = 1e-300, front = Math.exp(lnGamma(a + b) - lnGamma(a) - lnGamma(b) + a * Math.log(x) + b * Math.log1p(-x));
  let c = 1, d = 1 - ((a + b) * x) / (a + 1); d = 1 / (Math.abs(d) < TINY ? TINY : d);
  let h = d;
  for (let m = 1; m <= 20000; m++) {
    const step = (t) => { d = 1 + t * d; d = 1 / (Math.abs(d) < TINY ? TINY : d); c = 1 + t / c; if (Math.abs(c) < TINY) c = TINY; h *= d * c; return d * c; };
    step((m * (b - m) * x) / ((a + 2 * m - 1) * (a + 2 * m)));
    if (Math.abs(step((-(a + m) * (a + b + m) * x) / ((a + 2 * m) * (a + 2 * m + 1))) - 1) < 1e-13) break;
  }
  return (front * h) / a;
}
/** Chance of `seen` or more when `expected` is the mean and `spread` the variance (spread < mean). */
function chance(seen, expected, spread) {
  if (seen <= 0 || expected <= 0) return 1;
  const p = Math.min(1 - 1e-12, Math.max(1e-9, 1 - spread / expected)), n = expected / p;
  return seen >= n + 1 ? 0 : betaBelow(p, seen, n - seen + 1);
}
/** The normal curve's upper tail. */
function tail(z) {
  const x = Math.abs(z) / Math.SQRT2, t = 1 / (1 + x / 2);
  const e = t * Math.exp(-x * x - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
  return z >= 0 ? e / 2 : 1 - e / 2;
}
function zFor(p) { let lo = -40, hi = 40; for (let i = 0; i < 80; i++) { const m = (lo + hi) / 2; if (tail(m) > p) lo = m; else hi = m; } return (lo + hi) / 2; }
/** Holm: which of these chances hold when all of them were tried. */
function holm(ps, alpha) {
  const at = ps.map((_, i) => i).sort((a, b) => ps[a] - ps[b]), ok = new Array(ps.length).fill(false);
  for (let i = 0; i < at.length && ps[at[i]] <= alpha / (at.length - i); i++) ok[at[i]] = true;
  return ok;
}

/** Narrow score bands with about equal loans. Equal scores stay together; loans without a score get a band of their own when `blanks`. */
function bandsOf(score, idx, blanks = false) {
  const s = Float64Array.from(idx.filter((i) => !Number.isNaN(score[i]))).map((i) => score[i]).sort();
  const want = Math.min(MAX_BANDS, Math.max(MIN_BANDS, Math.floor(s.length / LOANS_PER_BAND))), edges = [];
  for (let b = 1; b < want && s.length; b++) { const v = s[Math.min(s.length - 1, Math.ceil((b * s.length) / want) - 1)]; if (v !== edges[edges.length - 1] && v < s[s.length - 1]) edges.push(v); }
  const band = new Int32Array(score.length).fill(-1);
  for (const i of idx) { if (Number.isNaN(score[i])) { if (blanks) band[i] = edges.length + 1; continue; } band[i] = place(score[i], edges); }
  return { band, count: edges.length + 1 + (blanks ? 1 : 0), scoreBands: edges.length + 1 };
}
const place = (x, edges) => { let lo = 0, hi = edges.length; while (lo < hi) { const m = (lo + hi) >> 1; if (x <= edges[m]) hi = m; else lo = m + 1; } return lo; };

/** Group against others at the same score. `side(i)` is 1 for the group, 0 for the others, anything else is left out. */
function compare(idx, side, y, bands) {
  const K = bands.count, a = new Float64Array(K), n1 = new Float64Array(K), c = new Float64Array(K), n0 = new Float64Array(K);
  for (const i of idx) { const s = side(i), k = bands.band[i]; if (s === 1) { n1[k]++; a[k] += y[i]; } else if (s === 0) { n0[k]++; c[k] += y[i]; } }
  let n = 0, seen = 0, all = 0, exp = 0, v = 0, twin = 0, twinSeen = 0, twinExp = 0, R = 0, S = 0, PR = 0, QS = 0, mix = 0;
  for (let k = 0; k < K; k++) {
    n += n1[k]; all += a[k];
    const N = n1[k] + n0[k], M = a[k] + c[k];
    if (!n1[k] || !n0[k]) continue;
    seen += a[k]; exp += (n1[k] * M) / N; if (N > 1) v += (n1[k] * n0[k] * M * (N - M)) / (N * N * (N - 1));
    twin += n1[k]; twinSeen += a[k]; twinExp += (n1[k] * c[k]) / n0[k];
    const r = (a[k] * (n0[k] - c[k])) / N, s = ((n1[k] - a[k]) * c[k]) / N, p = (a[k] + n0[k] - c[k]) / N, q = 1 - p;
    R += r; S += s; PR += p * r; mix += p * s + q * r; QS += q * s;
  }
  const or = S > 0 ? R / S : R > 0 ? Infinity : NaN;
  const se = R > 0 && S > 0 ? Math.sqrt(PR / (2 * R * R) + mix / (2 * R * S) + QS / (2 * S * S)) : Infinity; // Robins, Breslow and Greenland
  return { n, all, seen, exp, v, z: v > 0 ? (seen - exp) / Math.sqrt(v) : 0, p: v > 0 ? chance(seen, exp, v) : 1, or, se, twin, twinSeen, twinExp, perBand: { n1, n0, c } };
}

// ---------------------------------------------------------------- the search
const same = (a, b) => a && a.c1 === b.c1 && a.v1 === b.v1 && a.c2 === b.c2 && a.v2 === b.v2;
const holds = (cols, s) => (s.c2 === undefined ? ((x, v) => (i) => x[i] === v)(cols[s.c1].code, s.v1) : ((x, v, x2, v2) => (i) => x[i] === v && x2[i] === v2)(cols[s.c1].code, s.v1, cols[s.c2].code, s.v2));

/** Seen and expected for every group, and every pair of groups when `pairs`, in few passes over the loans. */
function scan(cols, idx, y, bands, pairs = true) {
  const K = bands.count, band = bands.band, N = new Float64Array(K), M = new Float64Array(K), out = [];
  for (const i of idx) { N[band[i]]++; M[band[i]] += y[i]; }
  const e1 = new Float64Array(K), v1 = new Float64Array(K);
  for (let k = 0; k < K; k++) { e1[k] = N[k] ? M[k] / N[k] : 0; v1[k] = N[k] > 1 ? (M[k] * (N[k] - M[k])) / (N[k] * N[k] * (N[k] - 1)) : 0; }
  const total = idx.length, singles = cols.map(() => []);
  const cell = (n, m, at) => {
    let c = 0, s = 0, e = 0, v = 0;
    for (let k = 0; k < K; k++) { const x = n[at + k]; if (!x) continue; c += x; s += m[at + k]; e += x * e1[k]; v += x * (N[k] - x) * v1[k]; }
    return { n: c, seen: s, exp: e, v };
  };
  const keep = (spot, s) => {
    if (s.n < MIN_LOANS || total - s.n < MIN_LOANS || s.exp < MIN_EXPECTED || !(s.v > 0)) return;
    out.push({ ...spot, ...s, z: (s.seen - s.exp) / Math.sqrt(s.v), p: chance(s.seen, s.exp, s.v) });
  };
  cols.forEach((c, i) => {
    const n = new Int32Array(c.size * K), m = new Int32Array(c.size * K);
    for (const r of idx) { const at = c.code[r] * K + band[r]; n[at]++; m[at] += y[r]; }
    for (let v = 0; v < c.size; v++) { const s = cell(n, m, v * K); singles[i][v] = s; keep({ c1: i, v1: v }, s); }
  });
  if (pairs) for (let i = 0; i < cols.length; i++) for (let j = i + 1; j < cols.length; j++) {
    const A = cols[i], B = cols[j], n = new Int32Array(A.size * B.size * K), m = new Int32Array(A.size * B.size * K);
    for (const r of idx) { const at = (A.code[r] * B.size + B.code[r]) * K + band[r]; n[at]++; m[at] += y[r]; }
    // A pair that holds the same loans as one of its two groups says nothing new.
    for (let a = 0; a < A.size; a++) for (let b = 0; b < B.size; b++) { const s = cell(n, m, (a * B.size + b) * K); if (s.n !== singles[i][a].n && s.n !== singles[j][b].n) keep({ c1: i, v1: a, c2: j, v2: b }, s); }
  }
  return out;
}
const strongest = (l) => l.reduce((a, b) => (!a || b.p < a.p || (b.p === a.p && b.z > a.z) ? b : a), null);

/** One group or a pair inside it: which describes what is seen? Compares the rest of the group with the pair. */
function describe(top, list, cols, idx, y, bands) {
  const against = (parent, child) => {
    const inP = holds(cols, parent), inC = holds(cols, child);
    const pair = compare(idx, (i) => (inC(i) ? 1 : inP(i) ? 2 : 0), y, bands), rest = compare(idx, (i) => (inC(i) ? 2 : inP(i) ? 1 : 0), y, bands);
    const lp = Math.log(pair.or), lr = Math.log(rest.or);
    return { shares: lr > lp / 2 && lr > 1.645 * rest.se, apart: (lp - lr) / Math.hypot(pair.se, rest.se) > 3 && !(lr > lp / 2) };
  };
  if (top.c2 !== undefined) {
    // The rest of the group is just as bad, so the wider name is the true one.
    const parents = list.filter((s) => s.c2 === undefined && ((s.c1 === top.c1 && s.v1 === top.v1) || (s.c1 === top.c2 && s.v1 === top.v2))).filter((s) => against(s, top).shares);
    return strongest(parents) || top;
  }
  const child = strongest(list.filter((s) => s.c2 !== undefined && s.z > 0 && ((s.c1 === top.c1 && s.v1 === top.v1) || (s.c2 === top.c1 && s.v2 === top.v1))));
  return child && against(top, child).apart ? child : top;
}

/** Take the strongest group, set its loans aside, look again. What is left of its echoes then shows nothing. */
function search(cols, idx, y, bands, { alpha, pairs = true, enough = () => true }) {
  const spots = [];
  let left = idx, tried = 0;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const list = scan(cols, left, y, bands, pairs);
    if (!round) tried = list.length;
    const ok = holm(list.map((s) => s.p), alpha), top = strongest(list.filter((s, i) => ok[i] && enough(s, left)));
    if (!top) break;
    const spot = pairs ? describe(top, list, cols, left, y, bands) : top, inside = holds(cols, spot);
    spots.push(spot); left = left.filter((i) => !inside(i));
  }
  return { spots, tried };
}

/**
 * Second method: logistic regression of "went bad" on the score (a bent line, no bands), the month and each spot.
 * Returns log odds per spot, the fit, and each loan's chance with and without its spot.
 */
function regress(idx, y, rank, month, months, spotOf, spots) {
  const KNOTS = [0.05, 0.2, 0.4, 0.6, 0.8, 0.95], S = 2 + KNOTS.length, P = S + months - 1 + spots, b = new Float64Array(P);
  const at = new Int32Array(S + 2), x = new Float64Array(S + 2).fill(1);
  const load = (i) => {
    x[0] = 1; x[1] = rank[i] - 0.5; for (let k = 0; k < KNOTS.length; k++) x[2 + k] = Math.max(0, rank[i] - KNOTS[k]);
    let c = S; for (let k = 0; k < S; k++) at[k] = k;
    if (month[i] > 0) { at[c] = S + month[i] - 1; x[c++] = 1; }
    if (spots && spotOf[i] >= 0 && spotOf[i] < spots) { at[c] = S + months - 1 + spotOf[i]; x[c++] = 1; }
    return c;
  };
  const eta = (w, c) => { let s = 0; for (let k = 0; k < c; k++) s += w[at[k]] * x[k]; return s; };
  const RIDGE = 1e-4; // keeps an empty month or a group without good loans from running away
  const fitOf = (w) => { let l = 0; for (const i of idx) { const e = eta(w, load(i)); l += y[i] * e - (e > 0 ? e + Math.log1p(Math.exp(-e)) : Math.log1p(Math.exp(e))); } for (const v of w) l -= (RIDGE * v * v) / 2; return l; };
  let ll = fitOf(b);
  for (let round = 0; round < 40; round++) {
    const H = Array.from({ length: P }, () => new Float64Array(P)), g = new Float64Array(P);
    for (const i of idx) { const c = load(i), p = 1 / (1 + Math.exp(-eta(b, c))), w = p * (1 - p), e = y[i] - p; for (let k = 0; k < c; k++) { g[at[k]] += e * x[k]; const h = H[at[k]]; for (let m = 0; m < c; m++) h[at[m]] += w * x[k] * x[m]; } }
    for (let k = 0; k < P; k++) { H[k][k] += RIDGE; g[k] -= RIDGE * b[k]; }
    const step = solve(H, g);
    let size = 1, next, nl;
    for (;;) { next = b.map((v, k) => v + size * step[k]); nl = fitOf(next); if (nl >= ll - 1e-9 || size < 1e-3) break; size /= 2; }
    const gain = nl - ll; if (gain > 0) { b.set(next); ll = nl; }
    if (gain < 1e-7) break;
  }
  return { ll, coef: Array.from(b.subarray(S + months - 1)), chanceOf: (i, withSpot) => { const c = load(i), own = spots && spotOf[i] >= 0 && spotOf[i] < spots; return 1 / (1 + Math.exp(-eta(b, c - (own && !withSpot ? 1 : 0)))); } };
}
/** Gaussian elimination with row swaps. */
function solve(A, g) {
  const n = g.length, M = A.map((r, i) => [...r, g[i]]);
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = c + 1; r < n; r++) { const f = M[r][c] / M[c][c]; if (f) for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
  }
  const x = new Float64Array(n);
  for (let r = n - 1; r >= 0; r--) { let s = M[r][n]; for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k]; x[r] = s / M[r][r]; }
  return x;
}

/** Loans a group needs so that doubled odds are found in the earlier part and seen again in the later part, 4 times in 5. */
function loansNeeded(rate, share, tries, earlyShare) {
  const bad = (DOUBLE * rate) / (1 - rate + DOUBLE * rate), a = Math.sqrt(rate * (1 - rate)), b = Math.sqrt(bad * (1 - bad));
  const need = (alpha) => (zFor(alpha) * a + POWER_Z * b) ** 2 / ((bad - rate) ** 2 * (1 - share));
  return Math.ceil(Math.max(need(ALPHA / Math.max(1, tries)) / earlyShare, need(ALPHA) / (1 - earlyShare)));
}

/** The day that starts the later part: a month start when one leaves about half of the bad loans on each side. */
function cutDay(idx, date, y) {
  const by = new Map(); let B = 0;
  for (const i of idx) { by.set(date[i], (by.get(date[i]) || 0) + y[i]); B += y[i]; }
  let before = 0, best = null, bestMonth = null, last = '';
  for (const d of [...by.keys()].sort()) {
    const off = Math.abs(before / B - 0.5);
    if (last && off <= 0.3 && (!best || off < best.off)) best = { d, off };
    if (last && last.slice(0, 7) !== d.slice(0, 7) && off <= 0.15 && (!bestMonth || off < bestMonth.off)) bestMonth = { d: `${d.slice(0, 7)}-01`, off };
    before += by.get(d); last = d;
  }
  return (bestMonth || best || { d: null }).d;
}

/**
 * Other groups that share loans with this one and explain the bad loans as well as it does. The search has to
 * name one group, but where a neighbour fits equally, the file cannot say which of them is the reason.
 */
function rivalsOf(cols, spot, idx, y, bands, rank, month, steps) {
  const inside = holds(cols, spot), size = idx.filter(inside).length, ms = steps(idx), side = new Int32Array(rank.length);
  const fit = (f) => { side.fill(-1); for (const i of idx) if (f(i)) side[i] = 0; return regress(idx, y, rank, month, ms, side, 1).ll; };
  // "Dealer" and "Dealer in Pune" are one group when nearly every dealer is in Pune. Naming both says nothing new.
  const parts = (s) => [[s.c1, s.v1], [s.c2, s.v2]].filter(([c]) => c !== undefined).map((x) => x.join(' ')), nested = (a, b) => { const [p, q] = [parts(a), parts(b)].sort((x, y) => x.length - y.length); return p.every((x) => q.includes(x)); };
  const near = scan(cols, idx, y, bands).filter((s) => s.z > 3 && !same(s, spot)).map((s) => { const f = holds(cols, s); return { s, f, shared: idx.filter((i) => inside(i) && f(i)).length }; })
    .filter(({ s, shared }) => shared >= RIVAL_SHARE * Math.min(size, s.n) && !(nested(s, spot) && shared >= 0.95 * Math.max(size, s.n))).sort((a, b) => b.s.z - a.s.z).slice(0, MAX_RIVALS);
  if (!near.length) return [];
  const own = fit(inside);
  return near.map((r) => ({ spot: r.s, ahead: fit(r.f) - own })).filter((r) => r.ahead > -RIVAL_LL).sort((a, b) => b.ahead - a.ahead).slice(0, 2);
}

/** Part B. `idx` are finished loans the system approved, in scope, with a score. */
function hunt(cols, idx, y, score, date) {
  const B = idx.reduce((s, i) => s + y[i], 0), none = (why) => ({ why, loans: idx.length, bad: B, tried: 0, spots: [], thin: [], bands: 0 });
  if (!cols.length) return none('No column was chosen to look for groups in.');
  if (B < 2 * MIN_PART_BAD || idx.length - B < 2 * MIN_PART_BAD) return none(`Only ${plural(Math.min(B, idx.length - B), B <= idx.length - B ? 'bad loan' : 'good loan')} among those the system approved. At least ${2 * MIN_PART_BAD} are needed to look for weak spots.`);
  const from = cutDay(idx, date, y);
  if (!from) return none('The bad loans sit in too few dates to find a group in one part and check it in another.');
  const bands = bandsOf(score, idx), early = idx.filter((i) => date[i] < from), late = idx.filter((i) => date[i] >= from);
  const { spots: found, tried } = search(cols, early, y, bands, { alpha: ALPHA });

  // Each loan belongs to the first spot that holds it.
  const spotOf = new Int32Array(score.length).fill(-1), tests = found.map((s) => holds(cols, s));
  for (const i of idx) spotOf[i] = tests.findIndex((f) => f(i));
  const side = (k) => (i) => (spotOf[i] === k ? 1 : spotOf[i] < 0 ? 0 : 2);
  const rank = new Float64Array(score.length), month = new Int32Array(score.length);
  if (found.length) {
    const at = [...idx].sort((a, b) => score[a] - score[b]);
    for (let i = 0; i < at.length;) { let j = i; while (j < at.length && score[at[j]] === score[at[i]]) j++; for (let k = i; k < j; k++) rank[at[k]] = (i + j) / 2 / at.length; i = j; }
  }
  // At most 12 steps of time, so a group that grew in a bad month is not blamed for the month.
  const steps = (part) => { const ms = [...new Set(part.map((i) => date[i].slice(0, 7)))].sort(), per = Math.ceil(ms.length / 12), at = new Map(ms.map((m, k) => [m, Math.floor(k / per)])); for (const i of part) month[i] = at.get(date[i].slice(0, 7)); return Math.ceil(ms.length / per); };
  const lateTests = found.map((_, k) => compare(late, side(k), y, bands)), lateOk = holm(lateTests.map((t) => t.p), ALPHA);
  let second = [];
  if (found.length) {
    const ms = steps(late), full = regress(late, y, rank, month, ms, spotOf, found.length);
    second = found.map((_, k) => {
      const rest = late.filter((i) => spotOf[i] !== k), alone = spotOf.map((v) => (v > k ? v - 1 : v === k ? -1 : v));
      if (rest.length === late.length) return { odds: 1, z: 0 };
      const without = regress(late, y, rank, month, ms, alone, found.length - 1);
      return { odds: Math.exp(full.coef[k]), z: Math.sign(full.coef[k]) * Math.sqrt(Math.max(0, 2 * (full.ll - without.ll))) };
    });
  }
  const whole = found.length ? regress(idx, y, rank, month, steps(idx), spotOf, found.length) : null;
  const spots = found.map((s, k) => {
    const a = compare(early, side(k), y, bands), all = compare(idx, side(k), y, bands), l = lateTests[k];
    // Range of the extra bad loans: chance in the group itself, and chance in the loans it is compared with.
    let own = 0; const base = new Float64Array(bands.count), cnt = new Float64Array(bands.count);
    for (const i of idx) { const b = bands.band[i]; if (spotOf[i] === k && all.perBand.n0[b]) { const p = whole.chanceOf(i, true); own += p * (1 - p); base[b] += whole.chanceOf(i, false); cnt[b]++; } }
    let other = 0; for (let b = 0; b < bands.count; b++) if (cnt[b]) { const p = base[b] / cnt[b]; other += (cnt[b] ** 2 * p * (1 - p)) / all.perBand.n0[b]; }
    const extra = all.twinSeen - all.twinExp, wide = 1.96 * Math.sqrt(own + other);
    const agree = second[k].odds > 1 && second[k].z >= zFor(ALPHA), confirmed = lateOk[k] && agree, little = all.or < SMALL_ODDS || extra < SMALL_EXTRA;
    return { spot: s, inside: tests[k], early: a, late: l, all, odds2: Math.exp(whole.coef[k]), late2: second[k], extra, low: extra - wide, high: extra + wide, agree, confirmed, little };
  });

  // Last, because it sets the steps of time again.
  spots.forEach((s, k) => { s.rivals = rivalsOf(cols, s.spot, idx.filter((i) => spotOf[i] === k || spotOf[i] < 0), y, bands, rank, month, steps); });

  // Which groups hold enough loans for doubled odds to show?
  const thin = []; let judged = 0;
  const earlyShare = early.length / idx.length, list = compareSingles(cols, idx, y, bands);
  for (const s of list) {
    const need = s.share < 1 ? loansNeeded(Math.max(s.exp / s.n, 1e-4), s.share, tried, earlyShare) : Infinity;
    if (s.n >= need) judged++; else thin.push({ c1: s.c1, v1: s.v1, n: s.n, bad: s.seen, need });
  }
  return { loans: idx.length, bad: B, from, early: early.length, late: late.length, earlyBad: early.reduce((s, i) => s + y[i], 0), bands: bands.scoreBands, tried, spots, thin, judged, singles: list.length };
}
function compareSingles(cols, idx, y, bands) {
  const out = [], N = new Float64Array(bands.count), M = new Float64Array(bands.count);
  for (const i of idx) { N[bands.band[i]]++; M[bands.band[i]] += y[i]; }
  cols.forEach((c, k) => {
    const n = new Float64Array(c.size), b = new Float64Array(c.size), e = new Float64Array(c.size);
    for (const i of idx) { const v = c.code[i]; n[v]++; b[v] += y[i]; e[v] += M[bands.band[i]] / N[bands.band[i]]; }
    for (let v = 0; v < c.size; v++) if (n[v]) out.push({ c1: k, v1: v, n: n[v], seen: b[v], exp: e[v], share: n[v] / idx.length });
  });
  return out;
}

// ---------------------------------------------------------------- reading the file
const APPROVED = new Set(['approve', 'approved', 'accept', 'accepted', 'sanction', 'sanctioned', 'disbursed', 'booked', 'pass', 'passed', 'yes', 'y', 'true', '1', '1.0', 'auto approve', 'auto approved']);
const REFUSED = new Set(['refuse', 'refused', 'reject', 'rejected', 'decline', 'declined', 'deny', 'denied', 'fail', 'failed', 'no', 'n', 'false', '0', '0.0', 'auto reject', 'auto rejected', 'auto decline', 'auto declined', 'cancelled', 'canceled', 'withdrawn', 'not taken up']);
const REFERRED = new Set(['refer', 'referred', 'review', 'manual', 'manual review', 'pending', 'hold', 'on hold']);
const YES = 1, NO = 0, PERSON = 2, UNKNOWN = -1;
function readDecisions(values, name, blank) {
  const out = new Int8Array(values.length);
  for (let i = 0; i < values.length; i++) {
    const v = blank(values[i]); if (v === null) { out[i] = UNKNOWN; continue; }
    const k = clean(v).toLowerCase().replace(/[-_]/g, ' ');
    if (APPROVED.has(k)) out[i] = YES; else if (REFUSED.has(k)) out[i] = NO; else if (REFERRED.has(k)) out[i] = PERSON;
    else return { error: `Row ${i + 1}: "${name}" must say approved or refused (or referred to a person).` };
  }
  return { values: out };
}
function readNumbers(values, name, blank) {
  const out = new Float64Array(values.length);
  for (let i = 0; i < values.length; i++) { const v = blank(values[i]); if (v === null) { out[i] = NaN; continue; } const x = toNumber(v); if (x === null) return { error: `Row ${i + 1}: "${name}" does not hold a number. If this is a code for blank, add it to the blank codes.` }; out[i] = x; }
  return { values: out };
}
/** The values a column holds, or null when there are more than MAX_VALUES. */
function distinct(values, blank) {
  const by = new Map();
  for (const v of values) { const b = blank(v), t = b === null ? '' : clean(b), k = t.toLowerCase(); if (!by.has(k)) { if (by.size > MAX_VALUES) return null; by.set(k, t); } }
  return by.size - (by.has('') ? 1 : 0) > MAX_VALUES ? null : by;
}
/** A group column as small whole numbers with names. */
function readGroup(values, name, blank) {
  const by = distinct(values, blank), code = new Int32Array(values.length);
  if (by) {
    const keys = [...by.keys()].sort((a, b) => (a < b ? -1 : 1)), at = new Map(keys.map((k, i) => [k, i]));
    for (let i = 0; i < values.length; i++) { const b = blank(values[i]); code[i] = at.get(b === null ? '' : clean(b).toLowerCase()); }
    return { name, code, size: keys.length, labels: keys.map((k) => (k === '' ? '(blank)' : by.get(k).slice(0, 60))), kind: 'values' };
  }
  const x = readNumbers(values, name, blank);
  if (x.error) return { error: `"${name}" has more than ${MAX_VALUES} different values. Use a column with a few groups, or one that holds only numbers.` };
  const s = x.values.filter((v) => !Number.isNaN(v)).sort(), edges = [];
  for (let b = 1; b < 4; b++) { const v = s[Math.ceil((b * s.length) / 4) - 1]; if (v !== edges[edges.length - 1] && v < s[s.length - 1]) edges.push(v); }
  const labels = [...edges.map((e, i) => (i ? `over ${small(edges[i - 1])} to ${small(e)}` : `up to ${small(e)}`)), `over ${small(edges[edges.length - 1])}`, '(blank)'];
  for (let i = 0; i < values.length; i++) code[i] = Number.isNaN(x.values[i]) ? edges.length + 1 : place(x.values[i], edges);
  return { name, code, size: edges.length + 2, labels, kind: 'bands' };
}

const HINTS = {
  score: [/\bscore in production\b/, /^(final |application |model |risk )?score$/, /\bscore\b/], date: [/\b(applied|application|disbursed|disbursal|disbursement|booked|sanction(ed)?|approved)\b.*\b(on|date|dt)\b/, /\bdate\b/, /\bon$/],
  outcome: [/\bbad\b/, /\bdefault(ed)?\b/, /\b(npa|dpd|delinquent)\b/, /\boutcome\b/], decision: [/\b(system|model|auto|scorecard|engine)\b.*\bdecision\b/, /^decision$/], final: [/\bfinal\b.*\b(decision|status)\b/, /\bapproval status\b/],
  amount: [/\b(loan|applied|sanction(ed)?|disbursed)?\b ?amount\b/, /\bamt\b/], id: [/\b(loan|application|app|case|account|lead)\b ?(id|no|number|ref)\b/, /\bid$/],
};
/** What a person must confirm before the run. */
function look(files) {
  const f = openCases(files?.live || Buffer.alloc(0), { label: 'The file of live loans' });
  if (f.error) return f;
  const lower = f.headings.map((h) => h.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim());
  const blanks = {}, blankOf = {};
  // 0 is far from the few that went bad, but in a column of yes and no it is the answer "no", never a blank.
  const yesNo = (v) => !readOutcomes(v.filter((x) => x !== ''), '').error;
  for (const h of f.headings) { const b = blankCodes(f.col(h)).filter((c) => c.sure || !yesNo(f.col(h))); if (b.length) blanks[h] = b; blankOf[h] = blankWith(b.filter((c) => c.sure).map((c) => c.code)); }
  const some = (h) => { const out = [], c = f.col(h); for (let i = 0; i < c.length && out.length < 500; i++) { const v = blankOf[h](c[i]); if (v !== null) out.push(v); } return out; };
  const fits = {
    score: (v) => v.every((x) => toNumber(x) !== null) && new Set(v).size > 2, amount: (v) => v.every((x) => toNumber(x) !== null), date: (v) => v.every((x) => toDate(x)), outcome: (v) => !readOutcomes(v, '').error,
    decision: (v) => !readDecisions(v, '', blankWith()).error, final: (v) => !readDecisions(v, '', blankWith()).error, id: () => true,
  };
  const guess = {}, used = new Set();
  for (const k of ['id', 'date', 'final', 'decision', 'outcome', 'score', 'amount']) {
    guess[k] = null;
    for (const re of HINTS[k]) { const i = lower.findIndex((h, j) => !used.has(j) && re.test(h) && !(k === 'score' && /\b(bureau|cibil|experian|fraud|crif|equifax)\b/.test(h)) && some(f.headings[j]).length && fits[k](some(f.headings[j]))); if (i >= 0) { guess[k] = f.headings[i]; used.add(i); break; } }
  }
  const m = guess.outcome && /(\d+) ?m/.exec(lower[f.headings.indexOf(guess.outcome)]);
  guess.outcome_months = m && Number(m[1]) >= 1 && Number(m[1]) <= 60 ? Number(m[1]) : 6;
  let dates = null;
  if (guess.date) { const d = readDates(f.col(guess.date), guess.date, blankOf[guess.date]); if (!d.error) { let from = null, to = null; for (const v of d.values) if (v) { if (!from || v < from) from = v; if (!to || v > to) to = v; } dates = { from, to }; } }
  const groups = [];
  f.headings.forEach((h, j) => {
    if (used.has(j)) return;
    const by = distinct(f.col(h), blankOf[h]), v = some(h);
    if (!v.length || v.every((x) => toDate(x))) return;
    const numeric = v.every((x) => toNumber(x) !== null), names = by && [...by.values()].filter(Boolean).sort();
    if (by ? names.length < 2 : !numeric) return;
    // Age and gender belong in the fairness check, not in a lending rule, so a person must choose them.
    const fairness = /\b(age|gender|sex|religion|caste|marital|pin ?code|community)\b/.test(lower[j]);
    groups.push({ column: h, kind: by ? 'values' : 'bands', values: by ? names.length : 4, list: by ? names.map((x) => x.slice(0, 60)) : null, suggested: !fairness, note: fairness ? 'Belongs in the fairness check. Choose it only to look, never as a rule for lending.' : null });
  });
  return { headings: f.headings, rows: f.count, blanks, guess, dates, groups, amount_units: rupees.askAll(f) };
}

const addMonths = (d, m) => { const y = Number(d.slice(0, 4)), k = Number(d.slice(5, 7)) - 1 + m, last = new Date(Date.UTC(y, k + 1, 0)); return new Date(Date.UTC(last.getUTCFullYear(), last.getUTCMonth(), Math.min(last.getUTCDate(), Number(d.slice(8))))).toISOString().slice(0, 10); };

/** Reads and checks everything, or { error }. */
function read(files, o) {
  const f = openCases(files?.live || Buffer.alloc(0), { label: 'The file of live loans' });
  if (f.error) return f;
  const need = [['score', 'the score'], ['date', 'the date of the application'], ['outcome', 'whether the loan went bad']], opt = [['decision', "the system's decision"], ['final', 'the final decision'], ['amount', 'the amount applied for'], ['id', 'the loan number']];
  for (const [k, t] of [...need, ...opt]) { if (!o[k] && need.some((x) => x[0] === k)) return { error: `Choose the column that holds ${t}.` }; if (o[k] && !f.has(o[k])) return { error: `The file has no column "${String(o[k]).slice(0, 60)}". Choose the column that holds ${t}.` }; }
  const key = (h) => String(h).trim().toLowerCase(), used = [...need, ...opt].map(([k]) => o[k]).filter(Boolean).map(key);
  if (new Set(used).size < used.length) return { error: 'The score, date, outcome, decisions, amount and loan number must be different columns.' };
  if (typeof o.higher_is_safer !== 'boolean') return { error: 'Say whether a higher score means a safer customer.' };
  const months = o.outcome_months === undefined || o.outcome_months === null || o.outcome_months === '' ? 6 : Number(o.outcome_months);
  if (!Number.isInteger(months) || months < 1 || months > 60) return { error: 'The months until the outcome is known must be a whole number from 1 to 60.' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(o.as_of || '') || toDate(o.as_of) !== o.as_of) return { error: 'Give the date up to which outcomes were recorded, as 2026-03-31.' };
  const order = o.order || CAUSES;
  if (!Array.isArray(order) || order.length !== 4 || new Set(order).size !== 4 || order.some((c) => !CAUSES.includes(c)) || order[3] !== 'ordinary') return { error: 'The order must name each cause once: override, scope and weak in any order, then ordinary at the end.' };
  const blankOf = (name) => { const hit = Object.entries(o.blanks || {}).find(([h]) => key(h) === key(name)); return blankWith(hit ? [].concat(hit[1]) : []); };

  if (o.id) { const twice = firstRepeat(f.col(o.id)); if (twice) return { error: `Row ${twice}: this loan number is already in the file. Keep one row per application.` }; }
  const score = readNumbers(f.col(o.score), o.score, blankOf(o.score)); if (score.error) return score;
  const date = readDates(f.col(o.date), o.date, blankOf(o.date)); if (date.error) return date;
  const bad = readOutcomes(f.col(o.outcome), o.outcome, blankOf(o.outcome)); if (bad.error) return bad;
  if (!bad.values.some((v) => v === false)) return { error: `Every loan with an outcome in "${o.outcome}" went bad, so there is nothing to compare. Check that 0 or "no" is in the file and is not read as blank.` };
  const read1 = (k, fn) => (o[k] ? fn(f.col(o[k]), o[k], blankOf(o[k])) : { values: null });
  const system = read1('decision', readDecisions); if (system.error) return system;
  const final = read1('final', readDecisions); if (final.error) return final;
  const amount = o.amount ? rupees.readAmounts(f.col(o.amount).map((v) => { const b = blankOf(o.amount)(v); return b === null ? '' : b; }), o.amount, o.amount_unit) : { values: null }; if (amount.error) return amount;

  const names = [...new Map((Array.isArray(o.groups) ? o.groups : []).map((g) => [key(g), g])).values()], cols = [], flat = [];
  if (names.length > MAX_GROUP_COLS) return { error: `Choose at most ${MAX_GROUP_COLS} columns to look for groups in.` };
  for (const g of names) {
    if (!f.has(g)) return { error: `The file has no column "${String(g).slice(0, 60)}" to look for groups in.` };
    if (used.includes(key(g)) && !(o.amount && key(g) === key(o.amount))) return { error: `"${String(g).slice(0, 60)}" cannot be a group: it is already used as the score, date, outcome, decision or loan number.` };
    const c = readGroup(f.col(g), f.headings.find((h) => key(h) === key(g)), blankOf(g));
    if (c.error) return c;
    if (c.size < 2) flat.push(c.name); else cols.push(c);
  }

  const outside = new Uint8Array(f.count), unclear = new Uint8Array(f.count), scope = [].concat(o.scope || []);
  for (const s of scope) {
    if (!s?.column || !f.has(s.column)) return { error: 'The approved purpose names a column that the file does not have.' };
    const v = f.col(s.column), blank = blankOf(s.column);
    if (Array.isArray(s.only)) {
      const ok = new Set(s.only.map((x) => clean(String(x)).toLowerCase())); let hits = 0;
      for (let i = 0; i < v.length; i++) { const b = blank(v[i]); if (b === null) unclear[i] = 1; else if (ok.has(clean(b).toLowerCase())) hits++; else outside[i] = 1; }
      if (!hits) return { error: `None of the values in the approved purpose appear in "${s.column}". Check the spelling.` };
    } else {
      const lim = (x) => (x === undefined || x === null || x === '' ? null : Number(x)), max = lim(s.max), min = lim(s.min);
      if ((max === null && min === null) || Number.isNaN(max) || Number.isNaN(min)) return { error: `Give the values allowed, or a highest or lowest number, for "${s.column}" in the approved purpose.` };
      const x = readNumbers(v, s.column, blank); if (x.error) return x;
      for (let i = 0; i < v.length; i++) { if (Number.isNaN(x.values[i])) unclear[i] = 1; else if ((max !== null && x.values[i] > max) || (min !== null && x.values[i] < min)) outside[i] = 1; }
    }
  }
  return { n: f.count, score: score.values, date: date.values, bad: bad.values, system: system.values, final: final.values, amount: amount.values, amount_unit: amount.unit, cols, flat, outside, unclear, scope, months, order };
}

// ---------------------------------------------------------------- the run
function run(files, options) {
  const o = options || {}, d = read(files, o);
  if (d.error) return { error: d.error, ...(d.personal && { personal: true }) };
  const { n, score, date, bad, system, final, amount, cols } = d, asOf = o.as_of;

  // Who is in the book: loans given, old enough, with an outcome.
  const ripe = new Map(), isRipe = (t) => { if (!ripe.has(t)) ripe.set(t, addMonths(t, d.months) <= asOf); return ripe.get(t); };
  const book = [], left = { young: 0, early: 0, earlyBad: 0, noOutcome: 0, noDate: 0, refusedWithOutcome: 0, after: 0 };
  let given = 0;
  for (let i = 0; i < n; i++) {
    if (date[i] && date[i] > asOf) left.after++;
    if (final ? final[i] !== YES : bad[i] === null && !(system && system[i] === YES)) { if (final && bad[i] !== null) left.refusedWithOutcome++; continue; }
    given++;
    if (!date[i]) { left.noDate++; continue; }
    if (!isRipe(date[i])) { left.young++; if (bad[i] !== null) { left.early++; if (bad[i]) left.earlyBad++; } continue; }
    if (bad[i] === null) { left.noOutcome++; continue; }
    book.push(i);
  }
  if (!book.length) return { error: `No loan in the file is ${d.months} months old on ${day(asOf)} and has an outcome. Check the date and the months.` };
  const y = new Uint8Array(n); for (const i of book) y[i] = bad[i] ? 1 : 0;
  const B = book.reduce((s, i) => s + y[i], 0), rate = B / book.length;

  // Part B first, because a confirmed weak spot is one of the causes in part A.
  const over = (i) => system !== null && system[i] === NO, passed = (i) => system === null || system[i] === YES;
  const clear = book.filter((i) => passed(i) && !d.outside[i] && !Number.isNaN(score[i]));
  const h = hunt(cols, clear, y, score, date);
  const name = (s) => { const one = (c, v) => `${cols[c].name} ${cols[c].labels[v]}`; return s.c2 === undefined ? one(s.c1, s.v1) : `${one(s.c1, s.v1)} with ${one(s.c2, s.v2)}`; };
  const amt = (i) => (amount && !Number.isNaN(amount[i]) ? amount[i] : 0), noAmount = amount ? book.filter((i) => Number.isNaN(amount[i])).length : 0;
  const inside = (s) => clear.filter(s.inside);
  for (const s of h.spots) { s.name = name(s.spot); s.others = s.rivals.map((r) => name(r.spot)); s.called = s.others.length ? `${s.name}, or ${s.others.join(', or ')}` : s.name; const l = inside(s); s.loans = l.length; s.bad = l.reduce((a, i) => a + y[i], 0); s.badAmount = l.reduce((a, i) => a + (y[i] ? amt(i) : 0), 0); s.badSince = s.late.all; }
  const confirmed = h.spots.filter((s) => s.confirmed), faded = h.spots.filter((s) => !s.confirmed), solid = confirmed.filter((s) => !s.little);

  // Part A.
  const fits = { override: over, scope: (i) => d.outside[i] === 1, weak: (i) => confirmed.some((s) => s.inside(i)), ordinary: () => true };
  const flag = new Uint8Array(n); for (const i of book) flag[i] = (fits.override(i) ? 1 : 0) | (fits.scope(i) ? 2 : 0) | (fits.weak(i) ? 4 : 0) | 8;
  const BIT = { override: 1, scope: 2, weak: 4, ordinary: 8 };
  const divide = (order) => { const t = Object.fromEntries(CAUSES.map((c) => [c, { loans: 0, bad: 0, amount: 0, badAmount: 0 }])); for (const i of book) { const x = t[order.find((c) => flag[i] & BIT[c])]; x.loans++; x.bad += y[i]; x.amount += amt(i); if (y[i]) x.badAmount += amt(i); } return t; };
  const split = divide(d.order), rest = CAUSES.slice(0, 3), orders = rest.flatMap((a) => rest.filter((b) => b !== a).map((b) => [a, b, rest.find((c) => c !== a && c !== b), 'ordinary'])).map((l) => ({ l, t: divide(l) }));
  const largest = (t) => rest.reduce((a, c) => (t[c].bad > t[a].bad ? c : a), d.order[0]);
  const swing = rest.map((c) => { const v = orders.map((x) => x.t[c].bad); return { cause: c, low: Math.min(...v), high: Math.max(...v) }; }).sort((a, b) => b.high - b.low - (a.high - a.low))[0];
  const changes = orders.some((x) => largest(x.t) !== largest(split));

  const ovAll = book.filter(over), ovBad = ovAll.filter((i) => y[i]), ovGood = ovAll.length - ovBad.length, sum = (l) => l.reduce((a, i) => a + amt(i), 0);
  const ov = overrideShares({ n, system, final, date, asOf, score, cols });

  // The score's own direction, only to warn: a wrong tick here would mislead every other test too.
  const half = [...clear].sort((a, b) => score[a] - score[b]), mid = half.length >> 1, lowBad = half.slice(0, mid).reduce((s, i) => s + y[i], 0) / (mid || 1), highBad = half.slice(mid).reduce((s, i) => s + y[i], 0) / (half.length - mid || 1);
  const gapSe = Math.sqrt((4 * h.bad * (h.loans - h.bad)) / (h.loans ** 3 || 1)), backwards = gapSe > 0 && (o.higher_is_safer ? highBad - lowBad : lowBad - highBad) / gapSe > 3;

  let state = 'Within';
  if (h.why || (!h.spots.length && !h.judged)) state = 'Cannot tell';
  if (h.spots.length || (ov && ov.top)) state = 'Watch';
  if (solid.length) state = 'Over';

  const range = (s) => `${num(s.low)} to ${num(s.high)}`;
  const lead = solid[0] || confirmed[0];
  const share = (x) => `${num(x)} (${pct(x / B)})`;
  const splitLine = system ? `${share(split.override.bad)} were approved against the system's refusal` : `${share(split.ordinary.bad)} are ordinary risk`;
  const headline = lead ? `${num(lead.bad)} of ${num(B)} bad loans were ${lead.name}: about ${num(lead.extra)} more than other loans at the same score (range ${range(lead)}).${lead.others.length ? ` ${lead.others.join(' or ')} explains them as well, so the file cannot say which group is the reason.` : ''}`
    : state === 'Cannot tell' ? `${num(B)} of ${num(book.length)} finished loans went bad, but the file has too few to say whether a group does worse than its score.`
      : faded.length ? `One group to watch, not confirmed: ${faded[0].called} did worse than its score in the earlier months only.`
        : `No group does clearly worse than its score says. Of ${num(B)} bad loans, ${splitLine}.`;

  const points = [];
  if (rate > ODD_RATE) points.push(`${pct(rate)} of finished loans went bad. That is very high. Question: does "${o.outcome}" really mark a bad loan, and does the file hold every loan given?`);
  if (backwards) points.push('Loans with a safer score went bad more often than the rest. Check whether a higher score means a safer customer.');
  for (const s of confirmed) {
    points.push(`${s.name}: ${num(s.bad)} of ${num(s.loans)} went bad. Other loans at the same score suggest ${num(s.all.twinExp)} of ${num(s.all.twin)}. That is about ${num(s.extra)} extra bad loans (range ${range(s)}). It showed before ${day(h.from)} and again after.${s.little ? ' The effect is small.' : ''}`);
    if (s.others.length) points.push(`Not pinned down: ${s.others.join(' and ')} ${s.others.length === 1 ? 'shares' : 'share'} many of these loans and ${s.others.length === 1 ? 'explains' : 'explain'} the bad ones as well as ${s.name}. Open loan files from each before anyone changes a rule.`);
    if (s.all.or > LATE_COLUMN_ODDS) points.push(`${s.name} goes bad almost by definition. Check that this column was filled in before the loan was given, not after.`);
  }
  for (const s of faded) points.push(`${s.called} did worse than its score before ${day(h.from)}, but ${!(s.late.v > 0) || s.late.exp < MIN_EXPECTED ? 'later months hold too few such loans to check' : s.agree ? 'later months do not confirm it' : 'later months or the second method do not confirm it'}. Look again next quarter.`);
  if (h.why) points.push(h.why);
  else if (!h.spots.length) points.push(`${plural(h.tried, 'group and pair', 'groups and pairs')} of groups were tried. None went bad clearly more often than other loans at the same score.`);
  if (h.thin.length) points.push(`${num(h.thin.length)} of ${num(h.singles)} groups hold too few loans to judge: a group with twice the odds of going bad could be missed.`);
  if (system && ovAll.length) points.push(`Staff approved ${plural(ovAll.length, 'finished loan')} that the system had refused. ${num(ovBad.length)} went bad and ${num(ovGood)} did not.`);
  if (ov && ov.top) points.push(`${ov.top.name}: ${pct(ov.top.rate)} of the system's refusals were approved anyway, against ${pct(ov.top.others)} for the rest. Scores do not explain the gap.`);
  points.push(swing.high === swing.low ? 'No loan fits two causes, so the order of causes does not matter.' : `The order of causes ${changes ? 'changes which cause is largest' : 'does not change which cause is largest'}. The biggest move: "${CAUSE_TEXT[swing.cause]}" goes from ${num(swing.low)} to ${plural(swing.high, 'bad loan')}.`);
  if (left.early) points.push(`${plural(left.early, 'loan')} had an outcome before the ${d.months} months were over (${num(left.earlyBad)} bad). They were left out, because bad news comes first.`);
  if (left.noOutcome) points.push(`${plural(left.noOutcome, 'loan')} old enough ${left.noOutcome === 1 ? 'has' : 'have'} no outcome in the file. Ask why.`);
  if (left.refusedWithOutcome) points.push(`${plural(left.refusedWithOutcome, 'application')} ${left.refusedWithOutcome === 1 ? 'has' : 'have'} an outcome but no final approval. They were left out.`);
  if (left.noDate) points.push(`${plural(left.noDate, 'loan')} without a date ${left.noDate === 1 ? 'was' : 'were'} left out.`);
  if (left.after) points.push(`${plural(left.after, 'row')} ${left.after === 1 ? 'is' : 'are'} dated after ${day(asOf)}. Check the date up to which outcomes were recorded.`);
  const unsure = book.filter((i) => d.unclear[i] && !d.outside[i]).length, noScore = book.filter((i) => passed(i) && !d.outside[i] && Number.isNaN(score[i])).length, person = system ? book.filter((i) => system[i] === PERSON || system[i] === UNKNOWN).length : 0;
  if (unsure) points.push(`${plural(unsure, 'loan')} could not be checked against the approved purpose because the value is blank. They count as inside it.`);
  if (noScore) points.push(`${plural(noScore, 'loan')} without a score ${noScore === 1 ? 'is' : 'are'} in the split but not in the search.`);
  if (person) points.push(`${plural(person, 'loan')} had no clear system decision (blank or referred to a person). They are in the split but not in the search.`);
  if (amount && d.amount_unit !== 'Rs') points.push(`"${o.amount}" was read as ${d.amount_unit}.`);
  if (noAmount) points.push(`${plural(noAmount, 'loan')} had no amount, so the amounts are a little low.`);
  if (d.flat.length) points.push(`${d.flat.join(', ')} ${d.flat.length === 1 ? 'holds' : 'hold'} one value only, so there was nothing to compare.`);

  const A = !!amount, cash = (x) => (A ? [money(x)] : []);
  const row = (label, x) => [label, num(x.loans), num(x.bad), pct(x.bad / x.loans), ...cash(x.amount), ...cash(x.badAmount)];
  const whole = CAUSES.reduce((a, c) => { for (const k of Object.keys(a)) a[k] += split[c][k]; return a; }, { loans: 0, bad: 0, amount: 0, badAmount: 0 });
  const tables = [{
    title: 'Where the bad loans came from',
    note: `Each finished loan is counted once, under the first cause that fits, in this order.${d.scope.length ? ` Approved purpose: ${scopeText(d.scope)}.` : ' No approved purpose was given.'}${system ? '' : " No system decision was given, so staff approvals against the system cannot be shown."}`,
    columns: ['Cause', 'Loans', 'Bad loans', 'Bad rate', ...(A ? ['Amount applied for', 'Amount applied for on bad loans'] : [])],
    rows: [...d.order.map((c) => row(CAUSE_TEXT[c], split[c])), row('All', whole)],
  }];
  if (ovAll.length) tables.push({ title: "Loans approved against the system's refusal", note: 'Those that did not go bad earned money too. How refused customers would have paid is not known.', columns: ['Result', 'Loans', ...(A ? ['Amount applied for'] : [])], rows: [['Went bad', num(ovBad.length), ...cash(sum(ovBad))], ['Did not go bad', num(ovGood), ...cash(sum(ovAll) - sum(ovBad))]] });
  if (h.spots.length) {
    tables.push({
      title: 'Groups that do worse than their score says', note: `Loans the system approved, inside the approved purpose, compared in ${num(h.bands)} score bands. "Expected" is what other loans at the same score did. The range holds 95 times in 100.`,
      columns: ['Group', 'Loans', 'All bad loans', 'Expected', 'Extra bad loans', 'Range', 'Odds ratio', 'Odds ratio, second method', ...(A ? ['Amount applied for on all bad loans'] : []), 'Result'],
      rows: h.spots.map((s) => [s.name, num(s.loans), num(s.bad), num(s.all.twinExp), num(s.extra), range(s), odds(s.all.or), odds(s.odds2), ...cash(s.badAmount), s.confirmed ? (s.little ? 'Confirmed, small' : 'Confirmed') : 'Not confirmed']),
    });
    tables.push({
      title: 'Found early, checked later', note: `Groups were found in loans before ${day(h.from)} and checked in loans from that day. The later figures are the fairer measure of size. Here "expected" is chance alone, with the group counted in.`,
      columns: ['Group', 'Bad, earlier', 'Expected, earlier', 'Bad, later', 'Expected, later', 'Odds ratio, later (range)', 'Chance alone, later'],
      rows: h.spots.map((s) => [s.name, `${num(s.early.seen)} of ${num(s.early.twin)}`, s.early.exp.toFixed(1), `${num(s.late.seen)} of ${num(s.late.twin)}`, s.late.exp.toFixed(1), Number.isFinite(s.late.se) ? `${odds(s.late.or)} (${odds(s.late.or * Math.exp(-1.96 * s.late.se))} to ${odds(s.late.or * Math.exp(1.96 * s.late.se))})` : '-', s.late.p < 0.0001 ? 'below 0.01%' : `${(s.late.p * 100).toFixed(2)}%`]),
    });
  }
  if (h.thin.length) {
    const t = [...h.thin].sort((a, b) => b.n / b.need - a.n / a.need || b.n - a.n);
    tables.push({ title: 'Too few loans to judge', note: `Loans the group would need so that twice the odds of going bad is found 4 times in 5.${t.length > 20 ? ` The 20 closest of ${num(t.length)} are shown.` : ''}`, columns: ['Group', 'Loans', 'Bad loans', 'Loans needed'], rows: t.slice(0, 20).map((s) => [name(s), num(s.n), num(s.bad), Number.isFinite(s.need) ? num(s.need) : 'No other group to compare']) });
  }
  if (ov) tables.push({ title: "Who approves against the system's refusal", note: `Every application the system refused, with or without an outcome.${ov.rows.length > 20 ? ` The 20 highest of ${num(ov.rows.length)} groups are shown.` : ''}`, columns: ['Group', 'Refused by the system', 'Approved anyway', 'Share', 'Share in the rest'], rows: ov.rows.slice(0, 20).map((r) => [r.name, num(r.n), num(r.seen), pct(r.rate), pct(r.others)]) });

  const numbers = [
    { label: 'Finished loans', value: num(book.length), note: `Given, ${d.months} months old by ${day(asOf)}, outcome known` },
    { label: 'Bad loans', value: num(B), note: pct(rate) },
    ...(system ? [{ label: "Bad loans approved against the system's refusal", value: num(ovBad.length), note: `${num(ovGood)} others did not go bad` }] : []),
    { label: 'Weak spots confirmed', value: num(confirmed.length), note: `${num(h.tried)} groups and pairs tried` },
    ...(lead ? [{ label: 'Extra bad loans in the largest weak spot', value: num(lead.extra), note: `Range ${range(lead)}. All bad loans there: ${num(lead.bad)}` }] : []),
    { label: 'Loans too young to count', value: num(left.young), note: left.early ? `${num(left.early)} had an outcome recorded early` : undefined },
  ].map((x) => (x.note === undefined ? { label: x.label, value: x.value } : x));

  const cannot = [
    'Why a group goes bad. Someone must open the loan files.',
    'How refused customers would have paid. They have no outcome.',
    'Weak spots that need three groups together to show, or that sit in columns not chosen.',
    'Small effects. Groups with too few loans are listed as such, not cleared.',
    'What was finally lost. Amounts are those applied for, not what is still owed.',
    'The limits here are Halvor\'s own. The RBI gives no number.',
  ];
  const plain = (s) => ({
    name: s.name, or: s.others, columns: [s.spot.c1, s.spot.c2].filter((c) => c !== undefined).map((c) => cols[c].name), values: [[s.spot.c1, s.spot.v1], [s.spot.c2, s.spot.v2]].filter(([c]) => c !== undefined).map(([c, v]) => cols[c].labels[v]),
    confirmed: s.confirmed, small: s.little, loans: s.loans, bad: s.bad, matched_loans: s.all.twin, matched_bad: s.all.twinSeen, expected: r4(s.all.twinExp), extra: r4(s.extra), extra_low: r4(s.low), extra_high: r4(s.high), odds_ratio: r4(s.all.or), second_odds_ratio: r4(s.odds2), bad_amount: A ? r4(s.badAmount) : null,
    earlier: { loans: s.early.twin, bad: s.early.seen, expected: r4(s.early.exp), z: r4(s.early.z) }, later: { loans: s.late.twin, bad: s.late.seen, expected: r4(s.late.exp), z: r4(s.late.z), odds_ratio: r4(s.late.or), chance: s.late.p, second_odds_ratio: r4(s.late2.odds), second_z: r4(s.late2.z) },
  });
  const cleanCause = (x) => ({ loans: x.loans, bad: x.bad, rate: x.loans ? r4(x.bad / x.loans) : null, amount: A ? r4(x.amount) : null, bad_amount: A ? r4(x.badAmount) : null });
  return { state, result: { headline, numbers, tables, points, cannot, data: {
    rows: n, given, finished: book.length, bad: B, bad_rate: r4(rate), outcome_months: d.months, as_of: asOf, outcome_in_question: rate > ODD_RATE, direction_in_question: backwards,
    left_out: { too_young: left.young, recorded_early: left.early, recorded_early_bad: left.earlyBad, no_outcome: left.noOutcome, no_date: left.noDate, outcome_without_approval: left.refusedWithOutcome },
    split: { order: d.order, causes: Object.fromEntries(CAUSES.map((c) => [c, cleanCause(split[c])])), total: cleanCause(whole), order_changes_message: changes, swing },
    overrides: system ? { finished: ovAll.length, bad: ovBad.length, good: ovGood, bad_amount: A ? sum(ovBad) : null, good_amount: A ? sum(ovAll) - sum(ovBad) : null, refused: ov ? ov.refused : null, approved: ov ? ov.approved : null, concentration: ov && ov.top ? { name: ov.top.name, refused: ov.top.n, approved: ov.top.seen, rate: r4(ov.top.rate), rest: r4(ov.top.others), z: r4(ov.top.z), chance: ov.top.p } : null } : null,
    search: { loans: h.loans, bad: h.bad, from: h.from || null, bands: h.bands, tried: h.tried, groups: h.singles || 0, judged: h.judged || 0, why: h.why || null, spots: h.spots.map(plain), too_few: h.thin.slice(0, 200).map((s) => ({ name: name(s), loans: s.n, bad: s.bad, needed: Number.isFinite(s.need) ? s.need : null })) },
  } } };
}
const scopeText = (scope) => scope.map((s) => clean(String(s.text || (s.only ? `${s.column} ${s.only.join(', ')}` : `${s.column} ${[s.min !== undefined && s.min !== null && s.min !== '' ? `from ${small(Number(s.min))}` : '', s.max !== undefined && s.max !== null && s.max !== '' ? `up to ${small(Number(s.max))}` : ''].filter(Boolean).join(' ')}`))).slice(0, 200)).join('; ');

/** Of the applications the system refused, which group is approved anyway more often, at the same score? Null without both decisions. */
function overrideShares({ n, system, final, date, asOf, score, cols }) {
  if (!system || !final || !cols.length) return null;
  const idx = [], y = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (system[i] === NO && (final[i] === YES || final[i] === NO) && !(date[i] && date[i] > asOf)) { idx.push(i); y[i] = final[i]; }
  const seen = idx.reduce((s, i) => s + y[i], 0);
  if (seen < MIN_LOANS) return null;
  const bands = bandsOf(score, idx, true), list = compareSingles(cols, idx, y, bands).filter((s) => s.n >= MIN_LOANS && s.share < 1);
  const add = (s) => { const c = cols[s.c1]; return { ...s, name: `${c.name} ${c.labels[s.v1]}`, rate: s.seen / s.n, others: (seen - s.seen) / (idx.length - s.n) }; };
  const enough = (s, l) => { const a = l.reduce((t, i) => t + y[i], 0), others = (a - s.seen) / (l.length - s.n); return s.seen - s.exp >= OVERRIDE_EXTRA && s.seen / s.n >= OVERRIDE_RATIO * others; };
  const { spots } = search(cols, idx, y, bands, { alpha: OVERRIDE_ALPHA, pairs: false, enough });
  return { refused: idx.length, approved: seen, rows: list.map(add).sort((a, b) => b.rate - a.rate || b.n - a.n), top: spots[0] ? add(spots[0]) : null };
}

// ---------------------------------------------------------------- findings
/** Proposals only: one per confirmed weak spot (at most 5) and one for overrides that gather in one group. */
function findings(test, model) {
  const d = test?.result?.data; if (!d) return [];
  const label = test.label ? `, ${test.label}` : '', owner = model?.owner || null, high = model?.tier === 'High', source = 'Performance check';
  const out = d.search.spots.filter((s) => s.confirmed).slice(0, MAX_FINDINGS).map((s) => ({
    title: `Does worse than its score says: ${s.name}${label}`.slice(0, 300), severity: s.small ? 'Low' : high && s.odds_ratio >= 2 ? 'High' : 'Medium',
    detail: `${num(s.bad)} of ${num(s.loans)} loans went bad: about ${num(s.extra)} more than other loans at the same score (range ${num(s.extra_low)} to ${num(s.extra_high)}). Odds ratio ${odds(s.odds_ratio ?? Infinity)}, and ${odds(s.second_odds_ratio ?? Infinity)} by a second method.\nFound in loans before ${day(d.search.from)}, seen again in loans from that day: ${num(s.later.bad)} bad against ${num(s.later.expected)} by chance.\n${num(d.search.tried)} groups and pairs were tried, and the test allows for that. It shows where, not why.${s.or?.length ? ` ${s.or.join(' and ')} explains these loans as well, so the group itself is not pinned down.` : ''} Open a sample of these loan files before changing the model or the policy.`,
    source, owner,
  }));
  const c = d.overrides?.concentration;
  if (c) out.push({
    title: `System refusals are approved anyway most often in: ${c.name}${label}`.slice(0, 300), severity: 'Medium',
    detail: `The system refused ${num(c.refused)} applications in this group and staff approved ${num(c.approved)} of them (${pct(c.rate)}), against ${pct(c.rest)} in the rest. Scores do not explain the gap.\nAcross all groups, ${num(d.overrides.finished)} such loans have an outcome: ${num(d.overrides.bad)} went bad and ${num(d.overrides.good)} did not. Ask who may approve them and what reason is recorded.`,
    source, owner,
  });
  return out;
}

module.exports = { look, run, findings, readDecisions, CAUSES, chance, compare, bandsOf, holm, loansNeeded };

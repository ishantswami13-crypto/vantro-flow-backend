// FILE: tests/helpers/madeUpLender.js
// A made-up lender for the deep tests: an approved points table and a year of
// applications, with faults put in on purpose. It scores loans in its own way,
// without the code under test, so the two can be held against each other.

const CARD = { version: '3.2', base_points: 320, higher_is_safer: true, cutoff: 440, characteristics: [
  { column: 'bureau_score', bins: [{ missing: true, points: 28 }, { below: 620, points: 0 }, { below: 680, points: 24 }, { below: 730, points: 47 }, { below: 780, points: 68 }, { points: 90 }] },
  { column: 'foir', bins: [{ missing: true, points: 10 }, { below: 0.3, points: 46 }, { below: 0.45, points: 31 }, { below: 0.6, points: 14 }, { points: 0 }] },
  { column: 'months_in_job', bins: [{ missing: true, points: 8 }, { below: 12, points: 0 }, { below: 36, points: 13 }, { below: 84, points: 24 }, { points: 35 }] },
  { column: 'residence', bins: [{ missing: true, points: 6 }, { in: ['Owned'], points: 26 }, { in: ['Family'], points: 18 }, { in: ['Rented'], points: 4 }, { points: 0 }] }] };

function dice(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const step = (v, blank, edges, points) => { if (v === '') return blank; let i = 0; while (i < edges.length && v >= edges[i]) i++; return points[i]; };
/** The approved points, written out by hand rather than read from CARD. */
const approved = (a) => 320 + step(a.bureau, 28, [620, 680, 730, 780], [0, 24, 47, 68, 90]) + step(a.foir, 10, [0.3, 0.45, 0.6], [46, 31, 14, 0])
  + step(a.job, 8, [12, 36, 84], [0, 13, 24, 35]) + (a.home === '' ? 6 : { Owned: 26, Family: 18, Rented: 4 }[a.home] ?? 0);

/**
 * n applications from January to September 2026, as CSV rows and as text.
 * faults: blankFrom (a date from which a blank bureau score is given 0 points),
 * weak (how many times the odds of going bad for dealer two-wheeler loans),
 * overrides (share of refusals that dealers get approved anyway), base (moves the bad rate).
 */
function lender({ seed = 1, n = 6000, blankFrom = null, weak = 1, overrides = 0.05, base = 0 } = {}) {
  const R = dice(seed), pick = (l) => l[Math.floor(R() * l.length)], rows = [];
  for (let i = 0; i < n; i++) {
    const on = new Date(Date.UTC(2026, 0, 1 + Math.floor((i / n) * 270))).toISOString().slice(0, 10);
    const a = { bureau: R() < 0.2 ? '' : 560 + Math.floor(R() * 300), foir: R() < 0.02 ? '' : Math.round((0.1 + R() * 0.7) * 1000) / 1000, job: Math.floor(R() * 140), home: pick(['Owned', 'Family', 'Rented', 'Hostel']) };
    const channel = pick(['Dealer', 'Branch', 'App']), product = pick(['Two-wheeler', 'Personal']), right = approved(a);
    const live = blankFrom && on >= blankFrom && a.bureau === '' ? right - 28 : right, pass = live >= 440;
    const final = pass || R() < (channel === 'Dealer' ? overrides : Math.min(overrides, 0.05)) ? 'Approved' : 'Refused';
    let z = (430 - right) / 40 - 0.6 + base;
    if (weak !== 1 && channel === 'Dealer' && product === 'Two-wheeler') z += Math.log(weak);
    const bad = R() < 1 / (1 + Math.exp(-z)) ? 1 : 0;
    rows.push({ loan_id: `L${100000 + i}`, applied_on: on, ...{ bureau_score: a.bureau, foir: a.foir, months_in_job: a.job, residence: a.home }, channel, product, amount: 40000 + Math.floor(R() * 200) * 1000, score: live, decision: pass ? 'Approved' : 'Refused', final, bad_6m: final === 'Approved' && on < '2026-07-01' ? bad : '', approved: right });
  }
  const cols = Object.keys(rows[0] || {}).filter((c) => c !== 'approved');
  return { rows, cols, file: toCsv(rows, cols) };
}
const toCsv = (rows, cols = Object.keys(rows[0])) => Buffer.from([cols.join(','), ...rows.map((r) => cols.map((c) => r[c]).join(','))].join('\n'));

const REPLAY = { id: 'loan_id', date: 'applied_on', score: 'score', decision: 'decision', final: 'final', amount: 'amount', groups: ['channel', 'product'] };
const WEAK = { id: 'loan_id', date: 'applied_on', score: 'score', higher_is_safer: true, outcome: 'bad_6m', outcome_months: 6, as_of: '2026-12-26', decision: 'decision', final: 'final', amount: 'amount', groups: ['channel', 'product', 'residence'] };

module.exports = { CARD, REPLAY, WEAK, lender, toCsv, dice, approved };

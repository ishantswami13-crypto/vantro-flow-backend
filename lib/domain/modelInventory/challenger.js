'use strict';
// lib/domain/modelInventory/challenger.js — a model's score next to a second
// score on the same loans: which one tells good from bad better? This is one way
// to test a bought score whose vendor will not explain it (RBI paragraph 43).
// Reads a CSV and keeps results only. Pure functions, no database.
//
// The gap between the two is tested with the method of DeLong, DeLong and
// Clarke-Pearson (1988), which allows for both scores being on the same loans.
// The starting limit is Halvor's own. The RBI gives no number.

const { openCsv, power } = require('./performance');

const MIN_EACH = 50, DEFAULT_GAP = 0.05, SURE = 1.96, SHARES = [0.1, 0.2, 0.3];
const BAD = new Set(['1', 'bad', 'yes', 'y', 'true', 'default']), GOOD = new Set(['0', 'good', 'no', 'n', 'false', 'paid']);
const r4 = (x) => Math.round(x * 1e4) / 1e4;
const pct = (x) => `${Math.round(x * 1000) / 10}%`;

/** { mine, other, bad, blank } for the loans that have all three, or { error }. Error texts never repeat what a cell holds. */
function readPairs(buffer, cols) {
  const { headings, rows } = openCsv(buffer);
  const at = (name) => (name ? headings.findIndex((h) => h.toLowerCase() === String(name).trim().toLowerCase()) : -1);
  const mi = at(cols.score), oi = at(cols.other_score), bi = at(cols.outcome);
  if (mi < 0) return { error: "Choose the column that holds this model's score." };
  if (oi < 0) return { error: 'Choose the column that holds the second score.' };
  if (bi < 0) return { error: 'Choose the column that holds the outcome.' };
  if (new Set([mi, oi, bi]).size < 3) return { error: 'The two scores and the outcome must be different columns.' };
  const mine = [], other = [], bad = [], codes = cols.codes || [];
  let blank = 0, coded = 0, line = 1;
  for (const r of rows) {
    line++;
    const [a, b, o] = [mi, oi, bi].map((i) => (r[i] || '').trim());
    if (!a || !b || !o) { blank++; continue; }
    const x = Number(a), y = Number(b), k = o.toLowerCase();
    if (!Number.isFinite(x) || !Number.isFinite(y)) return { error: `Line ${line}: a score is not a number.` };
    if (!BAD.has(k) && !GOOD.has(k)) return { error: `Line ${line}: the outcome must be 1 (went bad) or 0 (did not).` };
    // Both scores are compared on the same loans, so a loan with no score in one of them is left out of both.
    if (codes.includes(x) || codes.includes(y)) { coded++; continue; }
    mine.push(x); other.push(y); bad.push(BAD.has(k));
  }
  const bads = bad.filter(Boolean).length, goods = bad.length - bads;
  if (bads < MIN_EACH || goods < MIN_EACH) return { error: `At least ${MIN_EACH} loans that went bad and ${MIN_EACH} that did not are needed, each with both scores. The file has ${bads} and ${goods}.` };
  return { mine, other, bad, blank, coded };
}

/** The place of each value in order, where equal values share the middle place. */
function midranks(v) {
  const at = v.map((_, i) => i).sort((a, b) => v[a] - v[b]), out = new Array(v.length);
  for (let i = 0; i < at.length;) { let j = i; while (j < at.length && v[at[j]] === v[at[i]]) j++; for (let k = i; k < j; k++) out[at[k]] = (i + j + 1) / 2; i = j; }
  return out;
}

/** For one score where higher means riskier: the area under its curve, and each loan's share in it. */
function placements(risk, bad) {
  const x = risk.filter((_, i) => bad[i]), y = risk.filter((_, i) => !bad[i]), m = x.length, n = y.length;
  const all = midranks([...x, ...y]), rx = midranks(x), ry = midranks(y);
  const v10 = x.map((_, i) => (all[i] - rx[i]) / n), v01 = y.map((_, i) => 1 - (all[m + i] - ry[i]) / m);
  return { auc: v10.reduce((a, b) => a + b, 0) / m, v10, v01 };
}

/** How many standard errors apart the two areas are. 0 when they cannot be told apart. */
function deLong(a, b) {
  const spread = (p, q) => { const d = p.map((v, i) => v - q[i]), mean = d.reduce((s, v) => s + v, 0) / d.length; return d.reduce((s, v) => s + (v - mean) ** 2, 0) / (d.length - 1) / d.length; };
  const se = Math.sqrt(spread(a.v10, b.v10) + spread(a.v01, b.v01));
  return se > 1e-12 ? (b.auc - a.auc) / se : 0;
}

/** Whether a score ranks the loans the wrong way round, by more than luck: most often the wrong answer to what a higher score means. */
function backwards({ auc, v10, v01 }) {
  const spread = (p) => p.reduce((s, v) => s + (v - auc) ** 2, 0) / (p.length - 1) / p.length;
  return auc < 0.5 - 1.96 * Math.sqrt(spread(v10) + spread(v01));
}

/** Of all loans that went bad, the share among the riskiest part of the list. A tie at the edge counts in proportion. */
function caught(risk, bad, share) {
  const want = share * risk.length, rows = risk.map((v, i) => [v, bad[i]]).sort((a, b) => b[0] - a[0]), total = bad.filter(Boolean).length;
  let taken = 0, hit = 0;
  for (let i = 0; i < rows.length && taken < want;) {
    let j = i, b = 0; while (j < rows.length && rows[j][0] === rows[i][0]) { if (rows[j][1]) b++; j++; }
    const part = Math.min(1, (want - taken) / (j - i)); hit += b * part; taken += (j - i) * part; i = j;
  }
  return hit / total;
}

function challenge({ mine, other, bad, blank, coded = 0 }, { higherIsSafer, otherHigherIsSafer, leastGap = DEFAULT_GAP, otherName }) {
  const risk = [higherIsSafer ? mine.map((v) => -v) : mine, otherHigherIsSafer ? other.map((v) => -v) : other];
  const [a, b] = risk.map((r) => placements(r, bad)), z = deLong(a, b);
  const gini = r4(2 * a.auc - 1), otherGini = r4(2 * b.auc - 1), gap = r4(otherGini - gini), sure = Math.abs(z) >= SURE;
  const result = {
    rows: bad.length, blank, coded, bads: bad.filter(Boolean).length, higher_is_safer: higherIsSafer, other_higher_is_safer: otherHigherIsSafer,
    mine: { gini, ks: r4(power(risk[0], bad, false).ks) }, other: { gini: otherGini, ks: r4(power(risk[1], bad, false).ks) }, gap, sure,
    caught: SHARES.map((s) => ({ share: s, mine: r4(caught(risk[0], bad, s)), other: r4(caught(risk[1], bad, s)) })), reasons: [],
  };
  const c = result.caught[1], chosen = ` The gap that counts was set to ${leastGap}.`;
  let state = 'Within';
  if (gini <= 0) { state = 'Over'; result.reasons.push('On these loans, this model does no better than guessing. Check that the direction of the score is right.'); }
  if (backwards(b)) { result.other_backwards = true; result.reasons.push(`${otherName} ranks these loans the wrong way round: its Gini is ${otherGini.toFixed(2)}. If the direction of that score was chosen wrongly, its real Gini is ${(-otherGini).toFixed(2)}${-otherGini - gini >= leastGap ? ', which is better than this model' : ''}.`); }
  if (gap >= leastGap) {
    if (sure) state = 'Over'; else if (state === 'Within') state = 'Watch';
    result.reasons.push(`${otherName} tells good from bad better: Gini ${otherGini.toFixed(2)}, against ${gini.toFixed(2)} for this model. Of the loans that went bad, the riskiest 20% by ${otherName} hold ${pct(c.other)}, and by this model ${pct(c.mine)}.${sure ? '' : ' With so few loans the gap could be chance.'} If ${otherName} uses this score as one of its inputs, it nearly always looks better. The gap then shows what the other inputs add, not that this score is weak.`);
  } else if (-gap >= leastGap && sure) result.reasons.push(`This model tells good from bad better: Gini ${gini.toFixed(2)}, against ${otherGini.toFixed(2)} for ${otherName}.`);
  // A gap that is no accident is told as it is, whatever limit somebody typed.
  else if (sure && gap > DEFAULT_GAP) { if (state === 'Within') state = 'Watch'; result.reasons.push(`${otherName} tells good from bad better, and not by chance: Gini ${otherGini.toFixed(2)}, against ${gini.toFixed(2)} for this model.${chosen}`); }
  else if (state === 'Within') result.reasons.push(`The two are close: Gini ${gini.toFixed(2)} for this model and ${otherGini.toFixed(2)} for ${otherName}.${sure ? '' : ' The difference could be chance.'}${leastGap !== DEFAULT_GAP ? chosen : ''}`);
  return { state, result };
}

function gapLimit(v) {
  const x = v === undefined || v === '' ? DEFAULT_GAP : Number(v);
  return x >= 0.01 && x <= 0.5 ? { value: x } : { error: 'The gap must be between 0.01 and 0.5.' };
}

/** A finding to propose for this test, or null. A person raises it or turns it down. */
function challengeFinding({ other, label, data_to: to, state, result }, model) {
  if (state === 'Within') return null;
  return {
    title: `${result.gap > 0 ? 'A second score does better' : 'No better than guessing'}: ${other}, ${label}`.slice(0, 300), severity: state === 'Watch' ? 'Low' : result.mine.gini <= 0 && model.tier === 'High' ? 'High' : 'Medium',
    detail: `${result.reasons.join('\n')}\nTested on ${result.rows} loans, with data up to ${to}. Only loans that were given have an outcome, so this says nothing about people who were refused. A score that was used to choose these loans can look weaker here than it is.`,
    source: 'Performance check', owner: model.owner || null,
  };
}

module.exports = { readPairs, challenge, gapLimit, challengeFinding, placements, deLong, caught, midranks, DEFAULT_GAP, MIN_EACH };

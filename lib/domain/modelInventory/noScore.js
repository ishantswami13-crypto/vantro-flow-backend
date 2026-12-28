'use strict';
// lib/domain/modelInventory/noScore.js — codes such as -1 or 999 that a file
// holds where a customer has no score. Counted as scores they move every
// result, so Halvor asks about them and never decides alone. Pure functions.

const MIN_ROWS = 5, EDGE = 6, FAR = 0.75, OFTEN = 0.05;

/** Values at either end that stand far from all the others: [{ value, n }], smallest first. */
function oddScores(scores) {
  const by = new Map();
  for (const x of scores) by.set(x, (by.get(x) || 0) + 1);
  // The usual width, without the values that come back so often that they would widen it themselves.
  const once = scores.filter((x) => by.get(x) < OFTEN * scores.length);
  const all = [...by].sort((a, b) => a[0] - b[0]), s = Float64Array.from(once.length > scores.length / 2 ? once : scores).sort(), at = (q) => s[Math.floor(q * (s.length - 1))];
  const wide = (at(0.75) - at(0.25)) * FAR, out = [];
  if (!(wide > 0) || all.length < 10) return out;
  for (const list of [all, [...all].reverse()]) {
    let cut = 0;
    for (let k = 1; k <= EDGE; k++) if (Math.abs(list[k][0] - list[k - 1][0]) >= wide) cut = k;
    const edge = list.slice(0, cut), n = edge.reduce((a, [, c]) => a + c, 0);
    // One strange value is an outlier. The same one again and again is a code.
    if (n < scores.length / 2) out.push(...edge.filter(([, c]) => c >= MIN_ROWS));
  }
  return out.map(([value, n]) => ({ value, n })).sort((a, b) => a.value - b.value);
}

/** What a person wrote, such as "-1, 0": { value: [numbers] } or { error }. */
function readCodes(text) {
  const parts = String(text ?? '').split(/[,;\s]+/).filter(Boolean), value = parts.map(Number);
  if (parts.length > 20 || value.some((x) => !Number.isFinite(x))) return { error: 'Write the codes as numbers with a comma between them, such as -1, 0.' };
  return { value: [...new Set(value)] };
}

/** Why the file cannot be used as it is, or null. `real`: a person said that these are real scores. */
function askAbout(scores, codes, real) {
  if (real) return null;
  const odd = oddScores(codes.length ? scores.filter((x) => !codes.includes(x)) : scores);
  if (!odd.length) return null;
  const n = odd.reduce((a, x) => a + x.n, 0), list = odd.map((x) => x.value).join(', ');
  return { error: `${n.toLocaleString('en-IN')} rows have the score ${list}, far away from all the others. That is often a code for a customer with no score. Write it under "Codes that mean no score", or say that ${odd.length === 1 ? 'it is a real score' : 'they are real scores'}.`, odd };
}

module.exports = { oddScores, readCodes, askAbout };

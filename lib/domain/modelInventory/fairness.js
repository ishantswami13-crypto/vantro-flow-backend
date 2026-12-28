'use strict';
// lib/domain/modelInventory/fairness.js — does a model approve one group of
// customers much less often than another? Reads a CSV with one row per
// application and keeps counts per group only. Pure functions, no database.
//
// The starting limit (a group's approval rate should be at least 80% of the
// highest one) is a rule of thumb from hiring in the United States. The RBI
// asks for bias tests (paragraph 49(3)) and gives no number. A gap shows where
// to look. It does not prove that the model is unfair.

const { openCsv } = require('./performance');
const { zShared, soFew } = require('./chance');

const MIN_GROUP = 100, MAX_GROUPS = 12, MIN_KNOWN = 30, DEFAULT_RATIO = 0.8;
// Where nearly everyone is approved, the approval rates stay close while one group is turned away many times as often.
// Halvor's own limits: how many times more often a group is refused.
const REFUSED = { watch: 2, over: 4 };
const YES = new Set(['1', 'yes', 'y', 'true', 'approved', 'approve', 'accepted', 'accept']), NO = new Set(['0', 'no', 'n', 'false', 'refused', 'rejected', 'reject', 'declined', 'decline']);
const BAD = new Set(['1', 'yes', 'y', 'true', 'bad', 'default']), GOOD = new Set(['0', 'no', 'n', 'false', 'good', 'paid']);
// Rates are kept as they are and rounded once, here and on screen. Rounding twice made 63.7% into 63.8%.
const pct = (x) => `${Math.round(x * 1000) / 10}%`;

/** { groups: [{ name, n, approved, known, bad }], rows, blank } or { error }. Error texts never repeat what a cell holds. */
function readGroups(buffer, cols) {
  const { headings, rows } = openCsv(buffer);
  const at = (name) => (name ? headings.findIndex((h) => h.toLowerCase() === String(name).trim().toLowerCase()) : -1);
  const di = at(cols.decision), gi = at(cols.group), oi = at(cols.outcome);
  if (di < 0) return { error: 'Choose the column that says if the customer was approved.' };
  if (gi < 0) return { error: 'Choose the column that holds the customer group.' };
  if (cols.outcome && oi < 0) return { error: 'Choose the column that holds the outcome.' };
  if (di === gi || oi === di || oi === gi) return { error: 'The decision, the group and the outcome must be different columns.' };
  const by = new Map();
  let blank = 0, n = 0, line = 1;
  for (const r of rows) {
    line++;
    const d = (r[di] || '').trim().toLowerCase(), g = (r[gi] || '').replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!d || !g) { blank++; continue; }
    if (!YES.has(d) && !NO.has(d)) return { error: `Line ${line}: the decision must be 1 (approved) or 0 (refused).` };
    const key = g.toLowerCase();
    if (!by.has(key)) {
      if (by.size === MAX_GROUPS) return { error: `The group column has more than ${MAX_GROUPS} different values. Use a few groups, such as age bands instead of ages.` };
      if (g.length > 60) return { error: 'The names of the groups are too long. Use short ones, such as "21 to 25".' };
      by.set(key, { name: g, n: 0, approved: 0, known: 0, bad: 0 });
    }
    const x = by.get(key), yes = YES.has(d);
    x.n++; n++;
    if (yes) x.approved++;
    if (oi >= 0 && yes) {
      const o = (r[oi] || '').trim().toLowerCase();
      if (o && !BAD.has(o) && !GOOD.has(o)) return { error: `Line ${line}: the outcome must be 1 (went bad) or 0 (did not).` };
      if (o) { x.known++; if (BAD.has(o)) x.bad++; }
    }
  }
  const groups = [...by.values()], big = groups.filter((g) => g.n >= MIN_GROUP);
  if (big.length < 2) return { error: `At least two groups with ${MIN_GROUP} applications each are needed. The file has ${big.length}.` };
  if (big.every((g) => !g.approved)) return { error: 'Nobody was approved in this file, so there is nothing to compare.' };
  return { groups, rows: n, blank };
}

/** How unlikely the gap is by chance alone: the usual test for two shares. */
function gapZ(a, b) {
  const p = (a.approved + b.approved) / (a.n + b.n), s = Math.sqrt(p * (1 - p) * (1 / a.n + 1 / b.n));
  return s ? Math.abs(a.approved / a.n - b.approved / b.n) / s : 0;
}

function compare({ groups, rows, blank }, leastRatio = DEFAULT_RATIO) {
  const big = groups.filter((g) => g.n >= MIN_GROUP);
  const top = [...big].sort((a, b) => b.approved / b.n - a.approved / a.n || b.n - a.n)[0];
  let state = 'Within';
  const reasons = [], notes = [];
  // Each group is held against the best of all, so luck has as many chances as there are pairs of groups.
  const pairs = groups.length * (groups.length - 1) / 2, sureFrom = zShared(pairs);
  const badRate = (g) => (g.known >= MIN_KNOWN ? g.bad / g.known : null);
  const list = groups.map((g) => {
    const few = g.n < MIN_GROUP, rate = g.approved / g.n, ratio = few ? null : rate / (top.approved / top.n);
    // Too few for a verdict, but a gap that luck cannot explain is never passed over.
    if (few && rate / (top.approved / top.n) < leastRatio - 1e-9 && soFew(g.approved, g.n, top.approved, top.n) < 0.025 / pairs) {
      if (state === 'Within') state = 'Watch';
      reasons.push(`${g.name}: ${g.approved} of ${g.n} approved (${pct(rate)}), against ${pct(top.approved / top.n)} for ${top.name}. ${g.n} applications are too few to measure the gap, but it is too large to be chance. Look at these applications one by one.`);
    } else if (few) notes.push(`${g.name}: ${g.approved} of ${g.n} approved. That is too few applications to say anything about this group.`);
    const low = ratio !== null && ratio < leastRatio - 1e-9, sure = low && gapZ(g, top) >= sureFrom;
    if (low) {
      state = sure ? 'Over' : state === 'Over' ? 'Over' : 'Watch';
      let why = `${g.name}: ${pct(rate)} approved, against ${pct(top.approved / top.n)} for ${top.name}. That is ${pct(ratio)} of the highest rate, and your limit is ${pct(leastRatio)}.`;
      if (!sure) why += groups.length > 2 ? ` With ${groups.length} groups and this many applications, one gap like this could be chance.` : ' With so few applications the gap could be chance.';
      const mine = badRate(g), theirs = badRate(top);
      if (mine !== null && theirs !== null) why += ` Of those approved, ${pct(mine)} went bad, against ${pct(theirs)}.`;
      reasons.push(why);
    }
    const no = 1 - rate, best = 1 - top.approved / top.n, times = best ? no / best : Infinity;
    const turned = !few && !low && no > 0 && times >= REFUSED.watch - 1e-9 && gapZ(g, top) >= sureFrom;
    if (turned) {
      if (times >= REFUSED.over) state = 'Over'; else if (state === 'Within') state = 'Watch';
      reasons.push(`${g.name}: ${pct(no)} were turned away, against ${pct(best)} for ${top.name}${best ? `. That is ${Math.round(times * 10) / 10} times as often` : ''}. The approval rates are close, so the limit of ${pct(leastRatio)} does not show it. Halvor watches from ${REFUSED.watch} times, limit ${REFUSED.over} times.`);
    }
    return { name: g.name, n: g.n, approved: g.approved, rate: few ? null : rate, ratio, known: g.known, bad_rate: badRate(g), few, low: low || turned };
  }).sort((a, b) => Number(a.few) - Number(b.few) || b.rate - a.rate || b.n - a.n);
  return { state, result: { rows, blank, top: top.name, groups: list, reasons: [...reasons, ...notes] } };
}

/** One test in words, for a report: every rate, the limit it was held to, and the groups that nothing can be said about. */
function inWords({ state, least_ratio: least, result }) {
  const judged = result.groups.filter((g) => !g.few), few = result.groups.filter((g) => g.few), lowest = judged.filter((g) => g.name !== result.top).at(-1), limit = Number(least);
  const rates = `Approved: ${judged.map((g) => `${g.name} ${pct(g.rate)}`).join(', ')}.`;
  return [
    state === 'Within' ? `${rates}${lowest ? ` The lowest is ${pct(lowest.ratio)} of the highest, and the limit is ${pct(limit)}.` : ''}` : `${result.reasons.filter((r) => !few.some((g) => r.startsWith(`${g.name}: `) && r.includes('too few applications to say'))).join(' ')} ${rates}`,
    few.length ? `Not judged, because each has fewer than ${MIN_GROUP} applications: ${few.map((g) => `${g.name} (${g.n})`).join(', ')}.` : '',
    limit < DEFAULT_RATIO - 1e-9 ? `This limit is looser than the ${pct(DEFAULT_RATIO)} that Halvor starts from.` : '',
  ].filter(Boolean).join(' ');
}

function ratioLimit(v) {
  const x = v === undefined || v === '' ? DEFAULT_RATIO : Number(v) / 100;
  return x >= 0.5 && x <= 1 ? { value: x } : { error: 'The limit must be between 50 and 100 percent.' };
}

/** A finding to propose for this test, or null. A person raises it or turns it down. */
function fairnessFinding({ attribute, label, data_to: to, state, result }, model) {
  if (state === 'Within') return null;
  return {
    title: `${state === 'Watch' ? 'One group may be approved less often' : 'One group is approved much less often'}: ${attribute}, ${label}`.slice(0, 300), severity: state === 'Watch' ? 'Low' : model.tier === 'High' ? 'High' : 'Medium',
    detail: `${result.reasons.join('\n')}\nTested on ${result.rows} applications, with data up to ${to}. A gap shows where to look. It does not prove that the model is unfair.`,
    source: 'Performance check', owner: model.owner || null,
  };
}

module.exports = { inWords, readGroups, compare, ratioLimit, fairnessFinding, gapZ, MIN_GROUP, MAX_GROUPS, DEFAULT_RATIO };

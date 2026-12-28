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
// The same for the price, such as the interest rate: how many times what another group pays in the same risk band. Halvor's own.
const DEARER = { watch: 1.05, over: 1.1 }, MIN_PRICED = 30, MAX_BANDS = 20;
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
  const ri = at(cols.price), bi = at(cols.band);
  if (cols.price && (ri < 0 || [di, gi, oi].includes(ri))) return { error: 'Choose a column of its own for the price.' };
  if (cols.band && (bi < 0 || [di, gi, oi, ri].includes(bi))) return { error: 'Choose a column of its own for the risk band.' };
  if (cols.band && !cols.price) return { error: 'The risk band is used to compare prices. Choose the column with the price too.' };
  // A list of flags says 1 for the ones that were stopped.
  const stops = cols.means === 'Flagged or refused';
  const by = new Map(), priced = new Map(), bands = new Map();
  let blank = 0, n = 0, line = 1;
  for (const r of rows) {
    line++;
    const d = (r[di] || '').trim().toLowerCase(), g = (r[gi] || '').replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!d || !g) { blank++; continue; }
    if (!YES.has(d) && !NO.has(d)) return { error: `Line ${line}: the decision must be ${stops ? '1 (flagged) or 0 (not flagged)' : '1 (approved) or 0 (refused)'}.` };
    const key = g.toLowerCase();
    if (!by.has(key)) {
      if (by.size === MAX_GROUPS) return { error: `The group column has more than ${MAX_GROUPS} different values. Use a few groups, such as age bands instead of ages.` };
      if (g.length > 60) return { error: 'The names of the groups are too long. Use short ones, such as "21 to 25".' };
      by.set(key, { name: g, n: 0, approved: 0, known: 0, bad: 0 });
    }
    const x = by.get(key), yes = YES.has(d) !== stops;
    x.n++; n++;
    if (yes) x.approved++;
    if (oi >= 0 && yes) {
      const o = (r[oi] || '').trim().toLowerCase();
      if (o && !BAD.has(o) && !GOOD.has(o)) return { error: `Line ${line}: the outcome must be 1 (went bad) or 0 (did not).` };
      if (o) { x.known++; if (BAD.has(o)) x.bad++; }
    }
    if (ri >= 0 && yes) {
      const t = (r[ri] || '').trim().replace(/[%,\s]/g, ''), price = Number(t);
      if (!t) continue;
      if (!(price >= 0)) return { error: `Line ${line}: the price is not a number. Give the interest rate or the charge, such as 18.5.` };
      const b = bi < 0 ? '' : (r[bi] || '').replace(/[\u0000-\u001F\u007F]+/g, ' ').trim();
      if (bi >= 0 && !b) continue;
      if (!bands.has(b.toLowerCase())) { if (bands.size === MAX_BANDS || b.length > 60) return { error: `The risk band column must hold up to ${MAX_BANDS} short names, such as A, B and C.` }; bands.set(b.toLowerCase(), b); }
      const k = JSON.stringify([key, b.toLowerCase()]), c = priced.get(k) || priced.set(k, { n: 0, sum: 0, sq: 0 }).get(k);
      c.n++; c.sum += price; c.sq += price * price;
    }
  }
  const groups = [...by.values()], big = groups.filter((g) => g.n >= MIN_GROUP);
  if (big.length < 2) return { error: `At least two groups with ${MIN_GROUP} applications each are needed. The file has ${big.length}.` };
  if (big.every((g) => !g.approved)) return { error: 'Nobody was approved in this file, so there is nothing to compare.' };
  if (ri >= 0 && !priced.size) return { error: 'No approved application in this file has a price.' };
  return { groups, rows: n, blank, ...(stops && { flags: true }), ...(ri >= 0 && { price: { banded: bi >= 0, bands: [...bands.keys()], cells: priced } }) };
}

/** How unlikely the gap is by chance alone: the usual test for two shares. */
function gapZ(a, b) {
  const p = (a.approved + b.approved) / (a.n + b.n), s = Math.sqrt(p * (1 - p) * (1 / a.n + 1 / b.n));
  return s ? Math.abs(a.approved / a.n - b.approved / b.n) / s : 0;
}

/** What one group pays against another, band by band, so that a riskier group is not blamed for its risk: { times, z, mine, theirs, n }, or null. */
function dearer(a, b, price) {
  let w = 0, mine = 0, theirs = 0, spread = 0;
  for (const band of price.bands) {
    const [x, y] = [a, b].map((g) => price.cells.get(JSON.stringify([g.name.toLowerCase(), band])));
    if (!x || !y || x.n < MIN_PRICED || y.n < MIN_PRICED) continue;
    const mean = (c) => c.sum / c.n, noise = (c) => Math.max(0, c.sq / c.n - mean(c) ** 2) / (c.n - 1);
    w += x.n; mine += x.n * mean(x); theirs += x.n * mean(y); spread += x.n ** 2 * (noise(x) + noise(y));
  }
  if (!w || !theirs) return null;
  const gap = (mine - theirs) / w, se = Math.sqrt(spread) / w;
  return { times: mine / theirs, z: se > 1e-12 ? gap / se : gap > 0 ? Infinity : 0, mine: mine / w, theirs: theirs / w, n: w };
}
/** Each group against the one that pays least for the same risk. */
function comparePrices(groups, price, sureFrom) {
  const list = [], why = [], r2 = (x) => Math.round(x * 100) / 100;
  let state = 'Within';
  for (const g of groups) {
    const all = groups.filter((o) => o !== g).map((o) => ({ o, d: dearer(g, o, price) })).filter((x) => x.d);
    if (!all.length) { list.push({ name: g.name, few: true }); continue; }
    const { o, d } = all.sort((x, y) => y.d.times - x.d.times)[0], sure = d.z >= sureFrom, far = d.times >= DEARER.watch - 1e-9;
    if (far && sure) { if (d.times >= DEARER.over - 1e-9 && price.banded) state = 'Over'; else if (state === 'Within') state = 'Watch'; }
    if (far) why.push(`${g.name} pay ${r2(d.mine)} on average, against ${r2(d.theirs)} for ${o.name}${price.banded ? ' in the same risk bands' : ''}. That is ${r2(d.times)} times as much.${sure ? ` Halvor watches from ${DEARER.watch} times, limit ${DEARER.over} times.` : ' With so few loans the gap could be chance.'}`);
    list.push({ name: g.name, n: d.n, mean: r2(d.mine), against: o.name, other: r2(d.theirs), times: r2(d.times), far: far && sure });
  }
  if (list.every((x) => x.few)) why.push(`The prices could not be compared: no two groups have ${MIN_PRICED} loans with a price in the same risk band.`);
  else if (!why.length) why.push(`No group pays ${DEARER.watch} times what another pays${price.banded ? ' in the same risk bands' : ''}.`);
  if (!price.banded && list.some((x) => x.far)) why.push('No risk band was given, so a gap in price can come from a difference in risk, and Halvor says no more than Watch. Run it again with the band.');
  return { state, value: { banded: price.banded, groups: list, tested: list.some((x) => !x.few), why } };
}

/** The same count in the words of the file: who was approved, or who was not flagged. */
const WORDS = (flags) => (flags ? { ok: 'not flagged', no: 'flagged' } : { ok: 'approved', no: 'turned away' });

function compare({ groups, rows, blank, price, flags = false }, leastRatio = DEFAULT_RATIO) {
  const W = WORDS(flags);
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
      reasons.push(`${g.name}: ${g.approved} of ${g.n} ${W.ok} (${pct(rate)}), against ${pct(top.approved / top.n)} for ${top.name}. ${g.n} applications are too few to measure the gap, but it is too large to be chance. Look at these applications one by one.`);
    } else if (few) notes.push(`${g.name}: ${g.approved} of ${g.n} ${W.ok}. That is too few applications to say anything about this group.`);
    const low = ratio !== null && ratio < leastRatio - 1e-9, sure = low && gapZ(g, top) >= sureFrom;
    if (low) {
      state = sure ? 'Over' : state === 'Over' ? 'Over' : 'Watch';
      let why = `${g.name}: ${pct(rate)} ${W.ok}, against ${pct(top.approved / top.n)} for ${top.name}. That is ${pct(ratio)} of the highest rate, and your limit is ${pct(leastRatio)}.`;
      if (!sure) why += groups.length > 2 ? ` With ${groups.length} groups and this many applications, one gap like this could be chance.` : ' With so few applications the gap could be chance.';
      const mine = badRate(g), theirs = badRate(top);
      if (mine !== null && theirs !== null) why += ` Of those ${W.ok}, ${pct(mine)} went bad, against ${pct(theirs)}.`;
      reasons.push(why);
    }
    const no = 1 - rate, best = 1 - top.approved / top.n, times = best ? no / best : Infinity;
    const turned = !few && !low && no > 0 && times >= REFUSED.watch - 1e-9 && gapZ(g, top) >= sureFrom;
    if (turned) {
      if (times >= REFUSED.over) state = 'Over'; else if (state === 'Within') state = 'Watch';
      reasons.push(`${g.name}: ${pct(no)} were ${W.no}, against ${pct(best)} for ${top.name}${best ? `. That is ${Math.round(times * 10) / 10} times as often` : ''}. ${flags ? 'The shares that were not flagged' : 'The approval rates'} are close, so the limit of ${pct(leastRatio)} does not show it. Halvor watches from ${REFUSED.watch} times, limit ${REFUSED.over} times.`);
    }
    return { name: g.name, n: g.n, approved: g.approved, rate: few ? null : rate, ratio, known: g.known, bad_rate: badRate(g), few, low: low || turned };
  }).sort((a, b) => Number(a.few) - Number(b.few) || b.rate - a.rate || b.n - a.n);
  const approvals = state, paid = price ? comparePrices(groups, price, sureFrom) : null;
  if (paid) { if (paid.state === 'Over' || state === 'Within') state = paid.state; reasons.push(...paid.value.why); }
  return { state, result: { approvals, ...(flags && { flags: true }), rows, blank, top: top.name, groups: list, ...(paid && { price: { ...paid.value, state: paid.state } }), reasons: [...reasons, ...notes] } };
}

/** One test in words, for a report: every rate, the limit it was held to, and the groups that nothing can be said about. */
function inWords({ state, least_ratio: least, result }) {
  const judged = result.groups.filter((g) => !g.few), few = result.groups.filter((g) => g.few), lowest = judged.filter((g) => g.name !== result.top).at(-1), limit = Number(least);
  const rates = `${result.flags ? 'Not flagged' : 'Approved'}: ${judged.map((g) => `${g.name} ${pct(g.rate)}`).join(', ')}.`;
  return [
    state === 'Within' ? `${rates}${lowest ? ` The lowest is ${pct(lowest.ratio)} of the highest, and the limit is ${pct(limit)}.` : ''}${result.price ? ` ${result.price.why.join(' ')}` : ''}` : `${result.reasons.filter((r) => !few.some((g) => r.startsWith(`${g.name}: `) && r.includes('too few applications to say'))).join(' ')} ${rates}`,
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
    title: `${result.price?.state === state && (result.approvals ? result.approvals !== state : !result.groups.some((g) => g.low)) ? 'One group pays more than another' : result.flags ? (state === 'Watch' ? 'One group may be flagged more often' : 'One group is flagged much more often') : state === 'Watch' ? 'One group may be approved less often' : 'One group is approved much less often'}: ${attribute}, ${label}`.slice(0, 300), severity: state === 'Watch' ? 'Low' : model.tier === 'High' ? 'High' : 'Medium',
    detail: `${result.reasons.join('\n')}\nTested on ${result.rows} applications, with data up to ${to}. A gap shows where to look. It does not prove that the model is unfair.`,
    source: 'Performance check', owner: model.owner || null,
  };
}

module.exports = { inWords, readGroups, compare, ratioLimit, fairnessFinding, gapZ, MIN_GROUP, MAX_GROUPS, DEFAULT_RATIO };

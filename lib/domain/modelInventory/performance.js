'use strict';
// lib/domain/modelInventory/performance.js — is a model still seeing the same
// kind of customers, and does its score still tell good from bad? Reads a CSV
// of scores and keeps results only. Pure functions, no database.
//
//   PSI   how far the spread of scores moved from the reference sample
//   Gini  2 x AUC - 1: 0 is guessing, 1 is perfect
//   KS    the widest gap between the bad and good curves
//
// The starting limits (PSI 0.10 watch, 0.25 over) are a common rule of thumb
// in credit scoring. The RBI gives no numbers.

const { psiByLuck } = require('./chance');

const MIN_ROWS = 100, MIN_EACH = 30, MAX_PRODUCTS = 12, BINS = 10, FLOOR = 0.0001;
const DEFAULT_LIMITS = { psiWatch: 0.1, psiOver: 0.25, giniDrop: 0.1 };
// PSI and Gini look only at the loans with a score, so two more things are watched. Halvor's own limits:
// how many points the share without a score may rise, and how many times higher the bad rate may be.
const MORE_BLANK = { watch: 0.05, over: 0.2 }, MORE_BAD = { watch: 1.25, over: 2 };
// The same for a cut-off: how many times more or fewer are flagged, how many points fewer of the bad ones it catches, and how
// many times more of them slip past it. A check that lets 1 impostor in 100 through and then 9 still finds 91%.
const FLAGS = { watch: 1.25, over: 2 }, CAUGHT = { watch: 0.1, over: 0.2 }, MISSED = { watch: 1.25, over: 2 };
const pc = (x) => `${(x * 100).toFixed(1)}%`;
/** Whether a share is higher than another by more than chance: [share, of how many] twice. */
const beyondChance = ([a, n], [b, m]) => a - b > 1.96 * Math.sqrt((a * (1 - a)) / n + (b * (1 - b)) / m);
/** The share of rows without a score, and the share of known outcomes that went bad: [share, of how many], or null. */
const blankShare = (r) => { const none = (r.blank || 0) + (r.coded || 0), all = r.rows + none; return all ? [none / all, all] : null; };
const badShare = (r) => (r.known >= MIN_ROWS ? [r.bads / r.known, r.known] : null);

/** Rows of a CSV as arrays of text. Handles quotes, CRLF and a leading BOM. */
function* csvRows(text, sep) {
  let row = [], cell = '', quoted = false;
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (c !== '"') cell += c; else if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; continue; }
    if (c === '"' && cell === '') quoted = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.length > 1 || row[0] !== '') yield row; row = []; }
    else cell += c;
  }
  row.push(cell);
  if (row.length > 1 || row[0] !== '') yield row;
}

const BAD = new Set(['1', 'bad', 'yes', 'y', 'true', 'default']), GOOD = new Set(['0', 'good', 'no', 'n', 'false', 'paid']);

/** The headings of a CSV and its other rows, one at a time. */
function openCsv(buffer) {
  // An Excel file with another ending would show its inside as headings.
  if (buffer.subarray(0, 2).toString('latin1') === 'PK' || buffer.subarray(0, 4096).includes(0)) throw Object.assign(new Error('This is not a CSV file, even if its name says so. Open it in Excel and save it as CSV (comma delimited).'), { notCsv: true });
  const text = buffer.toString('utf8');
  const first = text.slice(0, text.search(/[\r\n]|$/));
  const sep = [',', ';', '\t'].map((s) => [s, first.split(s).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = csvRows(text, sep);
  return { headings: (rows.next().value || []).map((h) => h.trim()), rows };
}

/** { scores, bad (or null), blank, headings } or { error }. `cols` names the score and, if there is one, the outcome column. */
function readScores(buffer, cols) {
  const { headings, rows: it } = openCsv(buffer);
  const at = (name) => headings.findIndex((h) => h.toLowerCase() === String(name || '').trim().toLowerCase());
  if (!cols) return { headings };
  const si = at(cols.score), oi = cols.outcome ? at(cols.outcome) : -1;
  if (si < 0) return { error: 'Choose the column that holds the score.', headings };
  if (cols.outcome && oi < 0) return { error: 'Choose the column that holds the outcome.', headings };
  if (si === oi) return { error: 'The score and the outcome must be different columns.', headings };
  const pi = cols.product ? at(cols.product) : -1;
  if (cols.product && (pi < 0 || pi === si || pi === oi)) return { error: 'Choose a column of its own for the product.', headings };
  const scores = [], bad = oi < 0 ? null : [], codes = cols.codes || [], product = pi < 0 ? null : [], names = new Map();
  let blank = 0, coded = 0, line = 1;
  for (const r of it) {
    line++;
    const s = (r[si] || '').trim();
    if (s === '') { blank++; continue; }
    const n = Number(s);
    if (!Number.isFinite(n)) return { error: `Line ${line}: the score "${s.slice(0, 30)}" is not a number.`, headings };
    if (codes.includes(n)) { coded++; continue; }
    if (bad) {
      const o = (r[oi] || '').trim().toLowerCase();
      // An outcome that is not known yet still counts for drift.
      if (o !== '' && !BAD.has(o) && !GOOD.has(o)) return { error: `Line ${line}: the outcome "${o.slice(0, 30)}" must be 1 (went bad) or 0 (did not).`, headings };
      bad.push(o === '' ? null : BAD.has(o));
    }
    if (product) {
      const p = (r[pi] || '').replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim() || 'Not given', k = p.toLowerCase();
      if (!names.has(k)) { if (names.size === MAX_PRODUCTS || p.length > 60) return { error: `The product column must hold up to ${MAX_PRODUCTS} short names, such as car loans and tractor loans.`, headings }; names.set(k, p); }
      product.push(names.get(k));
    }
    scores.push(n);
  }
  if (scores.length < MIN_ROWS) return { error: `The file has ${scores.length} scores. At least ${MIN_ROWS} are needed for a result that means something.`, headings };
  return { scores, bad, blank, coded, headings, product };
}

/** Upper edges of up to ten equal-sized groups. A repeated score never splits across two. */
function edgesOf(scores) {
  const s = Float64Array.from(scores).sort();
  const out = [], top = s[s.length - 1];
  for (let i = 1; i < BINS; i++) { const v = s[Math.min(s.length - 1, Math.ceil((i * s.length) / BINS) - 1)]; if (v !== out[out.length - 1] && v < top) out.push(v); }
  // Many scores at the very top are a group of their own. Without this cut, a rush to or from the top would not show.
  const first = s.indexOf(top), under = first > 0 ? s[first - 1] : null;
  if (under !== null && s.length - first > s.length / BINS && under !== out[out.length - 1]) out.push(under);
  return out;
}
/** Which group a score falls in. */
const groupOf = (x, edges) => { let lo = 0, hi = edges.length; while (lo < hi) { const m = (lo + hi) >> 1; if (x <= edges[m]) hi = m; else lo = m + 1; } return lo; };
function shares(scores, edges) {
  const n = new Array(edges.length + 1).fill(0);
  for (const x of scores) n[groupOf(x, edges)]++;
  return n.map((c) => c / scores.length);
}
/** The counts behind each group, so that another person can work out PSI and the bad rates again: [{ n, known, bad }]. */
function bandsOf(scores, bad, edges) {
  const out = Array.from({ length: edges.length + 1 }, () => ({ n: 0, known: 0, bad: 0 }));
  scores.forEach((x, i) => { const g = out[groupOf(x, edges)]; g.n++; if (bad && bad[i] !== null) { g.known++; if (bad[i]) g.bad++; } });
  return out;
}
/** What one group adds to PSI. */
const psiPart = (expected, actual) => { const a = Math.max(actual, FLOOR), x = Math.max(expected, FLOOR); return (a - x) * Math.log(a / x); };
function psi(expected, actual) {
  return expected.reduce((sum, e, i) => sum + psiPart(e, actual[i]), 0);
}

/** Gini and KS over the rows whose outcome is known, or why they cannot be worked out. */
function power(scores, bad, higherIsSafer) {
  if (!bad) return { why: 'The file has no outcomes.' };
  const rows = [];
  for (let i = 0; i < scores.length; i++) if (bad[i] !== null) rows.push([scores[i], bad[i]]);
  const B = rows.filter((r) => r[1]).length, G = rows.length - B;
  if (B < MIN_EACH || G < MIN_EACH) return { known: rows.length, bads: B, why: `At least ${MIN_EACH} that went bad and ${MIN_EACH} that did not are needed. The file has ${B} and ${G}.` };
  // Riskiest first; equal scores are taken together.
  rows.sort((x, y) => (higherIsSafer ? x[0] - y[0] : y[0] - x[0]));
  // v10 and v01: how each bad and each good loan is placed, for the spread of the result (DeLong and others, 1988).
  let b = 0, g = 0, area = 0, ks = 0, v10 = 0, v01 = 0;
  for (let i = 0; i < rows.length;) {
    let j = i, db = 0, dg = 0;
    while (j < rows.length && rows[j][0] === rows[i][0]) { if (rows[j][1]) db++; else dg++; j++; }
    area += (dg * (b + db / 2));
    v10 += db * (1 - (g + dg / 2) / G) ** 2; v01 += dg * ((b + db / 2) / B) ** 2;
    b += db; g += dg;
    ks = Math.max(ks, Math.abs(b / B - g / G));
    i = j;
  }
  const auc = area / (B * G), se = Math.sqrt(Math.max(0, (v10 / B - auc ** 2) / (B - 1) + (v01 / G - auc ** 2) / (G - 1))), gini = 2 * auc - 1;
  return { known: rows.length, bads: B, gini, ks, range: [Math.max(-1, gini - 2 * 1.96 * se), Math.min(1, gini + 2 * 1.96 * se)] };
}

/** What a cut-off does: who falls on its risky side, how many of the bad ones that finds, and how many of its alarms were right. A yes or no score has its own cut-off. */
function atCutoff(scores, bad, higherIsSafer, asked) {
  let at = asked ?? null;
  if (at === null) { const two = new Set(); for (const x of scores) { two.add(x); if (two.size > 2) return null; } if (two.size < 2) return null; at = Math.max(...two); }
  const hit = (x) => (higherIsSafer ? x < at : x >= at), c = { at, own: asked === null || asked === undefined, flagged: 0, known: 0, bad: 0, bads: 0 };
  scores.forEach((x, i) => { const h = hit(x), o = bad ? bad[i] : null; if (h) c.flagged++; if (o !== null) { if (o) c.bads++; if (h) { c.known++; if (o) c.bad++; } } });
  return { ...c, share: r4(c.flagged / scores.length), caught: c.bads >= MIN_EACH ? r4(c.bad / c.bads) : null, right: c.known >= MIN_EACH ? r4(c.bad / c.known) : null };
}
const r4 = (x) => (x === undefined || x === null ? null : Math.round(x * 1e4) / 1e4);

/**
 * One check, and the same check again for each product when the file names them.
 * A score can hold up over all loans while it fails for one product, so each
 * product is held against its own part of the reference, never against another.
 */
function runCheck(file, how) {
  const { state: all, result } = runOne(file, how), ref = how.reference;
  if (!file.product) { if (ref?.by_product) result.reasons.push('The reference is split by product and this file is not, so no product was looked at by itself.'); return { state: all, result }; }
  let state = all;
  const rows = new Map(), alone = [];
  file.product.forEach((p, i) => { if (!rows.has(p)) rows.set(p, { scores: [], bad: file.bad ? [] : null }); const x = rows.get(p); x.scores.push(file.scores[i]); if (file.bad) x.bad.push(file.bad[i]); });
  result.by_product = [...rows].sort((a, b) => b[1].scores.length - a[1].scores.length).map(([name, x]) => {
    const mine = ref?.by_product?.find((r) => r.name.toLowerCase() === name.toLowerCase());
    if (x.scores.length < MIN_ROWS) return { name, rows: x.scores.length, few: true };
    if (ref && !mine?.edges) { alone.push(name); const { result: r } = runOne({ ...x, blank: 0 }, { ...how, reference: null }); return { name, rows: r.rows, known: r.known, bads: r.bads, gini: r.gini, ks: r.ks, psi: null, state: null, reasons: [] }; }
    const one = runOne({ ...x, blank: 0 }, { ...how, reference: mine || null }), r = one.result;
    if (ref && (one.state === 'Over' || one.state === 'Watch')) { if (one.state === 'Over' || state === 'Within') state = one.state; result.reasons.push(...r.reasons.map((w) => `${name}: ${w}`)); }
    return { name, rows: r.rows, known: r.known, bads: r.bads, gini: r.gini, ks: r.ks, giniRange: r.giniRange, psi: r.psi, state: ref ? one.state : null, reasons: r.reasons, ...(ref ? { was: { gini: mine.gini, rows: mine.rows, bads: mine.bads } } : { edges: r.edges, spread: r.spread, cut: r.cut, blank: 0, coded: 0 }) };
  });
  if (alone.length) result.reasons.push(`No reference for ${alone.slice(0, 5).join(', ')}, so nothing says if ${alone.length === 1 ? 'it' : 'they'} changed. Add a reference that holds ${alone.length === 1 ? 'it' : 'them'}.`);
  return { state, result };
}

/** One set of loans. `reference` is the saved result of the reference sample, or null when this file is the reference. */
function runOne({ scores, bad, blank, coded = 0 }, { higherIsSafer, reference = null, limits = DEFAULT_LIMITS }) {
  const edges = reference ? reference.edges : edgesOf(scores);
  const spread = shares(scores, edges);
  const p = power(scores, bad, higherIsSafer);
  const result = {
    rows: scores.length, blank, coded, edges, spread: spread.map(r4), bands: bandsOf(scores, bad, edges), known: p.known || 0, bads: p.bads || 0, gini: r4(p.gini), ks: r4(p.ks), giniRange: p.range ? p.range.map(r4) : null, powerNote: p.why || null,
    psi: reference ? r4(psi(reference.spread, spread)) : null, cut: atCutoff(scores, bad, higherIsSafer, reference ? reference.cut?.at ?? limits.cutoff : limits.cutoff), giniChange: reference && p.gini !== undefined && reference.gini !== null ? r4(p.gini - reference.gini) : null, reasons: [],
  };
  if (!reference) return { state: 'Reference', result };
  if (result.gini === null) result.reasons.push(`Only the shift was tested, not whether the score tells good from bad. ${p.why || ''}`.trim());
  let state = 'Within';
  const raise = (to, why) => { if (to === 'Over' || state === 'Within') state = to; result.reasons.push(why); };
  // A small sample passes a limit by luck alone, so what luck can do is worked out for these two samples.
  const luck = reference.rows ? psiByLuck(scores.length, reference.rows, spread.length) : 0, real = result.psi > luck;
  if (reference.rows) result.psiLuck = r4(luck);
  const few = `With ${scores.length.toLocaleString('en-IN')} scores against ${reference.rows?.toLocaleString('en-IN')}, customers that did not change at all can reach ${luck.toFixed(2)}, so this could be chance.`;
  if (result.psi >= limits.psiOver) raise(real ? 'Over' : 'Watch', `The scores ${real ? 'have moved a lot' : 'look different'} from the reference: PSI ${result.psi.toFixed(2)}, limit ${limits.psiOver}.${real ? '' : ` ${few} Check again with more scores.`}`);
  else if (result.psi >= limits.psiWatch) { if (real) raise('Watch', `The scores have started to move from the reference: PSI ${result.psi.toFixed(2)}, watch from ${limits.psiWatch}.`); else result.reasons.push(`PSI is ${result.psi.toFixed(2)}, above the ${limits.psiWatch} to watch from. ${few}`); }
  if (result.giniChange !== null && -result.giniChange >= limits.giniDrop) {
    const se = (x) => (x.giniRange ? Math.max(x.gini - x.giniRange[0], x.giniRange[1] - x.gini) / 1.96 : 0), sure = -result.giniChange >= 1.96 * Math.hypot(se(result), se(reference));
    raise(sure ? 'Over' : 'Watch', `${sure ? 'It tells good from bad less well' : 'It may tell good from bad less well'}: Gini fell from ${reference.gini.toFixed(2)} to ${result.gini.toFixed(2)}, limit ${limits.giniDrop}.${sure ? '' : ` With ${result.bads} bad loans here and ${reference.bads} in the reference, a fall like this could be chance. Check again when more outcomes are known.`}`);
  }
  const none = blankShare(result), noneWas = blankShare(reference);
  if (none && noneWas && none[0] - noneWas[0] >= MORE_BLANK.watch && beyondChance(none, noneWas)) raise(none[0] - noneWas[0] >= MORE_BLANK.over ? 'Over' : 'Watch', `More customers have no score: ${pc(none[0])} of the rows, against ${pc(noneWas[0])} in the reference. They are in none of the other figures. Halvor watches from ${MORE_BLANK.watch * 100} points more, limit ${MORE_BLANK.over * 100}.`);
  const badNow = badShare(result), badWas = badShare(reference);
  if (badNow && badWas && badWas[0] > 0 && badNow[0] >= badWas[0] * MORE_BAD.watch && beyondChance(badNow, badWas)) raise(badNow[0] >= badWas[0] * MORE_BAD.over ? 'Over' : 'Watch', `More of them turned out bad: ${pc(badNow[0])}, against ${pc(badWas[0])} in the reference. A score can rank customers as well as before and still promise too few defaults. Halvor watches from ${MORE_BAD.watch} times the reference, limit ${MORE_BAD.over} times.`);
  const c = result.cut, was = reference.cut;
  if (c && was && c.at === was.at) {
    const side = higherIsSafer ? 'below' : 'at or above', now = [c.flagged / scores.length, scores.length], then = [was.share, reference.rows], up = now[0] > then[0], times = then[0] && now[0] ? (up ? now[0] / then[0] : then[0] / now[0]) : now[0] === then[0] ? 1 : Infinity;
    if (times >= FLAGS.watch && (up ? beyondChance(now, then) : beyondChance(then, now))) raise(times >= FLAGS.over ? 'Over' : 'Watch', `${up ? 'More' : 'Fewer'} are ${side} the cut-off of ${c.at}: ${pc(now[0])}, against ${pc(then[0])} in the reference. Halvor watches from ${FLAGS.watch} times ${up ? 'more' : 'fewer'}, limit ${FLAGS.over} times.`);
    if (c.caught !== null && was.caught !== null && was.caught - c.caught >= CAUGHT.watch && beyondChance([was.caught, was.bads], [c.caught, c.bads])) raise(was.caught - c.caught >= CAUGHT.over ? 'Over' : 'Watch', `The cut-off of ${c.at} finds fewer of the bad ones: ${pc(c.caught)}, against ${pc(was.caught)} in the reference. Halvor watches from ${CAUGHT.watch * 100} points fewer, limit ${CAUGHT.over * 100}.`);
    else if (c.caught !== null && was.caught !== null && 1 - c.caught >= (1 - was.caught) * MISSED.watch && beyondChance([1 - c.caught, c.bads], [1 - was.caught, was.bads])) raise(1 - c.caught >= (1 - was.caught) * MISSED.over ? 'Over' : 'Watch', `More of the bad ones slip past the cut-off of ${c.at}: ${pc(1 - c.caught)}, against ${pc(1 - was.caught)} in the reference. Halvor watches from ${MISSED.watch} times as many, limit ${MISSED.over} times.`);
  }
  if (result.gini !== null && result.gini <= 0) raise('Over', 'It does no better than guessing. Check that the direction of the score is right.');
  return { state, result };
}

function checkLimits(b) {
  const out = {};
  for (const [k, label] of [['psiWatch', 'The PSI to watch from'], ['psiOver', 'The PSI limit'], ['giniDrop', 'The Gini drop']]) {
    const v = b?.[k] === undefined || b[k] === '' ? DEFAULT_LIMITS[k] : Number(b[k]);
    if (!(v > 0 && v <= 5)) return { error: `${label} must be a number above 0.` };
    out[k] = v;
  }
  if (b?.cutoff !== undefined && b.cutoff !== null && String(b.cutoff).trim() !== '') { const v = Number(b.cutoff); if (!Number.isFinite(v)) return { error: 'The cut-off must be a number.' }; out.cutoff = v; }
  return out.psiWatch < out.psiOver ? { value: out } : { error: 'The PSI limit must be higher than the PSI to watch from.' };
}

const NAMES = { psiWatch: 'the PSI to watch from', psiOver: 'the PSI limit', giniDrop: 'the Gini drop' };
/** Which limits let more through than others: ["the PSI limit from 0.25 to 0.4"]. */
const looser = (limits, than = DEFAULT_LIMITS) => Object.keys(NAMES).filter((k) => limits[k] > than[k]).map((k) => `${NAMES[k]} from ${than[k]} to ${limits[k]}`);

/** Whether a new reference does no better than guessing: most often the wrong column, or the wrong way round. */
const guessing = (r) => (r.gini === null || (r.giniRange ? r.giniRange[0] : r.gini) > 0 ? null : `This score does no better than guessing here: its Gini is ${r.gini.toFixed(2)}. Check that you chose the column with the score, and the right answer to what a higher score means.`);

module.exports = { atCutoff, looser, blankShare, badShare, guessing, psiPart, bandsOf, openCsv, readScores, runCheck, checkLimits, edgesOf, shares, psi, power, DEFAULT_LIMITS };

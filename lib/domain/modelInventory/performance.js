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

const { psiByLuck, zShared, soFew } = require('./chance');
const feed = require('./dataFeed');
const vintage = require('./vintage');

const MIN_ROWS = 100, MIN_EACH = 30, MAX_PRODUCTS = 12, BINS = 10, FLOOR = 0.0001;
const DEFAULT_LIMITS = { psiWatch: 0.1, psiOver: 0.25, giniDrop: 0.1 };
// PSI and Gini look only at the loans with a score, so two more things are watched. Halvor's own limits:
// how many points the share without a score may rise, and how many times higher the bad rate may be.
const MORE_BLANK = { watch: 0.05, over: 0.2 }, MORE_BAD = { watch: 1.25, over: 2 };
// The same for a cut-off: how many times more or fewer are flagged, how many points fewer of the bad ones it catches, and how
// many times more of them slip past it. A check that lets 1 impostor in 100 through and then 9 still finds 91%.
// Far fewer bad loans than before is good news, or loans that are too young.
const LESS_BAD = 0.6;
const FLAGS = { watch: 1.25, over: 2 }, CAUGHT = { watch: 0.1, over: 0.2 }, MISSED = { watch: 1.25, over: 2 };
const pc = (x) => `${(x * 100).toFixed(1)}%`;
/** Whether a share is higher than another by more than chance: [share, of how many] twice. `looks`: how many times luck gets a try. */
const beyondChance = ([a, n], [b, m], looks = 1) => {
  if (a <= b) return false;
  const hits = Math.round(a * n), others = Math.round(b * m);
  // The usual formula promises too much when only a few went one way or the other.
  return Math.min(hits, n - hits, others, m - others) < 5 ? soFew(others, m, hits, n) < 0.025 / looks : a - b > zShared(looks) * Math.sqrt((a * (1 - a)) / n + (b * (1 - b)) / m);
};
/** The share of rows without a score, and the share of known outcomes that went bad: [share, of how many], or null. */
const blankShare = (r) => { const none = (r.blank || 0) + (r.coded || 0), all = r.rows + none; return all ? [none / all, all] : null; };
const badShare = (r) => (r.known >= MIN_ROWS ? [r.bads / r.known, r.known] : null);

// A cell may hold a line break, but not half the file: that is a quote that was never closed, and every row behind it would vanish.
const MAX_BREAKS = 40;
const openQuote = (line) => Object.assign(new Error(`Line ${line} of this file has a quotation mark (") that is never closed, so the rows after it cannot be told apart. Take the mark out, or close it, and choose the file again.`), { notCsv: true });

/** Rows of a CSV as arrays of text. Handles quotes, CRLF and a leading BOM. */
const strayQuote = (line) => Object.assign(new Error(`Line ${line} of this file has a quotation mark (") in the wrong place, so rows after it would be lost. Take the mark out, or close it, and try again.`), { status: 400 });
/** True where a quoted cell holds a whole row of the file: a stray mark opened it, and another one further down closed it. */
const swallowed = (cell, sep, width) => width > 1 && /[\r\n]/.test(cell) && cell.split(/\r\n|\n|\r/).slice(1).some((l) => { const c = l.split(sep); return c.length >= width && (width > 3 || c.some((x) => /^[ \t]*-?\d+(\.\d+)?[ \t]*$/.test(x))); });
function* csvRows(text, sep) {
  let row = [], cell = '', quoted = false, line = 1, from = 1, width = 0;
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\n' || (c === '\r' && text[i + 1] !== '\n')) line++;
    if (quoted) { if (c !== '"') { cell += c; if (line - from > MAX_BREAKS) throw openQuote(from); } else if (text[i + 1] === '"') { cell += '"'; i++; } else { quoted = false; if (!/^[ \t]*($|[\r\n])/.test(text.slice(i + 1, i + 40)) && !text.slice(i + 1, i + 40).trimStart().startsWith(sep) && text[i + 1] !== sep) throw strayQuote(from); if (swallowed(cell, sep, width)) throw strayQuote(from); } continue; }
    if (c === '"' && cell === '') { quoted = true; from = line; }
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.length > 1 || row[0] !== '') { width = width || row.length; yield row; } row = []; }
    else cell += c;
  }
  if (quoted) throw openQuote(from);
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

const GIVEN = new Set(['1', 'yes', 'y', 'true', 'approved', 'approve', 'accepted', 'accept', 'given', 'booked', 'disbursed']), TURNED_DOWN = new Set(['0', 'no', 'n', 'false', 'refused', 'refuse', 'rejected', 'reject', 'declined', 'decline']);
// Loaded late, because both of these read this file too.
const later = () => ({ ...require('./deep/caseFile'), addMonths: require('./logic').addMonths });

/**
 * { scores, bad (or null), blank, headings } or { error }. `cols` names the score and, if there is one, the outcome column.
 * Other columns that it may name, all optional:
 *   product     each product is then checked by itself
 *   id          one row per loan: a row that is there twice is counted once
 *   decision    approved or refused: whoever was refused never had an outcome
 *   booked      the day the loan was given. With `within` (months) and `data_to`, a loan that is too young has no outcome yet
 *   bad_on      the first day it counted as bad
 *   warned_on   the day the score first gave a warning
 *   inputs      columns that go into the score
 */
function readScores(buffer, cols) {
  const { headings, rows: it } = openCsv(buffer);
  const at = (name) => headings.findIndex((h) => h.toLowerCase() === String(name || '').trim().toLowerCase());
  if (!cols) return { headings };
  const no = (error) => ({ error, headings });
  const si = at(cols.score), oi = cols.outcome ? at(cols.outcome) : -1;
  if (si < 0) return no('Choose the column that holds the score.');
  if (cols.outcome && oi < 0) return no('Choose the column that holds the outcome.');
  if (si === oi) return no('The score and the outcome must be different columns.');
  const pi = cols.product ? at(cols.product) : -1;
  if (cols.product && (pi < 0 || pi === si || pi === oi)) return no('Choose a column of its own for the product.');
  const extra = {}, used = new Set([si, oi, pi].filter((i) => i >= 0));
  for (const [k, what] of [['id', 'the loan number'], ['decision', 'the decision'], ['booked', 'the day the loan was given'], ['bad_on', 'the day it went bad'], ['warned_on', 'the day of the warning']]) {
    extra[k] = cols[k] ? at(cols[k]) : -1;
    if (cols[k] && (extra[k] < 0 || used.has(extra[k]))) return no(`Choose a column of its own for ${what}.`);
    if (extra[k] >= 0) used.add(extra[k]);
  }
  const { id: ii, decision: di, booked: ki, bad_on: fi, warned_on: wi } = extra;
  if (fi >= 0 && ki < 0) return no('The day it went bad says something only next to the day the loan was given. Choose that column too.');
  if (wi >= 0 && fi < 0) return no('The day of the warning says something only next to the day it went bad. Choose that column too.');
  if (ki >= 0 && !cols.within) return no('Say within how many months a loan must go bad to count.');
  const { toDate, personal, addMonths } = later(), names = new Map(), feeds = (cols.inputs || []).map((name) => ({ name: headings[at(name)] || name, i: at(name), raw: [] }));
  const gone = cols.optional_inputs ? [] : feeds.filter((f) => f.i < 0);
  if (gone.length) return no(`There is no column "${gone[0].name.slice(0, 60)}" in this file.`);
  const mine = feeds.filter((f) => f.i >= 0), who = mine.length && personal(mine.map((f) => f.name), []);
  if (who) return no(`The input column "${who.column.slice(0, 60)}" seems to hold ${who.what}. Leave it out.`);
  if (mine.some((f) => f.i === oi || f.i === fi)) return no('An outcome is not an input of the score. Take it out of the inputs.');
  const scores = [], blanks = new Map(), hasBad = oi >= 0 || fi >= 0, bad = hasBad ? [] : null, codes = cols.codes || [], product = pi < 0 ? null : [], loans = [];
  const count = { refused: 0, refusedWith: 0, undecided: 0, young: 0, undated: 0, twice: 0 }, ids = new Map(), whole = ii < 0 ? new Map() : null, ripe = new Map();
  const old = (d) => { if (!ripe.has(d)) ripe.set(d, addMonths(d, cols.within) <= cols.data_to); return ripe.get(d); };
  const productOf = (r) => (r[pi] || '').replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase() || 'not given';
  let blank = 0, coded = 0, line = 1, wrong = null;
  const date = (r, i, what) => { const v = i < 0 ? '' : (r[i] || '').trim(); if (!v) return null; const d = toDate(v); if (!d && !wrong) wrong = `Line ${line}: ${what} cannot be read as a date. Write it as 2026-03-31 or 31-03-2026.`; return d; };
  for (const r of it) {
    line++;
    if (ii >= 0) {
      const id = (r[ii] || '').trim();
      if (!id) return no(`Line ${line}: the loan number is empty.`);
      const all = r.join('\u0001'), seen = ids.get(id);
      if (seen === all) { count.twice++; continue; }
      if (seen !== undefined) return no(`Line ${line}: this loan number was there before with other values. Give one row for each loan.`);
      ids.set(id, all);
    } else { const all = r.join('\u0001'); whole.set(all, (whole.get(all) || 0) + 1); }
    for (const f of mine) f.raw.push((r[f.i] || '').trim());
    const s = (r[si] || '').trim();
    if (s === '') { blank++; if (pi >= 0) { const p = productOf(r); if (p) blanks.set(p, (blanks.get(p) || 0) + 1); } continue; }
    const n = Number(s);
    if (!Number.isFinite(n)) return no(`Line ${line}: the score "${s.slice(0, 30)}" is not a number.`);
    if (codes.includes(n)) { coded++; continue; }
    let given = true;
    if (di >= 0) {
      const d = (r[di] || '').trim().toLowerCase();
      if (d && !GIVEN.has(d) && !TURNED_DOWN.has(d)) return no(`Line ${line}: the decision must be 1 (approved) or 0 (refused).`);
      given = GIVEN.has(d);
      if (!given) count[d ? 'refused' : 'undecided']++;
    }
    if (bad) {
      const o = oi < 0 ? '' : (r[oi] || '').trim().toLowerCase();
      // An outcome that is not known yet still counts for drift.
      if (o !== '' && !BAD.has(o) && !GOOD.has(o)) return no(`Line ${line}: the outcome "${o.slice(0, 30)}" must be 1 (went bad) or 0 (did not).`);
      let y = o === '' ? null : BAD.has(o);
      if (!given) { if (y !== null) count.refusedWith++; y = null; }
      else if (ki >= 0) {
        const on = date(r, ki, 'the day the loan was given'), fell = date(r, fi, 'the day it went bad'), warned = date(r, wi, 'the day of the warning');
        if (wrong) return no(wrong);
        if (on && fell && fell < on) return no(`Line ${line}: it went bad before it was given. Check the two dates.`);
        if (!on) { count.undated++; y = null; } else {
          loans.push({ on, bad_on: fell, warned_on: warned });
          if (!old(on)) { count.young++; y = null; }
          else if (fi >= 0) y = fell ? fell <= addMonths(on, cols.within) : y === true;
        }
      }
      bad.push(y);
    }
    if (product) {
      const p = (r[pi] || '').replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim() || 'Not given', k = p.toLowerCase();
      if (!names.has(k)) { if (names.size === MAX_PRODUCTS || p.length > 60) return no(`The product column must hold up to ${MAX_PRODUCTS} short names, such as car loans and tractor loans.`); names.set(k, p); }
      product.push(names.get(k));
    }
    scores.push(n);
  }
  // Rounded scores make the same row many times. But that every one of many different rows is there an exact multiple of times is no accident.
  if (whole && whole.size >= 50) { let least = 0; for (let c of whole.values()) { while (c) [least, c] = [c, least % c]; if (least === 1) break; } if (least > 1) return no(`Every row of this file is there ${least} times over, so it looks as if it was copied into itself. Copies make a result look surer than it is.`); }
  if (scores.length < MIN_ROWS) return no(`The file has ${scores.length} scores. At least ${MIN_ROWS} are needed for a result that means something.`);
  if (ki >= 0 && bad && bad.every((y) => y === null)) return no(`No loan in this file was given ${cols.within} months or more before the last date in the data, so none had the time to go bad. Use older loans, or leave out the outcome to check only the shift.`);
  return { scores, bad, blank, blanks, coded, headings, product, ...(used.size > [si, oi, pi].filter((i) => i >= 0).length && { left: { ...count, within: ki >= 0 ? cols.within : null, decided: di >= 0 } }), ...(loans.length && fi >= 0 && { loans, data_to: cols.data_to }), ...(mine.length && { feeds: mine.map(({ name, raw }) => ({ name, raw })) }) };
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
  const { state: all, result, error } = whole(file, how), ref = how.reference;
  if (error) return { error };
  if (!file.product) { if (ref?.by_product) result.reasons.push('The reference is split by product and this file is not, so no product was looked at by itself.'); return { state: all, result }; }
  let state = all;
  const rows = new Map(), alone = [], looks = new Set(file.product).size;
  file.product.forEach((p, i) => { if (!rows.has(p)) rows.set(p, { scores: [], bad: file.bad ? [] : null }); const x = rows.get(p); x.scores.push(file.scores[i]); if (file.bad) x.bad.push(file.bad[i]); });
  const none = (name) => file.blanks?.get(name.toLowerCase()) || 0;
  result.by_product = [...rows].sort((a, b) => b[1].scores.length - a[1].scores.length).map(([name, x]) => {
    const mine = ref?.by_product?.find((r) => r.name.toLowerCase() === name.toLowerCase());
    if (x.scores.length < MIN_ROWS) return { name, rows: x.scores.length, few: true };
    if (ref && !mine?.edges) { alone.push(name); const { result: r } = runOne({ ...x, blank: 0 }, { ...how, reference: null }); return { name, rows: r.rows, known: r.known, bads: r.bads, gini: r.gini, ks: r.ks, psi: null, state: null, reasons: [] }; }
    const one = runOne({ ...x, blank: none(name), left: file.left?.within ? file.left : null }, { ...how, reference: mine || null, looks }), r = one.result;
    if (ref && (one.state === 'Over' || one.state === 'Watch')) { if (one.state === 'Over' || state === 'Within') state = one.state; result.reasons.push(...r.reasons.map((w) => `${name}: ${w}`)); }
    return { name, rows: r.rows, known: r.known, bads: r.bads, gini: r.gini, ks: r.ks, giniRange: r.giniRange, psi: r.psi, state: ref ? one.state : null, reasons: r.reasons, ...(ref ? { was: { gini: mine.gini, rows: mine.rows, bads: mine.bads } } : { edges: r.edges, spread: r.spread, cut: r.cut, blank: none(name), coded: 0 }) };
  });
  // A product that is not in the file any more is not a product that does well.
  const lost = (ref?.by_product || []).filter((r) => !r.few && ![...rows.keys()].some((k) => k.toLowerCase() === r.name.toLowerCase())).map((r) => r.name);
  if (lost.length) { if (state === 'Within') state = 'Watch'; result.reasons.push(`Not in this file, though the reference holds ${lost.length === 1 ? 'it' : 'them'}: ${lost.slice(0, 5).join(', ')}. Nothing here says how the score works for ${lost.length === 1 ? 'it' : 'them'} now.`); }
  if (alone.length) result.reasons.push(`No reference for ${alone.slice(0, 5).join(', ')}, so nothing says if ${alone.length === 1 ? 'it' : 'they'} changed. Add a reference that holds ${alone.length === 1 ? 'it' : 'them'}.`);
  return { state, result };
}

/** All loans together, with what can only be said about all of them: who was left out, the inputs, and the age of the loans. */
function whole(file, how) {
  const { addMonths, toNumber } = later(), one = runOne(file, how), { result } = one, ref = how.reference, left = file.left;
  let state = one.state;
  const raise = (to, why) => { if (ref && (to === 'Over' || state === 'Within')) state = to; result.reasons.push(why); };
  if (left) {
    result.left = left;
    const n = (x) => x.toLocaleString('en-IN'), said = [
      left.twice && `${n(left.twice)} rows were there twice and are counted once.`,
      left.refused + left.undecided > 0 && `${n(left.refused + left.undecided)} people were refused or have no decision. Their scores count for the shift, and ${left.refusedWith ? `the outcome written for ${n(left.refusedWith)} of them was left out: nobody can fail to repay a loan that was never given` : 'they have no outcome'}.`,
      left.young > 0 && `${n(left.young)} loans are younger than ${left.within} months, so they had no time to go bad and are left out of the outcomes.`,
      left.undated > 0 && `${n(left.undated)} loans have no date, so their outcome was left out.`,
    ].filter(Boolean);
    if (said.length) result.left.said = said;
  }
  if (file.loans) {
    const v = vintage.byQuarter(file.loans, file.data_to, addMonths);
    if (v.rows.length) result.vintage = { ages: v.ages, rows: v.rows };
    for (const w of v.why) raise('Watch', w);
    if (file.loans.some((l) => l.warned_on)) {
      const w = vintage.notice(file.loans), was = ref?.notice;
      if (w) { result.notice = w; if (was && was.share - w.share >= CAUGHT.watch && beyondChance([was.share, was.bads], [w.share, w.bads])) raise('Watch', `The warning comes in time less often: before ${pc(w.share)} of the loans went bad, against ${pc(was.share)} in the reference.`);
        // Ten warnings on each side, or the middle one says little.
        if (w && was && w.days !== null && was.days > 0 && w.days <= was.days / 2 && w.before >= 10 && was.before >= 10) raise('Watch', `The warning comes later: half of them came ${w.days} days or more before the loan went bad, against ${was.days} days in the reference.`); }
    }
  }
  const { codes = [], limits = DEFAULT_LIMITS } = how;
  if (!ref && file.feeds) { const p = feed.profile(file.feeds, { codes, toNumber }); if (p.error) return { error: p.error }; result.feeds = p.value; }
  if (ref?.feeds) { result.feeds = feed.against(ref.feeds, file.feeds || [], { codes, toNumber, limits }); for (const f of result.feeds) if (f.why) { if (f.gone) raise('Watch', f.why); else if (f.state === 'Over' || f.state === 'Watch') raise(f.state, f.why); else result.reasons.push(f.why); } }
  return { state, result };
}

/** One set of loans. `reference` is the saved result of the reference sample, or null when this file is the reference. */
function runOne({ scores, bad, blank, coded = 0, left = null }, { higherIsSafer, reference = null, limits = DEFAULT_LIMITS, looks = 1 }) {
  // Twelve products are twelve chances for luck, so each then needs stronger proof.
  const surely = (a, b) => beyondChance(a, b, looks), z = looks > 1 ? zShared(looks) : 1.96;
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
  // One small product among many moves by chance nearly every time, so there it is said and raises nothing.
  const maybe = (why) => (looks > 1 ? result.reasons.push(why) : raise('Watch', why));
  // A small sample passes a limit by luck alone, so what luck can do is worked out for these two samples.
  const luck = reference.rows ? psiByLuck(scores.length, reference.rows, spread.length, 0.01 / looks) : 0, real = result.psi > luck;
  if (reference.rows) result.psiLuck = r4(luck);
  const few = `With ${scores.length.toLocaleString('en-IN')} scores against ${reference.rows?.toLocaleString('en-IN')}, customers that did not change at all can reach ${luck.toFixed(2)}, so this could be chance.`;
  if (result.psi >= limits.psiOver) (real ? (w) => raise('Over', w) : maybe)(`The scores ${real ? 'have moved a lot' : 'look different'} from the reference: PSI ${result.psi.toFixed(2)}, limit ${limits.psiOver}.${real ? '' : ` ${few} Check again with more scores.`}`);
  else if (result.psi >= limits.psiWatch) { if (real) raise('Watch', `The scores have started to move from the reference: PSI ${result.psi.toFixed(2)}, watch from ${limits.psiWatch}.`); else result.reasons.push(`PSI is ${result.psi.toFixed(2)}, above the ${limits.psiWatch} to watch from. ${few}`); }
  if (result.giniChange !== null && -result.giniChange >= limits.giniDrop) {
    const se = (x) => (x.giniRange ? Math.max(x.gini - x.giniRange[0], x.giniRange[1] - x.gini) / 1.96 : 0), sure = -result.giniChange >= z * Math.hypot(se(result), se(reference));
    (sure ? (w) => raise('Over', w) : maybe)(`${sure ? 'It tells good from bad less well' : 'It may tell good from bad less well'}: Gini fell from ${reference.gini.toFixed(2)} to ${result.gini.toFixed(2)}, limit ${limits.giniDrop}.${sure ? '' : ` With ${result.bads} bad loans here and ${reference.bads} in the reference, a fall like this could be chance. Check again when more outcomes are known.`}`);
  }
  const none = blankShare(result), noneWas = blankShare(reference);
  if (none && noneWas && none[0] - noneWas[0] >= MORE_BLANK.watch && surely(none, noneWas)) raise(none[0] - noneWas[0] >= MORE_BLANK.over ? 'Over' : 'Watch', `More customers have no score: ${pc(none[0])} of the rows, against ${pc(noneWas[0])} in the reference. They are in none of the other figures. Halvor watches from ${MORE_BLANK.watch * 100} points more, limit ${MORE_BLANK.over * 100}.`);
  const badNow = badShare(result), badWas = badShare(reference);
  if (badNow && badWas && badWas[0] > 0 && badNow[0] >= badWas[0] * MORE_BAD.watch && surely(badNow, badWas)) raise(badNow[0] >= badWas[0] * MORE_BAD.over ? 'Over' : 'Watch', `More of them turned out bad: ${pc(badNow[0])}, against ${pc(badWas[0])} in the reference. A score can rank customers as well as before and still promise too few defaults. Halvor watches from ${MORE_BAD.watch} times the reference, limit ${MORE_BAD.over} times.`);
  if (badNow && badWas && !left && badNow[0] <= badWas[0] * LESS_BAD && surely(badWas, badNow)) raise('Watch', `Far fewer turned out bad: ${pc(badNow[0])}, against ${pc(badWas[0])} in the reference. That can be good news. It is also what loans look like that are too young to go bad, or refused people counted as good. Run it again with the day each loan was given, and the decision.`);
  const c = result.cut, was = reference.cut;
  if (c && was && c.at === was.at) {
    const side = higherIsSafer ? 'below' : 'at or above', now = [c.flagged / scores.length, scores.length], then = [was.share, reference.rows], up = now[0] > then[0], times = then[0] && now[0] ? (up ? now[0] / then[0] : then[0] / now[0]) : now[0] === then[0] ? 1 : Infinity;
    if (times >= FLAGS.watch && (up ? surely(now, then) : surely(then, now))) raise(times >= FLAGS.over ? 'Over' : 'Watch', `${up ? 'More' : 'Fewer'} are ${side} the cut-off of ${c.at}: ${pc(now[0])}, against ${pc(then[0])} in the reference. Halvor watches from ${FLAGS.watch} times ${up ? 'more' : 'fewer'}, limit ${FLAGS.over} times.`);
    // Two ways to look at it: points fewer found, and times as many missed. Where every miss counts, 1% to 12% is few points and twelve times. The worse one is said.
    if (c.caught !== null && was.caught !== null && surely([1 - c.caught, c.bads], [1 - was.caught, was.bads])) {
      const fall = was.caught - c.caught, missed = 1 - c.caught, before = 1 - was.caught, level = (x, l) => (x >= l.over ? 'Over' : x >= l.watch ? 'Watch' : null);
      const fewer = level(fall, CAUGHT), more = level(before > 0 ? missed / before : missed > 0 ? Infinity : 1, MISSED);
      if (fewer && (fewer === 'Over' || more !== 'Over')) raise(fewer, `The cut-off of ${c.at} finds fewer of the bad ones: ${pc(c.caught)}, against ${pc(was.caught)} in the reference. Halvor watches from ${CAUGHT.watch * 100} points fewer, limit ${CAUGHT.over * 100}.`);
      else if (more) raise(more, `More of the bad ones slip past the cut-off of ${c.at}: ${pc(1 - c.caught)}, against ${pc(1 - was.caught)} in the reference. Halvor watches from ${MISSED.watch} times as many, limit ${MISSED.over} times.`);
    }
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

/** Gini and bad rates are about loans that were given. Printed wherever they show. */
const ONLY_GIVEN = 'The Gini and the share that went bad cover only loans that were given and whose outcome is known. They say nothing about people who were refused.';
/** Whether two files hold the same scores: every band the same, down to the last loan. */
const sameLoans = (a, b) => {
  // By value: the database gives the names in a band back in another order.
  const of = (x) => (x.bands?.length > 2 ? x.bands.map((k) => `${k.n}/${k.known}/${k.bad}`).join() : null);
  return a.rows >= MIN_ROWS && a.rows === b.rows && a.bads === b.bads && a.blank === b.blank && !!of(a) && of(a) === of(b);
};

module.exports = { ONLY_GIVEN, MAX_FEEDS: feed.MAX_FEEDS, sameLoans, atCutoff, looser, blankShare, badShare, guessing, psiPart, bandsOf, openCsv, readScores, runCheck, checkLimits, edgesOf, shares, psi, power, DEFAULT_LIMITS };

'use strict';
// lib/domain/modelInventory/deep/replay.js — does the live system give the score
// that the approved scorecard gives? Every score is added up again from the
// approved points table. Where the two differ, the shortest rule that explains
// it is looked for: which value, by how many points, from which day.
//
// A rule is named only when nearly every loan it covers differs by exactly that
// many points, and luck would very rarely give a match that good. Whatever no
// rule explains is counted and said. The rule is then checked a second way that
// does not add up any score: loans that are alike in every other input are
// compared with each other. A rule that fails this check is not named.
//
// The file may hold inputs as they are now and not as they were on the day, so
// a difference is a question for IT and not yet a fault. Every limit here is
// Halvor's own. Pure functions, no database.

const { openCases, blankCodes, blankWith, toNumber, readDates, firstRepeat } = require('./caseFile');
const { ready, placeOf, binText, passes, n6, show } = require('./card');
const { readDecisions } = require('./weakSpots');
const rupees = require('./rupees');

const money = (x) => rupees.money(x, 2);

const MAX_RULES = 5, MIN_HITS = 5, PURE = 0.9, SEEK = 0.6, LUCK = 1e-3, FEW_VALUES = 30, FAR = 8, MAX_GROUP = 30, OVER_SHARE = 0.001, MOST_LOST = 0.05;
// What one unit may be in another: percent, thousands, lakh, crore.
const UNITS = [0.01, 100, 0.001, 1000, 1e-5, 1e5, 1e-7, 1e7];
const int = (x) => Math.round(x).toLocaleString('en-IN');
const pct = (a, b) => (b ? `${(Math.round((a / b) * 1000) / 10).toFixed(1)}%` : '0%');
const day = (s) => `${s.slice(8)}-${s.slice(5, 7)}-${s.slice(0, 4)}`;
const signed = (d) => `${show(Math.abs(d))} points too ${d < 0 ? 'low' : 'high'}`;
const many = (n, one, more = `${one}s`) => `${int(n)} ${n === 1 ? one : more}`;

const HINTS = {
  score: [/score.*(prod|live|given|final)|(prod|live|given|final).*score/i, /^(application_?)?score$/i, /score/i], id: [/(loan|application|app|case|lead).*(id|no|number)$/i, /^id$/i],
  date: [/(applied|application|scored|score|decision).*(on|date|dt)$/i, /date/i], decision: [/(system|model|auto).*decision/i, /^decision$/i], final: [/final.*(decision|status)/i, /^final$/i], amount: [/amount/i],
};
/** A number column that sits far away from the ranges of the points table, as with 45 where the table says 0.45. { column, middle, from, to, factor } or null. */
function unitDoubt(c, values, blank) {
  const edges = c.ranges.flatMap((i) => [c.bins[i].from, c.bins[i].to]).filter((x) => x !== null && x !== 0).map(Math.abs);
  const x = values.map((v) => { const b = blank(v); return b === null ? null : toNumber(b); }).filter((v) => v !== null && v !== 0).map(Math.abs).sort((a, b) => a - b);
  if (!edges.length || x.length < 20) return null;
  const lo = Math.min(...edges), hi = Math.max(...edges), middle = x[Math.floor(x.length / 2)], inside = (m) => m >= lo / 2 && m <= hi * 2;
  return middle > hi * FAR || middle < lo / FAR ? { column: c.column, middle: n6(middle), from: lo, to: hi, factor: UNITS.find((f) => inside(middle * f)) ?? null } : null;
}
const sureOf = (c, v) => blankWith(blankCodes(v).filter((x) => x.sure || BLANK_LIKE.test(x.code)).map((x) => x.code).filter((w) => !c.words.has(String(w).toLowerCase())));
const BLANK_LIKE = /^-?9+$|^-1$/;

/** What a person must confirm before the run. */
function look(files, { card } = {}) {
  const f = openCases(files.live || Buffer.alloc(0), { label: 'The file of live scores' });
  if (f.error) return f;
  const mine = card ? card.characteristics.map((c) => c.column) : [], used = new Set(mine.map((c) => c.toLowerCase())), guess = {};
  for (const [k, res] of Object.entries(HINTS)) { guess[k] = null; for (const re of res) { const h = f.headings.find((x) => !used.has(x.toLowerCase()) && re.test(x)); if (h) { guess[k] = h; used.add(h.toLowerCase()); break; } } }
  // What became of a loan later cannot explain its score.
  const groups = f.headings.filter((h) => !used.has(h.toLowerCase()) && !/(^|[^a-z])(bad|default(ed)?|dpd|npa|outcome)([^a-z]|$)/i.test(h) && new Set(f.col(h)).size <= MAX_GROUP);
  let dates = null;
  if (guess.date) { const d = readDates(f.col(guess.date), guess.date); if (!d.error) for (const x of d.values) if (x) dates = dates ? { from: x < dates.from ? x : dates.from, to: x > dates.to ? x : dates.to } : { from: x, to: x }; }
  return { headings: f.headings, rows: f.count, skipped: f.skipped, dates, units: card ? ready(card).characteristics.filter((c) => f.has(c.column)).map((c) => unitDoubt(c, f.col(c.column), sureOf(c, f.col(c.column)))).filter(Boolean) : [], missing_columns: mine.filter((c) => !f.has(c)), blanks: mine.filter((c) => f.has(c)).map((c) => ({ column: c, codes: blankCodes(f.col(c)) })).filter((b) => b.codes.length), guess, groups, amount_units: rupees.askAll(f) };
}

function read(files, o) {
  const card = o.card && ready(o.card);
  if (!card) return { error: 'Add the approved points table first.' };
  const f = openCases(files.live || Buffer.alloc(0), { label: 'The file of live scores' });
  if (f.error) return f;
  for (const [k, what] of [['id', 'the loan or application number'], ['score', 'the score the live system gave']]) if (!o[k] || !f.has(o[k])) return { error: `Choose the column that holds ${what}.` };
  for (const k of ['date', 'decision', 'final', 'amount']) if (o[k] && !f.has(o[k])) return { error: `The file has no column "${String(o[k]).slice(0, 60)}".` };
  const lost = [...card.characteristics.map((c) => c.column), ...card.scope.map((s) => s.column)].filter((c) => !f.has(c));
  if (lost.length) return { error: `The file has no column ${lost.slice(0, 5).map((c) => `"${c}"`).join(', ')}. The approved scorecard needs ${lost.length === 1 ? 'it' : 'them'}.` };
  if (card.characteristics.some((c) => c.column.toLowerCase() === String(o.score).trim().toLowerCase())) return { error: 'The score column is also an input of the scorecard. Choose the final score.' };
  const ids = f.col(o.id), twice = firstRepeat(ids);
  if (twice) return { error: `Row ${twice}: this loan number is in the file twice. Keep one row for each score that was given.` };
  const lists = (v) => Object.fromEntries(Object.entries(v || {}).map(([k, w]) => [k.trim().toLowerCase(), Array.isArray(w) ? w.map((x) => String(x).trim().toLowerCase()) : []]));
  const blanks = lists(o.blanks), real = lists(o.not_blank), units = Object.fromEntries(Object.entries(o.units || {}).map(([k, w]) => [k.trim().toLowerCase(), w]));
  const place = [], columns = [], answers = [];
  for (const c of card.characteristics) {
    const v = f.col(c.column), key = c.column.toLowerCase(), codes = blankCodes(v).filter((x) => !c.words.has(String(x.code).toLowerCase())), said = (l, x) => l[key]?.includes(String(x.code).toLowerCase());
    const unsure = codes.filter((x) => !x.sure && !said(blanks, x) && !said(real, x));
    if (unsure.length) return { error: `"${c.column}" holds ${unsure.map((x) => `${x.code} in ${many(x.rows, 'row')}`).join(' and ')}, far from the other values. Say if that means blank.`, ask: { column: c.column, codes: unsure } };
    for (const x of codes) if (!x.sure) answers.push(`${x.code} in "${c.column}" ${said(blanks, x) ? 'means blank' : 'is a real value'} (${many(x.rows, 'row')})`);
    const blank = blankWith([...codes.filter((x) => x.sure).map((x) => x.code), ...(blanks[key] || [])].filter((w) => !c.words.has(String(w).toLowerCase())));
    const doubt = unitDoubt(c, v, blank), unit = units[key];
    if (doubt && unit !== 'same' && !UNITS.includes(Number(unit))) return { error: `"${c.column}" is around ${show(doubt.middle)} in the file, and the points table runs from ${show(doubt.from)} to ${show(doubt.to)}. Say if the file uses another unit.`, unit: doubt };
    const times = doubt && unit !== 'same' ? Number(unit) : 1;
    if (doubt) answers.push(times === 1 ? `"${c.column}" is in the same unit as the points table, although its values lie far outside the ranges` : `"${c.column}" was ${times < 1 ? `divided by ${int(1 / times)}` : `multiplied by ${int(times)}`} to match the points table`);
    const out = new Int16Array(f.count), memo = new Map();
    const inUnit = (w) => { if (w === null || times === 1) return w; const y = toNumber(w); return y === null ? w : String(n6(y * times)); };
    for (let i = 0; i < v.length; i++) { let b = memo.get(v[i]); if (b === undefined) { b = placeOf(c, inUnit(blank(v[i]))); memo.set(v[i], b); } out[i] = b; }
    place.push(out); columns.push({ raw: v, times });
  }
  let date = null;
  if (o.date) { const d = readDates(f.col(o.date), o.date); if (d.error) return d; date = d.values; }
  const act = {};
  for (const k of ['decision', 'final']) { act[k] = null; if (o[k]) { const r = readDecisions(f.col(o[k]), o[k], blankWith()); if (r.error) return r; act[k] = r.values; } }
  const nums = (name) => { const v = f.col(name), out = new Float64Array(v.length); for (let i = 0; i < v.length; i++) { const x = toNumber(v[i]); out[i] = x === null ? NaN : x; } return out; };
  const cash = o.amount ? rupees.readAmounts(f.col(o.amount), o.amount, o.amount_unit) : null;
  if (cash?.error) return cash;
  if (cash) answers.push(`"${o.amount}" is in ${cash.unit}${cash.empty ? `, and ${many(cash.empty, 'row')} ${cash.empty === 1 ? 'has' : 'have'} no amount` : ''}`);
  const given = nums(o.score), amount = cash ? cash.values : null, n = f.count, again = new Float64Array(n), gap = new Float64Array(n), tol = Math.max(0, Number(o.tolerance) || 0);
  const noPlace = new Map(); let noScore = 0;
  for (let i = 0; i < n; i++) {
    let s = card.base_points, hole = -1;
    for (let c = 0; c < place.length; c++) { const b = place[c][i]; if (b < 0) { hole = c; break; } s += card.characteristics[c].bins[b].points; }
    again[i] = hole < 0 ? n6(s) : NaN;
    if (hole >= 0) noPlace.set(hole, (noPlace.get(hole) || 0) + 1); else if (Number.isNaN(given[i])) noScore++;
    const d = n6(given[i] - again[i]); gap[i] = Math.abs(d) <= tol ? 0 : d; // NaN stays NaN
  }
  return { f, card, ids, place, columns, answers, tol, date, act, given, again, gap, amount, n, noPlace, noScore };
}

/** The value seen most often, and how often. */
function mode(it) { const m = new Map(); let best = null, top = 0; for (const v of it) { const k = (m.get(v) || 0) + 1; m.set(v, k); if (k > top) { top = k; best = v; } } return { value: best, count: top }; }

/** The run of days in which hits outnumber misses the most. Each day counts once, so a stray early row does not move the start. */
function span(rows, hit, date) {
  if (!date) { let h = 0; for (const i of rows) if (hit(i)) h++; return { from: null, to: null, hits: h, misses: rows.length - h, ended: false }; }
  const by = new Map();
  for (const i of rows) { if (!date[i]) continue; const d = by.get(date[i]) || [0, 0]; d[hit(i) ? 0 : 1]++; by.set(date[i], d); }
  const days = [...by].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  let best = { net: 0 }, run = null;
  for (const [d, [h, m]] of days) {
    if (!run || run.net <= 0) run = { net: 0, hits: 0, misses: 0, from: null };
    if (!run.from && !h) continue;
    run.from = run.from || d; run.net += h - m; run.hits += h; run.misses += m;
    if (run.net > best.net) best = { ...run, to: d };
  }
  if (!best.net) return { hits: 0, misses: rows.length };
  let after = 0; for (const [d, [h, m]] of days) if (d > best.to) after += h + m;
  return { from: best.from, to: best.to, hits: best.hits, misses: best.misses, ended: after >= MIN_HITS, before: days[0][0] < best.from };
}

/** How far a part (h of n) stands apart from the whole it belongs to (H of N), in natural-log units. Luck gives a value above t less often than about e^-t. */
function apart(h, n, H, N) {
  const p = H / N, kl = (q) => (q > 0 ? q * Math.log(q / p) : 0) + (q < 1 ? (1 - q) * Math.log((1 - q) / (1 - p)) : 0);
  return p <= 0 || p >= 1 ? 0 : n * kl(h / n) + (N > n ? (N - n) * kl((H - h) / (N - n)) : 0);
}
const nameOf = (r) => [r.kind, r.c, r.b, r.val, r.touch, r.g?.name, r.v, r.by].join('|');

/** The one rule that settles the most loans, or null. `left` is what is still unexplained for each loan; `no` holds rules that failed the second check. */
function bestRule(x, left, all, groups, no) {
  const { card, place, date } = x, days = date ? new Set(date).size : 1, bins = card.characteristics.reduce((t, c) => t + c.bins.length, 0);
  // As many rules and stretches of days are tried, so much stronger must one be before it is more than luck.
  const tried = Math.log((bins * (2 + groups.reduce((t, g) => t + g.labels.length, 0)) * days * (days + 1)) / 2 / LUCK);
  let best = null;
  const real = (by, s, rows, wholes, need) => {
    const hits = (l, from, to) => { let h = 0, n = 0; for (const i of l) { if (from && (!date[i] || date[i] < from || date[i] > to)) continue; n++; if (left[i] === by) h++; } return [h, n]; };
    const n = s.hits + s.misses, [H, N] = hits(rows);
    if (N > n && H < PURE * N && apart(s.hits, n, H, N) < need) return false; // the days stand out in the group itself
    return wholes.every((l) => { const [h, m] = hits(l, s.from, s.to); return apart(s.hits, n, h, m) >= need; });
  };
  const offer = (rule, rows, plain, wholes = [all], need = tried) => {
    const m = mode((function* () { for (const i of rows) if (left[i] !== 0) yield left[i]; })());
    if (m.count < MIN_HITS || rule.only !== undefined && m.value !== rule.only) return;
    const s = span(rows, (i) => left[i] === m.value, date), net = s.hits - s.misses;
    if (s.hits < MIN_HITS || s.hits < SEEK * (s.hits + s.misses)) return;
    if ((!best || net > best.net || (net === best.net && plain < best.plain)) && !no.has(nameOf({ ...rule, by: m.value })) && real(m.value, s, rows, wholes, need)) best = { ...rule, ...s, net, plain, by: m.value };
  };
  const shared = [];
  offer({ kind: 'all' }, all, 0, []);
  const cells = card.characteristics.map((c, k) => { const l = c.bins.map(() => []); for (const i of all) l[place[k][i]].push(i); return l; });
  card.characteristics.forEach((c, k) => c.bins.forEach((b, j) => {
    const rows = cells[k][j];
    offer({ kind: 'bin', c: k, b: j }, rows, 1);
    // One value among several that share a row: only "Rented" out of "Family or Rented".
    if (b.kind !== 'range' && rows.length) {
      const text = x.text(k), by = new Map();
      for (const i of rows) { if (!by.has(text[i])) { if (by.size >= FEW_VALUES) return; by.set(text[i], []); } by.get(text[i]).push(i); }
      if (by.size > 1) for (const [val, part] of by) { offer({ kind: 'bin', c: k, b: j, val }, part, 1.5, [all, rows]); if (part.length >= MIN_HITS) shared.push({ rule: { kind: 'bin', c: k, b: j, val }, part }); }
    }
    // Part of a range that gets the points of the range beside it: the live system has another edge.
    if (b.kind !== 'range') return;
    for (const other of c.ranges) {
      const nb = c.bins[other], touch = nb.from !== null && nb.from === b.to ? 'top' : nb.to !== null && nb.to === b.from ? 'bottom' : null, only = n6(nb.points - b.points);
      if (!touch || !only) continue;
      const col = x.numbers(k); let edge = touch === 'top' ? Infinity : -Infinity, hits = 0;
      const h = rows.filter((i) => left[i] === only).map((i) => col[i]).sort((p, q) => p - q);
      if (h.length < MIN_HITS) continue;
      hits = h.length; edge = touch === 'top' ? h[Math.floor(hits * 0.01)] : h[Math.ceil(hits * 0.99) - 1];
      const part = rows.filter((i) => (touch === 'top' ? col[i] >= edge : col[i] <= edge));
      if (part.length < rows.length) offer({ kind: 'edge', c: k, b: j, touch, edge, nb: other, only }, part, 2, [all, rows], tried + Math.log(rows.length));
    }
  }));
  // Only one channel or product: looked at when nothing simpler fits as well.
  for (const g of groups) for (let v = 0; v < g.labels.length; v++) {
    offer({ kind: 'all', g, v }, g.rows[v], 3);
    card.characteristics.forEach((c, k) => c.bins.forEach((b, j) => { if (cells[k][j].length >= MIN_HITS && !(best && best.kind === 'bin' && best.c === k && best.b === j && best.misses === 0)) offer({ kind: 'bin', c: k, b: j, g, v }, cells[k][j].filter((i) => g.code[i] === v), 4, [all, cells[k][j], g.rows[v]]); }));
    for (const { rule, part } of shared) offer({ ...rule, g, v }, part.filter((i) => g.code[i] === v), 5, [all, part, g.rows[v]]);
  }
  return best;
}
const covers = (x, r) => (i) => (r.kind === 'all' || x.place[r.c][i] === r.b) && (r.val === undefined || x.text(r.c)[i] === r.val) && (r.kind !== 'edge' || (r.touch === 'top' ? x.numbers(r.c)[i] >= r.edge : x.numbers(r.c)[i] <= r.edge)) && (!r.g || r.g.code[i] === r.v);
const during = (x, r) => (i) => !r.from || (x.date[i] !== null && x.date[i] >= r.from && x.date[i] <= r.to);

/** Which loans, in plain words. */
function condition(x, r) {
  const c = r.c === undefined ? null : x.card.characteristics[r.c], g = r.g ? `${r.g.name} is ${r.g.labels[r.v] || 'blank'}` : '';
  const s = !c ? '' : r.kind === 'edge' ? `${c.column} is ${r.touch === 'top' ? `${show(r.edge)} to below ${show(c.bins[r.b].to)}` : `${show(c.bins[r.b].from)} to ${show(r.edge)}`}` : `${c.column} is ${r.val === undefined ? binText(c.bins[r.b]) : r.val === '' ? 'an empty cell' : x.columns[r.c].raw[x.text(r.c).indexOf(r.val)].slice(0, 60)}`;
  return [s, g].filter(Boolean).join(' and ') || 'every loan';
}
function sentence(x, r) {
  const c = r.c === undefined ? null : x.card.characteristics[r.c], p = c && c.bins[r.b].points, when = r.from ? (r.before ? ` since ${day(r.from)}` : ', from the start of the file') + (r.ended ? ` until ${day(r.to)}` : '') : '';
  const what = r.kind === 'all' ? '' : r.kind === 'edge' ? ` It gives the points of the range next to it (${show(c.bins[r.nb].points)} and not ${show(p)}).` : ` It behaves as if this were worth ${show(n6(p + r.by))} points and not the approved ${show(p)}.`;
  return `When ${condition(x, r) === 'every loan' ? 'any loan is scored' : condition(x, r)}, the live score is ${signed(r.by)}${when}.${what}`;
}

/** Second method: compare live scores of loans alike in every other input. No score is added up. */
function second(x, r, all, given = x.given) {
  const { place, card } = x, inside = covers(x, r), then = during(x, r), K = place.length, own = r.c;
  const key = (i, skip) => { let s = ''; for (let k = 0; k < K; k++) if (k !== skip) s += `${place[k][i]},`; return s; };
  const edge = r.kind !== 'bin' || r.g || r.val !== undefined; // same inputs, inside the rule and outside it
  const twin = new Map();
  let ref = -1;
  if (!edge) { const size = card.characteristics[own].bins.map(() => 0); for (const i of all) if (place[own][i] !== r.b) size[place[own][i]]++; ref = size.indexOf(Math.max(...size)); }
  for (const i of all) { if (edge ? inside(i) && then(i) : place[own][i] !== ref) continue; const k = key(i, edge ? -1 : own); if (!twin.has(k)) twin.set(k, []); twin.get(k).push(given[i]); }
  const usual = new Map([...twin].map(([k, v]) => [k, mode(v).value])), diff = { in: [], out: [] };
  for (const i of all) { if (!inside(i)) continue; const u = usual.get(key(i, edge ? -1 : own)); if (u === undefined) continue; const now = then(i); if (now || !edge) diff[now ? 'in' : 'out'].push(n6(given[i] - u)); }
  const a = mode(diff.in), b = mode(diff.out);
  // The same loans before the change are the best yardstick; without them, the approved difference is used.
  const yard = edge ? 0 : diff.out.length >= MIN_HITS ? b.value : n6(card.characteristics[own].bins[r.b].points - card.characteristics[own].bins[ref].points);
  const ok = diff.in.length >= MIN_HITS && a.count >= 0.8 * diff.in.length && Math.abs(n6(a.value - yard) - r.by) <= x.tol;
  return { compared: diff.in.length, shift: diff.in.length ? n6(a.value - yard) : null, agrees: diff.in.length < MIN_HITS ? null : ok };
}

function outsideOf(x) {
  return x.card.scope.map((s) => {
    const v = x.f.col(s.column), only = s.only && new Set(s.only.map((w) => w.toLowerCase())), out = [];
    for (let i = 0; i < x.n; i++) { if (v[i] === '') continue; if (only) { if (!only.has(v[i].toLowerCase())) out.push(i); continue; } const a = toNumber(v[i]); if (a !== null && ((s.max !== undefined && a > s.max) || (s.min !== undefined && a < s.min))) out.push(i); }
    return { text: s.text, rows: out };
  });
}

/** The columns of the inputs as numbers in the unit of the points table, and as text in small letters. */
function readers(x) {
  const memo = [], low = [];
  x.numbers = (k) => { if (!memo[k]) { const { raw, times } = x.columns[k]; memo[k] = new Float64Array(x.n); for (let i = 0; i < x.n; i++) { const y = toNumber(raw[i]); memo[k][i] = y === null ? NaN : times === 1 ? y : n6(y * times); } } return memo[k]; };
  x.text = (k) => (low[k] ||= x.columns[k].raw.map((v) => v.toLowerCase()));
}
function solveRules(x, all, groupNames) {
  const groups = [], no = new Set();
  for (const name of Array.isArray(groupNames) ? groupNames : []) {
    if (!x.f.has(name)) continue;
    const v = x.f.col(name), at = new Map(), code = new Int32Array(x.n), labels = [];
    for (let i = 0; i < x.n; i++) { const k = v[i].toLowerCase(); if (!at.has(k)) { at.set(k, labels.length); labels.push(v[i].slice(0, 60)); } code[i] = at.get(k); }
    if (labels.length < 2 || labels.length > MAX_GROUP) continue;
    const rows = labels.map(() => []); for (const i of all) rows[code[i]].push(i);
    groups.push({ name, code, labels, rows });
  }
  for (let round = 0; ; round++) {
    const left = Float64Array.from(x.gap), rules = [];
    while (rules.length < MAX_RULES) {
      const r = bestRule(x, left, all, groups, no);
      if (!r) break;
      const inside = covers(x, r), then = during(x, r);
      for (const i of all) if (inside(i) && then(i)) left[i] = n6(left[i] - r.by);
      rules.push(r);
    }
    // Each rule is checked with the shifts of the others taken off, so that one does not hide another.
    for (const r of rules) {
      const given = Float64Array.from(x.given);
      for (const other of rules) { if (other === r) continue; const inside = covers(x, other), then = during(x, other); for (const i of all) if (inside(i) && then(i)) given[i] = n6(given[i] - other.by); }
      r.check = second(x, r, all, given);
    }
    // Two faults can cover the same loans, so a rule may start out with many exceptions. Once all rules are in, few may be left.
    const clean = (r) => { const inside = covers(x, r), then = during(x, r); let n = 0, good = 0; for (const i of all) if (inside(i) && then(i)) { n++; if (left[i] === 0) good++; } return good >= PURE * n; };
    const wrong = rules.filter((r) => r.check.agrees === false || !clean(r));
    if (!wrong.length) return { rules, left };
    if (round >= 2 * MAX_RULES) return { rules: [], left: Float64Array.from(x.gap) };
    for (const r of wrong) no.add(nameOf(r));
  }
}

/** One rule that a person has in mind, held against the file. It is not searched for, so it can be right or wrong. */
function askedRule(x, q, all) {
  const k = x.card.characteristics.findIndex((c) => c.column.toLowerCase() === String(q.column ?? '').trim().toLowerCase()), c = x.card.characteristics[k], b = Number(q.row);
  if (!c || q.row === '' || !Number.isInteger(b) || !c.bins[b]) return { error: 'The rule to check: choose an input and a row of the points table.' };
  const r = { kind: 'bin', c: k, b, from: null };
  // "Only this value" must belong to the row that was chosen, or the answer would be about other loans.
  const val = String(q.value ?? '').trim().toLowerCase(), elsewhere = val ? c.bins.findIndex((w, i) => i !== b && w.kind === 'in' && w.in.some((t) => t.toLowerCase() === val)) : -1;
  if (val && c.bins[b].kind === 'in' && !c.bins[b].in.some((t) => t.toLowerCase() === val)) return { error: `The rule to check: "${String(q.value).trim().slice(0, 60)}" is not in the row "${binText(c.bins[b])}" of "${c.column}".${elsewhere >= 0 ? ` It is in the row "${binText(c.bins[elsewhere])}".` : ''}` };
  if (val && c.bins[b].kind !== 'in' && elsewhere >= 0) return { error: `The rule to check: "${String(q.value).trim().slice(0, 60)}" is in the row "${binText(c.bins[elsewhere])}" of "${c.column}". Choose that row.` };
  if (val) { r.val = val; if (!x.text(k).includes(val)) return { error: `The rule to check: the file has no such value in "${c.column}".` }; }
  if (q.since) {
    if (!x.date) return { error: 'The rule to check has a first day, so choose the column with the date of the score.' };
    if (!/^\d{4}-\d\d-\d\d$/.test(q.since)) return { error: 'The rule to check: the first day must be a date.' };
    Object.assign(r, { from: q.since, to: '9999-12-31', before: true, ended: false });
  }
  const inside = covers(x, r), then = during(x, r), hit = [], rest = [];
  for (const i of all) (inside(i) && then(i) ? hit : rest).push(i);
  const where = `${condition(x, r)}${r.from ? ` since ${day(r.from)}` : ''}`;
  if (hit.length < MIN_HITS) return { where, loans: hit.length, text: `The rule you asked about: ${where}. Only ${many(hit.length, 'loan')} in the file, too few to say.`, fits: null };
  const wrong = hit.filter((i) => x.gap[i] !== 0), other = rest.filter((i) => x.gap[i] !== 0), m = mode((function* () { for (const i of wrong) yield x.gap[i]; })());
  r.by = m.value ?? 0;
  const check = wrong.length ? second(x, r, all) : null, fits = m.count >= PURE * hit.length && m.count / hit.length > 2 * (rest.length ? rest.filter((i) => x.gap[i] === m.value).length / rest.length : 0) && check?.agrees !== false;
  const verdict = !wrong.length ? 'The live score is right for all of them.' : fits ? `The rule fits: ${int(m.count)} of them are ${signed(m.value)}.` : `The rule does not fit: ${int(wrong.length)} differ, and the most common difference, ${signed(m.value)}, is on ${int(m.count)}.`;
  return { where, loans: hit.length, differ: wrong.length, by: m.value, same: m.count, others: rest.length, others_differ: other.length, second: check, fits,
    text: `The rule you asked about: ${where}. ${many(hit.length, 'loan')}. ${verdict} Of the other ${int(rest.length)}, ${int(other.length)} differ (${pct(other.length, rest.length)}).${check?.agrees ? ' The second check agrees.' : check?.agrees === false ? ` Beside loans alike in every other input the shift is ${show(check.shift)}.` : ''}` };
}

function run(files, o = {}) {
  const x = read(files, o);
  if (x.error) return x;
  const { card, n, gap, given, again, act, amount } = x, all = [];
  for (let i = 0; i < n; i++) if (!Number.isNaN(gap[i])) all.push(i);
  readers(x);
  const asked = o.rule && (o.rule.column || o.rule.row) ? askedRule(x, o.rule, all) : null;
  if (asked?.error) return asked;
  const lost = n - all.length, differ = all.filter((i) => gap[i] !== 0), { rules, left } = all.length ? solveRules(x, all, o.groups) : { rules: [], left: [] };
  const open = all.filter((i) => left[i] !== 0), explained = differ.filter((i) => left[i] === 0).length, unexplained = differ.length - explained, sum = (l) => (amount ? l.reduce((s, i) => s + (Number.isNaN(amount[i]) ? 0 : amount[i]), 0) : null);
  const rows = rules.map((r) => {
    const inside = covers(x, r), then = during(x, r), hit = all.filter((i) => inside(i) && then(i));
    return { r, text: sentence(x, r), loans: hit.length, except: hit.filter((i) => left[i] !== 0).length, check: r.check };
  });
  const down = [], up = [], refusedStill = [], approvedAnyway = [];
  if (card.cutoff !== null) for (const i of differ) { const a = passes(card, given[i]), b = passes(card, again[i]); if (a === b) continue; if (b) { down.push(i); if (act.final && act.final[i] === 0) refusedStill.push(i); } else { up.push(i); if (act.final && act.final[i] === 1) approvedAnyway.push(i); } }
  let other = null;
  if (act.decision && card.cutoff !== null) { other = { checked: 0, differ: 0 }; for (const i of all) if (act.decision[i] === 0 || act.decision[i] === 1) { other.checked++; if ((act.decision[i] === 1) !== passes(card, given[i])) other.differ++; } }
  const scope = outsideOf(x).map((s) => ({ text: s.text, loans: s.rows.length, approved: act.final ? s.rows.filter((i) => act.final[i] === 1).length : null, amount: act.final && amount ? sum(s.rows.filter((i) => act.final[i] === 1)) : null }));

  const share = all.length ? differ.length / all.length : 0;
  let state = !differ.length ? 'Within' : share > OVER_SHARE || down.length || up.length ? 'Over' : 'Watch';
  if (!all.length || lost > MOST_LOST * n) state = 'Cannot tell';
  let from = null, to = null; if (x.date) for (const d of x.date) if (d) { if (!from || d < from) from = d; if (!to || d > to) to = d; }

  const version = card.version ? `version ${card.version}` : 'the approved points table';
  const headline = !all.length ? 'No score could be added up again from this file.'
    : !differ.length ? `All ${int(all.length)} live scores are the same as the approved scorecard gives.`
      : `${int(differ.length)} of ${int(all.length)} live scores (${pct(differ.length, all.length)}) differ from the approved scorecard.${!rules.length ? ' No simple rule explains it.' : rows[0].loans >= differ.length / 2 ? ` ${rows[0].text.split('. ')[0].replace(/\.$/, '')}.` : explained >= differ.length / 2 ? ` ${rules.length} rules together explain ${pct(explained, differ.length)} of them.` : ` Simple rules explain only ${pct(explained, differ.length)} of them.`}`;
  const points = rows.map(({ r, text, loans, except, check }) => `${text} ${many(loans, 'loan')}${except ? `, ${int(except)} of them with some other difference left` : ', no exceptions'}. ${check.agrees === null ? 'Too few loans are alike in every other input to check this a second way, so treat it as a lead.' : `Second check: ${many(check.compared, 'loan')} set beside loans alike in every other input show the same ${show(Math.abs(r.by))} points.`}`);
  if (asked) points.unshift(asked.text);
  if (unexplained) points.push(`${many(unexplained, 'difference')} ${rules.length ? 'left that no simple rule explains' : 'with no simple rule behind them'}. Ask IT for the scoring log of a few of these loans.`);
  if (open.length > unexplained) points.push(`${many(open.length - unexplained, 'loan')} fit a rule but have the approved score. They are exceptions to it.`);
  if (down.length) points.push(`${many(down.length, 'applicant')} pass the cut-off of ${show(card.cutoff)} on the approved scorecard but not on the live score.${act.final ? ` ${int(refusedStill.length)} of them were refused in the end${amount ? `, ${money(sum(refusedStill))} applied for` : ''}.` : ''} They may have been refused for other reasons, so each needs a second look.`);
  if (up.length) points.push(`${many(up.length, 'applicant')} pass the cut-off on the live score but not on the approved scorecard.${act.final ? ` ${int(approvedAnyway.length)} of them were approved in the end${amount ? `, ${money(sum(approvedAnyway))} applied for` : ''}.` : ''}`);
  if (other) points.push(other.differ ? `${int(other.differ)} of ${int(other.checked)} system decisions do not follow from the live score and the cut-off. Other rules may explain them.` : `All ${int(other.checked)} system decisions follow from the live score and the cut-off.`);
  for (const s of scope) if (s.loans) points.push(`Outside the approved use (${s.text}): ${many(s.loans, 'application')} scored${s.approved === null ? '' : `, ${int(s.approved)} approved${s.amount === null ? '' : `, ${money(s.amount)} applied for`}`}.`);
  for (const [c, k] of x.noPlace) points.push(`${many(k, 'loan')} could not be added up again, because "${card.characteristics[c].column}" holds a value the points table has no row for.`);
  if (x.f.skipped) points.push(`${many(x.f.skipped, 'line')} above the headings ${x.f.skipped === 1 ? 'was' : 'were'} left out.`);
  if (x.answers.length) points.push(`Answered before the run: ${x.answers.join('; ')}.`);
  if (x.noScore) points.push(`${many(x.noScore, 'loan')} ${x.noScore === 1 ? 'has' : 'have'} no live score in the file.`);

  const numbers = [
    { label: 'Scores compared', value: int(all.length), note: lost ? `${int(lost)} could not be` : 'every row in the file' }, { label: 'Same as approved', value: int(all.length - differ.length), note: pct(all.length - differ.length, all.length) },
    { label: 'Differ', value: int(differ.length), note: differ.length ? `${int(explained)} explained by ${many(rules.length, 'rule')}, ${int(unexplained)} not` : undefined },
    ...(card.cutoff === null ? [] : [{ label: 'Would pass, but did not', value: int(down.length) }, { label: 'Passed, but would not', value: int(up.length) }]),
  ].map((v) => (v.note === undefined ? { label: v.label, value: v.value } : v));
  const tables = [];
  if (rows.length) tables.push({ title: 'What explains the differences', columns: ['Loans where', 'Live score', 'From', 'To', 'Loans', 'Exceptions', 'Second check'], rows: rows.map(({ r, loans, except, check }) => [condition(x, r), signed(r.by), r.from ? (r.before ? day(r.from) : 'The start of the file') : 'No dates given', r.from ? (r.ended ? day(r.to) : 'Still so on the last day') : '', int(loans), int(except), check.agrees === null ? 'Too few to check' : 'Agrees']) });
  if (x.date && differ.length) { const m = new Map(); for (const i of all) { const k = x.date[i] ? x.date[i].slice(0, 7) : ''; const e = m.get(k) || [0, 0]; e[0]++; if (gap[i] !== 0) e[1]++; m.set(k, e); } tables.push({ title: 'By month', columns: ['Month', 'Scores', 'Differ', 'Share'], rows: [...m].sort((a, b) => (a[0] < b[0] ? -1 : 1)).slice(-36).map(([k, [a, b]]) => [k ? `${k.slice(5)}-${k.slice(0, 4)}` : 'No date', int(a), int(b), pct(b, a)]) }); }
  if (scope.length) tables.push({ title: 'Use outside the approved purpose', note: 'A question of permission. It does not say that these loans are worse.', columns: ['Approved use', 'Scored outside it', 'Approved', 'Amount applied for'], rows: scope.map((s) => [s.text, int(s.loans), s.approved === null ? 'Not in the file' : int(s.approved), s.amount === null ? 'Not in the file' : money(s.amount)]) });
  const cannot = [
    'It uses the inputs as they are in this file. If an input was corrected after the score was given, the score differs here though nothing was wrong on the day.',
    'A rule describes what the live system does. IT must find out why.', 'It does not say that anyone refused would have repaid, or that the approved scorecard is a good one.',
    'If the wrong value reached both the live system and this file, this test cannot see it.',
  ];
  return { state, result: { headline, numbers, tables, points, cannot, data: {
    version: card.version, rows: n, compared: all.length, same: all.length - differ.length, differ: differ.length, explained, unexplained, exceptions: open.length - unexplained, from, to,
    rules: rows.map(({ r, text, loans, except, check }) => ({ text, where: condition(x, r), kind: r.kind, column: r.c === undefined ? null : card.characteristics[r.c].column, by: r.by, from: r.from || null, to: r.ended ? r.to : null, loans, exceptions: except, second: check })),
    cut_off: card.cutoff, would_pass: down.length, would_pass_refused: act.final ? refusedStill.length : null, would_pass_refused_amount: act.final && amount ? sum(refusedStill) : null, would_not_pass: up.length, would_not_pass_approved: act.final ? approvedAnyway.length : null,
    asked, answers: x.answers, decisions: other, scope, not_replayed: lost, card_version_text: version,
  } } };
}

/** One loan, to check by hand. values: { column: text }. */
function scoreOne(cardIn, values, codes = {}) {
  const card = ready(cardIn), by = new Map(Object.entries(values || {}).map(([k, v]) => [k.trim().toLowerCase(), String(v ?? '').trim()]));
  let score = card.base_points; const lines = [];
  for (const c of card.characteristics) {
    const raw = by.get(c.column.toLowerCase()) ?? '', v = blankWith(['na', 'n/a', 'null', 'none', ...[].concat(codes[c.column] ?? [])].filter((w) => !c.words.has(String(w).toLowerCase())))(raw), b = placeOf(c, v);
    if (b < 0) return { error: `"${c.column}": the points table has no row for ${v === null ? 'a blank' : 'this value'}.`, field: c.column };
    score += c.bins[b].points; lines.push({ column: c.column, value: v === null ? 'blank' : raw.slice(0, 100), bin: binText(c.bins[b]), points: c.bins[b].points });
  }
  score = n6(score);
  const outside = card.scope.filter((s) => { const v = by.get(s.column.toLowerCase()); if (!v) return false; if (s.only) return !s.only.some((w) => w.toLowerCase() === v.toLowerCase()); const a = toNumber(v); return a !== null && ((s.max !== undefined && a > s.max) || (s.min !== undefined && a < s.min)); }).map((s) => s.text);
  return { score, base: card.base_points, lines, cut_off: card.cutoff, passes: passes(card, score), outside };
}

/** A cell that a spreadsheet will not run as a formula. */
const cell = (v) => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s) && toNumber(s) === null) s = `'${s}`; return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
/** Every loan whose live score differs, for the people who must look at them. Made on request and never stored. */
function affectedCsv(files, o = {}) {
  const x = read(files, o);
  if (x.error) return x;
  const { card } = x, word = (s) => (card.cutoff === null ? '' : passes(card, s) ? 'passes' : 'does not pass');
  const out = [['loan', 'date', 'live score', 'approved scorecard gives', 'difference', 'live', 'approved scorecard', ...card.characteristics.map((c) => `points for ${c.column}`)]];
  for (let i = 0; i < x.n; i++) if (x.gap[i] && !Number.isNaN(x.gap[i])) out.push([x.ids[i], x.date?.[i] || '', show(x.given[i]), show(x.again[i]), show(x.gap[i]), word(x.given[i]), word(x.again[i]), ...card.characteristics.map((c, k) => `${show(c.bins[x.place[k][i]].points)} (${binText(c.bins[x.place[k][i]])})`)]);
  return { csv: `\uFEFF${out.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`, count: out.length - 1 };
}

/** Findings to propose. A person raises each one or turns it down. */
function findings(test, model = {}) {
  const d = test.result.data, high = model.tier === 'High', out = [], add = (title, severity, detail) => out.push({ title: title.slice(0, 300), severity, detail: detail.slice(0, 4000), source: 'Performance check', owner: model.owner || null });
  const side = d.would_pass + d.would_not_pass, tail = `\n${test.result.cannot[0]}`;
  d.rules.filter((r) => r.loans >= Math.max(MIN_HITS, 0.02 * d.differ)).forEach((r, i) => add(`Live score differs from the approved scorecard: ${r.where}`, side && !i ? (high ? 'High' : 'Medium') : 'Medium', `${r.text} ${many(r.loans, 'loan')}.${side && !i ? ` Over all differences, ${int(d.would_pass)} applicants would pass the cut-off but did not, and ${int(d.would_not_pass)} passed but would not.` : ''}${tail}`));
  if (d.unexplained) add(`${int(d.unexplained)} live scores differ from the approved scorecard with no simple rule`, d.rules.length ? 'Low' : high ? 'High' : 'Medium', `${test.result.headline}${tail}`);
  const outside = d.scope.filter((s) => s.loans);
  if (outside.length) add('The scorecard is used outside its approved purpose', high ? 'High' : 'Medium', outside.map((s) => `${s.text}: ${many(s.loans, 'application')} scored outside it${s.approved === null ? '' : `, ${int(s.approved)} approved`}.`).join('\n') + '\nEither stop this use, or validate and approve the scorecard for it.');
  return out;
}

module.exports = { look, run, findings, scoreOne, affectedCsv, cell };

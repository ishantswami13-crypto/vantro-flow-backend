'use strict';
// lib/domain/modelInventory/deep/replay.js — does the live system give the score
// that the approved scorecard gives? Every score is added up again from the
// approved points table. Where the two differ, the shortest rule that explains
// it is looked for: which value, by how many points, from which day.
//
// A rule is named only when nearly every loan it covers differs by exactly that
// many points. Whatever no rule explains is counted and said. The rule is then
// checked a second way that does not add up any score: loans that are alike in
// every other input are compared with each other.
//
// The file may hold inputs as they are now and not as they were on the day, so
// a difference is a question for IT and not yet a fault. Every limit here is
// Halvor's own. Pure functions, no database.

const { openCases, blankCodes, blankWith, toNumber, readDates, firstRepeat } = require('./caseFile');
const { ready, placeOf, binText, passes, n6, show } = require('./card');
const { readDecisions } = require('./weakSpots');

const MAX_RULES = 5, MIN_HITS = 5, PURE = 0.9, MAX_GROUP = 30, OVER_SHARE = 0.001, MOST_LOST = 0.05;
const int = (x) => Math.round(x).toLocaleString('en-IN');
const pct = (a, b) => (b ? `${(Math.round((a / b) * 1000) / 10).toFixed(1)}%` : '0%');
const day = (s) => `${s.slice(8)}-${s.slice(5, 7)}-${s.slice(0, 4)}`;
const money = (x) => (x >= 1e7 ? `Rs ${(x / 1e7).toFixed(2)} crore` : x >= 1e5 ? `Rs ${(x / 1e5).toFixed(2)} lakh` : `Rs ${int(x)}`);
const signed = (d) => `${show(Math.abs(d))} points too ${d < 0 ? 'low' : 'high'}`;
const many = (n, one, more = `${one}s`) => `${int(n)} ${n === 1 ? one : more}`;

const HINTS = {
  score: [/score.*(prod|live|given|final)|(prod|live|given|final).*score/i, /^(application_?)?score$/i, /score/i], id: [/(loan|application|app|case|lead).*(id|no|number)$/i, /^id$/i],
  date: [/(applied|application|scored|score|decision).*(on|date|dt)$/i, /date/i], decision: [/(system|model|auto).*decision/i, /^decision$/i], final: [/final.*(decision|status)/i, /^final$/i], amount: [/amount/i],
};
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
  return { headings: f.headings, rows: f.count, dates, missing_columns: mine.filter((c) => !f.has(c)), blanks: mine.filter((c) => f.has(c)).map((c) => ({ column: c, codes: blankCodes(f.col(c)) })).filter((b) => b.codes.length), guess, groups };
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
  const blanks = Object.fromEntries(Object.entries(o.blanks || {}).map(([k, v]) => [k.trim().toLowerCase(), Array.isArray(v) ? v : []]));
  const place = [];
  for (const c of card.characteristics) {
    const v = f.col(c.column), key = c.column.toLowerCase(), codes = blankCodes(v), unsure = blanks[key] ? [] : codes.filter((x) => !x.sure);
    if (unsure.length) return { error: `"${c.column}" holds ${unsure.map((x) => `${x.code} in ${many(x.rows, 'row')}`).join(' and ')}, far from the other values. Say if that means blank.`, ask: { column: c.column, codes: unsure } };
    const blank = blankWith([...codes.filter((x) => x.sure).map((x) => x.code), ...(blanks[key] || [])].filter((w) => !c.words.has(String(w).toLowerCase()))), out = new Int16Array(f.count), memo = new Map();
    for (let i = 0; i < v.length; i++) { let b = memo.get(v[i]); if (b === undefined) { b = placeOf(c, blank(v[i])); memo.set(v[i], b); } out[i] = b; }
    place.push(out);
  }
  let date = null;
  if (o.date) { const d = readDates(f.col(o.date), o.date); if (d.error) return d; date = d.values; }
  const act = {};
  for (const k of ['decision', 'final']) { act[k] = null; if (o[k]) { const r = readDecisions(f.col(o[k]), o[k], blankWith()); if (r.error) return r; act[k] = r.values; } }
  const nums = (name) => { const v = f.col(name), out = new Float64Array(v.length); for (let i = 0; i < v.length; i++) { const x = toNumber(v[i]); out[i] = x === null ? NaN : x; } return out; };
  const given = nums(o.score), amount = o.amount ? nums(o.amount) : null, n = f.count, again = new Float64Array(n), gap = new Float64Array(n), tol = Math.max(0, Number(o.tolerance) || 0);
  const noPlace = new Map(); let noScore = 0;
  for (let i = 0; i < n; i++) {
    let s = card.base_points, hole = -1;
    for (let c = 0; c < place.length; c++) { const b = place[c][i]; if (b < 0) { hole = c; break; } s += card.characteristics[c].bins[b].points; }
    again[i] = hole < 0 ? n6(s) : NaN;
    if (hole >= 0) noPlace.set(hole, (noPlace.get(hole) || 0) + 1); else if (Number.isNaN(given[i])) noScore++;
    const d = n6(given[i] - again[i]); gap[i] = Math.abs(d) <= tol ? 0 : d; // NaN stays NaN
  }
  return { f, card, ids, place, date, act, given, again, gap, amount, n, noPlace, noScore };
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

/** The one rule that settles the most loans, or null. `left` is what is still unexplained for each loan. */
function bestRule(x, left, all, groups) {
  const { card, place, date } = x;
  let best = null;
  const offer = (rule, rows, plain) => {
    const m = mode((function* () { for (const i of rows) if (left[i] !== 0) yield left[i]; })());
    if (m.count < MIN_HITS || rule.only !== undefined && m.value !== rule.only) return;
    const s = span(rows, (i) => left[i] === m.value, date), net = s.hits - s.misses;
    if (s.hits < MIN_HITS || s.hits < PURE * (s.hits + s.misses)) return;
    if (!best || net > best.net || (net === best.net && plain < best.plain)) best = { ...rule, ...s, net, plain, by: m.value };
  };
  offer({ kind: 'all' }, all, 0);
  const cells = card.characteristics.map((c, k) => { const l = c.bins.map(() => []); for (const i of all) l[place[k][i]].push(i); return l; });
  card.characteristics.forEach((c, k) => c.bins.forEach((b, j) => {
    const rows = cells[k][j];
    offer({ kind: 'bin', c: k, b: j }, rows, 1);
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
      if (part.length < rows.length) offer({ kind: 'edge', c: k, b: j, touch, edge, nb: other, only }, part, 2);
    }
  }));
  // Only one channel or product: looked at when nothing simpler fits as well.
  for (const g of groups) for (let v = 0; v < g.labels.length; v++) {
    offer({ kind: 'all', g, v }, g.rows[v], 3);
    card.characteristics.forEach((c, k) => c.bins.forEach((b, j) => { if (cells[k][j].length >= MIN_HITS && !(best && best.kind === 'bin' && best.c === k && best.b === j && best.misses === 0)) offer({ kind: 'bin', c: k, b: j, g, v }, cells[k][j].filter((i) => g.code[i] === v), 4); }));
  }
  return best;
}
const covers = (x, r) => (i) => (r.kind === 'all' || x.place[r.c][i] === r.b) && (r.kind !== 'edge' || (r.touch === 'top' ? x.numbers(r.c)[i] >= r.edge : x.numbers(r.c)[i] <= r.edge)) && (!r.g || r.g.code[i] === r.v);
const during = (x, r) => (i) => !r.from || (x.date[i] !== null && x.date[i] >= r.from && x.date[i] <= r.to);

/** Which loans, in plain words. */
function condition(x, r) {
  const c = r.c === undefined ? null : x.card.characteristics[r.c], g = r.g ? `${r.g.name} is ${r.g.labels[r.v] || 'blank'}` : '';
  const s = !c ? '' : r.kind === 'edge' ? `${c.column} is ${r.touch === 'top' ? `${show(r.edge)} to below ${show(c.bins[r.b].to)}` : `${show(c.bins[r.b].from)} to ${show(r.edge)}`}` : `${c.column} is ${binText(c.bins[r.b])}`;
  return [s, g].filter(Boolean).join(' and ') || 'every loan';
}
function sentence(x, r) {
  const c = r.c === undefined ? null : x.card.characteristics[r.c], p = c && c.bins[r.b].points, when = r.from ? (r.before ? ` since ${day(r.from)}` : ` from the first day in the file, ${day(r.from)}`) + (r.ended ? ` until ${day(r.to)}` : '') : '';
  const what = r.kind === 'all' ? '' : r.kind === 'edge' ? ` It gives the points of the range next to it (${show(c.bins[r.nb].points)} and not ${show(p)}).` : ` It behaves as if this were worth ${show(n6(p + r.by))} points and not the approved ${show(p)}.`;
  return `When ${condition(x, r) === 'every loan' ? 'any loan is scored' : condition(x, r)}, the live score is ${signed(r.by)}${when}.${what}`;
}

/** Second method: compare live scores of loans alike in every other input. No score is added up. */
function second(x, r, all) {
  const { place, given, card } = x, inside = covers(x, r), then = during(x, r), K = place.length, own = r.c;
  const key = (i, skip) => { let s = ''; for (let k = 0; k < K; k++) if (k !== skip) s += `${place[k][i]},`; return s; };
  const edge = r.kind !== 'bin' || r.g; // same inputs, inside the rule and outside it
  const twin = new Map();
  let ref = -1;
  if (!edge) { const size = card.characteristics[own].bins.map(() => 0); for (const i of all) if (place[own][i] !== r.b) size[place[own][i]]++; ref = size.indexOf(Math.max(...size)); }
  for (const i of all) { if (edge ? inside(i) && then(i) : place[own][i] !== ref) continue; const k = key(i, edge ? -1 : own); if (!twin.has(k)) twin.set(k, []); twin.get(k).push(given[i]); }
  const usual = new Map([...twin].map(([k, v]) => [k, mode(v).value])), diff = { in: [], out: [] };
  for (const i of all) { if (!inside(i)) continue; const u = usual.get(key(i, edge ? -1 : own)); if (u === undefined) continue; const now = then(i); if (now || !edge) diff[now ? 'in' : 'out'].push(n6(given[i] - u)); }
  const a = mode(diff.in), b = mode(diff.out);
  // The same loans before the change are the best yardstick; without them, the approved difference is used.
  const yard = edge ? 0 : diff.out.length >= MIN_HITS ? b.value : n6(card.characteristics[own].bins[r.b].points - card.characteristics[own].bins[ref].points);
  const ok = diff.in.length >= MIN_HITS && a.count >= 0.8 * diff.in.length && n6(a.value - yard) === r.by;
  return { compared: diff.in.length, shift: diff.in.length ? n6(a.value - yard) : null, agrees: diff.in.length < MIN_HITS ? null : ok };
}

function outsideOf(x) {
  return x.card.scope.map((s) => {
    const v = x.f.col(s.column), only = s.only && new Set(s.only.map((w) => w.toLowerCase())), out = [];
    for (let i = 0; i < x.n; i++) { if (v[i] === '') continue; if (only) { if (!only.has(v[i].toLowerCase())) out.push(i); continue; } const a = toNumber(v[i]); if (a !== null && ((s.max !== undefined && a > s.max) || (s.min !== undefined && a < s.min))) out.push(i); }
    return { text: s.text, rows: out };
  });
}

function solveRules(x, all, groupNames) {
  const memo = []; x.numbers = (k) => { if (!memo[k]) { const v = x.f.col(x.card.characteristics[k].column); memo[k] = new Float64Array(x.n); for (let i = 0; i < x.n; i++) { const y = toNumber(v[i]); memo[k][i] = y === null ? NaN : y; } } return memo[k]; };
  const left = Float64Array.from(x.gap), rules = [], groups = [];
  for (const name of Array.isArray(groupNames) ? groupNames : []) {
    if (!x.f.has(name)) continue;
    const v = x.f.col(name), at = new Map(), code = new Int32Array(x.n), labels = [];
    for (let i = 0; i < x.n; i++) { const k = v[i].toLowerCase(); if (!at.has(k)) { at.set(k, labels.length); labels.push(v[i].slice(0, 60)); } code[i] = at.get(k); }
    if (labels.length < 2 || labels.length > MAX_GROUP) continue;
    const rows = labels.map(() => []); for (const i of all) rows[code[i]].push(i);
    groups.push({ name, code, labels, rows });
  }
  while (rules.length < MAX_RULES) {
    const r = bestRule(x, left, all, groups);
    if (!r) break;
    const inside = covers(x, r), then = during(x, r);
    for (const i of all) if (inside(i) && then(i)) left[i] = n6(left[i] - r.by);
    rules.push(r);
  }
  return { rules, left };
}

function run(files, o = {}) {
  const x = read(files, o);
  if (x.error) return x;
  const { card, n, gap, given, again, act, amount } = x, all = [];
  for (let i = 0; i < n; i++) if (!Number.isNaN(gap[i])) all.push(i);
  const lost = n - all.length, differ = all.filter((i) => gap[i] !== 0), { rules, left } = all.length ? solveRules(x, all, o.groups) : { rules: [], left: [] };
  const open = all.filter((i) => left[i] !== 0), explained = differ.filter((i) => left[i] === 0).length, unexplained = differ.length - explained, sum = (l) => (amount ? l.reduce((s, i) => s + (Number.isNaN(amount[i]) ? 0 : amount[i]), 0) : null);
  const rows = rules.map((r) => {
    const inside = covers(x, r), then = during(x, r), hit = all.filter((i) => inside(i) && then(i));
    return { r, text: sentence(x, r), loans: hit.length, except: hit.filter((i) => left[i] !== 0).length, check: second(x, r, all) };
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
      : `${int(differ.length)} of ${int(all.length)} live scores (${pct(differ.length, all.length)}) differ from the approved scorecard.${rules.length ? ` ${rows[0].text.split('. ')[0]}.` : ' No simple rule explains it.'}`;
  const points = rows.map(({ r, text, loans, except, check }) => `${text} ${many(loans, 'loan')}${except ? `, ${int(except)} of them with some other difference left` : ', no exceptions'}. ${check.agrees === null ? 'Too few loans are alike in every other input to check this a second way.' : check.agrees ? `Second check: ${many(check.compared, 'loan')} set beside loans alike in every other input show the same ${show(Math.abs(r.by))} points.` : `The second check does not agree: beside loans alike in every other input the shift is ${show(check.shift)}. Treat this rule as a guess.`}`);
  if (unexplained) points.push(`${many(unexplained, 'difference')} ${rules.length ? 'left that no simple rule explains' : 'with no simple rule behind them'}. Ask IT for the scoring log of a few of these loans.`);
  if (open.length > unexplained) points.push(`${many(open.length - unexplained, 'loan')} fit a rule but have the approved score. They are exceptions to it.`);
  if (down.length) points.push(`${many(down.length, 'applicant')} pass the cut-off of ${show(card.cutoff)} on the approved scorecard but not on the live score.${act.final ? ` ${int(refusedStill.length)} of them were refused in the end${amount ? `, ${money(sum(refusedStill))} applied for` : ''}.` : ''} They may have been refused for other reasons, so each needs a second look.`);
  if (up.length) points.push(`${many(up.length, 'applicant')} pass the cut-off on the live score but not on the approved scorecard.${act.final ? ` ${int(approvedAnyway.length)} of them were approved in the end${amount ? `, ${money(sum(approvedAnyway))} applied for` : ''}.` : ''}`);
  if (other) points.push(other.differ ? `${int(other.differ)} of ${int(other.checked)} system decisions do not follow from the live score and the cut-off. Other rules may explain them.` : `All ${int(other.checked)} system decisions follow from the live score and the cut-off.`);
  for (const s of scope) if (s.loans) points.push(`Outside the approved use (${s.text}): ${many(s.loans, 'application')} scored${s.approved === null ? '' : `, ${int(s.approved)} approved${s.amount === null ? '' : `, ${money(s.amount)} applied for`}`}.`);
  for (const [c, k] of x.noPlace) points.push(`${many(k, 'loan')} could not be added up again, because "${card.characteristics[c].column}" holds a value the points table has no row for.`);
  if (x.noScore) points.push(`${many(x.noScore, 'loan')} ${x.noScore === 1 ? 'has' : 'have'} no live score in the file.`);

  const numbers = [
    { label: 'Scores compared', value: int(all.length), note: lost ? `${int(lost)} could not be` : 'every row in the file' }, { label: 'Same as approved', value: int(all.length - differ.length), note: pct(all.length - differ.length, all.length) },
    { label: 'Differ', value: int(differ.length), note: differ.length ? `${int(explained)} explained by ${many(rules.length, 'rule')}, ${int(unexplained)} not` : undefined },
    ...(card.cutoff === null ? [] : [{ label: 'Would pass, but did not', value: int(down.length) }, { label: 'Passed, but would not', value: int(up.length) }]),
  ].map((v) => (v.note === undefined ? { label: v.label, value: v.value } : v));
  const tables = [];
  if (rows.length) tables.push({ title: 'What explains the differences', columns: ['Loans where', 'Live score', 'From', 'To', 'Loans', 'Exceptions', 'Second check'], rows: rows.map(({ r, loans, except, check }) => [condition(x, r), signed(r.by), r.from ? day(r.from) : 'No dates given', r.from ? (r.ended ? day(r.to) : 'Still so on the last day') : '', int(loans), int(except), check.agrees === null ? 'Too few to check' : check.agrees ? 'Agrees' : 'Does not agree']) });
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
    decisions: other, scope, not_replayed: lost, card_version_text: version,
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
  d.rules.forEach((r, i) => add(`Live score differs from the approved scorecard: ${r.where}`, side && !i ? (high ? 'High' : 'Medium') : 'Medium', `${r.text} ${many(r.loans, 'loan')}.${side && !i ? ` Over all differences, ${int(d.would_pass)} applicants would pass the cut-off but did not, and ${int(d.would_not_pass)} passed but would not.` : ''}${tail}`));
  if (d.unexplained) add(`${int(d.unexplained)} live scores differ from the approved scorecard with no simple rule`, d.rules.length ? 'Low' : high ? 'High' : 'Medium', `${test.result.headline}${tail}`);
  const outside = d.scope.filter((s) => s.loans);
  if (outside.length) add('The scorecard is used outside its approved purpose', high ? 'High' : 'Medium', outside.map((s) => `${s.text}: ${many(s.loans, 'application')} scored outside it${s.approved === null ? '' : `, ${int(s.approved)} approved`}.`).join('\n') + '\nEither stop this use, or validate and approve the scorecard for it.');
  return out;
}

module.exports = { look, run, findings, scoreOne, affectedCsv, cell };

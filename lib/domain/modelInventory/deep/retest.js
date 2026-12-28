'use strict';
// lib/domain/modelInventory/deep/retest.js — the same cases sent to a model at
// different times: did the model change without anyone being told? The way to
// watch a bought score whose vendor will not show the inside (RBI paragraph 47,
// testing against baseline scenarios).
//
// First it is proved, case by case, that the inputs were the same. Then small
// everyday movement is measured, and only larger moves count. When a kind of
// case explains the moves, it is given as a lead to check, not as the reason.
// Every limit here is Halvor's own. Pure functions, no database.

const crypto = require('crypto');
const { openCases, blankCodes, blankWith, toNumber, firstRepeat } = require('./caseFile');
const { midranks } = require('../challenger');
const { show, n6 } = require('./card');

const MIN_CASES = 30, MAX_RUNS = 12, MAX_CASES = 50_000, THIN = 30, SHARE = 0.01, SCALE = 0.02, MIN_MOVED = 5, FIT = 0.6, EDGES = 16;
const int = (x) => Math.round(x).toLocaleString('en-IN');
const pct = (a, b) => (b ? `${(Math.round((a / b) * 1000) / 10).toFixed(1)}%` : '0%');
const day = (s) => (s ? `${s.slice(8)}-${s.slice(5, 7)}-${s.slice(0, 4)}` : '');
const many = (n, one, more = `${one}s`) => `${int(n)} ${n === 1 ? one : more}`;
const quant = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))];
const sort = (a) => Float64Array.from(a).sort();

function openRuns(files) {
  const runs = files.runs || [];
  if (runs.length < 2 || runs.length > MAX_RUNS) return { error: `Choose 2 to ${MAX_RUNS} files: the same cases, sent to the model at different times.` };
  const out = [];
  for (let i = 0; i < runs.length; i++) {
    const f = openCases(runs[i], { label: `File ${i + 1}`, minRows: MIN_CASES });
    if (f.error) return f;
    if (f.count > MAX_CASES) return { error: `File ${i + 1} has more than ${int(MAX_CASES)} cases.` };
    out.push(f);
  }
  return { runs: out };
}
/** What a person must confirm before the run. */
function look(files) {
  const r = openRuns(files);
  if (r.error) return r;
  const [a, ...rest] = r.runs, headings = a.headings.filter((h) => rest.every((f) => f.has(h)));
  const id = headings.find((h) => /(case|test|panel|loan|application|app).*(id|no|number)$/i.test(h) || /^id$/i.test(h)) || headings.find((h) => !firstRepeat(a.col(h)) && a.col(h).every(Boolean)) || null;
  const answer = headings.find((h) => h !== id && /(fraud|vendor|model|output|answer|result).*(score|answer|result)?$/i.test(h)) || [...headings].reverse().find((h) => h !== id && /(score|result|decision|answer|match)/i.test(h)) || null;
  return { headings, rows: r.runs.map((f) => f.count), guess: { id, answer }, inputs: headings.filter((h) => h !== id && h !== answer), blanks: headings.filter((h) => h !== id && h !== answer).map((h) => ({ column: h, codes: blankCodes(a.col(h)) })).filter((b) => b.codes.length), only_in_some: [...new Set(r.runs.flatMap((f) => f.headings))].filter((h) => !headings.includes(h)) };
}

const sameValue = (a, b) => { if (a === b) return true; const x = toNumber(a), y = toNumber(b); return x !== null && y !== null ? Math.abs(x - y) <= 1e-9 * Math.max(1, Math.abs(x)) : a.toLowerCase() === b.toLowerCase(); };

/** Log factorials, for the chance that a rule fits by luck. */
function chanceOf(n) {
  const lf = new Float64Array(n + 1); for (let i = 2; i <= n; i++) lf[i] = lf[i - 1] + Math.log(i);
  const c = (a, b) => lf[a] - lf[b] - lf[a - b];
  return (hits, size, moved) => { let s = 0; const all = c(n, size); for (let k = hits; k <= Math.min(size, moved); k++) if (size - k <= n - moved) s += Math.exp(c(moved, k) + c(n - moved, size - k) - all); return Math.min(1, s); };
}

/** Kinds of case: blank, a category, or a part of a number scale. */
function kindsOf(inputs, first, rows, blanks) {
  const out = [], thin = [];
  for (const name of inputs) {
    const raw = first.col(name), codes = blankCodes(raw).filter((x) => x.sure).map((x) => x.code), blank = blankWith([...codes, ...(blanks?.[name] || [])]);
    const v = rows.map((i) => blank(raw[i])), full = v.filter((x) => x !== null), by = new Map();
    for (const x of full) { const k = x.toLowerCase(); by.set(k, { text: by.get(k)?.text || x, n: (by.get(k)?.n || 0) + 1 }); }
    const add = (text, f, isThin) => { const on = new Uint8Array(v.length); let n = 0; for (let i = 0; i < v.length; i++) if (f(v[i])) { on[i] = 1; n++; } if (n && n < v.length) out.push({ name, text, on, n }); if (isThin && n < THIN) thin.push({ text, n }); };
    if (full.length < v.length) add(`${name} is blank`, (x) => x === null, true); else thin.push({ text: `${name} is blank`, n: 0 });
    const nums = full.map(toNumber), numeric = full.length && nums.every((x) => x !== null);
    if (numeric && by.size > 8) {
      const s = sort(nums), edges = [...new Set(Array.from({ length: EDGES - 1 }, (_, k) => quant(s, (k + 1) / EDGES)))].filter((e) => e < s[s.length - 1]), val = v.map((x) => (x === null ? NaN : toNumber(x)));
      const num = (text, f) => { const on = new Uint8Array(v.length); let n = 0; for (let i = 0; i < v.length; i++) if (f(val[i])) { on[i] = 1; n++; } if (n && n < v.length) out.push({ name, text, on, n }); };
      for (const e of edges) { num(`${name} is ${show(e)} or less`, (x) => x <= e); num(`${name} is above ${show(e)}`, (x) => x > e); }
    } else if (by.size <= 30) for (const [k, { text }] of by) add(`${name} is ${text.slice(0, 60)}`, (x) => x !== null && x.toLowerCase() === k, true);
  }
  return { kinds: out, thin };
}

/** The shortest description of the cases that moved, or null when none fits clearly better than luck. */
function describe(kinds, moved, n, luck) {
  const M = moved.reduce((s, x) => s + x, 0);
  if (M < MIN_MOVED || M > 0.95 * n) return null;
  const fit = (on) => { let h = 0, s = 0; for (let i = 0; i < n; i++) if (on[i]) { s++; h += moved[i]; } return { hits: h, size: s, fit: h / (M + s - h) }; };
  const singles = kinds.map((k) => ({ text: k.text, names: [k.name], on: k.on, ...fit(k.on) })).sort((a, b) => b.fit - a.fit);
  let best = singles[0], tried = singles.length;
  if (!best) return null;
  const top = singles.slice(0, 60);
  for (let a = 0; a < top.length; a++) for (let b = a + 1; b < top.length; b++) {
    tried++;
    const on = new Uint8Array(n); for (let i = 0; i < n; i++) on[i] = top[a].on[i] & top[b].on[i];
    const f = fit(on);
    if (f.fit > best.fit + (best.names.length === 1 ? 0.05 : 0)) best = { text: `${top[a].text} and ${top[b].text}`, names: [...top[a].names, ...top[b].names], on, ...f };
  }
  // Pairs come from the best singles, so all pairs count as tried.
  if (best.names.length > 1) tried = singles.length * singles.length / 2;
  const p = Math.min(1, luck(best.hits, best.size, M) * tried);
  return best.fit >= FIT && p < 0.001 ? { where: best.text, cases: best.size, moved: best.hits, missed: M - best.hits, on: best.on, chance: p } : null;
}

function run(files, o = {}) {
  const opened = openRuns(files);
  if (opened.error) return opened;
  let runs = opened.runs.map((f, i) => ({ f, at: i, label: String(o.runs?.[i]?.label || `Run ${i + 1}`).slice(0, 80), on: /^\d{4}-\d\d-\d\d$/.test(o.runs?.[i]?.on) ? o.runs[i].on : null, sha: crypto.createHash('sha256').update(files.runs[i]).digest('hex') }));
  if (runs.every((r) => r.on)) runs = runs.sort((a, b) => (a.on < b.on ? -1 : a.on > b.on ? 1 : a.at - b.at));
  for (const r of runs) for (const [k, what] of [['id', 'the case number'], ['answer', "the model's answer"]]) if (!o[k] || !r.f.has(o[k])) return { error: `Choose the column that holds ${what}. It must have the same name in every file.` };
  const no = new Set([o.id, o.answer].map((x) => String(x).trim().toLowerCase()));
  const inputs = (Array.isArray(o.inputs) && o.inputs.length ? o.inputs : runs[0].f.headings.filter((h) => runs.every((r) => r.f.has(h)))).filter((h) => !no.has(String(h).trim().toLowerCase()));
  if (!inputs.length) return { error: 'The files hold no inputs. Without them nobody can show that the same cases were sent each time.' };
  const absent = inputs.find((h) => runs.some((r) => !r.f.has(h)));
  if (absent) return { error: `The column "${String(absent).slice(0, 60)}" is not in every file.` };
  for (const r of runs) { const ids = r.f.col(o.id); if (ids.some((v) => !v)) return { error: `${r.label}: a case has no number.` }; const t = firstRepeat(ids); if (t) return { error: `${r.label}, row ${t}: this case number is in the file twice.` }; r.row = new Map(ids.map((v, i) => [v, i])); }

  // The same cases with the same inputs, or nothing.
  const base = runs[0], shared = [...base.row.keys()].filter((k) => runs.every((r) => r.row.has(k))), once = new Set(runs.flatMap((r) => [...r.row.keys()])).size - shared.length;
  const cols = inputs.map((h) => runs.map((r) => r.f.col(h))), altered = new Set(), alteredIn = new Map();
  for (const k of shared) cols.forEach((c, j) => { const v = c[0][base.row.get(k)]; if (runs.some((r, m) => m && !sameValue(v, c[m][r.row.get(k)]))) { altered.add(k); alteredIn.set(inputs[j], (alteredIn.get(inputs[j]) || 0) + 1); } });
  if (altered.size && !o.drop_altered) return { error: `${many(altered.size, 'case')} did not have the same inputs each time (${[...alteredIn].slice(0, 4).map(([c, n]) => `${c}: ${int(n)}`).join(', ')}). A different answer to a different question says nothing. Send the same file again, or leave these cases out.`, altered: altered.size };
  const blankAnswer = shared.filter((k) => !altered.has(k) && runs.some((r) => !r.f.col(o.answer)[r.row.get(k)])).length;
  const cases = shared.filter((k) => !altered.has(k) && runs.every((r) => r.f.col(o.answer)[r.row.get(k)])), n = cases.length;
  if (n < MIN_CASES) return { error: `Only ${int(n)} cases have the same inputs and an answer in every file. At least ${MIN_CASES} are needed.` };
  const text = runs.map((r) => { const c = r.f.col(o.answer); return cases.map((k) => c[r.row.get(k)]); }), numeric = text.every((t) => t.every((v) => toNumber(v) !== null)), ans = numeric ? text.map((t) => Float64Array.from(t, toNumber)) : text.map((t) => t.map((v) => v.toLowerCase()));
  // Two good answers in sentences rarely use the same words, so comparing words would call every one of them a change.
  if (!numeric) {
    const long = text[0].filter((v) => v.split(/\s+/).length > 6).length;
    if (long > n * 0.3) return { error: 'These answers are sentences. Two good answers rarely use the same words, so comparing them says nothing. Have a person mark each answer as right, wrong or made up, and choose the column with the marks here. To count the marks of one round, use "Marked answers".' };
  }
  const cutoff = numeric && o.cutoff !== undefined && o.cutoff !== null && o.cutoff !== '' ? Number(o.cutoff) : null;
  if (cutoff !== null && !Number.isFinite(cutoff)) return { error: 'The cut-off must be a number.' };
  const allow = o.move === undefined || o.move === null || o.move === '' ? null : Number(o.move);
  if (allow !== null && !(allow >= 0)) return { error: 'The move that still counts as the same must be 0 or more.' };

  const { kinds, thin } = kindsOf(inputs, base.f, cases.map((k) => base.row.get(k)), o.blanks), luck = chanceOf(n);
  let scale = 0, top = -Infinity, bottom = Infinity;
  if (numeric) { const s = sort(ans.flatMap((a) => Array.from(a))); scale = quant(s, 0.99) - quant(s, 0.01) || s[s.length - 1] - s[0]; top = s[s.length - 1]; bottom = s[0]; }
  const steps = [], quiet = [];
  for (let j = 1; j < runs.length; j++) {
    const a = ans[j - 1], b = ans[j], moved = new Uint8Array(n), s = { from: runs[j - 1].label, to: runs[j].label, from_on: runs[j - 1].on, to_on: runs[j].on, same_file: runs[j - 1].sha === runs[j].sha };
    if (numeric) {
      const d = Float64Array.from(a, (x, i) => n6(b[i] - x)), mid = quant(sort(d), 0.5), wobble = 4 * 1.4826 * quant(sort(d.map((x) => Math.abs(x - mid))), 0.5), floor = SCALE * scale, earlier = quiet.length ? Math.max(...quiet) : null;
      const usual = wobble <= floor ? wobble : earlier !== null ? Math.max(earlier, floor) : floor;
      s.noise = allow !== null ? allow : usual;
      s.noise_from = allow !== null ? 'person' : wobble <= floor ? 'bulk' : earlier !== null ? 'earlier' : 'scale';
      // A move that a person chose to call the same is still counted, so that a number typed by hand cannot hide a change.
      let m = 0, stuck = 0, rest = 0; const size = [];
      s.under = allow !== null && allow > usual ? d.reduce((t, x) => t + (Math.abs(x) > usual + 1e-9 && Math.abs(x) <= allow + 1e-9 ? 1 : 0), 0) : 0; s.usual = n6(usual);
      for (let i = 0; i < n; i++) if (Math.abs(d[i]) > s.noise + 1e-9) { moved[i] = 1; m++; size.push(d[i]); } else { rest = Math.max(rest, Math.abs(d[i])); if (a[i] === top || a[i] === bottom) stuck++; }
      const z = sort(size); Object.assign(s, { moved: m, rest_moved_by: n6(rest), at_the_end: stuck, by: m ? n6(quant(z, 0.5)) : null, by_low: m ? n6(quant(z, 0.05)) : null, by_high: m ? n6(quant(z, 0.95)) : null });
      s.shift = !m && Math.abs(mid) > 0.005 * scale && Math.abs(mid) > (4 * 1.25 * wobble) / 4 / Math.sqrt(n) ? mid : null; // every answer a little higher or lower
      if (wobble <= floor && m <= SHARE * n) quiet.push(wobble);
      const ra = midranks(Array.from(a)), rb = midranks(Array.from(b)), h = (n + 1) / 2; let sab = 0, saa = 0, sbb = 0; for (let i = 0; i < n; i++) { sab += (ra[i] - h) * (rb[i] - h); saa += (ra[i] - h) ** 2; sbb += (rb[i] - h) ** 2; }
      s.order = saa && sbb ? n6(sab / Math.sqrt(saa * sbb)) : null;
      if (cutoff !== null) { s.crossed = 0; for (let i = 0; i < n; i++) if (Math.abs(d[i]) > Math.min(s.noise, usual) + 1e-9 && (a[i] >= cutoff) !== (b[i] >= cutoff)) s.crossed++; }
    } else {
      const pairs = new Map(); s.moved = 0;
      for (let i = 0; i < n; i++) if (a[i] !== b[i]) { moved[i] = 1; s.moved++; const k = `${text[j - 1][i].slice(0, 40)} to ${text[j][i].slice(0, 40)}`; pairs.set(k, (pairs.get(k) || 0) + 1); }
      s.pairs = [...pairs].sort((p, q) => q[1] - p[1]).slice(0, 10).map(([k, c]) => ({ change: k, cases: c }));
    }
    const lead = describe(kinds, moved, n, luck);
    if (lead) { const { on, ...plain } = lead; s.lead = { ...plain, outside: n - lead.cases, outside_moved: lead.missed }; if (numeric) s.lead.stuck = cases.reduce((t, _, i) => t + (on[i] && !moved[i] && (a[i] === top || a[i] === bottom) ? 1 : 0), 0); } else s.lead = null;
    steps.push(s);
  }

  const limit = o.share === undefined || o.share === null || o.share === '' ? SHARE : Number(o.share);
  if (!(limit > 0 && limit <= 0.5)) return { error: 'The share of cases that may move must be above 0 and at most 50%.' };
  const hot = steps.filter((s) => s.moved / n >= limit || s.crossed > 0), warm = steps.filter((s) => s.moved > 0 || s.shift || s.under > 0), state = hot.length ? 'Over' : warm.length ? 'Watch' : 'Within';
  const between = (s) => `between ${s.from}${s.from_on ? ` (${day(s.from_on)})` : ''} and ${s.to}${s.to_on ? ` (${day(s.to_on)})` : ''}`, sg = (x) => `${x > 0 ? '+' : ''}${show(x)}`;
  const main = hot[hot.length - 1] || warm[warm.length - 1];
  const typed = allow === null ? '' : ` A person typed that a move of up to ${show(allow)} counts as the same.`;
  const headline = !main ? `The model gave the same answers each time: ${many(n, 'case')}, ${many(runs.length, 'run')}.${typed}`
    : !main.moved && !main.shift ? `${int(main.under)} of ${int(n)} cases moved ${between(main)} by more than everyday movement, but by no more than the ${show(allow)} that a person typed in as the same.`
    : main.moved ? `The model's answers changed ${between(main)}: ${int(main.moved)} of ${int(n)} cases moved${numeric ? `, typically by ${sg(main.by)}` : ''}, with the same inputs.${main.lead ? ` Lead to check: ${main.lead.where}.` : ''}` : `All answers shifted slightly ${between(main)}, by about ${sg(main.shift)}, with the same inputs.`;
  const points = [];
  for (const s of steps) {
    if (s.same_file) points.push(`${s.from} and ${s.to} are the same file, byte for byte. It may be one run saved twice, so it does not show that the model was asked again.`);
    else if (!s.moved && !s.shift && !s.under) points.push(`Nothing changed ${between(s)}.${numeric && s.rest_moved_by ? ` The largest move was ${show(s.rest_moved_by)}, within ${allow === null ? 'everyday movement' : `the ${show(allow)} typed in by hand`}.` : ''}`);
    if (s.under) points.push(`${int(s.under)} of ${int(n)} cases moved ${between(s)} by more than ${show(s.usual)}, which is as far as answers move by themselves here, and by no more than the ${show(allow)} typed in by hand. They are not counted as moved. Run it again without a typed number to see which cases they are.`);
    if (s.moved) points.push(`${int(s.moved)} of ${int(n)} cases (${pct(s.moved, n)}) moved ${between(s)}${numeric ? `, most of them by ${sg(s.by_low) === sg(s.by_high) ? sg(s.by_low) : `${sg(s.by_low)} to ${sg(s.by_high)}`}. The rest moved by ${show(s.rest_moved_by)} at most` : ''}.`);
    if (s.shift) points.push(`Every answer moved a little ${between(s)}, by about ${sg(s.shift)}.`);
    if (s.lead) points.push(`Lead to check: of the ${many(s.lead.cases, 'case')} where ${s.lead.where}, ${int(s.lead.moved)} moved${s.lead.stuck ? ` (${int(s.lead.stuck)} more ${s.lead.stuck === 1 ? 'was' : 'were'} already at the end of the scale)` : ''}. Of the other ${int(s.lead.outside)}, ${int(s.lead.outside_moved)} moved.`);
    else if (s.moved >= MIN_MOVED && s.moved <= 0.95 * n) points.push('No single kind of case describes the ones that moved. Give the list to the vendor.');
    if (s.noise_from === 'scale') points.push(`Many answers moved ${between(s)}, and there is no earlier quiet pair of runs to show how much this model moves by itself. Moves of up to ${show(s.noise)} (2% of the scale) were not counted. Send the same cases twice on one day to measure it.`);
    if (s.crossed) points.push(`${many(s.crossed, 'case')} changed side at the cut-off of ${show(cutoff)} ${between(s)}.`);
  }
  if (once) points.push(`${many(once, 'case')} ${once === 1 ? 'is' : 'are'} not in every file and ${once === 1 ? 'was' : 'were'} left out.`);
  if (altered.size) points.push(`${many(altered.size, 'case')} with changed inputs ${altered.size === 1 ? 'was' : 'were'} left out, as chosen.`);
  if (blankAnswer) points.push(`${many(blankAnswer, 'case')} got no answer in at least one run and ${blankAnswer === 1 ? 'was' : 'were'} left out. Ask why.`);
  const weak = thin.sort((a, b) => a.n - b.n);
  points.push(`With ${int(n)} cases, a change that touches fewer than about ${(300 / n).toFixed(300 / n < 1 ? 2 : 1)}% of cases like these could be missed.${weak.length ? ` ${many(weak.length, 'kind')} of case ${weak.length === 1 ? 'has' : 'have'} fewer than ${THIN} cases, so a change there could hide.` : ''}`);

  const tables = [{
    title: 'From run to run', columns: ['From', 'To', 'Cases', 'Moved', 'Share', ...(numeric ? ['Typical move', 'Counts as moved above', 'Order kept (1 is fully)'] : []), ...(cutoff !== null ? ['Changed side at the cut-off'] : [])],
    rows: steps.map((s) => [`${s.from}${s.from_on ? `, ${day(s.from_on)}` : ''}`, `${s.to}${s.to_on ? `, ${day(s.to_on)}` : ''}`, int(n), int(s.moved), pct(s.moved, n), ...(numeric ? [s.by === null ? (s.shift ? sg(s.shift) : 'None') : sg(s.by), show(Math.round(s.noise * 100) / 100), s.order === null ? 'Not worked out' : s.order.toFixed(3)] : []), ...(cutoff !== null ? [int(s.crossed)] : [])]),
  }];
  const labelled = steps.filter((s) => s.pairs?.length);
  if (labelled.length) tables.push({ title: 'What the answers changed to', columns: ['Between', 'Change', 'Cases'], rows: labelled.flatMap((s) => s.pairs.map((p) => [`${s.from} and ${s.to}`, p.change, int(p.cases)])).slice(0, 40) });
  if (weak.length) tables.push({ title: 'Kinds of case with too few in the set', note: `Fewer than ${THIN}. Add cases like these before the next run.`, columns: ['Kind of case', 'Cases'], rows: weak.slice(0, 20).map((t) => [t.text, int(t.n)]) });
  return { state, result: {
    headline, tables, points,
    numbers: [{ label: 'Cases sent each time', value: int(n), note: `${many(inputs.length, 'input')} checked to be the same` }, { label: 'Runs', value: int(runs.length) }, { label: 'Most cases moved in one step', value: int(Math.max(...steps.map((s) => s.moved))), note: pct(Math.max(...steps.map((s) => s.moved)), n) }],
    cannot: ['It cannot say why the answers changed, or on which day. Only that they did, between two runs.', 'It does not say if the model is better or worse now. That needs outcomes.', 'It speaks only for cases like the ones sent. A change that needs a kind of case not in the set stays hidden.', 'If the set was built from real customers, treat it as their data. A made-up set avoids that.'],
    data: { cases: n, inputs, numeric, runs: runs.map((r) => ({ label: r.label, on: r.on, sha256: r.sha })), left_out: { not_in_every_file: once, altered: altered.size, no_answer: blankAnswer }, limit, cut_off: cutoff, typed_move: allow, steps, thin: weak.slice(0, 100) },
  } };
}

function findings(test, model = {}) {
  const d = test.result.data;
  return d.steps.filter((s) => s.moved > 0 || s.shift || s.under > 0).slice(0, MAX_RUNS).map((s) => ({
    title: `Answers changed for the same cases between ${s.from} and ${s.to}`.slice(0, 300), severity: s.moved / d.cases < d.limit && !s.crossed ? 'Low' : model.tier === 'High' ? 'High' : 'Medium',
    detail: `${!s.moved && s.under ? `${int(s.under)} of ${int(d.cases)} cases moved by more than everyday movement, but by no more than the ${show(d.typed_move)} that a person typed in as the same` : s.moved ? `${int(s.moved)} of ${int(d.cases)} cases moved${d.numeric ? `, typically by ${s.by > 0 ? '+' : ''}${show(s.by)}` : ''}` : `All answers shifted by about ${show(s.shift)}`}. The inputs were checked and were the same.${s.lead ? `\nLead to check: ${s.lead.where} (${int(s.lead.moved)} of ${int(s.lead.cases)} moved, and ${int(s.lead.outside_moved)} of the other ${int(s.lead.outside)}).` : ''}\nAsk ${model.vendor ? String(model.vendor).slice(0, 100) : 'the vendor'} what was changed and when, and decide if this needs a new validation. This test cannot say why, or if the model is better or worse now.`,
    source: 'Performance check', owner: model.owner || null,
  }));
}

/** A made-up set of cases for a lender that has none: every choice, both ends of every range, and blanks. No customer is behind any of them. */
function panel({ columns, cases = 600, seed = 1 } = {}) {
  if (!Array.isArray(columns) || !columns.length || columns.length > 60) return { error: 'Describe 1 to 60 inputs of the model.' };
  if (!Number.isInteger(cases) || cases < 100 || cases > 5000) return { error: 'Choose 100 to 5,000 cases.' };
  let s = (Number(seed) || 1) >>> 0; const rnd = () => { s = (s + 0x6d2b79f5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const names = new Set(['case_id']), out = [Array.from({ length: cases }, (_, i) => `T${String(i + 1).padStart(4, '0')}`)];
  for (const c of columns) {
    const name = String(c?.name || '').trim();
    if (!name || name.length > 100 || /[\r\n]/.test(name) || /^[=+\-@]/.test(name)) return { error: 'Every input needs a short name.' };
    if (names.has(name.toLowerCase())) return { error: `"${name}" is there twice.` };
    names.add(name.toLowerCase());
    const share = c.blank_share === undefined ? 0.1 : Number(c.blank_share);
    if (!(share >= 0 && share <= 0.5)) return { error: `"${name}": the share of blanks must be 0 to 50%.` };
    const holes = share ? Math.max(Math.round(share * cases), Math.min(THIN, cases >> 2)) : 0, full = cases - holes; let v;
    if (c.kind === 'number') {
      const from = Number(c.from), to = Number(c.to), dec = c.decimals === undefined ? 0 : Number(c.decimals);
      if (c.from === '' || c.to === '' || !Number.isFinite(from) || !Number.isFinite(to) || !(from < to) || !(Number.isInteger(dec) && dec >= 0 && dec <= 6)) return { error: `"${name}": give the lowest and the highest value, and 0 to 6 decimals.` };
      v = Array.from({ length: full }, (_, i) => (i < 3 ? from : i < 6 ? to : from + ((i - 6 + rnd()) / (full - 6)) * (to - from)).toFixed(dec));
    } else {
      const list = c.kind === 'flag' ? ['Yes', 'No'] : Array.isArray(c.choices) ? c.choices.map((x) => String(x).trim()).filter(Boolean) : [];
      if (list.length < 2 || list.length > 50 || list.some((x) => x.length > 100 || /^[=+@]/.test(x))) return { error: `"${name}": give 2 to 50 values.` };
      v = Array.from({ length: full }, (_, i) => list[i % list.length]);
    }
    out.push(shuffle([...v, ...Array(holes).fill('')]));
  }
  const q = (x) => (/[",\r\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x), head = ['case_id', ...columns.map((c) => String(c.name).trim())];
  const csv = `${head.map(q).join(',')}\r\n${out[0].map((_, i) => out.map((c) => q(c[i])).join(',')).join('\r\n')}\r\n`;
  const check = openCases(Buffer.from(csv), { label: 'This set' });
  return check.error ? { error: check.error } : { csv, cases };
}

module.exports = { look, run, findings, panel };

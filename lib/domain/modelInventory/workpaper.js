'use strict';
// lib/domain/modelInventory/workpaper.js — the test runs that belong to one
// validation. The person who records it ticks them, the ids are kept with the
// "validated" line of the history, and the report prints the numbers from the
// record, so nobody types a result again. Pure functions.

const { day } = require('./pdfKit');
const { todayIST, whatFailed } = require('./logic');
const { psiPart } = require('./performance');
const { TESTS: DEEP } = require('./deep');
const { byHand } = require('./deep/byHand');

// Kind of run → its list in model.life.
const LISTS = { check: 'checks', fairness: 'fairness', challenge: 'challenges', override: 'overrides' };
// Switch-off tests and deep tests are read beside the model: { switch: [], deep: [] }.
const KINDS = [...Object.keys(LISTS), 'switch', 'deep'];
const MAX_RUNS = 60;

const n = (x) => Number(x).toLocaleString('en-IN');
const pct = (x) => (x === null || x === undefined ? 'Not worked out' : `${Math.round(x * 1000) / 10}%`);
const two = (x) => (x === null || x === undefined ? 'Not worked out' : x.toFixed(2));
const yn = (x) => (x === true ? 'Yes' : x === false ? 'No' : 'Not recorded');

const find = (m, tests, { kind, id }) => (kind === 'switch' || kind === 'deep' ? tests[kind] || [] : m.life[LISTS[kind]].filter((x) => !x.is_reference)).find((x) => String(x.id) === String(id)) || null;

/** The runs a person ticked, checked against the record: { value: [{ kind, id }] } or { error }. */
function pickRuns(list, m, tests, finishedOn) {
  if (list === undefined || list === null) return { value: [] };
  if (!Array.isArray(list) || list.length > MAX_RUNS) return { error: `Choose up to ${MAX_RUNS} test runs.` };
  const seen = new Map();
  for (const r of list) {
    if (!KINDS.includes(r?.kind) || (typeof r.id !== 'string' && typeof r.id !== 'number')) return { error: 'Choose the test runs from the list.' };
    const row = find(m, tests, r);
    if (!row) return { error: 'One of the test runs is not on this model. Open the page again and choose from the list.' };
    const upTo = row.data_to || row.tested_on;
    if (upTo > finishedOn) return { error: `"${titleOf(r.kind, row)}" goes up to ${day(upTo)}, after the validation finished. Leave it out, or correct the date the validation finished.` };
    seen.set(`${r.kind} ${row.id}`, { kind: r.kind, id: String(row.id) });
  }
  return { value: [...seen.values()] };
}

function titleOf(kind, r) {
  return { check: () => `Performance check, ${r.label}`, fairness: () => `Equal treatment by ${r.attribute}, ${r.label}`, challenge: () => `Against a second score, ${r.other}, ${r.label}`, override: () => `Decisions against the model, ${r.label}`, switch: () => `Switch-off test on ${day(r.tested_on)}`, deep: () => `${DEEP[r.kind].title}, ${r.label}` }[kind]();
}

const WORD = {
  // The same words as on screen.
  check: { Within: 'Within its limits', Watch: 'Watch', Over: 'Outside its limits' }, fairness: { Within: 'No large gap', Watch: 'A gap to look into', Over: 'One group is approved much less often' },
  challenge: { Within: 'The second score is not better', Watch: 'The second score may be better', Over: 'The second score does better' }, override: { Within: 'Within your limit', Watch: 'Worth a look', Over: 'People often decide against it' }, switch: { Pass: 'Passed', Partly: 'Partly passed', Fail: 'Not passed' },
  deep: { Within: 'Nothing found', Watch: 'To watch', Over: 'Something was found', 'Cannot tell': 'Cannot tell' },
};

const GIVEN = 'Only loans that were given have an outcome, so nothing here is known about people who were refused.';
/** The groups of scores behind one check, riskiest first: enough for another person to work out PSI and the bad rates again. */
function bandTable(r) {
  const { edges, spread, bands, rows } = r.result, ref = r.reference?.result?.spread || null;
  if (!edges || !spread) return [];
  const known = !!bands?.some((b) => b.known), list = spread.map((s, i) => ({ i, s, b: bands?.[i], name: !edges.length ? 'All' : i === 0 ? `Up to ${edges[0]}` : i === edges.length ? `Above ${edges[i - 1]}` : `Above ${edges[i - 1]}, up to ${edges[i]}` }));
  if (!r.higher_is_safer) list.reverse();
  let caught = 0;
  return [{
    title: 'By score, riskiest first', head: ['Score', 'Loans', 'Share', ...(ref ? ['Share in the reference', 'Part of PSI'] : []), ...(known ? ['Went bad', 'Bad rate', 'Bad loans so far'] : [])],
    rows: list.map(({ i, s, b, name }) => { caught += b?.bad || 0; return [name, n(b ? b.n : Math.round(s * rows)), pct(s), ...(ref ? [pct(ref[i]), psiPart(ref[i], s).toFixed(4)] : []), ...(known ? [`${n(b.bad)} of ${n(b.known)}`, b.known ? pct(b.bad / b.known) : '-', pct(caught / r.result.bads)] : [])]; }),
  }];
}
/** Where the numbers came from, in sentences. Older runs do not hold this. */
function sourceNotes({ source: s, coded, blank }) {
  if (!s) return [];
  const names = { score: 'score', other_score: 'second score', outcome: 'outcome', decision: 'decision', group: 'group', model_said: 'what the model said', decided: 'final decision', reason: 'reason', product: 'product', where: 'branch or team' };
  return [
    `${s.file ? `File: ${s.file}. ` : ''}Columns: ${Object.entries(s.columns).filter(([, v]) => v).map(([k, v]) => `${names[k]} "${v}"`).join(', ')}.${blank ? ` ${n(blank)} rows with an empty cell were left out.` : ''}`,
    ...(coded ? [`${n(coded)} rows were left out because their score is a code for "no score": ${s.no_score.join(', ')}.`] : []),
    ...(s.columns.outcome ? [s.bad_means ? `A bad loan here means: ${s.bad_means}` : 'What counts as a bad loan was not written down.'] : []),
  ];
}

/** The sample that a check is compared with. Without it nobody can work the check out again. */
function referenceTable(x) {
  if (!x) return [];
  const r = x.result;
  return [{ title: 'The reference sample', head: ['Name', 'Data up to', 'Scores', 'Went bad', 'Gini', '95% range of Gini', 'KS'], rows: [[x.label, day(x.data_to), n(r.rows), r.known ? `${n(r.bads)} of ${n(r.known)}` : 'No outcomes', two(r.gini), r.giniRange ? r.giniRange.map((v) => v.toFixed(2)).join(' to ') : 'Not worked out', two(r.ks)]] }];
}
const productTable = (r) => (r.result.by_product ? [{ title: 'Product by product', head: ['Product', 'Scores', 'PSI', 'Gini', 'Gini in the reference', 'Went bad', 'Result'], rows: r.result.by_product.map((p) => (p.few ? [p.name, n(p.rows), '-', '-', '-', '-', 'Too few to judge'] : [p.name, n(p.rows), two(p.psi), two(p.gini), p.was ? two(p.was.gini) : '-', p.known ? `${n(p.bads)} of ${n(p.known)}` : 'Not known', p.state ? WORD.check[p.state] || p.state : 'No reference'])) }] : []);
/** The numbers of one run: { head, rows }, every cell already in words. */
const GRID = {
  check: (r) => ({ more: [...productTable(r), ...referenceTable(r.reference), ...bandTable(r)], caveat: r.result.known ? GIVEN : null, head: ['Scores', 'PSI', 'Gini', '95% range of Gini', 'Change in Gini', 'KS', 'Went bad'], rows: [[n(r.result.rows), two(r.result.psi), two(r.result.gini), r.result.giniRange ? r.result.giniRange.map((x) => x.toFixed(2)).join(' to ') : 'Not worked out', two(r.result.giniChange), two(r.result.ks), r.result.known ? `${n(r.result.bads)} of ${n(r.result.known)}` : 'No outcomes']],
    limits: `Limits: watch from PSI ${r.limits.psiWatch}, outside from PSI ${r.limits.psiOver}, or a fall in Gini of ${r.limits.giniDrop}.${r.reference ? ` Compared with ${r.reference.label}, data up to ${day(r.reference.data_to)}.${r.reference.result.source?.file ? ` Its file: ${r.reference.result.source.file}.` : ''}${r.reference.file_sha256 ? ` Fingerprint of that file (SHA-256): ${r.reference.file_sha256}.` : ''}` : ''}` }),
  // Worked out from the counts, so it is rounded once.
  fairness: (r) => {
    const top = r.result.groups.find((g) => g.name === r.result.top), known = r.result.groups.some((g) => g.bad_rate !== null && g.bad_rate !== undefined);
    return { caveat: known ? GIVEN : null, head: ['Group', 'Applications', 'Approved', 'Approval rate', 'Of the highest', ...(known ? ['Went bad, of those approved'] : [])], rows: r.result.groups.map((g) => [g.name, n(g.n), n(g.approved), `${pct(g.approved / g.n)}${g.few ? ', too few to judge' : ''}`, g.few || !top ? '' : pct((g.approved / g.n) / (top.approved / top.n)), ...(known ? [g.bad_rate === null || g.bad_rate === undefined ? 'Too few to say' : pct(g.bad_rate)] : [])]), limits: `Limit: ${pct(r.least_ratio)} of the highest rate.` };
  },
  challenge: (r) => ({ caveat: `${GIVEN} A score that was used to choose these loans can look weaker here than it is.`, head: ['Score', 'Gini', 'KS', ...r.result.caught.map((c) => `Bad loans in the riskiest ${pct(c.share)}`)], rows: [['This model', two(r.result.mine.gini), two(r.result.mine.ks), ...r.result.caught.map((c) => pct(c.mine))], [r.other, two(r.result.other.gini), two(r.result.other.ks), ...r.result.caught.map((c) => pct(c.other))]], limits: `${n(r.result.rows)} loans, of which ${n(r.result.bads)} went bad. Limit: a gap in Gini of ${r.least_gap}.` }),
  override: (r) => ({ more: r.result.by_place ? [{ title: 'Branch by branch, or team by team', head: ['Branch or team', 'Decisions', 'Against the model', 'Share', 'Result'], rows: r.result.by_place.slice(0, 20).map((x) => [x.name, n(x.n), n(x.over), pct(x.rate), x.few ? 'Too few to judge' : x.far ? 'Over the limit' : 'Within, or could be chance']) }] : [], head: ['Decisions', 'Against the model', 'Share', 'Approved against it', 'Refused against it'], rows: [[n(r.result.rows), n(r.result.over), pct(r.result.over / r.result.rows), n(r.result.up), n(r.result.down)]], limits: `Limit: ${pct(r.most)} of decisions.` }),
  switch: (r) => ({ head: ['It stopped', 'Nothing still called it', 'The fallback worked', 'Minutes to stop'], rows: [[yn(r.stopped), yn(r.nothing_calls), yn(r.fallback_worked), r.minutes_to_stop === null ? 'Not recorded' : String(r.minutes_to_stop)]], limits: '' }),
  deep: ({ kind, settings, result: r }) => ({ hand: byHand(kind, settings), head: r.numbers.map((x) => x.label), rows: [r.numbers.map((x) => (x.note ? `${x.value} (${x.note})` : x.value))], more: r.tables.slice(0, 1).filter((t) => t.rows.length && t.columns.length <= 7).map((t) => ({ title: t.title, head: t.columns, rows: t.rows.slice(0, 20) })), limits: r.headline, caveat: r.cannot[0] }),
};

/** One run in one line, for the table at the front: what came out, against what, the limit, and how sure that is. */
const BRIEF = {
  check: (r) => [`Gini ${two(r.result.gini)}, PSI ${two(r.result.psi)}`, r.reference ? `Gini ${two(r.reference.result.gini)}, ${r.reference.label}` : 'No reference', `Fall in Gini of ${r.limits.giniDrop}, PSI ${r.limits.psiOver}`, r.result.giniRange ? `Gini between ${r.result.giniRange.map((x) => x.toFixed(2)).join(' and ')}, on ${n(r.result.bads)} bad loans` : r.result.gini === null ? 'Ranking not tested' : `${n(r.result.bads)} bad loans`],
  fairness: (r) => { const top = r.result.groups.find((g) => g.name === r.result.top), low = r.result.groups.filter((g) => !g.few && g.name !== r.result.top).sort((a, b) => a.approved / a.n - b.approved / b.n)[0]; return low && top ? [`${low.name}: ${pct(low.approved / low.n)} approved, ${pct((low.approved / low.n) / (top.approved / top.n))} of the highest`, `${top.name}: ${pct(top.approved / top.n)}`, `At least ${pct(r.least_ratio)}`, `${n(low.n)} and ${n(top.n)} applications`] : ['No two groups large enough', '-', `At least ${pct(r.least_ratio)}`, '-']; },
  challenge: (r) => [`Gini ${two(r.result.mine.gini)}`, `${r.other}: Gini ${two(r.result.other.gini)}`, `Gap of ${r.least_gap}`, r.result.sure ? `More than chance, on ${n(r.result.bads)} bad loans` : `Could be chance, with ${n(r.result.bads)} bad loans`],
  override: (r) => [`${pct(r.result.over / r.result.rows)} decided against it`, '-', `At most ${pct(r.most)}`, `${n(r.result.rows)} decisions`],
  switch: (r) => [r.result === 'Pass' ? `It stopped${r.minutes_to_stop === null ? '' : ` in ${r.minutes_to_stop} minutes`}, and the fallback worked` : whatFailed(r), '-', 'All three must work', `Tested by ${r.tested_by}`],
  deep: (r) => [r.result.headline, '-', 'As set for the test', r.result.cannot[0]],
};

/** Kept ids → what the report and the page show: { kind, id, title, state, bad, by, on, head, rows, notes }. */
function runsOf(ids, m, tests) {
  return (ids || []).map((x) => {
    const r = find(m, tests, x);
    if (!r) return null;
    const { limits, more = [], hand = [], ...grid } = GRID[x.kind](x.kind === 'check' ? { ...r, reference: m.life.checks.find((c) => c.id === r.reference_id) } : r);
    const state = r.state || r.result;
    return {
      kind: x.kind, id: x.id, title: titleOf(x.kind, r), state: x.kind === 'check' && state === 'Within' && r.result.gini === null ? 'Little shift. Ranking not tested' : WORD[x.kind][state] || state, bad: state === 'Over' || state === 'Fail', data_to: r.data_to || null, by: r.run_by || r.tested_by, account_email: r.account_email || null, on: r.on || (r.created_at ? todayIST(new Date(r.created_at)) : null), sha256: r.file_sha256 || r.files?.map((f) => f.sha256).join(', ') || null,
      brief: BRIEF[x.kind](x.kind === 'check' ? { ...r, reference: m.life.checks.find((c) => c.id === r.reference_id) } : r), no_meaning: !!r.result?.source?.columns?.outcome && !r.result.source.bad_means,
      ...grid, more, notes: [limits, ...(hand.length ? [`Set by hand: ${hand.map(([k, v]) => `${k.toLowerCase()}, ${v}`).join('; ')}.`] : []), ...(r.result?.source ? sourceNotes(r.result) : []), grid.caveat, ...(x.kind === 'switch' ? [r.how, r.notes] : x.kind === 'deep' ? r.result.points : r.result.reasons || [])].filter(Boolean),
    };
  }).filter(Boolean);
}

/** Test runs that found something, since the last validation and before this one finished, and that its validator did not tick. A reader has to know of them. */
function leftOut(m, tests, picked, v) {
  const has = new Set((picked || []).map((r) => `${r.kind} ${r.id}`)), before = m.life.validations.filter((x) => x.id !== v.id && x.finished_on < v.finished_on).map((x) => x.finished_on).sort().at(-1) || '';
  return KINDS.flatMap((kind) => (kind === 'switch' || kind === 'deep' ? tests[kind] || [] : m.life[LISTS[kind]].filter((x) => !x.is_reference)).filter((r) => {
    const at = r.data_to || r.tested_on, bad = kind === 'switch' ? r.result !== 'Pass' : r.state === 'Over';
    return bad && at <= v.finished_on && at > before && !has.has(`${kind} ${r.id}`);
  }).map((r) => titleOf(kind, r)));
}

module.exports = { leftOut, KINDS, pickRuns, runsOf };

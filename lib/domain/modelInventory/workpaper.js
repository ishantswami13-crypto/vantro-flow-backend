'use strict';
// lib/domain/modelInventory/workpaper.js — the test runs that belong to one
// validation. The person who records it ticks them, the ids are kept with the
// "validated" line of the history, and the report prints the numbers from the
// record, so nobody types a result again. Pure functions.

const { day } = require('./pdfKit');
const { todayIST } = require('./logic');

// Kind of run → its list in model.life. Switch-off tests are kept beside the model.
const LISTS = { check: 'checks', fairness: 'fairness', challenge: 'challenges', override: 'overrides' };
const KINDS = [...Object.keys(LISTS), 'switch'];
const MAX_RUNS = 60;

const n = (x) => Number(x).toLocaleString('en-IN');
const pct = (x) => (x === null || x === undefined ? 'Not worked out' : `${Math.round(x * 1000) / 10}%`);
const two = (x) => (x === null || x === undefined ? 'Not worked out' : x.toFixed(2));
const yn = (x) => (x === true ? 'Yes' : x === false ? 'No' : 'Not recorded');

const find = (m, tests, { kind, id }) => (kind === 'switch' ? tests : m.life[LISTS[kind]].filter((x) => !x.is_reference)).find((x) => String(x.id) === String(id)) || null;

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
  return { check: () => `Performance check, ${r.label}`, fairness: () => `Equal treatment by ${r.attribute}, ${r.label}`, challenge: () => `Against a second score, ${r.other}, ${r.label}`, override: () => `Decisions against the model, ${r.label}`, switch: () => `Switch-off test on ${day(r.tested_on)}` }[kind]();
}

const WORD = {
  // The same words as on screen.
  check: { Within: 'Within its limits', Watch: 'Watch', Over: 'Outside its limits' }, fairness: { Within: 'No large gap', Watch: 'A gap that could be chance', Over: 'One group is approved much less often' },
  challenge: { Within: 'The second score is not better', Watch: 'The second score may be better', Over: 'The second score does better' }, override: { Within: 'Within your limit', Watch: 'Worth a look', Over: 'People often decide against it' }, switch: { Pass: 'Passed', Partly: 'Partly passed', Fail: 'Not passed' },
};

/** The numbers of one run: { head, rows }, every cell already in words. */
const GRID = {
  check: (r) => ({ head: ['Scores', 'PSI', 'Gini', 'Change in Gini', 'KS', 'Went bad'], rows: [[n(r.result.rows), two(r.result.psi), two(r.result.gini), two(r.result.giniChange), two(r.result.ks), r.result.known ? `${n(r.result.bads)} of ${n(r.result.known)}` : 'No outcomes']],
    limits: `Limits: watch from PSI ${r.limits.psiWatch}, outside from PSI ${r.limits.psiOver}, or a fall in Gini of ${r.limits.giniDrop}.${r.reference ? ` Compared with ${r.reference.label}, data up to ${day(r.reference.data_to)}.` : ''}` }),
  // Worked out from the counts, so it is rounded once.
  fairness: (r) => {
    const top = r.result.groups.find((g) => g.name === r.result.top);
    return { head: ['Group', 'Applications', 'Approved', 'Approval rate', 'Of the highest'], rows: r.result.groups.map((g) => [g.name, n(g.n), n(g.approved), g.few ? 'Too few to judge' : pct(g.approved / g.n), g.few || !top ? '' : pct((g.approved / g.n) / (top.approved / top.n))]), limits: `Limit: ${pct(r.least_ratio)} of the highest rate.` };
  },
  challenge: (r) => ({ head: ['Score', 'Gini', 'KS', ...r.result.caught.map((c) => `Bad loans in the riskiest ${pct(c.share)}`)], rows: [['This model', two(r.result.mine.gini), two(r.result.mine.ks), ...r.result.caught.map((c) => pct(c.mine))], [r.other, two(r.result.other.gini), two(r.result.other.ks), ...r.result.caught.map((c) => pct(c.other))]], limits: `${n(r.result.rows)} loans, of which ${n(r.result.bads)} went bad. Limit: a gap in Gini of ${r.least_gap}.` }),
  override: (r) => ({ head: ['Decisions', 'Against the model', 'Share', 'Approved against it', 'Refused against it'], rows: [[n(r.result.rows), n(r.result.over), pct(r.result.over / r.result.rows), n(r.result.up), n(r.result.down)]], limits: `Limit: ${pct(r.most)} of decisions.` }),
  switch: (r) => ({ head: ['It stopped', 'Nothing still called it', 'The fallback worked', 'Minutes to stop'], rows: [[yn(r.stopped), yn(r.nothing_calls), yn(r.fallback_worked), r.minutes_to_stop === null ? 'Not recorded' : String(r.minutes_to_stop)]], limits: '' }),
};

/** Kept ids → what the report and the page show: { kind, id, title, state, bad, by, on, head, rows, notes }. */
function runsOf(ids, m, tests) {
  return (ids || []).map((x) => {
    const r = find(m, tests, x);
    if (!r) return null;
    const { limits, ...grid } = GRID[x.kind](x.kind === 'check' ? { ...r, reference: m.life.checks.find((c) => c.id === r.reference_id) } : r);
    const state = r.state || r.result;
    return {
      kind: x.kind, id: x.id, title: titleOf(x.kind, r), state: WORD[x.kind][state] || state, bad: state === 'Over' || state === 'Fail', data_to: r.data_to || null, by: r.run_by || r.tested_by, account_email: r.account_email || null, on: r.on || (r.created_at ? todayIST(new Date(r.created_at)) : null), sha256: r.file_sha256 || null,
      ...grid, notes: [limits, ...(x.kind === 'switch' ? [r.how, r.notes] : r.result.reasons || [])].filter(Boolean),
    };
  }).filter(Boolean);
}

module.exports = { KINDS, pickRuns, runsOf };

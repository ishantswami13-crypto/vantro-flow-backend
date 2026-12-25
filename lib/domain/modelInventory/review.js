'use strict';
// lib/domain/modelInventory/review.js — the full readiness review. A reviewer
// collects documents, talks to people, tests a sample of models and judges
// every RBI requirement. The rules here keep the judgements honest: what
// someone says is never enough for "Met".

const V = require('./validate');
const { GAPS } = require('./catalog');
const { isLive } = require('./logic');

const DAYS = 10;
const RATINGS = ['Met', 'Partly met', 'Not met', 'Not applicable'];
const BASIS = ['Document', 'Sampled model', "Halvor's record", 'Interview'];
const WHEN = ['First', 'Next', 'Later'];
const WHEN_SAY = { First: 'within 30 days', Next: 'within 90 days', Later: 'after that' };
const DOC_STATUS = ['Asked', 'Received', 'Does not exist', 'Not needed'];
const TEST_RESULT = ['Pass', 'Fail', 'Not applicable'];
const KINDS = ['requirement', 'document', 'person', 'sample'];

// What to ask for on the first day, and which requirements each document speaks to.
const DOCS = [
  ['policy', 'Model risk policy, with the Board minute that approved it', ['applies', 'policy']],
  ['committees', 'Terms and last minutes of the Board committee and the senior committee that look after models', ['board_committee', 'senior_committee']],
  ['roles', 'Organisation chart for risk, model building, validation and internal audit', ['three_lines', 'independent']],
  ['model_list', 'Your current list of models, scores and automated rules, with owners', ['full_list', 'fields', 'model_or_rule', 'responsibility']],
  ['tiers', 'How you rate the risk of a model, and the last yearly review of those ratings', ['tiering', 'tier_review']],
  ['model_docs', 'Design documents for the models in the sample', ['documents']],
  ['validations', 'Validation reports from the last two years', ['validate', 'independent']],
  ['findings', 'List of problems found in models, with owners, dates and what the committee saw', ['findings']],
  ['go_live', 'Go-live checklists and approvals for the last two models', ['go_live']],
  ['monitoring', 'Latest monitoring reports for live models', ['monitor', 'drift']],
  ['changes', 'Log of changes to models and their approvals', ['changes', 'self_changing']],
  ['fallbacks', 'Fallback plans, and records of tests that switched a model off', ['fallbacks', 'switch_off', 'stress']],
  ['contracts', 'Contracts with model vendors and credit bureaus', ['contracts', 'concentration']],
  ['vendor_checks', 'Checks made before buying a model, and your own tests of vendor models', ['before_buying', 'black_box']],
  ['ai', 'AI policy, or rules for what staff may use AI for', ['ai_types', 'explain', 'agents']],
  ['fairness', 'Tests for unfair results between customer groups', ['bias', 'no_harm']],
  ['customers', 'Notices and scripts that tell customers they are dealing with AI', ['tell_customers']],
  ['security', 'Security tests of AI systems', ['protect']],
  ['incidents', 'Record of overrides, incidents, complaints about models, and staff training', ['people', 'no_harm']],
].map(([key, name, gaps]) => ({ key, name, gaps }));

const PEOPLE = ['Chief risk officer', 'Head of credit', 'Head of model building or analytics', 'Head of model validation', 'Head of technology or security', 'Head of internal audit', 'Company secretary'];
const PEOPLE_NEEDED = 3;

// What the reviewer checks on each model in the sample.
const TESTS = [
  ['details', '21', 'The details in the inventory match the documents'],
  ['owner', '21', 'The owner knows they own it and can say what it is for'],
  ['tier', '17, 19', 'Scoring it again gives the same risk tier'],
  ['validation', '28, 30', 'There is a validation in date, by independent people'],
  ['findings', '31, 32', 'Problems found were fixed or accepted by a named person'],
  ['monitoring', '36', 'Someone looked at its results in the last quarter'],
  ['changes', '37 to 40', 'The version in use is the version that was approved'],
  ['switch_off', '41, 42', 'It can be switched off, and the fallback works'],
].map(([key, paragraph, ask]) => ({ key, paragraph, ask }));

const ISO = (d) => d.toISOString().slice(0, 10);
// The three holidays that are the same in every state. Any other one is typed in as a day off.
const NATIONAL = ['01-26', '08-15', '10-02'];
const works = (iso, off) => new Date(`${iso}T00:00:00Z`).getUTCDay() % 6 !== 0 && !NATIONAL.includes(iso.slice(5)) && !off.includes(iso);
const nextDay = (iso) => ISO(new Date(Date.parse(`${iso}T00:00:00Z`) + 86400000));
/** `n` working days after a date: Monday to Friday, without national holidays and the days in `off`. */
function workingDays(from, n, off = []) {
  let d = from;
  for (let left = n; left > 0;) { d = nextDay(d); if (works(d, off)) left--; }
  return d;
}
/** Working days after `from`, up to and including `to`. */
function daysBetween(from, to, off = []) {
  let n = 0;
  for (let d = from; d < to && n < 1000;) { d = nextDay(d); if (works(d, off)) n++; }
  return n;
}
/** The report date after the days off changed: the review keeps its number of working days. */
function movedDue({ started_on: start, due_on: due, days_off: before }, after) {
  const n = daysBetween(start, due, before);
  return n === daysBetween(start, due, after) ? due : workingDays(start, n, after);
}
const MAX_OFF = 30;
/** Days off as they were sent: { value } sorted and without doubles, or { error, field }. */
function daysOff(list) {
  if (list === undefined || list === null) return { value: [] };
  if (!Array.isArray(list) || list.length > MAX_OFF) return bad(`Give up to ${MAX_OFF} days off.`, 'days_off');
  const days = list.map((d) => V.isoDate(d));
  return days.every(Boolean) ? { value: [...new Set(days)].sort() } : bad('Every day off must be a date.', 'days_off');
}

/** Models worth testing: the riskiest first, and always one bought model and one that uses AI if there are any. */
function suggestSample(models, n = 5) {
  const rank = { High: 0, Medium: 1, Low: 3 };
  const live = models.filter((m) => m.kind !== 'Rule' && isLive(m)).sort((a, b) => (rank[a.tier] ?? 2) - (rank[b.tier] ?? 2) || b.attention.length - a.attention.length || a.model_ref.localeCompare(b.model_ref));
  const out = live.slice(0, n);
  for (const want of [(m) => m.source === 'Vendor', (m) => m.model_type && m.model_type !== 'Statistical']) {
    const extra = live.find(want);
    if (extra && !out.some(want)) out[out.length - 1] = extra;
  }
  return out.map((m) => m.id);
}
const sampleNeeded = (models) => Math.min(3, models.filter((m) => m.kind !== 'Rule' && isLive(m)).length);

const bad = (error, field) => ({ error, field });
const pick = (v, list) => (list.includes(v) ? v : null);
function texts(b, spec) {
  const value = {};
  for (const [key, label, max, o] of spec) { const t = V.text(b?.[key], label, max, o); if (t.error) return bad(t.error, key); value[key] = t.value; }
  return { value };
}
const LONG = { long: true };

/**
 * One line of the review: { value } or { error, field }.
 * ctx: { documents: Map(key → body), shown: Set of requirement keys that Halvor's own record proves, sampled }
 */
function item(kind, key, b, ctx) {
  if (kind === 'document') {
    const known = DOCS.find((d) => d.key === key);
    const t = texts(b, [['name', 'The document', 300, { required: !known }], ['note', 'The note', 2000, LONG]]);
    if (t.error) return t;
    const status = pick(b.status, DOC_STATUS);
    if (!status) return bad('Choose what happened with this document.', 'status');
    const on = status === 'Received' ? V.isoDate(b.on) : null;
    if (status === 'Received' && !on) return bad('Give the date you received it.', 'on');
    return { value: { name: known ? known.name : t.value.name, note: t.value.note, status, on, file: ctx.file || null } };
  }
  if (kind === 'person') {
    const t = texts(b, [['name', 'The name', 200, { required: true }], ['job', 'The role', 200, { required: true }], ['said', 'What you learned', 4000, { required: true, long: true }]]);
    if (t.error) return t;
    const on = V.isoDate(b.on);
    return on ? { value: { ...t.value, on } } : bad('Give the date you spoke.', 'on');
  }
  if (kind === 'sample') {
    const t = texts(b, [['note', 'What you saw', 4000, LONG]]);
    if (t.error) return t;
    const results = {};
    for (const x of TESTS) { const r = b.results?.[x.key]; if (r) { if (!pick(r, TEST_RESULT)) return bad('Choose pass, fail or not applicable.', x.key); results[x.key] = r; } }
    if (Object.values(results).includes('Fail') && !t.value.note) return bad('Write what you saw when a test fails.', 'note');
    return { value: { ...t.value, results } };
  }
  // requirement
  const t = texts(b, [['seen', 'What you saw', 4000, LONG], ['gap', 'What is missing', 4000, LONG], ['action', 'What to do', 4000, LONG], ['owner', 'The owner', 300], ['response', "The lender's reply", 4000, LONG]]);
  if (t.error) return t;
  const v = t.value, rating = pick(b.rating, RATINGS);
  if (!rating) return bad('Choose a rating.', 'rating');
  const basis = BASIS.filter((x) => Array.isArray(b.basis) && b.basis.includes(x));
  const docs = Array.isArray(b.docs) ? [...new Set(b.docs)].filter((d) => ctx.documents.has(d)) : [];
  const due = b.due_on ? V.isoDate(b.due_on) : null;
  if (b.due_on && !due) return bad('The date must be a date.', 'due_on');
  if (rating === 'Not applicable') return v.gap ? { value: { rating, gap: v.gap, basis: [], docs: [] } } : bad('Say why it does not apply.', 'gap');
  if (!v.seen) return bad('Write what you saw.', 'seen');
  if (!basis.length) return bad('Say what your judgement rests on.', 'basis');
  if (basis.includes('Document') && !docs.some((d) => ctx.documents.get(d).status === 'Received')) return bad('Choose a document that you received.', 'docs');
  if (basis.includes('Sampled model') && !ctx.sampled) return bad('No model in the sample has been tested yet.', 'basis');
  if (rating === 'Met') {
    if (basis.every((x) => x === 'Interview')) return bad('What people say is not enough for "Met". Add a document, a tested model or Halvor\'s record.', 'basis');
    if (basis.every((x) => x === 'Interview' || x === "Halvor's record") && !ctx.shown.has(key)) return bad('Halvor\'s record does not show this one on its own. Add a document or a tested model.', 'basis');
    return { value: { rating, seen: v.seen, basis, docs: basis.includes('Document') ? docs : [] } };
  }
  if (!v.gap) return bad('Write what is missing.', 'gap');
  if (!v.action) return bad('Write what the lender should do.', 'action');
  const when = pick(b.when, WHEN);
  if (!when) return bad('Choose how soon.', 'when');
  return { value: { rating, seen: v.seen, basis, docs: basis.includes('Document') ? docs : [], gap: v.gap, action: v.action, when, owner: v.owner, due_on: due, response: v.response } };
}

/** What still stands in the way of a final report. Each one names the part of the review to open. */
function left({ review, items, models, shown }) {
  const by = grouped(items), out = [], say = (part, text) => out.push({ part, text });
  const documents = new Map(DOCS.map((d) => [d.key, { name: d.name, status: 'Asked' }]));
  for (const [k, d] of by.document) documents.set(k, d);
  const waiting = [...documents.values()].filter((d) => d.status === 'Asked').length;
  if (waiting) say('documents', `${waiting} ${waiting === 1 ? 'document is' : 'documents are'} still open. Mark each as received, not needed or does not exist.`);
  if (by.person.size < PEOPLE_NEEDED) say('people', `Interview at least ${PEOPLE_NEEDED} people. ${by.person.size} so far.`);
  const need = sampleNeeded(models), have = new Map(models.map((m) => [m.id, m]));
  const done = [...by.sample].filter(([id, s]) => have.has(id) && TESTS.every((t) => s.results[t.key]));
  if (!models.length) say('sample', 'The inventory is empty, so there is nothing to test. Add or import the models first.');
  else if (done.length < need) say('sample', `Finish every test on at least ${need} ${need === 1 ? 'model' : 'models'}. ${done.length} finished so far.`);
  const unfinished = [...by.sample].filter(([id, s]) => have.has(id) && !TESTS.every((t) => s.results[t.key])).length;
  if (unfinished && done.length >= need) say('sample', `${unfinished} ${unfinished === 1 ? 'model is' : 'models are'} only partly tested. Finish ${unfinished === 1 ? 'it' : 'them'} or take ${unfinished === 1 ? 'it' : 'them'} out.`);
  const missing = GAPS.filter((g) => !by.requirement.has(g.key)).length;
  if (missing) say('requirements', `${missing} ${missing === 1 ? 'requirement has' : 'requirements have'} no judgement yet.`);
  // A judgement can lose its ground later: a document taken back, a record that changed.
  const ctx = { documents, shown, sampled: done.length > 0 };
  for (const g of GAPS) { const r = by.requirement.get(g.key); const c = r && item('requirement', g.key, r, ctx); if (c?.error) say('requirements', `Paragraph ${g.paragraph}: ${c.error}`); }
  if (!review.conclusion) say('report', 'Write the conclusion for the Board.');
  return out;
}

function grouped(items) {
  const by = Object.fromEntries(KINDS.map((k) => [k, new Map()]));
  for (const i of items) by[i.kind].set(i.item_key, i.body);
  return by;
}

const AREAS = [...new Set(GAPS.map((g) => g.area))];
/** Everything the report says, in one object. It is saved as it is when the review is closed. */
function compose({ review, items, models, evidence, earlier = null, today }) {
  const by = grouped(items), facts = new Map(evidence.rows.map((r) => [r.key, r])), live = models.filter((m) => m.kind !== 'Rule' && isLive(m));
  const docs = [...DOCS.map((d) => ({ key: d.key, name: d.name, status: 'Asked', ...(by.document.get(d.key) || {}) })),
    ...[...by.document].filter(([k]) => !DOCS.some((d) => d.key === k)).map(([key, d]) => ({ key, ...d }))].map((d, i) => ({ ...d, no: `D${i + 1}` }));
  const no = new Map(docs.map((d) => [d.key, d.no]));
  const was = new Map((earlier?.requirements || []).map((r) => [r.key, r.rating]));
  const requirements = GAPS.map((g) => {
    const j = by.requirement.get(g.key) || {};
    const f = facts.get(g.key) || { lines: [], open: [] };
    return { key: g.key, area: g.area, paragraph: g.paragraph, ask: g.ask, rating: null, ...j, refs: (j.docs || []).map((d) => no.get(d)).filter(Boolean), record: { lines: f.lines, open: f.open.map((o) => ({ text: o.text, n: o.models.length })) }, before: was.get(g.key) || null };
  });
  const names = new Map(models.map((m) => [m.id, m]));
  const sample = [...by.sample].filter(([id]) => names.has(id)).map(([id, s]) => { const m = names.get(id); return { id, name: m.name, model_ref: m.model_ref, tier: m.tier, ...s }; }).sort((a, b) => a.model_ref.localeCompare(b.model_ref));
  const count = (list) => Object.fromEntries([...RATINGS, 'Not judged'].map((r) => [r, list.filter((x) => (x.rating || 'Not judged') === r).length]));
  const open = requirements.filter((r) => r.rating === 'Partly met' || r.rating === 'Not met');
  const sev = (r) => WHEN.indexOf(r.when) * 2 + (r.rating === 'Not met' ? 0 : 1);
  return {
    company: review.company, lead: review.lead, started_on: review.started_on, on: today, conclusion: review.conclusion,
    counts: { ...count(requirements), total: requirements.length }, areas: AREAS.map((area) => ({ area, ...count(requirements.filter((r) => r.area === area)) })),
    requirements, plan: open.sort((a, b) => sev(a) - sev(b)).map((r) => r.key), documents: docs, people: [...by.person].map(([key, p]) => ({ key, ...p })).sort((a, b) => a.on.localeCompare(b.on)), sample,
    inventory: { entries: models.length, live: live.length, high: live.filter((m) => m.tier === 'High').length },
    earlier: earlier ? { on: earlier.on, counts: earlier.counts } : null,
  };
}

/** What each judgement adds to the gap tracker. */
const toGaps = (snapshot) => snapshot.requirements.filter((r) => r.rating).map((r) => ({
  key: r.key, status: r.rating === 'Met' ? 'Done' : r.rating === 'Not applicable' ? 'Not applicable' : r.rating === 'Partly met' ? 'In progress' : 'Not started',
  owner: r.owner || null, due_on: r.due_on || null, evidence: r.rating === 'Met' ? r.seen : null,
  missing: r.rating === 'Met' ? null : r.rating === 'Not applicable' ? r.gap : `${r.gap}\nWhat to do: ${r.action}`.slice(0, 4000),
}));

module.exports = { DAYS, RATINGS, BASIS, WHEN, WHEN_SAY, DOC_STATUS, TEST_RESULT, KINDS, DOCS, PEOPLE, PEOPLE_NEEDED, TESTS, workingDays, daysBetween, movedDue, daysOff, suggestSample, item, left, grouped, compose, toGaps };

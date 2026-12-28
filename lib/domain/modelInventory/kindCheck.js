'use strict';
// lib/domain/modelInventory/kindCheck.js — "is this a model?": plain questions,
// what Halvor suggests from the answers, and why. A person chooses and may
// differ. The RBI asks for the decision and the reason (paragraph 7(3)); the
// questions and the controls below are our own way to get there. Pure functions.

const V = require('./validate');

const ANSWERS = ['yes', 'no', 'unsure'];
// key, the question, a short example or hint
const QUESTIONS = [
  ['estimates', 'Does it estimate something nobody knows for certain yet?', 'Such as the chance that a loan is not repaid, or that an application is a fraud.'],
  ['method', 'Does it use statistics, machine learning or AI?', 'A scorecard, a chatbot and a face match all do.'],
  ['past_data', 'Was it built from past data?', 'Someone looked at old loans or payments to set how it works.'],
  ['shifts', 'Would it work differently if it were built again on newer data?', null],
  ['fixed', 'Is it only a fixed limit or lookup that a person wrote down?', 'Such as "no loans under 21 years of age", or a table of rates.'],
  ['decision', 'Does it feed a decision about a customer, a price, provisions or a report?', null],
  ['harm', 'Would a wrong answer cost money or hurt a customer?', null],
].map(([key, ask, hint]) => ({ key, ask, hint }));

// What a sign of a model says, by itself and in a list.
const SIGNS = { estimates: 'it estimates something nobody knows for certain yet', method: 'it uses statistics, machine learning or AI', past_data: 'it was built from past data', shifts: 'it would work differently if it were built again on newer data' };
const OPEN = { estimates: 'whether it estimates something', method: 'whether it uses statistics, machine learning or AI', past_data: 'whether it was built from past data', shifts: 'whether it would change with newer data', fixed: 'whether it is only a fixed limit or lookup', decision: 'what it feeds', harm: 'what a wrong answer would do' };
const CONTROLS = [
  'Name an owner, and a person who approves the rule.',
  'Keep the rule in writing, with its date and version.',
  'Have a second person check each change before it is used.',
  'Try a few known cases after each change.',
  'Look once a year at whether the limits still fit.',
];

const join = (list) => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`);
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/** The answers a person gave: { value } with every question answered, or { error, field }. */
function readAnswers(b) {
  const value = {};
  for (const q of QUESTIONS) {
    const a = b && typeof b === 'object' && Object.hasOwn(b, q.key) ? b[q.key] : null;
    if (!ANSWERS.includes(a)) return { error: `Answer yes, no or not sure: ${q.ask}`, field: q.key };
    value[q.key] = a;
  }
  return { value };
}

/** What to put around it if it is a rule. Not knowing what a rule does is no reason to leave it without controls. */
const controlsFor = (a) => (a.decision !== 'no' || a.harm !== 'no' ? CONTROLS : []);

/** { suggested, reasons: [sentence], controls: [sentence], for when the person chooses Rule }. Answers that pull apart, or are not known, never give a firm suggestion. */
function suggest(a) {
  const yes = Object.keys(SIGNS).filter((k) => a[k] === 'yes'), open = Object.keys(SIGNS).filter((k) => a[k] === 'unsure');
  const built = a.past_data === 'yes' && a.shifts === 'yes', strong = a.method === 'yes' || a.estimates === 'yes' || built;
  const matters = a.decision === 'yes' || a.harm === 'yes', reasons = [];
  let suggested = 'Unsure';
  if (yes.length && a.fixed === 'yes') reasons.push(`Two answers do not fit together. You said that ${join(yes.map((k) => SIGNS[k]))}, and also that it is only a fixed limit or lookup.`, 'It may be two things, such as a score with a fixed limit behind it. If so, list them as two entries.');
  else if (strong) {
    suggested = 'Model';
    reasons.push(`${cap(join(yes.map((k) => SIGNS[k])))}.`, a.fixed === 'no' ? 'It is more than a fixed limit or lookup.' : 'You are not sure if part of it is a fixed limit. The rest is enough to treat it as a model.');
  } else if (yes.length) reasons.push(`${cap(join(yes.map((k) => SIGNS[k])))}. That alone does not make it a model.`, `Find out more from the person who built it${open.length ? `: ${join(open.map((k) => OPEN[k]))}` : ''}.`);
  else if (open.length) reasons.push(`You are not sure ${join(open.map((k) => OPEN[k]))}. Ask the person who built it.`);
  else if (a.fixed === 'yes') {
    suggested = 'Rule';
    reasons.push('It is a fixed limit or lookup that a person wrote down.', 'It estimates nothing, uses no statistics or AI, and was not built from past data.');
  } else reasons.push(a.fixed === 'unsure' ? 'Nothing you said makes it a model, but you are not sure that it is only a fixed limit or lookup.' : 'It is not a fixed limit or lookup, and nothing you said makes it a model. Ask the person who built it how it gets to its answer.');
  if (matters) reasons.push(`It matters: ${[a.decision === 'yes' && 'it feeds a decision about a customer, a price, provisions or a report', a.harm === 'yes' && 'a wrong answer would cost money or hurt a customer'].filter(Boolean).join(', and ')}.`);
  const unknown = ['decision', 'harm'].filter((k) => a[k] === 'unsure');
  if (unknown.length) reasons.push(`Still to find out: ${join(unknown.map((k) => OPEN[k]))}.`);
  return { suggested, reasons, controls: controlsFor(a) };
}

/** What a person signed: { value: { answers, suggested, chosen, reason, decided_by } } or { error, field }. */
function kindCheck(b) {
  const a = readAnswers(b?.answers);
  if (a.error) return a;
  const s = suggest(a.value), why = V.text(b.reason, 'Why you decided that', 4000, { required: true, long: true, explain: true }), by = V.text(b.decided_by, 'Your name', 300, { required: true });
  if (!['Model', 'Rule', 'Unsure'].includes(b.chosen)) return { error: 'Choose Model, Rule or Unsure.', field: 'chosen' };
  if (why.error) return { error: why.error, field: 'reason' };
  if (by.error) return { error: by.error, field: 'decided_by' };
  if (b.chosen !== s.suggested && why.value === s.reasons.join(' ')) return { error: `The answers point to ${s.suggested}. Say in your own words why you choose ${b.chosen}.`, field: 'reason' };
  return { value: { answers: a.value, suggested: s.suggested, chosen: b.chosen, reason: why.value, decided_by: by.value } };
}

/** The answers in one line, for the proof behind 7(3). */
const inWords = (answers) => QUESTIONS.filter((q) => answers[q.key]).map((q) => `${q.ask} ${{ yes: 'Yes', no: 'No', unsure: 'Not sure' }[answers[q.key]]}.`).join(' ');

module.exports = { ANSWERS, QUESTIONS, CONTROLS, readAnswers, controlsFor, suggest, kindCheck, inWords };

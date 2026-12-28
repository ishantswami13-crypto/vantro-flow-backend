'use strict';
// lib/domain/modelInventory/readiness.js — a short check of where a lender
// stands against the RBI model risk guidance. Fifteen questions, a plain result
// and what to do first. No score out of 100: the guidance gives no scale.

const { GAPS, RBI } = require('./catalog');

const ANSWERS = ['Yes', 'Partly', 'No', 'Not sure'];
const WHO = [
  { key: 'models', ask: 'About how many models, scores and automated decisions do you use?', options: ['Up to 10', '11 to 50', 'More than 50', 'Not sure'] },
  { key: 'vendors', ask: 'Do you use bureau scores or models from vendors?', options: ['Yes', 'No', 'Not sure'] },
  { key: 'ai', ask: 'Do you use AI, such as machine learning, chatbots or face match?', options: ['Yes', 'No', 'Not sure'] },
];
// In the order to fix them: first know what you have, then who answers for it, then check it.
const QUESTIONS = [
  { key: 'list', area: 'Inventory', gaps: ['full_list', 'model_or_rule'], ask: 'Do you have one list of every model you use, including vendor scores and spreadsheets that decide something?', todo: 'Make one list of every model, live and retired. Say what is a model and what is a fixed rule.' },
  { key: 'owners', area: 'Inventory', gaps: ['fields', 'responsibility'], ask: 'Does each model have a named owner, a stated use and a named person who approved it?', todo: 'Name an owner and an approver for each model, and write down what it is for.' },
  { key: 'tiers', area: 'Risk tier', gaps: ['tiering', 'tier_review'], ask: 'Is each model rated by how much harm it could do, and is the rating reviewed every year?', todo: 'Score each model, approve its tier, and set a yearly review.' },
  { key: 'policy', area: 'Governance', gaps: ['policy'], ask: 'Has your Board approved a model risk policy?', todo: 'Take a model risk policy to the Board: scope, risk appetite and how you set tiers.' },
  { key: 'committees', area: 'Governance', gaps: ['board_committee', 'senior_committee', 'three_lines'], ask: 'Does a committee approve high-risk models before they are used?', todo: 'Give a Board committee and a senior committee clear duties for models, and record what they approve.' },
  { key: 'validation', area: 'Validation', gaps: ['independent', 'validate'], ask: 'Is each model checked by someone who did not build it and does not own or use it?', todo: 'Have each model validated by independent people, starting with the high-risk ones.' },
  { key: 'findings', area: 'Validation', gaps: ['findings'], ask: 'Do problems found in a check get an owner and a date, and reach the committee within three months?', todo: 'Track each finding with an owner and a date, and report it within three months.' },
  { key: 'switch_off', area: 'Control', gaps: ['switch_off', 'fallbacks'], ask: 'Can you switch each model off, and do you know what takes over?', todo: 'Name who can switch each model off, write down the fallback, and run a drill.' },
  { key: 'monitoring', area: 'Control', gaps: ['monitor', 'drift'], ask: 'Do you check live models regularly for drift and weaker results?', todo: 'Compare recent scores with the sample each model was built on, at set times.' },
  { key: 'changes', area: 'Control', gaps: ['changes', 'go_live'], ask: 'Are changes to models approved first and logged with a version?', todo: 'Approve each change before it is made, and say which size of change needs a new validation.' },
  { key: 'documents', area: 'Inventory', gaps: ['documents'], ask: 'Is there enough written down for a new person to understand each model?', todo: 'Collect the documents for each model, high-risk ones first.' },
  { key: 'contracts', area: 'Vendor models', only: 'vendors', gaps: ['contracts', 'before_buying'], ask: 'Do vendor contracts give you documents, audit rights for you and the supervisor, a service that keeps running, and a way out?', todo: 'Compare each vendor contract with paragraph 45, and list what is missing.' },
  { key: 'black_box', area: 'Vendor models', only: 'vendors', gaps: ['black_box', 'concentration'], ask: 'Do you test vendor models yourself, even when they do not show how they work?', todo: 'Test vendor scores on your own results: benchmarks, back-testing or a challenger model.' },
  { key: 'fairness', area: 'AI', only: 'ai', gaps: ['bias', 'explain', 'no_harm'], ask: 'Do you test AI models for unfair results, and can you explain a decision to a customer?', todo: 'Test AI models for unfair results between customer groups, and set how explainable each must be.' },
  { key: 'tell', area: 'AI', only: 'ai', gaps: ['tell_customers', 'people'], ask: 'Are customers told when they deal with AI, and can they ask for a person?', todo: 'Tell customers when they deal with AI, and offer a person.' },
];

/** { value } or { error }. Every question that applies needs an answer. */
function check(b) {
  const out = {};
  for (const w of WHO) { if (!w.options.includes(b?.[w.key])) return { error: `Answer this one: ${w.ask}`, field: w.key }; out[w.key] = b[w.key]; }
  for (const q of asked(out)) { if (!ANSWERS.includes(b[q.key])) return { error: `Answer this one: ${q.ask}`, field: q.key }; out[q.key] = b[q.key]; }
  return { value: out };
}
const asked = (a) => QUESTIONS.filter((q) => !q.only || a[q.only] !== 'No');

function result(answers) {
  const rows = asked(answers).filter((q) => answers[q.key]).map((q) => ({
    key: q.key, area: q.area, ask: q.ask, answer: answers[q.key], todo: q.todo, gaps: q.gaps,
    paragraphs: [...new Set(q.gaps.flatMap((k) => GAPS.find((g) => g.key === k).paragraph.split(', ')))].sort((a, b) => parseFloat(a) - parseFloat(b)).join(', '),
  }));
  const n = (a) => rows.filter((r) => r.answer === a).length;
  return { rows, counts: { yes: n('Yes'), partly: n('Partly'), no: n('No'), unsure: n('Not sure'), total: rows.length }, first: rows.filter((r) => r.answer !== 'Yes').slice(0, 5) };
}

/** What each answer means for the gap tracker. A tracker line someone already worked on is left alone. */
function toGaps(answers) {
  return result(answers).rows.flatMap((r) => r.gaps.map((key) => ({
    key, status: r.answer === 'Yes' || r.answer === 'Partly' ? 'In progress' : 'Not started',
    missing: r.answer === 'Yes' ? 'Said to be in place in the readiness check. Add the evidence, then mark it done.' : r.todo,
  })));
}

module.exports = { ANSWERS, WHO, QUESTIONS, RBI, check, result, toGaps };

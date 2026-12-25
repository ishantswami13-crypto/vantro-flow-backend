'use strict';
// lib/domain/modelInventory/guide.js — how to carry out a full review: what to
// look at for each requirement, what is good enough for "Met", wording to start
// a fix from, the questions for each person, and the ten-day plan. This is our
// own method in our own words. The RBI's guidance sets no such tests.

const { GAPS } = require('./catalog');
const { PEOPLE, DAYS, workingDays } = require('./review');

// [what to look at, enough for "Met", what is usually missing, what to do, how soon]
const G = {
  applies: [['The type of NBFC licence, and its layer', 'A Board or management note that says the guidance applies'], 'A written note names the layer and says the guidance applies.', 'Nobody has written down that the guidance applies.', 'Record in a management note which layer the company is in and that the guidance applies.', 'First'],
  responsibility: [['Who answers for bureau scores and vendor scores', 'One vendor model: ask its owner what they would do if it went wrong'], 'Every bought model in the sample has an owner inside the company who accepts it.', 'Bought models have no owner inside the company.', 'Name an owner for each bought model and have each one accept it in writing.', 'First'],
  model_or_rule: [['Entries marked as rules, and the reason given', 'Two spreadsheets or rules that decide something and are not on the list'], 'Every entry says model or rule, with a reason, and rules that matter have an owner.', 'There is no written reason why some entries are treated as rules.', 'Decide for each entry whether it is a model or a rule, and write one line saying why.', 'Next'],
  full_list: [['The list, against vendor invoices and the loan journey step by step', 'Whether retired models are still on it'], 'You looked for a model that was missing and found none, and retired models are kept.', 'Models in use are missing from the list.', 'Walk through the loan journey with credit, fraud, collections and finance, and add every model found.', 'First'],
  fields: [['Fields that are empty in Halvor', 'Three entries against their documents'], 'All needed fields are filled for live models, and the ones you checked are right.', 'Needed facts are missing for some models.', 'Fill in the missing fields, the high-risk models first.', 'Next'],
  documents: [['Design documents of the sampled models', 'Whether a new person could explain the model from them alone', 'For AI: whether an old result can be repeated'], 'Each sampled model has documents that explain its data, method, limits and version.', 'Documents are missing, or do not match the version in use.', 'Write or update the documents for high-risk models, starting with purpose, data, method and limits.', 'Next'],
  tiering: [['The scoring method, and who approved it', 'One model: score it again yourself'], 'Every live model has a tier from a written method, and scoring one again gave the same tier.', 'Some models have no tier, or the method is not written down.', 'Score every live model with one method and have a named person approve each tier.', 'First'],
  tier_review: [['Dates of the last tier reviews', 'Minutes that show the Board committee saw them'], 'Every tier was reviewed in the last year and the Board committee saw the results.', 'Tiers have not been reviewed in the last year.', 'Review every tier and put the results on the next Board committee agenda.', 'Next'],
  independent: [['Who the validator reports to', 'Whether the validator built, owns or uses the model'], 'For each sampled model the validator has no part in building, owning or using it.', 'Some models were checked by the people who built or use them.', 'Name a validator outside the building and using teams, or bring in an outside one.', 'First'],
  validate: [['Validation reports of the sampled models, and their dates', 'What happened after the last big change'], 'Each sampled model has a complete validation in date, or an approved exception with an end date.', 'Live models have no validation, or an old one.', 'Validate the high-risk models first. Approve an exception with an end date for any that must wait.', 'First'],
  findings: [['The list of findings with owners and dates', 'When the committee saw the last results'], 'Findings have an owner and a date, and results reached the committee within three months.', 'Findings are not tracked, or did not reach the committee in time.', 'Keep one list of findings and report each validation to the committee within three months.', 'Next'],
  go_live: [['Sign-offs for the last two models that went live', 'Results from the first weeks of live use'], 'Risk, technology and security signed before go-live, and someone checked the first live results.', 'Models went live without sign-off from security or technology.', 'Use one go-live checklist signed by risk, technology and security.', 'Next'],
  monitor: [['The latest monitoring report, and who read it', 'Whether bought models are included'], 'Every live model you sampled was checked in the last quarter, bought ones included.', 'Some live models are not monitored.', 'Set measures, limits and a person for each live model, and check high-risk models every quarter.', 'First'],
  changes: [['The log of changes', 'The version in use against the version approved'], 'Changes are approved before they are made, and a written measure says when to validate again.', 'Changes are made without approval, or there is no measure of a big change.', 'Keep a log of versions with approvals, and write down what counts as a big change.', 'Next'],
  fallbacks: [['The fallback for each sampled model', 'When it was last tried'], 'Each sampled model has a written fallback that was tried.', 'There is no plan for what takes over when a model fails.', 'Write a fallback for each live model and try it for the high-risk ones.', 'First'],
  policy: [['The policy, and the Board minute that approved it', 'Whether it covers bought models, risk appetite and how tiers are set'], 'The Board approved a policy that covers all models, risk appetite and tiers.', 'There is no Board-approved model risk policy.', 'Finish the draft policy from this review and take it to the next Board meeting.', 'First'],
  board_committee: [['The terms of the committee', 'Its last two minutes, for risk indicators and validations'], 'Minutes show the committee approved the indicators and looked at tiers and high-risk validations.', 'No Board committee looks after models yet.', 'Add model risk to the terms of a Board committee and give it a report each quarter.', 'First'],
  senior_committee: [['Terms and members', 'Approvals of high-risk and generative AI models'], 'The committee approved the high-risk and generative AI models in use, and every exception.', 'High-risk models were approved by one team alone.', 'Set up a senior committee and take each high-risk model, generative AI model and exception to it.', 'First'],
  three_lines: [['The organisation chart', 'The last internal audit that covered models'], 'Building, checking and auditing are three separate groups, and models are in the audit plan.', 'The same people build and check models, or audit does not cover them.', 'Separate the three roles on paper, and add models to the yearly audit plan.', 'Next'],
  no_harm: [['Complaints that name a decision, a price or a refusal', 'What happened to three of them'], 'Complaints about models are recorded as such and answered through the grievance process.', 'Complaints about models cannot be told apart from others.', 'Add a "model decision" reason to the complaints form and review these each quarter.', 'Next'],
  black_box: [['Your own tests of one model whose vendor will not explain it'], 'Each such model was tested another way, with results on file.', 'Vendor models are trusted without a test.', 'Compare past vendor scores with what customers did, and repeat it every year.', 'Next'],
  before_buying: [['The file from the last model that was bought'], 'The file shows checks of the vendor, of fit with your customers, and of the fallback, all before signing.', 'Models are bought without a check of fit or fallback.', 'Use one buying checklist for models: vendor, fit with your customers, fallback, exit.', 'Next'],
  contracts: [['Clauses on documents, audit by you and by the supervisor, notice of changes, and exit'], 'Every live vendor contract in the sample has all of these.', 'Vendor contracts lack audit rights or a way out.', 'Ask each vendor for an addendum on documents, audit rights, notice of changes and exit.', 'Next'],
  concentration: [['How many live models come from each vendor', 'How you learn that a vendor changed a model'], 'There is a limit per vendor, and vendor changes trigger a test.', 'Nobody watches how much depends on one vendor.', 'Set a limit per vendor and test again whenever a vendor changes a model.', 'Later'],
  ai_types: [['Where staff and vendors use AI, chat tools included', 'The AI policy'], 'Types of AI are defined in writing and each AI model has a type and matching controls.', 'Use of AI is not listed or defined.', 'Write down the types of AI in use and the controls for each.', 'Next'],
  explain: [['The level of explanation set for each AI model', 'One refused loan: ask for the reasons'], 'A level is set for each AI model, and staff could explain the decision you picked.', 'Staff cannot explain why the model refused a customer.', 'Set the level of explanation per AI model, and keep the main reasons for each decision.', 'Next'],
  bias: [['Results by customer group, such as gender, age and region', 'What was done about differences'], 'Results were compared between groups in the last year, and differences were dealt with.', 'Nobody has compared results between customer groups.', 'Compare approvals and errors between customer groups, and record what you will do about differences.', 'First'],
  drift: [['Recent results against the sample the model was built on', 'For chat tools: made-up answers found'], 'Limits are set, recent results are inside them, and someone acts when they are not.', 'Nobody compares recent results with the original ones.', 'Run a performance check each quarter and record a finding when a limit is passed.', 'Next'],
  stress: [['The last stress test or red team exercise', 'The last test of switching off'], 'AI models were tested under stress, and switching off was tried and worked.', 'AI models were never tested under stress.', 'Plan one stress test and one switch-off test for each high-risk AI model.', 'Next'],
  self_changing: [['Whether any model learns or updates by itself, vendor models included'], 'Each such model has tighter limits and more frequent checks, or there are none and you confirmed it.', 'Nobody knows whether vendor models update themselves.', 'Ask every vendor in writing whether the model changes by itself, and set tighter limits if so.', 'Next'],
  protect: [['Security tests that cover prompt injection, bad training data and leaks', 'What staff may paste into AI tools'], 'AI systems were tested for these in the last year, and problems were fixed.', 'Security tests do not cover AI.', 'Add prompt injection, data poisoning and leaks to the next security test.', 'Next'],
  agents: [['Any AI that takes actions by itself', 'Its access rights, and the log of its actions'], 'Each agent has written limits, the least access it needs, and a log of actions.', 'An AI agent has more access than it needs, or no log.', 'Write what each agent may do, cut its access to that, and record each action.', 'First'],
  tell_customers: [['The first message of a chatbot or voice call', 'What happens when a customer asks for a person'], 'You tried it: the customer is told it is AI and can reach a person.', 'Customers are not told they are dealing with AI.', 'Add a first line that says it is AI and what it cannot do, and offer a person.', 'First'],
  switch_off: [['Who may switch off each AI model, and how', 'Whether that person knows it'], 'Each AI model has a named person and a way to stop it, and it was tried.', 'Nobody is named to switch the AI models off.', 'Name a person and a deputy for each AI model, write the steps, and try them once.', 'First'],
  people: [['Training records', 'Overrides, incidents and near misses in the last six months'], 'Trained staff overrule results when needed, and someone reviews overrides and incidents.', 'Overrides and incidents are not reviewed.', 'Train the people who use model results, and review overrides and incidents each quarter.', 'Next'],
};
const GUIDE = Object.fromEntries(GAPS.map(({ key }) => { const [look, met, gap, action, when] = G[key]; return [key, { look, met, gap, action, when }]; }));

// Open questions, so that people tell what happens and not what the policy says.
const Q = [
  [['Who can say no to a new model, and when did that last happen?', ['senior_committee', 'policy']], ['How much model risk is the company willing to take, and where is that written?', ['policy', 'board_committee']], ['What did the Board or its committee last ask about models?', ['board_committee', 'tier_review']], ['Which model worries you most, and why?', ['tiering', 'findings']], ['How do you know that the list of models is complete, and that its facts are right?', ['full_list', 'model_or_rule', 'fields']], ['Which staff have been trained to question a model?', ['people']]],
  [['Walk me through one loan, from application to payout. Where does a score or a rule decide something?', ['full_list', 'model_or_rule']], ['When does your team overrule the score, and who looks at that afterwards?', ['people']], ['What do you do on a day when the score does not arrive?', ['fallbacks', 'switch_off']], ['How do you explain a refusal to a customer?', ['explain', 'no_harm']], ['Have you compared approvals between groups of customers?', ['bias']]],
  [['Tell me about the last change you made to a live model. Who approved it?', ['changes']], ['Could a new person rebuild the model from your documents?', ['documents']], ['What would tell you that a model is getting worse?', ['monitor', 'drift']], ['Does any model update by itself?', ['self_changing']], ['Who checks your work before it goes live?', ['independent', 'go_live']]],
  [['Which models have you checked in the last year, and how did you choose them?', ['validate', 'tiering']], ['Who do you report to? Did you build or use any model you checked?', ['independent', 'three_lines']], ['Tell me about the last problem you found. What happened to it?', ['findings']], ['How do you test a vendor model that you cannot see inside?', ['black_box']], ['Have you tested any AI model under stress?', ['stress']]],
  [['Which AI tools do staff use, including free ones?', ['ai_types', 'protect']], ['How would you stop a model at eleven at night? Who would call you?', ['switch_off', 'fallbacks']], ['What did your last security test say about AI?', ['protect']], ['Does any software act by itself, such as sending messages or changing records? What access does it have?', ['agents']], ['How do you learn that a vendor changed its model?', ['concentration', 'changes']]],
  [['When did you last audit models, and what did you find?', ['three_lines']], ['Is anyone both building and checking the same model?', ['independent', 'three_lines']], ['Which findings are past their date?', ['findings']], ['Did you look at vendor contracts for the right to audit?', ['contracts']]],
  [['Which layer is the company in, and who decided how the guidance applies?', ['applies']], ['Which Board papers mention models in the last year?', ['policy', 'board_committee']], ['Who signs contracts with model vendors, and who reads them first?', ['contracts', 'before_buying']], ['Who inside the company answers for a credit bureau score?', ['responsibility']], ['Do complaints reach the Board, and could you tell which ones are about a model?', ['no_harm', 'tell_customers']]],
];
const QUESTIONS = PEOPLE.map((role, i) => ({ role, questions: Q[i].map(([ask, about]) => ({ ask, about })) }));

// Days are for a ten-day review. A longer or shorter one keeps the same shares.
const STEPS = [
  ['documents', 3, 'Every document received, or marked as missing'],
  ['people', 5, 'At least three people interviewed'],
  ['sample', 6, 'Sample of models tested'],
  ['requirements', 8, `All ${GAPS.length} requirements judged`],
  ['report', 9, 'Conclusion written, and sent for checking'],
  ['check', 10, 'Checked by a second person and closed'],
];

const weekday = (iso) => new Date(`${iso}T00:00:00Z`).getUTCDay() % 6 !== 0;
/** Working days after `from`, up to and including `to`. */
function daysBetween(from, to) {
  let n = 0;
  for (let d = from; d < to && n < 1000;) { d = new Date(Date.parse(`${d}T00:00:00Z`) + 86400000).toISOString().slice(0, 10); if (weekday(d)) n++; }
  return n;
}

/** Where a review stands against its dates. `left` is what review.left() returned. */
function plan({ review, left, today }) {
  const total = Math.max(1, daysBetween(review.started_on, review.due_on)), open = new Set(left.map((l) => l.part));
  const steps = STEPS.map(([key, at, name]) => {
    const due = at === DAYS ? review.due_on : workingDays(review.started_on, Math.max(1, Math.round((at / DAYS) * total)));
    const done = key === 'check' ? review.stage === 'Final' : key === 'report' ? review.stage !== 'Open' : !open.has(key);
    const due_on = due > review.due_on ? review.due_on : due;
    return { key, name, due_on, state: done ? 'Done' : due_on < today ? 'Late' : 'To do' };
  });
  return { day: Math.min(daysBetween(review.started_on, today), 999), days: total, steps };
}

module.exports = { GUIDE, QUESTIONS, STEPS, plan, daysBetween };

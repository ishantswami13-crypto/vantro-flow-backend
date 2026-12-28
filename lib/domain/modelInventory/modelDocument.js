'use strict';
// lib/domain/modelInventory/modelDocument.js — the document that the guidance
// asks for on each model (paragraphs 23 and 52), as a Word file. Halvor fills
// in what is on record. What only the lender's team can know stays a blank in
// [square brackets], which Word shows in yellow. Nothing is guessed.

const { docx, el, fromRecord } = require('./docx');
const { whatFailed, actsAlone } = require('./logic');
const { day } = require('./pdfKit');
const { FACTORS } = require('./catalog');
const { inWords } = require('./incidents');
const { CLAIMS } = require('./proof');
const { readCodes } = require('./reasonCodes');
const { otherTests, coversVersion } = require('./lifecycle');
const { isEcl } = require('./validationPlan');

const known = (v) => (v && v !== 'Not public' ? v : null);
const pct = (x) => `${Math.round(x * 1000) / 10}%`;
const or = (v, blank) => known(v) || `[${blank}]`;
const list = (rows) => el.table(['', 'On record'], rows, [2.6, 5.4]);
const STATE = { Over: 'Outside its limits', Watch: 'Worth watching', Within: 'Within its limits' };

/** The parts that depend on what kind of model it is: [data, method, how a result is explained]. */
function blanks(m) {
  const bought = m.source === 'Vendor' || m.source === 'In-house on a vendor model';
  const vendor = bought ? ['What the vendor has told us about the method, and where that is kept: [Text]', 'What the vendor will not tell us, and how we tested the model without it: [Text]'] : [];
  if (m.model_type === 'Generative AI' || actsAlone(m)) return [
    ['What it may read to answer: [Documents, systems or web pages]', 'Customer data it can see, and why it needs it: [Text]', 'Where questions and answers are kept, and for how long: [Place and months]'],
    [...vendor, ...(m.claims?.built_on ? [] : ['The language model under it, with its exact version: [Name and version]']), 'The instructions it is given, and where each version is kept: [Place]', ...(actsAlone(m) && !m.claims?.agent ? ['What it may do by itself, and what needs a person first: [List]', 'The access it has, and who reviews that access: [Text]'] : []), 'What it must refuse to answer or do: [List]', 'How made-up answers are found and limited: [Text]'],
    ['How staff can see what an answer was based on: [Text]', 'What a customer is told when they ask why: [Text]'],
  ];
  if (m.model_type === 'Vision or biometric') return [
    ['Images or recordings used to build and test it, with numbers and dates: [Text]', 'Groups of people that are few in that data: [Text]', 'The consent it relies on: [Text]'],
    [...vendor, 'What it compares or looks for: [Text]', 'The cut-off for a match, and why it was chosen: [Number and reason]', 'How often it is wrong in each direction: [Two shares, with the test they come from]'],
    ['What happens to a customer whom it does not recognise: [Text]'],
  ];
  if (isEcl(m)) return [
    ['The loans it covers, and what is left out: [Products and dates]', 'How the loan book behind it is agreed with the accounts: [Text]', 'The history behind the chance of default and the loss after it: [Years and products]', 'Known problems with the data: [Text]'],
    [...vendor, 'What counts as default: [For example: 90 days past due, or unlikely to pay]', 'What moves a loan to stage 2, and back: [Days past due and other signs]', 'The chance of default: [Method, for 12 months and for the whole life]', 'The loss given default, and the amount owed at default: [Method and numbers]', 'The economic scenarios, and the weight of each: [List, and who decides]', 'Amounts added or taken away by hand: [Each with its reason, name and date]', 'What it assumes, and when that would no longer hold: [Text]'],
    ['How a change in the provision from one quarter to the next is explained: [Text]'],
  ];
  return [
    ['The sample it was built on: [Dates, number of rows, and products]', 'What it predicts, in exact words: [For example: 90 days late within 12 months]', 'What was left out of the data, and why: [Text]', 'Known problems with the data: [Text]', 'Personal data it uses, and why it is needed: [Text]', 'People who were refused have no outcome. How that was allowed for, or why it was not needed: [Text]'],
    [...vendor, 'The method: [For example: logistic regression, or gradient boosted trees]', 'The inputs that matter most, in order: [List]', 'Inputs that were tried and dropped, and why: [Text]', 'What it assumes, and when that would no longer hold: [Text]', 'The cut-offs used with it, and who set them: [Numbers and names]'],
    ['How staff see the main reasons for a result: [Text]', 'What a customer is told when the answer is no: [Text]'],
  ];
}

/** Every test that Halvor holds, newest of each kind: [test, data up to, result]. */
function tests(m) {
  const l = m.life, v = l.validations[0], c = l.checks.find((x) => !x.is_reference), against = c && l.checks.find((x) => x.id === c.reference_id);
  // A test of a version that is no longer in use says nothing about this one.
  const old = (version) => (version && m.version && !coversVersion(m, { version }) ? ` This was version ${version}. Version ${m.version} is in use now.` : '');
  return [
    ...(v ? [[`Validation by ${v.validator}${v.independent ? '' : ', not independent'}`, day(v.finished_on), `${v.outcome}. ${v.summary}${old(v.version)}`]] : []),
    ...(c ? [[`Performance: ${c.label}${against ? `, against "${against.label}" with data up to ${day(against.data_to)}` : ''}`, day(c.data_to), `${STATE[c.state]}. ${c.result.reasons.join(' ')}`.trim() + old(c.result.source?.version)]] : []),
    ...otherTests(l).map((t) => [t.what, day(t.data_to), t.text]),
    ...(m.last_switch_test || m.last_switch_test_on ? [['Switching it off', day(m.last_switch_test?.on || m.last_switch_test_on), m.last_switch_test && m.last_switch_test.result !== 'Pass' ? `${m.last_switch_test.result === 'Partly' ? 'Passed only in part' : 'Did not pass'}: ${whatFailed(m.last_switch_test)}.${m.last_switch_test_on ? ` It last passed on ${day(m.last_switch_test_on)}.` : ' It never passed.'}` : 'Passed']] : []),
  ];
}

/** What somebody wrote down on the Proof tab, with its name in front. */
const older = (m, k) => (m.claims[k].model_version && m.claims[k].model_version !== m.version ? ` This was written for version ${m.claims[k].model_version}, not for ${m.version ? `version ${m.version}, which is in use now` : 'this one'}.` : '');
const say = (m, k) => (m.claims?.[k] ? [el.text(`${CLAIMS[k].name}. ${CLAIMS[k].say(m.claims[k].detail)}${older(m, k)}`)] : []);

/** data: { organisation, today, model, demo } → { buf, blanks: how many parts are left to fill in } */
function modelDocument({ organisation, today, model, demo }) {
  const m = fromRecord(model);
  const [data, method, reasons] = blanks(m), done = tests(m), ai = !!m.model_type && m.model_type !== 'Statistical', vint = [...m.life.checks].filter((c) => !c.is_reference).sort((a, b) => b.data_to.localeCompare(a.data_to)).find((c) => c.result.vintage?.rows.length), said = (i) => FACTORS[i].levels[m.scores[i] - 1];
  const open = m.life.findings.filter((f) => f.status !== 'Fixed'), made = m.life.changes.filter((c) => c.status === 'Made'), ahead = m.life.changes.filter((c) => c.status === 'Asked' || c.status === 'Approved');
  const ref = m.life.checks.find((c) => c.is_reference), limits = ref?.limits || null, checked = m.life.checks.find((c) => !c.is_reference);
  const body = [
    el.h1('1. At a glance'),
    list([
      ['Model', `${m.name} (${m.model_ref})`], ['Version', or(m.version, 'Version')], ['Status', m.status], ['Business area', or(m.business_area, 'Business area')], ['Type', or(m.model_type, 'Type of model')],
      ['Where it came from', [or(m.source, 'Built here or bought'), known(m.vendor)].filter(Boolean).join(', ')], ['Risk tier', m.tier === 'Not scored' ? '[Score it in Halvor first]' : `${m.tier}${m.tier_approved && m.decision ? `, approved by ${m.decision.decided_by} on ${day(m.decision.decided_on)}` : ', not approved yet'}`],
      ['Owner', or(m.owner, 'Name')], ['Developer', or(m.developer, 'Name')], ['Validator', or(m.validator, 'Name')], ['Approver', or(m.approver, 'Name')], ['In use since', m.commissioned_on ? day(m.commissioned_on) : '[Date]'],
    ]),
    el.h1('2. What it is for'),
    el.text(or(m.intended_use, 'What it is for, and what it must not be used for')),
    ...(m.scores ? [el.lead('From the risk score:'), el.bullets([`Its role: ${said(0).charAt(0).toLowerCase()}${said(0).slice(1)}.`, `Money at stake: ${said(1).charAt(0).toLowerCase()}${said(1).slice(1)}.`, `Effect on customers: ${said(2).charAt(0).toLowerCase()}${said(2).slice(1)}.`])] : []),
    ...(known(m.used_for) ? [el.text(`Products and partners it works for: ${m.used_for}`)] : []),
    el.text('Who uses the result, and at which step: [Teams and step]'),
    el.text('Why it was wanted, and what was weighed against it, such as new risks, unfair results and cost: [Text]'),
    el.h1('3. The data'),
    el.text(`Takes input from: ${or(m.inputs_from, 'Systems and models')}`), el.bullets(data), ...say(m, 'data_place'),
    el.h1('4. How it works'),
    ...say(m, 'built_on'),
    el.bullets(method), ...say(m, 'agent'), ...(m.claims?.agent && !m.claims.agent.detail.reviewed_on ? [el.text('The last review of its access: [Date, person and result]')] : []),
    el.h1('5. Explaining a result'),
    ...(m.claims?.explain ? [el.text(`${CLAIMS.explain.say(m.claims.explain.detail)}${older(m, 'explain')}`)] : []),
    el.bullets(reasons),
    ...(m.claims?.reasons ? [el.lead(`The reasons a customer is given, ${m.claims.reasons.model_version && m.claims.reasons.model_version !== m.version ? `written for version ${m.claims.reasons.model_version}, not for this one` : 'in the words they see'}:`), el.table(['Code', 'Words'], (readCodes(m.claims.reasons.detail.codes).codes || []).map((c) => [c.code, c.words]), [1.4, 7])] : []),
    ...(m.customer_facing === 'Yes' && ai ? [el.text(m.customers_told === 'Yes' ? 'Customers are told that it is AI, and are offered a person.' : 'How customers are told that it is AI, and offered a person: [Not in place yet. Describe the plan]')] : []),
    el.h1('6. What was tested'),
    ...(done.length ? [el.text('From the record in Halvor, the newest of each kind.'), el.table(['Test', 'Date or data up to', 'Result'], done, [2.4, 1.5, 4.6])] : [el.text('Halvor holds no test of this model. [Describe the tests that were done, with dates and results]')]),
    ...((v) => (v?.rows.length ? [el.lead(`Went bad, by when the loan was given. Data up to ${day(vint.data_to)}:`), el.table(['Loans given', 'Loans', ...v.ages.map((a) => `Bad within ${a} months`)], v.rows.map((r) => [r.name, r.loans.toLocaleString('en-IN'), ...r.bad.map((b) => (b === null ? 'Too young' : `${(b * 100).toFixed(1)}%`))]), [3, 1.4, ...v.ages.map(() => 1.6)])] : []))(vint?.result.vintage),
    ...say(m, 'stress'),
    el.text('Tests done elsewhere, and where the results are kept: [Text, or "none"]'),
    el.h1('7. Known limits'),
    ...(open.length ? [el.table(['Finding', 'State', 'Owner and date'], open.map((f) => [`${f.title}${f.detail ? `\n${f.detail}` : ''}`, `${f.severity}. ${f.status}`, [f.owner || '[Name]', f.due_on ? day(f.due_on) : f.status === 'Open' ? '[Date]' : ''].filter(Boolean).join(', ')]), [5, 1.6, 2.2])] : [el.text('No finding is open in Halvor.')]),
    ...(m.life.incidents.length ? [el.lead('What went wrong with it before:'), el.table(['Noticed', 'What happened', 'What came of it'], m.life.incidents.filter((i) => i.state !== 'Mistake').slice(0, 10).map((i) => [day(i.noticed_on), `${i.title}\n${i.kind}`, inWords(i)]), [1.4, 3.2, 4.2])] : []),
    el.text('Customers, products or times for which it should not be trusted: [Text]'),
    el.h1('8. In daily use'),
    ...(limits ? [el.text(`${checked && checked.reference_id !== ref.id ? 'From the next check on, its' : 'Its'} scores are compared with "${ref.label}", with data up to ${day(ref.data_to)}. Watch from a shift (PSI) of ${limits.psiWatch}, limit ${limits.psiOver}. Largest allowed fall in Gini: ${limits.giniDrop}.`)] : [el.text('What is watched, and the limits: [Measures and limits]')]),
    el.bullets([...(m.life.overrides[0] ? [`Staff may decide against it. The limit for that is ${pct(Number(m.life.overrides[0].most))} of decisions.`] : ['When staff may decide against it, and how they write down why: [Text]']), 'How often it is checked, and by whom: [Months and name]', `Next validation: ${m.next_validation_on ? day(m.next_validation_on) : '[Date]'}`]),
    el.text(`Feeds into: ${or(m.feeds_into, 'Systems and models')}`),
    el.h1('9. Repeating a result'),
    el.text(ai ? 'The guidance asks for enough to trace and repeat the results of AI (paragraph 52).' : 'A new person should be able to get the same result from the same data.'),
    el.bullets(['Where the code or settings of this version are kept: [Place]', 'Where a copy of the data it was built on is kept: [Place]', 'How one past result can be looked up and repeated: [Steps]']),
    el.h1('10. Versions and changes'),
    made.length ? el.table(['Made on', 'What changed', 'Version', 'Approved by'], made.map((c) => [day(c.made_on), c.what, `${c.version_before || 'not set'} to ${c.version_after}`, `${c.decided_by || '[Name]'}${c.already_on ? `, on ${day(c.decided_on)}, after it was made` : ''}`]), [1.4, 4.4, 1.5, 1.7]) : el.text(`No change ${ahead.length ? 'was made yet, going by the record in Halvor' : 'is on record in Halvor'}. Earlier versions: [List, or "none"]`),
    ...(ahead.length ? [el.lead('Asked for, and not made yet:'), el.table(['Change', 'Size', 'Where it stands'], ahead.map((c) => [c.what, c.size, c.status === 'Asked' ? 'Waits for approval' : `Approved by ${c.decided_by || 'a person not named'}`]), [5.2, 1.2, 2.6])] : []),
    el.h1('11. If it has to stop'),
    list([['What takes over', or(m.fallback, 'What staff do instead')], ['Who may switch it off', or(m.switch_off_by, 'Name')]]),
    ...say(m, 'exit_plan'), ...say(m, 'training'),
    el.h1('12. Read and agreed'),
    el.table(['Role', 'Name', 'Date'], [['Developer', or(m.developer, 'Name'), '[Date]'], ['Owner', or(m.owner, 'Name'), '[Date]'], ['Validator', or(m.validator, 'Name'), '[Date]']], [3, 4, 2]),
  ];
  const left = (body.join('').match(/<w:highlight /g) || []).length;
  return {
    blanks: left,
    buf: docx({ footer: `${organisation}. ${m.model_ref}, model document. Draft of ${day(today)}.`, body: [
      el.title(m.name), el.soft(`Model document. ${organisation}. Draft of ${day(today)}.${demo ? ' This lender is made up.' : ''}`),
      el.text(`Halvor wrote this draft from the record. ${left === 1 ? '1 part is' : `${left} parts are`} marked in yellow for the people who know the model. Fill those in, check the rest, and keep the file with the version it describes.`),
      ...body,
    ] }),
  };
}

module.exports = { modelDocument, tests };

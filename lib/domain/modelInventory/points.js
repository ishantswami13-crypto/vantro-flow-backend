'use strict';
// lib/domain/modelInventory/points.js — for one model, which points of the RBI
// guidance its record does not answer yet. Only points that belong to a single
// model are here; those about the whole company are in the gap tracker. A
// missing point means that nothing is on record, not that a rule was broken.
// Pure functions. Paragraphs checked against the RBI's text of 3 December 2026.

const { isLive, actsAlone, outsideServices } = require('./logic');
const { backed, contractEnded, claimOf, canRefuse, canHarm, chases, filesOf, CLAIMS, olderVersion } = require('./proof');
const { todayIST, addMonths } = require('./logic');

const isAi = (m) => !!m.model_type && m.model_type !== 'Statistical';
const bought = (m) => m.source === 'Vendor' || m.source === 'In-house on a vendor model';
/** Language models are built on one that somebody else published, whoever finished them. */
const onBase = (m) => ['Generative AI', 'Agentic AI'].includes(m.model_type) || !!claimOf(m, 'built_on');
const blank = (m, k) => !m[k] || m[k] === 'Not public';
/** A language model or an AI of another type may have been given the power to act, and nobody said. */
const mayAct = (m) => (m.model_type === 'Generative AI' || m.model_type === 'Other AI') && blank(m, 'acts_alone');
/** Whether it sets what a customer pays, going by its name and its use. */
const setsPrice = (m) => /\b(pric(e|es|ing)|interest rates?|rate of interest|risk premium)\b/i.test(`${m.name || ''}. ${m.intended_use || ''}`);
/** Paragraph 49(3) is about AI, and unfair treatment can come from any model that can refuse or harm a customer. */
const needsFairness = (m) => isAi(m) || canHarm(m);

// What a point lacks is { text, field } when one field of the record answers
// it, or { text, at } when it is done on a tab of the model's page.
const f = (text, field) => ({ text, field });
const at = (text, tab) => ({ text, at: tab });
const lacksOf = (m, pairs) => pairs.filter(([item]) => m.missing.includes(item)).map(([, text, field]) => f(text, field));
const flagged = (m, tab, pairs) => pairs.filter(([check]) => m.attention.includes(check)).map(([, text]) => at(text, tab));

/** What a claim still lacks: one line when nothing is written down, else each part. */
const parts = (m, k, none) => { const c = claimOf(m, k); return c ? [...(olderVersion(m, k) ? [at(`The same for version ${m.version}: what is on record was written for ${olderVersion(m, k)}`, 'proof')] : []), ...CLAIMS[k].lacks(c.detail, todayIST()).map((x) => at(x, 'proof'))] : [at(none, 'proof')]; };

// key, paragraph, what the guidance asks (in our words), who it applies to, what is missing
const POINTS = [
  ['listed', '20', 'It is on the list of models before anyone uses it.', () => true, () => []],
  ['model_or_rule', '7(3)', 'You decided if it is a model or a fixed rule, and wrote down why.', () => true, (m) => [
    ...(m.kind === 'Unsure' ? [f('Decide if it is a model or a fixed rule', 'kind')] : []),
    ...lacksOf(m, [['Model or rule', 'Decide if it is a model or a fixed rule', 'kind'], ['Why decided', 'Why you decided that', 'kind_reason']])]],
  ['people', '21', 'Its owner, developer, validator and approver are named.', () => true, (m) => lacksOf(m, [['Owner', 'Owner', 'owner'], ['Developer', 'Developer', 'developer'], ['Validator', 'Validator', 'validator'], ['Approver', 'Approver', 'approver']])],
  ['details', '21', 'Its intended use, dates, links to other models and past findings are recorded.', () => true, (m) => lacksOf(m, [['Intended use', 'Intended use', 'intended_use'], ['Date commissioned', 'Date commissioned', 'commissioned_on'],
    ['Takes input from', 'Takes input from', 'inputs_from'], ['Feeds into', 'Feeds into', 'feeds_into'], ['Past findings', 'Past findings', 'past_findings']]).concat(m.missing.includes('Next review date') ? [f('Date it was last validated, which sets the next review', 'last_validated_on')] : [])],
  ['tier', '17, 19', 'It has a risk tier that your risk team approved.', (m) => m.kind !== 'Rule', (m) => [
    ...(m.tier === 'Not scored' ? [at('Risk tier', 'overview')] : []),
    ...flagged(m, 'overview', [['Tier not approved by the risk team', 'Approval of the risk tier'], ['Tier review overdue', 'Yearly review of the tier, which is overdue'], ['Risk tier to look at again', 'A new look at the tier, because something changed since it was approved']])]],
  ['validated', '28, 30', 'Independent people validated it before use, and again when due.', (m) => m.kind !== 'Rule', (m) => [
    ...flagged(m, 'validation', [['Validator is not independent', 'A validator who does not build or own it'], ['Validation date is in the future', 'A true date for the last validation: the one on record is in the future'], ['Validation overdue', 'A new validation, which is overdue'], ['Not validated since a big change', 'A validation after the last big change'], ['This version was not validated', 'A validation of the version in use'], ['Not fit for use, but live', 'An answer to the last validation, which found it not fit for use']]),
    ...(m.life?.validations.length ? [] : m.last_validated_on ? [at('The validation itself: only its date was typed in', 'validation')] : [at('A validation on record', 'validation')])]],
  ['findings', '31, 32', 'Findings are fixed on time, and validations reach the committee within three months.', (m) => m.kind !== 'Rule', (m) => flagged(m, 'validation', [['Finding overdue', 'An answer to a finding that is overdue'], ['Validation not reported in time', 'A report of the validation to the committee, which is late']])],
  ['approved', '12, 13', 'The right people approved it before it was used, and still do as it is now.', (m) => m.kind !== 'Rule' && isLive(m), (m) => flagged(m, 'overview', [['Live without approval', 'An approval to be live'], ['Changed since approval', 'A new approval, because it changed since the last one'], ['Exception has no end date', 'An end date for its exception'], ['Exception has ended', 'A new decision, because its exception has ended']])],
  ['monitored', '36', 'Its results are checked while it is in use.', (m) => m.kind !== 'Rule' && isLive(m), (m) => (m.signals?.check ? flagged(m, 'performance', [['Performance outside its limits', 'An answer to its last check, which was outside the limits'], ['Performance check overdue', 'A new check: the last one is older than your settings allow'], ['Performance to watch', 'A look at its last check, which needs watching']]) : [at('A performance check on record', 'performance')])],
  ['changed', '37 to 40', 'Changes to it are approved before they are made.', (m) => m.kind !== 'Rule', (m) => flagged(m, 'changes', [['Change waiting for approval', 'A decision on a change that waits for approval'], ['Change made before it was approved', 'A decision on a change that was already made']])],
  ['fallback', '41', 'You know what takes over when it fails or is retired.', (m) => m.kind !== 'Rule', (m) => (blank(m, 'fallback') ? [f('What takes over when it is off', 'fallback')] : !claimOf(m, 'fallback') ? [at('Who runs that by hand, and when it was last tried', 'proof')] : claimOf(m, 'fallback').detail.tried_on || m.switch_proved ? [] : [at('When that was last tried', 'proof')])],
  ['contract', '45', 'The contract gives you documents, audit rights, a service that keeps running and a way out.', (m) => m.kind !== 'Rule' && (bought(m) || !m.source), (m) => (!m.source ? [f('Whether you built it or bought it', 'source')] : m.vendor_contract === 'Yes' ? (m.vendor_refused?.length ? [at(`What you do about it: the vendor refused ${m.vendor_refused.join(', ')}`, 'proof')] : contractEnded(claimOf(m, 'contract')?.detail) ? [at('A new contract, or its new end date: the one on record has ended', 'proof')] : claimOf(m, 'contract') && backed(m, 'contract') ? [] : [at('The clause numbers for documents, audit, continuity and exit', 'proof')]) : [f('A contract that covers documents, audit, continuity and exit', 'vendor_contract')])],
  ['exit', '45, 46', 'You know what takes this vendor\'s place, how long the move takes and how your data comes back.', (m) => m.kind !== 'Rule' && isLive(m) && bought(m) && m.tier === 'High', (m) => parts(m, 'exit_plan', 'A plan for leaving the vendor')],
  ['built_on', '46, 47', 'You know which published model it is built on, in which revision, and under which licence.', (m) => m.kind !== 'Rule' && isLive(m) && onBase(m), (m) => parts(m, 'built_on', 'The exact model it is built on, its revision and its licence')],
  ['documented', '23', 'A finished model document is kept with it, for the version in use.', (m) => m.kind !== 'Rule' && isLive(m) && m.tier === 'High', (m) => parts(m, 'document', 'The finished model document, with who read it and agreed')],
  ['type', '48', 'Its type is recorded, so AI gets the right controls.', (m) => m.kind !== 'Rule', (m) => lacksOf(m, [['Type of model', 'Type of model', 'model_type']])],
  ['fair', '49(3)', 'It was tested for unfair treatment of customer groups.', (m) => m.kind !== 'Rule' && needsFairness(m), (m) => (!m.signals?.fairness.length ? [at('A fairness test on record', 'fairness')] : setsPrice(m) && !m.life.fairness.some((x) => x.result.price?.tested) ? [at('A fairness test of the prices: it sets a price, and only approvals were compared', 'fairness')] : setsPrice(m) && notCompared(m).length ? [at(`A comparison of the prices by ${notCompared(m).join(', ')} with more loans: the last file had too few to compare`, 'fairness')] : noBand(m) ? [at('The comparison of prices again, with the risk band: one group pays more, and it cannot be told whether risk explains it', 'fairness')] : flagged(m, 'fairness', [['One group treated much worse', 'An answer to why one group is approved less often or pays more']]))],
  ['went_wrong', '56 to 59', 'What went wrong with it was looked into and closed.', (m) => m.kind !== 'Rule', (m) => flagged(m, 'incidents', [['Incident not closed', 'A cause and an end for an incident that is still open'], ['Customer not answered in time', 'An answer to a customer who complained']])],
  ['reasons', '49(1)', 'You can tell a customer the main reasons for a refusal, in plain words.', (m) => m.kind !== 'Rule' && canRefuse(m), (m) => parts(m, 'reasons', 'The reasons behind a refusal, in words a customer understands')],
  ['drilled', '50(ii)', 'Someone tested that switching it off works.', (m) => m.kind !== 'Rule' && isAi(m), (m) => (!m.switch_proved ? [at('A switch-off drill that passed', 'drill')] : flagged(m, 'drill', [['Switch-off test overdue', 'A new switch-off drill, which is overdue']]))],
  ['stressed', '50(i)', 'Someone tested it with wrong, extreme or hostile input.', (m) => m.kind !== 'Rule' && isAi(m), (m) => (!claimOf(m, 'stress') ? [at('A test with wrong, extreme or hostile input', 'proof')] : olderVersion(m, 'stress') ? [at('That test again, for the version in use', 'proof')] : backed(m, 'stress') ? [] : [at('An answer to that test: it did not hold up fully', 'proof')])],
  ['explained', '49(1)', 'You decided how far its results must be explained, and what you do where it falls short.', (m) => m.kind !== 'Rule' && isAi(m), (m) => (backed(m, 'explain') ? [] : [at('How far its results can be explained, and how far its use needs', 'proof')])],
  ['overruled', '56 to 59', 'Decisions of people against it are counted and looked at.', (m) => m.kind !== 'Rule' && isLive(m) && isAi(m) && !!m.scores && m.scores[0] >= 2 && !['Generative AI', 'Agentic AI'].includes(m.model_type) && !actsAlone(m), (m) => { const o = m.signals?.overrides, old = o && o.data_to < addMonths(todayIST(), -12); return !o ? [at('A count of the decisions that people made against it', 'performance')] : old ? [at('A new count of the decisions against it: the last one is more than a year old', 'performance')] : []; }],
  ['agent_limits', '54(ii)', 'You set what the agent may do, what it can reach, and when that is reviewed.', (m) => m.kind !== 'Rule' && (actsAlone(m) || mayAct(m)), (m) => (mayAct(m) ? [f('Whether it can act or use other systems by itself. If it can, it needs limits', 'acts_alone')] : parts(m, 'agent', 'What the agent may do, what it can reach and who allowed it'))],
  ['told', '55', 'Customers know it is AI, and can ask for a person.', (m) => m.kind !== 'Rule' && isAi(m) && m.customer_facing !== 'No' && m.customer_facing !== 'Not applicable', (m) => (m.customer_facing !== 'Yes' ? [f('Whether customers deal with it directly', 'customer_facing')] : m.customers_told === 'Yes' ? (claimOf(m, 'notice') ? [] : [at('The words customers see, and how they reach a person', 'proof')]) : [f('Whether they are told it is AI and offered a person', 'customers_told')])],
  ['trained', '58', 'The people who work with its results were trained, and can say when it is wrong.', (m) => m.kind !== 'Rule' && isLive(m) && isAi(m) && canHarm(m), (m) => parts(m, 'training', 'Who was trained on it, when, and when that is due again')],
  ['switch_off', '56(ii)', 'Someone is named who may override it, suspend it or switch it off.', (m) => m.kind !== 'Rule' && isAi(m), (m) => (blank(m, 'switch_off_by') ? [f('Who may switch it off', 'switch_off_by')] : [])],
].map(([key, paragraph, ask, applies, lacks]) => ({ key, paragraph, ask, applies, lacks }));

// Answered in words only: true while no file, or no passed switch-off test, stands behind the answer.
const undrilled = (m) => !m.switch_proved, unfiled = (about) => (m) => !filesOf(m, about).length;
const WORDS = { contract: (m) => bought(m) && unfiled('contract')(m), told: unfiled('notice'), reasons: unfiled('reasons'), agent_limits: (m) => undrilled(m) && unfiled('agent')(m), fallback: undrilled, switch_off: undrilled, validated: (m) => !filesOf(m, 'validation', m.life?.validations[0]?.id || 'none').length };

/** The cards of the Proof tab that the guidance asks for on this model. The others are offered, and nothing is open without them. */
const CARD = { exit: 'exit_plan', built_on: 'built_on', documented: 'document', trained: 'training' };
const asksFor = (m) => POINTS.filter((p) => CARD[p.key] && p.applies(m)).map((p) => CARD[p.key]);

/** The points that apply to one computed model, each with what is missing. `written`: nothing is missing, but only words answer it. */
function pointsOf(m) {
  return POINTS.filter((p) => p.applies(m)).map((p) => { const missing = p.lacks(m); return { key: p.key, paragraph: p.paragraph, ask: p.ask, missing, written: !missing.length && !!WORDS[p.key]?.(m) }; });
}

// Other rules that a word in the record points to. Halvor names them and checks none of them.
const said = (m) => `${m.name || ''}. ${m.intended_use || ''} ${m.inputs_from || ''} ${m.personal_data || ''} ${m.used_for || ''}`;
const OTHER = [
  ['digital lending', 'It speaks of an app, a phone or a limit that rises by itself. Those rules limit which phone data may be read, ask for the customer\'s consent before a limit goes up, and want the data kept on servers in India.', (m) => /\b(loan app|lending app|mobile app|digital lending|lending service provider|lsp|contact lists?|phone contacts|contacts|call logs?|sms|gallery|device (data|id|risk|signals?)|location data|automatic(ally)? (\w+ ){0,3}limit|limit increases?|limit enhancement)\b/i.test(said(m))],
  ['outsourcing', 'Another company supplies it or runs it. Decide if that is a material outsourcing, and keep it in that register too.', (m) => bought(m) || outsideServices(m).length > 0],
  ['recovery of loans', 'It helps to decide who is chased, or what they are told.', chases],
  ['knowing your customer', 'It checks who a customer is.', (m) => /\b(kyc|v-?cip|face|liveness|selfie|identity|onboarding check)\b/i.test(said(m))],
  ['lending against gold, property or other security', 'It puts a value on security.', (m) => /\b(gold|collateral|property value|loan to value|ltv|valuations?|avm)\b/i.test(said(m))],
  ['checking for money laundering, and reports of suspicious transactions', 'It helps to find customers or payments that must be reported.', (m) => /\b(aml|pmla|money laundering|suspicious transactions?|str|transaction monitoring|sanctions? (list|screening|check)|watch ?lists?)\b/i.test(said(m))],
  ['interest rates and charges', 'It sets or changes the price of a loan. Those rules ask for a key facts statement with the yearly cost, and for an interest rate policy of the Board.', (m) => /\b(pric(e|es|ing)|interest rates?|rate of interest|risk premium|processing fees?|charges)\b/i.test(`${m.name || ''}. ${m.intended_use || ''}`)],
  ['provisions and capital', 'Its result reaches the books.', (m) => /\b(ecl|expected credit loss|provisions?|provisioning|ind ?as|capital adequacy)\b/i.test(said(m))],
];
/** [{ about, why }] for one model. */
const otherRules = (m) => (m.kind === 'Rule' || m.status === 'Decommissioned' ? [] : OTHER.filter(([, , applies]) => applies(m)).map(([about, why]) => ({ about, why })));

/** Every model in use or planned, those with the most to do first. */
function pointsList(models) {
  return models.filter((m) => m.status !== 'Decommissioned').map((m) => {
    const points = pointsOf(m), fields = points.flatMap((p) => p.missing.map((x) => x.field).filter(Boolean));
    return {
      id: m.id, model_ref: m.model_ref, name: m.name, status: m.status, model_type: m.model_type, kind: m.kind, tier: m.tier, tier_approved: m.tier_approved,
      points, other: otherRules(m), missing: points.filter((p) => p.missing.length).length, values: Object.fromEntries(fields.map((k) => [k, m[k] ?? null])),
    };
  }).sort((a, b) => b.missing - a.missing || a.name.localeCompare(b.name));
}

/** The newest comparison of prices shows a gap, and had no risk band to explain it. */
/** What the groups are, where the newest test of the prices could not compare them. */
function notCompared(m) {
  const newest = new Map();
  for (const x of m.life.fairness) if (x.result.price && !newest.has(x.attribute.toLowerCase())) newest.set(x.attribute.toLowerCase(), x);
  return [...newest.values()].filter((x) => !x.result.price.tested).map((x) => x.attribute);
}
function noBand(m) {
  const seen = new Set();
  return m.life.fairness.filter((x) => x.result.price?.tested).some((x) => {
    const k = x.attribute.toLowerCase(), p = x.result.price, newest = !seen.has(k);
    seen.add(k);
    return newest && !p.banded && p.groups.some((g) => g.far);
  });
}

module.exports = { asksFor, otherRules, POINTS, pointsOf, pointsList, needsFairness, mayAct, isAi, bought };

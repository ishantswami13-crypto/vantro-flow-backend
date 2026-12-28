'use strict';
// lib/domain/modelInventory/catalog.js — the lists, scoring points and RBI
// requirements behind the model inventory. The wording is the same as in
// model-inventory-template.xlsx, so a workbook imports without mapping.
//
// Paragraph numbers were checked against the RBI's text of 3 December 2026.
// The 1 to 3 scale, weights, cut-offs, months and limits are Fortheon's
// starting points; the RBI gives none, and it gives no start date.

const RBI = {
  title: 'Guidance on Regulatory Principles for Model Risk Management, 2026',
  date: '2026-12-03',
  url: 'https://www.rbi.org.in/scripts/bs_viewcontent.aspx?Id=5240',
};

const STATUS = ['Proposed', 'In validation', 'Live', 'Live with exception', 'Suspended', 'Decommissioned', 'To confirm'];
const TYPES = ['Statistical', 'Machine learning', 'Vision or biometric', 'Generative AI', 'Agentic AI', 'Other AI'];
const SOURCE = ['In-house', 'Vendor', 'In-house on a vendor model', 'Not public'];
const KIND = ['Model', 'Rule', 'Unsure'];
const YN = ['Yes', 'No', 'Not applicable', 'Not public'];
const TIERS = ['High', 'Medium', 'Low'];
const RESULT = ['Pass', 'Fail', 'Partly'];
const GAP_STATUS = ['Not started', 'In progress', 'Done', 'Not applicable'];

// key, heading in the workbook, short label on screen, group, kind of value
const FIELDS = [
  ['model_ref', 'Model ID', 'Model ID', 'What it is', 'short', { max: 60, required: true }],
  ['name', 'Model name', 'Model name', 'What it is', 'short', { max: 200, required: true }],
  ['version', 'Version', 'Version', 'What it is', 'short'],
  ['kind', 'Model, rule or unsure?', 'Model, rule or unsure?', 'What it is', 'choice', { options: KIND }],
  ['kind_reason', 'Why you decided that', 'Why you decided that', 'What it is', 'long'],
  ['status', 'Status', 'Status', 'What it is', 'choice', { options: STATUS, required: true }],
  ['business_area', 'Business area', 'Business area', 'What it is', 'short'],
  ['intended_use', 'Intended use, and what it must not be used for', 'Intended use, and what it must not be used for', 'What it is', 'long'],
  ['used_for', 'Used for (products and partners)', 'Used for (products and partners)', 'What it is', 'short'],
  ['model_type', 'Type of model', 'Type of model', 'What it is', 'choice', { options: TYPES }],
  ['personal_data', 'Customer data it uses, and their consent', 'Customer data it uses, and their consent', 'What it is', 'short'],
  ['acts_alone', 'Can it act or use other systems by itself?', 'Can it act or use other systems by itself?', 'What it is', 'choice', { options: ['Yes', 'No', 'Not public'] }],
  ['source', 'Where it came from', 'Where it came from', 'What it is', 'choice', { options: SOURCE }],
  ['vendor', 'Vendor and underlying model', 'Vendor and underlying model', 'What it is', 'short'],
  ['vendor_contract', 'Vendor contract covers documents, audit, continuity and exit?', 'Vendor contract covers documents, audit, continuity and exit?', 'What it is', 'choice', { options: YN }],
  ['customer_facing', 'Do customers deal with it directly?', 'Do customers deal with it directly?', 'Customers', 'choice', { options: YN }],
  ['customers_told', 'Are they told it is AI, and offered a person?', 'Are they told it is AI, and offered a person?', 'Customers', 'choice', { options: YN }],
  ['owner', 'Owner', 'Owner', 'People', 'short'],
  ['developer', 'Developer', 'Developer', 'People', 'short'],
  ['validator', 'Validator (independent)', 'Validator (independent)', 'People', 'short'],
  ['approver', 'Approver', 'Approver', 'People', 'short'],
  ['commissioned_on', 'Date commissioned', 'Date commissioned', 'Dates', 'date'],
  ['last_validated_on', 'Last validated', 'Last validated', 'Dates', 'date', { past: true }],
  ['exception_ends_on', 'Exception ends on', 'Exception ends on', 'Dates', 'date'],
  ['decommissioned_on', 'Date decommissioned', 'Date decommissioned', 'Dates', 'date', { past: true }],
  ['inputs_from', 'Takes input from (systems and models)', 'Takes input from (systems and models)', 'Links', 'long'],
  ['feeds_into', 'Feeds into (systems and models)', 'Feeds into (systems and models)', 'Links', 'long'],
  ['fallback', 'What happens when it is switched off', 'What happens when it is switched off', 'Switching off', 'long'],
  ['switch_off_by', 'Who may switch it off', 'Who may switch it off', 'Switching off', 'short'],
  ['past_findings', 'Past findings from validation, monitoring and audit', 'Past findings from validation, monitoring and audit', 'Notes', 'long'],
].map(([key, heading, label, group, type, extra]) => ({ key, heading, label, group, type, max: type === 'long' ? 4000 : 300, ...(extra || {}) }));

const FACTORS = [
  ['Materiality', 'Role in the decision', 'Helps with wording or lookup', 'Informs a person who decides', 'Makes the decision, or is nearly always followed'],
  ['Materiality', 'Money at stake', 'No direct effect on the accounts', 'Affects one product or a limited amount', 'Affects a main portfolio, provisions or capital'],
  ['Materiality', 'Effect on customers', 'None, or easily put right', 'Inconvenience, delay or a wrong message', 'Credit refused, a wrong price, or recovery action'],
  ['Complexity', 'Hard to explain and oversee', 'Each result can be traced by hand', 'Main reasons can be shown', 'Reasons cannot be fully shown'],
  ['Complexity', 'Uncertain output', 'Same input, same answer, narrow range', 'Known error range', 'Answers vary, or can be made up'],
  ['Complexity', 'Data and method', 'Few, clean fields and a simple method', 'Several sources or many variables', 'Text, voice or images, or very many variables'],
  ['Complexity', 'Links to other models', 'Stands alone', 'Feeds, or is fed by, one other model', 'Several models depend on it, or it on them'],
  ['Complexity', 'Changes over time', 'Changes only when you change it', 'Refitted on a schedule', 'Learns by itself, or a vendor can change it'],
  ['Other', 'Regulatory weight', 'Not used for a regulated duty', 'Supports a regulated duty', 'Used directly for one, such as provisioning or KYC'],
  ['Other', 'Runs without a person', 'A person checks every result', 'A person checks some results', 'Acts by itself'],
  ['Other', 'Reliance on one provider', 'Yours, or easy to replace', 'Replaceable with some work', 'No ready replacement'],
].map(([group, name, ...levels]) => ({ group, name, levels }));

const DEFAULT_SETTINGS = {
  months: { High: { validate: 12, switchOff: 6, check: 3 }, Medium: { validate: 18, switchOff: 12, check: 6 }, Low: { validate: 24, switchOff: 24, check: 12 } },
  weights: { Materiality: 0.5, Complexity: 0.3, Other: 0.2 },
  cutoffs: { High: 60, Medium: 30 },
  alwaysHigh: { decidesAndHarms: true, bigMoneyRegulated: true },
  limits: { overdueValidation: 0, exceptions: 0.05, oneVendor: 0.3, outside: 0.1, incidents: 0.05 },
};

/** Paragraph 5: the guidance is read together with the other Directions, and those come first where they differ. */
const OTHER_RULES = 'This covers the RBI guidance on model risk only. Other RBI rules, such as those on digital lending, outsourcing, recovery and customer data, are not checked here. Where they differ, they come first (paragraph 5).';

const MISSING = ['Model or rule', 'Why decided', 'Intended use', 'Type of model', 'Owner', 'Developer', 'Validator', 'Approver', 'Risk tier',
  'Date commissioned', 'Next review date', 'Takes input from', 'Feeds into', 'Past findings'];

// Which form field fills each missing item, so the screen can take you there.
const MISSING_FIELD = {
  'Model or rule': 'kind', 'Why decided': 'kind_reason', 'Intended use': 'intended_use', 'Type of model': 'model_type', Owner: 'owner', Developer: 'developer',
  Validator: 'validator', Approver: 'approver', 'Risk tier': 'tier', 'Date commissioned': 'commissioned_on', 'Next review date': 'last_validated_on',
  'Takes input from': 'inputs_from', 'Feeds into': 'feeds_into', 'Past findings': 'past_findings',
};

const CHECKS = ['Live without approval', 'Changed since approval', 'Waiting for approval to go live', 'Tier not approved by the risk team', 'Validator is not independent', 'Validation missing', 'Validation date is in the future', 'Validation overdue', 'Tier review overdue', 'No fallback',
  'Nobody named to switch it off', 'Switch-off never passed', 'Last switch-off test not passed', 'Switch-off test overdue', 'Customers not told it is AI', 'Vendor contract gap',
  'Exception has no end date', 'Exception has ended', 'Still to decide if it is a model', 'Switch-off not confirmed',
  'Finding overdue', 'Validation not reported in time', 'Not fit for use, but live', 'Not validated since a big change', 'This version was not validated', 'Change waiting for approval', 'Performance outside its limits', 'One group approved much less often', 'Incident not closed',
  'Performance check overdue', 'Performance to watch', 'Risk tier to look at again', 'Change made before it was approved', 'Customer not answered in time', 'Takes a result from a retired model', 'Retired, and not written down why'];

/** The same words for a count of one: "live models with no fallback" becomes "live model with no fallback". */
const single = (t) => t.replace(/models|entries|reviews|validators|agents/, (w) => (w === 'entries' ? 'entry' : w.slice(0, -1))).replace(' their ', ' its ').replace('they are', 'it is');

// key, area, paragraph, what the guidance asks (in our words), and what the
// inventory can say about it now: { check | missing | status | type | ... }.
const GAPS = [
  ['applies', 'Scope', '4', 'Confirm that the guidance applies to you. It covers NBFCs in every layer: Base, Middle, Upper and Top.'],
  ['responsibility', 'Accountability', '3, 6, 43', 'Accept responsibility for the results of every model, built in-house or bought. Credit bureau scores and vendor fraud scores count.', { fact: 'vendorModels', text: 'vendor models listed' }],
  ['model_or_rule', 'Inventory', '7(3)', 'Decide what is a model and what is a fixed rule, and write down why. Put sensible controls on rules that matter.', { fact: 'undecided', text: 'not decided yet', bad: true }],
  ['full_list', 'Inventory', '20, 22', 'List every active and retired model. Use no model that is not on the list. Keep retired ones as long as your policy says.', { fact: 'entries', text: 'entries in the inventory' }],
  ['fields', 'Inventory', '21', 'Record the owner, developer, validator, approver, tier, intended use, dates, links and past findings for each model.', { fact: 'withMissing', text: 'entries with missing fields, fixed rules and retired models included', bad: true, filter: { missing: 'any' } }],
  ['documents', 'Inventory', '23, 25 to 27, 52', 'Keep full documents for each model, in step with its tier: why it was wanted, its costs and benefits, its data and its limits. For AI, keep enough to trace and repeat results.'],
  ['tiering', 'Risk tier', '17 to 19', 'Give every model a tier based on materiality, complexity and other relevant factors. Let the tier decide how deeply and how often it is validated, approved and watched.', { missing: 'Risk tier', text: 'models with no tier' }],
  ['tier_review', 'Risk tier', '17, 11(3)', 'Review each tier at least once a year, and take the results to the Board committee.', { check: 'Tier review overdue', text: 'tier reviews overdue' }],
  ['independent', 'Validation', '7(8), 28, 29', 'Have every model validated by people independent of those who build, own or use it. They look at its inputs, method, results and use.', { check: 'Validator is not independent', text: 'validators not independent' }],
  ['validate', 'Validation', '30', 'Validate before and after going live, after changes, and periodically. Approve any exception and set controls.', { check: ['Validation missing', 'Validation date is in the future', 'Validation overdue'], text: 'live models with validation missing or overdue' }],
  ['findings', 'Validation', '31, 32', 'Document the results. Put findings before the right committee, or its delegate, within three months of finishing.', { check: ['Validation not reported in time', 'Finding overdue'], text: 'models with a late report or an overdue finding' }],
  ['go_live', 'Monitoring', '35', 'Go live together with security and technology teams, and check that results are stable in live use.'],
  ['monitor', 'Monitoring', '16, 36', 'Monitor every live model, vendor models included, with methods that fit it, such as benchmarks and a look back at results. Watch those with exceptions more closely.', { fact: 'exceptions', text: 'live with an exception', filter: { status: 'Live with exception' } }],
  ['changes', 'Monitoring', '37 to 40', 'Control changes, set the size of change that needs a new validation, and keep a log of versions and approvals.', { check: ['Not validated since a big change', 'This version was not validated', 'Change waiting for approval'], text: 'models with a change to approve or validate' }],
  ['fallbacks', 'Monitoring', '41, 42', 'Plan what takes over when a model fails or is retired, and tell those who depend on it.', { check: 'No fallback', text: 'live models with no fallback' }],
  ['policy', 'Governance', '8 to 10', 'Have the Board approve a model risk policy covering all models, with risk appetite and tiering method.'],
  ['board_committee', 'Governance', '11', 'Have a Board committee approve the risk indicators and review tiers and high-risk validations.'],
  ['senior_committee', 'Governance', '12, 13, 33, 34', 'Set up a senior management committee. It approves high-risk and generative AI models, and any with an exception, before they are used. Set who may approve what, and write down why.', { check: ['Live without approval', 'Changed since approval'], text: 'live models with no approval for what they are now' }],
  ['three_lines', 'Governance', '14, 15', 'Assess model risk across the whole company. Keep three separate lines of defence.'],
  ['no_harm', 'Governance', '24', 'Do not use models that harm customers. Handle complaints about models through your grievance process.'],
  ['black_box', 'Vendor models', '43', 'Where a vendor will not show how a model works, test it another way: benchmarks, back-testing, stability checks or a challenger model.'],
  ['before_buying', 'Vendor models', '44', "Check the vendor, the model's fit and your fallback before you buy."],
  ['contracts', 'Vendor models', '45', 'Have contracts that give you documents, audit rights for you and the supervisor, a service that keeps running, and a way out.', { check: 'Vendor contract gap', text: 'live vendor models with a contract gap' }],
  ['concentration', 'Vendor models', '46, 47', 'Manage dependence on few providers. Keep testing models that a vendor can update.'],
  ['ai_types', 'AI', '48', 'Define the types of AI you use, and match the controls to their risk.', { missing: 'Type of model', text: 'models with no type' }],
  ['explain', 'AI', '49(1)', 'Set how explainable each AI model must be. Set it higher where it decides something important.'],
  ['bias', 'AI', '49(3)', 'Test for bias and unfair treatment of customer groups, and fix what you find.', { check: 'One group approved much less often', text: 'live models where one group is approved much less often' }],
  ['drift', 'AI', '49(2), (4) to (6)', 'Limit made-up answers, unexplained variation, overfitting and drift.', { check: 'Performance outside its limits', text: 'models outside their performance limits' }],
  ['stress', 'AI', '50', 'Test under stress and by structured challenge such as red teaming. Include whether switching off works.', { check: 'Switch-off never passed', text: 'live AI models never passed a switch-off test' }],
  ['self_changing', 'AI', '51', 'Put tighter limits and closer monitoring on models that change by themselves.'],
  ['protect', 'AI', '53, 54(i)', 'Protect AI models against prompt injection, jailbreaking, poisoned data or models, leaks of private data or of their instructions, and unusual use.'],
  ['agents', 'AI', '54(ii)', 'For AI agents, define what they may do, give the least access they need, trace each action and review access.', { fact: 'liveAgents', text: 'live AI agents', filter: { type: 'Agentic AI' } }],
  ['tell_customers', 'AI', '55', 'Tell customers they are dealing with AI and what its limits are. Offer a person when asked.', { check: 'Customers not told it is AI', text: 'live models where this is not confirmed' }],
  ['switch_off', 'AI', '56(ii)', 'Have a way to override, suspend or switch off each AI model.', { check: 'Nobody named to switch it off', text: 'live AI models with nobody named' }],
  ['people', 'AI', '56 to 59', 'Keep trained people in charge, able to challenge results. Review overrides, incidents and near misses.'],
].map(([key, area, paragraph, ask, live]) => ({ key, area, paragraph, ask, live: live ? { ...live, one: single(live.text) } : null }));

// Lines that were worded differently before, for lists that people filled in then.
const GAPS_BEFORE = {
  contracts: 'Have contracts that give you documents, audit rights for you and the supervisor, and a way out.',
  protect: 'Protect AI models against misuse, prompt injection, data poisoning and leaks.',
  documents: 'Keep full documents for each model, in step with its tier. For AI, keep enough to trace and repeat results.',
  tiering: 'Give every model a tier based on materiality, complexity and other relevant factors.',
  independent: 'Have every model validated by people independent of those who build, own or use it.',
  monitor: 'Monitor every live model, vendor models included. Watch those with exceptions more closely.',
  senior_committee: 'Set up a senior management committee. It approves high-risk and generative AI models, and any with an exception, before they are used.',
};

module.exports = { OTHER_RULES, GAPS_BEFORE, RBI, STATUS, TYPES, SOURCE, KIND, YN, TIERS, RESULT, GAP_STATUS, FIELDS, FACTORS, DEFAULT_SETTINGS, MISSING, MISSING_FIELD, CHECKS, GAPS };

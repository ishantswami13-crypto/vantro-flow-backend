'use strict';
// lib/domain/modelInventory/demoPast.js — what happened at the demo lender in
// the last eighteen months, and which of its made-up people did it. Every date
// is a number of days before today, so the demo never looks old.

const HOST = 'example-finance.invalid'; // cannot exist, so nobody can sign in with it
const START = 546;

// The made-up colleagues: name in the address, name on the Team page, access, joined.
const TEAM = [
  ['administrator', 'Example administrator', 'Admin', START], ['model.risk', 'Example head of model risk', 'Approver', 544], ['committee', 'Example chief risk officer', 'Approver', 544],
  ['risk.manager', 'Example model risk manager', 'Editor', 543], ['validation', 'Example head of validation', 'Editor', 543], ['analytics', 'Example analyst', 'Editor', 530],
  ['operations', 'Example operations manager', 'Editor', 470], ['business', 'Example credit manager', 'Editor', 420], ['purchasing', 'Example vendor manager', 'Editor', 300], ['audit', 'Example internal auditor', 'Viewer', 120],
];
const address = (k) => `${k}@${HOST}`;
// Who types a line in, by the role that stands on it.
const DESK = [
  [/^Head of model risk|^Head of credit risk/, 'model.risk'], [/^Chief risk|committee|^Company secretary/i, 'committee'], [/^Model risk manager/, 'risk.manager'], [/validat|^Validation/i, 'validation'], [/analytics|^Digital/i, 'analytics'],
  [/operations|^Fraud team|^Branch|centre/i, 'operations'], [/^Vendor|purchasing/i, 'purchasing'], [/./, 'business'],
];
const account = (role) => address(DESK.find(([re]) => re.test(role || 'x'))[1]);

/** What the Team page shows in the demo. The members have no sign-in at all, so there is nothing to remove or change. */
const team = (at) => ({
  owner: `${TEAM[0][1]}, ${address(TEAM[0][0])}`,
  members: TEAM.slice(1).map(([k, name, access, n]) => ({ id: `demo-${k}`, email: `${name}, ${address(k)}`, access, joined_at: at(n).toISOString(), code_on: true })),
});

// One entry for each model: how it was when it was added, and what changed since.
// A step is [days ago, kind, ...]. `now` names fields that reach the value they have today.
const step = {
  set: (n, by, now, other = {}) => ({ n, kind: 'changed', by, now, other }),
  score: (n, scores = null) => ({ n, kind: 'scored', by: 'Model risk manager', scores }),
  tier: (n, reason, tier = null) => ({ n, kind: 'tier', by: 'Head of model risk', reason, tier }),
  live: (n, x) => ({ n, kind: 'live', ...x }),
  valid: (n, x) => ({ n, kind: 'validation', by: 'Model validation team', independent: true, findings: [], ...x }),
  change: (n, x) => ({ n, kind: 'change', ...x }),
};
const { set, score, tier, live, valid, change } = step;
const SMC = 'Senior management committee', RCB = 'Risk committee of the Board';
const smc = (minute, needs = 'It is a High risk model.') => ({ committee: SMC, committee_minute: minute, needs_committee: needs });

const PAST = {
  'CR-00': { added: 546, was: {}, steps: [] },
  'RU-01': { added: 546, was: { version: '2025' }, steps: [set(330, 'Credit manager', ['version'])] },
  'CR-01': { added: 546, was: { last_validated_on: -760, past_findings: 'None' }, steps: [
    score(520), tier(512, 'It decides on every personal loan, so the top tier fits.'),
    valid(405, { reason: 'Periodic', outcome: 'Fit for use', summary: 'Data, method and results checked on one year of applications. It ranks customers well.', reported: 380, findings: [{ severity: 'Low', title: 'Income is empty in one in fifty applications', detail: null, owner: 'Head of retail credit', due: 340, fixed: 352, note: 'The form no longer goes through without it.' }] }),
    score(218), tier(210, 'Same answer as a year ago. The score matches how we use it.'),
    live(195, { by: 'Chief risk officer', reason: 'Version 4.1 is in use and in date. The committee read the validation and wants people new to credit looked at in the next one.', ...smc('Item 3') }),
    valid(40, { reason: 'Periodic', outcome: 'Fit with conditions', now: ['past_findings'], summary: 'Checked the data, the method and the results on last year\'s applications. It ranks customers well overall. It is weaker for people new to credit.', findings: [
      { severity: 'Medium', title: 'Weaker for people new to credit', detail: 'Add a separate cut-off, or send these applications to an officer.', owner: 'Head of retail credit', due: -45 },
      { severity: 'Low', title: 'Override reasons are not always written down', detail: null, owner: 'Head of retail credit', due: 9 }] }),
  ] },
  'CR-02': { added: 546, was: { version: '2024' }, steps: [
    valid(703, { recorded: 540, reason: 'Periodic', version: '2024', outcome: 'Fit for use', summary: 'Read the documents of the bureau. No test was made on our own loans.', reported: 690 }),
    score(416), tier(409, 'One input among several, and an officer can overrule it.'),
    change(312, { size: 'Small', what: 'Move from the 2024 to the 2025 version of the score', why: 'The bureau replaces the old version for every lender', by: 'Head of retail credit', ok: 308, okBy: 'Chief risk officer', okWhy: 'The bureau sent its notes on the new version. The scale stays the same.', made: 300, now: ['version'], before: '2024', after: '2025' }),
    live(298, { by: 'Chief risk officer', reason: 'The 2025 version, only as one input to our own scorecard. It never decides on its own.' }),
  ] },
  // Checked by the team that built it, and nobody approved its tier, so nobody approved its use either.
  'CR-03': { added: 545, was: {}, steps: [score(206)] },
  'FR-01': { added: 545, was: { version: '6', last_validated_on: -690 }, steps: [
    score(515, [2, 2, 2, 2, 2, 2, 1, 2, 2, 2, 3]), tier(509, 'It only sends applications to a person.'),
    change(345, { size: 'Big', what: 'Move to version 7, which also reads device data', why: 'Version 6 missed most of the fraud from new phones', by: 'Head of fraud', ok: 340, okBy: 'Chief risk officer', okWhy: 'Yes, if it is validated within a month.', made: 330, now: ['version'], before: '6', after: '7' }),
    valid(317, { reason: 'After a change', outcome: 'Fit for use', summary: 'Version 7 was compared with version 6 on three months of applications. It finds more of the fraud at the same number of alerts. How it works inside could not be checked.', reported: 290 }),
    score(205), tier(198, 'Raised: we rely on one provider and cannot see inside it.', 'High'),
    live(190, { by: 'Chief risk officer', reason: 'Approved again after its tier went up to High. The committee read the validation of version 7. A person looks at every application that it flags.', ...smc('Item 2') }),
  ] },
  'FR-02': { added: 544, was: { last_validated_on: -910, past_findings: 'None' }, steps: [
    valid(266, { reason: 'Periodic', outcome: 'Fit with conditions', now: ['past_findings'], summary: 'Tested on 2,000 made-up pairs of photos. It works well in good light and fails more often in low light.', reported: 240, findings: [{ severity: 'Medium', title: 'More failures in low light', detail: 'Ask for a second photo before a customer is turned away.', owner: 'Head of operations', due: 200, fixed: 214, note: 'The screen now asks for more light and a second photo, then offers a person.' }] }),
    score(205), tier(198, 'It uses biometric data and can keep a customer out.'),
    live(190, { by: 'Chief risk officer', reason: 'The committee read the validation. A customer who fails twice is passed to a person, so nobody is turned away by the match alone.', ...smc('Item 3') }),
  ] },
  'CO-01': { added: 470, was: { status: 'In validation', commissioned_on: null, last_validated_on: null }, steps: [
    valid(445, { reason: 'Before going live', outcome: 'Fit for use', summary: 'Its order was compared with days overdue on six months of accounts. The first hundred calls reach more people who then pay.', reported: 425 }),
    score(440), tier(435, 'It sets the order of calls, not what is said or done.'),
    live(420, { by: 'Chief risk officer', now: ['status', 'commissioned_on'], asked: 424, askedBy: 'Head of collections', askedWhy: 'Validated, and the calling team has tried it for two weeks.', reason: 'The validation was read. It may set the order of the call list, and nothing about legal action.' }),
    score(202), tier(198, 'Nothing changed in a year.'),
  ] },
  'CO-02': { added: 110, was: { status: 'In validation', commissioned_on: null, last_validated_on: null, exception_ends_on: null, past_findings: 'None' }, steps: [
    valid(100, { reason: 'Before going live', outcome: 'Fit with conditions', now: ['past_findings'], summary: 'Read 300 drafts in English and Hindi. No wrong amounts or dates. The tone in Hindi is at times too informal.', reported: 86, findings: [{ severity: 'Medium', title: 'Too informal in Hindi at times', detail: null, owner: 'Head of collections', due: 30, fixed: 48, note: 'Approved example letters were added to its instructions. 100 new drafts were read and are fine.' }] }),
    score(95), tier(93, 'A person sends every message, so Medium fits.'),
    live(86, { by: 'Chief risk officer', to: 'Live with exception', ends: 9, now: ['status', 'commissioned_on', 'exception_ends_on'], asked: 90, askedBy: 'Head of collections', askedWhy: 'Ready to try in one region.', reason: 'One region only, for eleven weeks, while the wording in Hindi is put right.', controls: 'A person reads every message before it goes out. No message names a legal step.', ...smc('Item 4', 'It is an exception.') }),
  ] },
  'CS-01': { added: 280, was: { version: '2.2' }, steps: [score(95), set(28, 'Head of customer service', ['version'])] },
  'FN-01': { added: 544, was: { last_validated_on: -650, past_findings: 'None' }, steps: [
    valid(279, { by: 'External validator', reason: 'Periodic', outcome: 'Fit with conditions', now: ['past_findings'], summary: 'Rebuilt last year\'s provisions from the same data and got the same totals. The rates for products younger than a year are borrowed from others.', reported: 250, findings: [{ severity: 'Medium', title: 'Rates for new products are borrowed from older ones', detail: 'Set own rates once a product has twelve months of data.', owner: 'Chief financial officer', due: -60 }] }),
    score(266), tier(258, 'It sets the provisions in the published accounts.'),
    live(245, { by: 'Chief risk officer', reason: 'The committee read the report of the external validator. Finance may change a result only in writing, with the reason.', ...smc('Item 1') }),
  ] },
  'FN-02': { added: 540, was: {}, steps: [] },
  'OP-01': { added: 70, was: {}, steps: [] },
};

/** What was asked and answered in the quick check, a few days before the full review. */
const QUICK = { n: 21, by: 'Chief risk officer', answers: { models: '11 to 50', vendors: 'Yes', ai: 'Yes', list: 'Yes', owners: 'Partly', tiers: 'Partly', policy: 'No', committees: 'Yes', validation: 'Partly', findings: 'Partly', switch_off: 'Partly', monitoring: 'No', changes: 'Partly', documents: 'Partly', contracts: 'Partly', black_box: 'Not sure', fairness: 'No', tell: 'Not sure' } };

// The review names an owner for what is open. These are the owners of what it found in place.
const KEEPS = { applies: 'Company secretary', full_list: 'Head of model risk', fallbacks: 'Head of operations', board_committee: 'Company secretary', three_lines: 'Chief risk officer', before_buying: 'Head of purchasing', concentration: 'Head of purchasing', self_changing: 'Head of model risk', agents: 'Head of model risk' };
// Work that began after the review, or was under way when it ended. The tests in `since` are on record.
const BEGUN = {
  policy: 'The draft goes to the Board office this week.', validate: 'The chatbot answers on loan status only until it is validated.', monitor: 'The measures for the scorecard and the loss model are chosen.', tell_customers: 'The new greeting is written.',
  bias: 'The scorecard was compared by gender and by age band after the review. The age bands show a gap that nobody has decided on yet.', black_box: 'The bureau score was tested against our own scorecard after the review. The fraud score is next.', people: 'Decisions against the scorecard were counted after the review.',
};
/** One line of the tracker, from the line of the review. `say` writes a date. */
function gap(g, r, on, files, say) {
  const begun = BEGUN[g.key];
  return { ...g, status: begun && g.status === 'Not started' ? 'In progress' : g.status, owner: g.owner || KEEPS[g.key] || null, evidence: g.status === 'Done' ? `${r.seen} Checked in the full review of ${say(on)}${files.length ? `: ${files.join(', ')}` : ''}.` : begun || null };
}

module.exports = { START, TEAM, PAST, QUICK, RCB, address, account, team, gap };

'use strict';
// lib/domain/modelInventory/demo.js — what is in the demo lender, and the tour
// that walks a visitor through it.

const crypto = require('crypto');
const LENDER = require('./demoLender.json');
const REVIEW = require('./demoReview.json');
const P = require('./performance');
const F = require('./fairness');
const CH = require('./challenger');
const OV = require('./overrides');
const { openPdf, day, L, SOFT, BLOOD } = require('./pdfKit');

const NAME = 'Example Finance Limited';
const addDays = (today, n) => (n === null || n === undefined ? null : new Date(Date.parse(today) + n * 864e5).toISOString().slice(0, 10));
const DATES = ['commissioned_on', 'last_validated_on', 'exception_ends_on', 'decommissioned_on', 'scored_on', 'decided_on', 'tested_on'];
const dated = (row, today) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, DATES.includes(k) ? addDays(today, v) : v]));

/** The lender with real dates, counted from today. */
const lender = (today) => ({
  models: LENDER.models.map((m) => ({ values: dated(m.values, today), scoring: m.scoring ? dated(m.scoring, today) : null })),
  tests: LENDER.tests.map((t) => dated(t, today)),
});

/** The finished full review: its own dates, and its lines as [kind, key, body]. `ids`: Model ID in lower case to id. */
function review(today, ids) {
  const at = (n) => addDays(today, n);
  return {
    head: { lead: REVIEW.lead, started_on: at(REVIEW.started_on), due_on: at(REVIEW.on), conclusion: REVIEW.conclusion }, on: at(REVIEW.on), checked_by: REVIEW.checked_by,
    items: [
      ...Object.entries(REVIEW.documents).map(([k, d]) => ['document', k, { ...d, on: at(d.on), file: d.file ? { name: d.file, sha256: crypto.createHash('sha256').update(`made-up file: ${d.file}`).digest('hex') } : null }]),
      ...REVIEW.people.map((p) => ['person', crypto.randomUUID(), { ...p, on: at(p.on) }]),
      ...Object.entries(REVIEW.sample).map(([ref, s]) => ['sample', ids[ref.toLowerCase()], s]),
      ...Object.entries(REVIEW.requirements).map(([k, r]) => ['requirement', k, r.due_on ? { ...r, due_on: at(r.due_on) } : r]),
    ],
  };
}

/** Made-up scores as a CSV, the same on every run. `shift` moves the customers, `noise` blurs good and bad. */
function scores(n, shift, noise) {
  let s = 7;
  const r = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const lines = ['score,went_bad'];
  for (let i = 0; i < n; i++) {
    const x = Math.round(680 + shift + (r() + r() + r() + r() - 2) * 94);
    lines.push(`${x},${r() < 1 / (1 + Math.exp((x - 600) / noise)) ? 1 : 0}`);
  }
  return Buffer.from(lines.join('\n'));
}

/** Two performance samples for the fraud score: the one it was built on, and a recent one that has moved. */
function checks(today) {
  const limits = P.DEFAULT_LIMITS;
  const one = (buf, reference) => ({ buf, limits, ...P.runCheck(P.readScores(buf, { score: 'score', outcome: 'went_bad' }), { higherIsSafer: true, reference, limits }) });
  const reference = one(scores(6000, 0, 28), null);
  return {
    reference: { ...reference, label: 'Sample the model was built on', data_to: addDays(today, -400) },
    recent: { ...one(scores(4000, -38, 70), reference.result), label: 'Last three months', data_to: addDays(today, -20) },
  };
}

/** Two made-up tests of the application scorecard: older customers are approved less often, though they repay as well. */
function fairness(today) {
  const one = (attribute, rows) => {
    const lines = ['approved,group,went_bad'];
    for (const [name, n, approved, bad] of rows) for (let i = 0; i < n; i++) lines.push(`${i < approved ? 1 : 0},${name},${i < approved ? Number(i < bad) : ''}`);
    const buf = Buffer.from(lines.join('\n'));
    return { attribute, label: 'Last six months', data_to: addDays(today, -12), least_ratio: F.DEFAULT_RATIO, buf, ...F.compare(F.readGroups(buf, { decision: 'approved', group: 'group', outcome: 'went_bad' })) };
  };
  return [
    one('Gender', [['Women', 1840, 1012, 31], ['Men', 2960, 1687, 61]]),
    one('Age band', [['21 to 35', 2310, 1386, 50], ['36 to 55', 2050, 1148, 37], ['Over 55', 440, 165, 5]]),
  ];
}

/** The bureau score next to the lender's own scorecard, on made-up loans: the bureau partner will not explain its method, so this tests it another way. */
function challenge(today) {
  let s = 11;
  const r = () => (s = (s * 16807) % 2147483647) / 2147483647, bell = () => r() + r() + r() + r() - 2;
  const lines = ['bureau_score,own_score,went_bad'];
  for (let i = 0; i < 5200; i++) { const bad = r() < 0.045; lines.push(`${Math.round(735 - (bad ? 34 : 0) + bell() * 90)},${Math.round(690 - (bad ? 58 : 0) + bell() * 94)},${bad ? 1 : 0}`); }
  const buf = Buffer.from(lines.join('\n')), other = 'Own scorecard';
  return { other, label: 'Loans given last year', data_to: addDays(today, -15), least_gap: CH.DEFAULT_GAP, buf, ...CH.challenge(CH.readPairs(buf, { score: 'bureau_score', other_score: 'own_score', outcome: 'went_bad' }), { higherIsSafer: true, otherHigherIsSafer: true, otherName: other }) };
}

/** Officers' decisions against the application scorecard, on the same made-up applications as the fairness test. */
function overrides(today) {
  const lines = ['model_said,final_decision,reason,went_bad'];
  const add = (n, model, final, reason, bad = 0) => { for (let i = 0; i < n; i++) lines.push(`${model},${final},${reason},${final ? Number(i < bad) : ''}`); };
  add(2611, 1, 1, '', 83); add(1971, 0, 0, '');
  add(41, 0, 1, 'Income proof seen', 2); add(29, 0, 1, 'Long-standing customer', 5); add(18, 0, 1, '', 2);
  add(71, 1, 0, 'Policy rule'); add(22, 1, 0, 'Could not reach the customer'); add(37, 1, 0, '');
  const buf = Buffer.from(lines.join('\n'));
  return { label: 'Last six months', data_to: addDays(today, -12), most: OV.DEFAULT_MOST, buf, ...OV.overrides(OV.readDecisions(buf, { model_said: 'model_said', decided: 'final_decision', reason: 'reason', outcome: 'went_bad' })) };
}

/** Something that went wrong with the bureau score, from the day it was noticed to the day it closed. */
const incident = (today) => ({
  kind: 'Wrong results', severity: 'High', title: 'Three days of applications were scored on old bureau data', happened_on: addDays(today, -74), noticed_on: addDays(today, -71), customers: null, reported_by: 'Credit operations',
  detail: 'The nightly file from the bureau partner did not arrive, and the score used the file from the week before without a warning.',
  steps: [
    { kind: 'Stopped', step_on: addDays(today, -71), done_by: 'Credit operations', note: 'New applications went to officers until the right file was in place.' },
    { kind: 'Update', step_on: addDays(today, -69), done_by: 'Risk analytics team', customers: 412, note: '412 applications were scored on the old file.' },
    { kind: 'Closed', step_on: addDays(today, -62), done_by: 'Head of credit risk', cause: 'Nothing checked the date of the file before it was used.', put_right: 'All 412 were scored again. 37 people who had been refused were offered the loan. The score now stops when the file is more than a day old.' },
  ],
});

/** The two latest switch-off tests again, minute by minute, as the drill timer records them. */
const drills = (today) => [
  { ref: 'CR-01', place: 'Test system', target_minutes: 15, started_by: 'Operations manager', on: addDays(today, -42), steps: [
    { minute: 1, kind: 'Note', note: 'Head of credit confirmed the stop.' }, { minute: 2, kind: 'Note', note: 'Setting turned off.' },
    { minute: 4, kind: 'Stopped' }, { minute: 9, kind: 'Finished', stopped: true, nothing_calls: true, fallback_worked: true, result: 'Pass', done_by: 'Operations manager', note: 'Applications moved to credit officers.' }] },
  { ref: 'CO-02', place: 'Live system', target_minutes: 5, started_by: 'Digital team lead', on: addDays(today, -80), steps: [
    { minute: 2, kind: 'Note', note: 'Setting turned off for one branch. No new messages.' }, { minute: 8, kind: 'Note', note: 'A scheduled job is still sending.' },
    { minute: 15, kind: 'Stopped' }, { minute: 21, kind: 'Finished', stopped: true, nothing_calls: false, fallback_worked: true, result: 'Partly', done_by: 'Digital team lead', note: 'A scheduled job still called it.' }] },
];

/** What the made-up vendors have sent so far. */
const vendors = (today) => {
  const it = (status, ago, note = null) => ({ status, on: addDays(today, -ago), note });
  return [
    { name: 'Bureau partner', role: 'Credit bureau', contact: 'Account manager', items: { docs: it('Received', 60), results: it('Received', 60), audit: it('Received', 60), exit: it('Received', 60), changes: it('Received', 60), validation: it('Refused', 41, 'They say that the method is secret.') } },
    { name: 'Fraud partner', role: 'Vendor', contact: 'Customer success manager', items: { docs: it('Received', 50), validation: it('Asked', 44), results: it('Asked', 44), audit: it('Asked', 20), exit: it('Asked', 20) } },
  ];
};

/** A made-up proof file that opens as a real PDF and says what it is. `signed`: who signed it, their role and the day. */
async function paper(title, lines, signed = null) {
  const { doc, write, para, finish, at } = openPdf({ title: `Made-up example: ${title}`, organisation: NAME });
  write('Made-up example', L, at.y, { f: 'bold', size: 11, color: BLOOD }); at.y += 18;
  write(`${NAME}, a lender that does not exist`, L, at.y, { size: 10, color: SOFT }); at.y += 26;
  para(title, { f: 'serif', size: 24, after: 14 });
  for (const l of lines) para(l, { size: 10.5, after: 10 });
  if (signed) {
    at.y += 26;
    write('E. Sample', L, at.y, { f: 'serif', size: 20 }); at.y += 30;
    doc.moveTo(L, at.y).lineTo(L + 220, at.y).lineWidth(0.7).strokeColor(SOFT).stroke(); at.y += 8;
    para(`${signed.who}. Signed on ${day(signed.on)}.`, { size: 10 });
  }
  return finish('Made-up example, only for the Halvor demo.');
}
/** The numbers behind the validation of the scorecard: how many went bad in each score band. */
function bands() {
  const rows = [['Below 560', 1240, 174], ['560 to 619', 2180, 164], ['620 to 679', 3410, 143], ['680 to 739', 2960, 62], ['740 and above', 1890, 17]];
  return Buffer.from(['Made-up example,only for the Halvor demo,,', 'score_band,loans,went_bad,share', ...rows.map(([b, n, bad]) => `${b},${n},${bad},${((bad / n) * 100).toFixed(1)}%`)].join('\n'));
}

/** What stands behind the answers of the made-up lender: the detail of each yes, and the files. */
async function proof(today) {
  const at = (n) => addDays(today, -n);
  return {
    claims: [
      ['CR-02', 'contract', { contract: 'Bureau services agreement, signed two years ago', documents: '7.2', audit: '11.1, with the RBI named in 11.3', continuity: '15.2, a second data centre and 60 days of run-off', exit: '18, 90 days with data returned' }, 'Vendor manager', 58],
      ['CR-02', 'fallback', { what: 'Manual credit check.', run_by: 'Credit operations manager', tried_on: at(71), went: 'It ran for one day during the bureau file incident.' }, 'Credit operations manager', 60],
      ['CR-01', 'fallback', { what: 'Applications go to a credit officer.', run_by: 'Operations manager', tried_on: at(42), went: 'Officers handled the queue during the drill.' }, 'Operations manager', 41],
      ...[['CR-03', 'Standard rate card.', 'Vehicle loan desk'], ['FR-01', 'All applications go to manual review.', 'Fraud team'], ['FR-02', 'Staff compare the photo by hand.', 'Branch staff'], ['CO-01', 'Calls go by days overdue.', 'Collections manager'], ['CO-02', 'Staff use the standard letter.', 'Collections manager'],
        ['CS-01', 'Calls go to the contact centre.', 'Contact centre lead'], ['FN-01', 'Last approved provision rates.', 'Finance controller'], ['FN-02', 'Contract dates only.', 'Treasury desk']].map(([ref, what, who], i) => [ref, 'fallback', { what, run_by: who, tried_on: at(50 + i * 7), went: 'It worked for half a day.' }, who, 40 + i]),
      ...[
        ['CR-01', 'Operations manager', 40, { target_minutes: '15', stand_in: 'the duty engineer', back_on: 'The head of retail credit and the head of model risk, both in writing.', steps: ['Say "stopping CR-01" in the incident channel, with the reason.', 'Confirm the stop with the chief risk officer. If nobody answers in 3 minutes, go ahead.', 'Turn the setting scorecard.enabled to off.', 'Send one test application. It must reach a credit officer without a score.', 'Check that no new score was returned in the last 5 minutes.', 'Tell the branches that officers now decide.'] }],
        ['CR-02', 'Credit operations manager', 58, { target_minutes: '30', back_on: 'The head of retail credit, after a check of 20 cases.', steps: ['Tell credit operations that the bureau score is stopping.', 'Turn off the nightly file and the live link to the bureau.', 'Move new applications to the manual credit check.', 'Check that the last ten applications carry no bureau score.'] }],
        ['CR-03', 'Vehicle loan desk', 44, { target_minutes: '60', steps: ['Tell the vehicle loan desk to price from the standard rate card.', 'Turn the pricing screen off in the loan system.', 'Check three new quotes against the rate card.'] }],
        ['FR-01', 'Fraud team', 43, { target_minutes: '15', stand_in: 'the fraud shift lead', back_on: 'The head of fraud and the head of model risk.', steps: ['Turn off the vendor link in the application system.', 'Send every new application to manual review.', 'Check that no fraud score arrived in the last 5 minutes.', 'Tell the vendor.'] }],
        ['FR-02', 'Branch staff', 42, { target_minutes: '30', steps: ['Turn off the face match on the photo screen.', 'Branch staff compare the photo with the ID by hand.', 'Check that new customers reach a person.'] }],
        ['CO-01', 'Collections manager', 41, { target_minutes: '60', steps: ['Turn off the nightly priority job.', 'Load the call list sorted by days overdue.', 'Check that the first ten calls follow the new list.'] }],
        ['CO-02', 'Digital team lead', 78, { target_minutes: '5', stand_in: 'the duty engineer', back_on: 'The head of collections and the head of model risk.', steps: ['Turn the setting reminders.ai to off for all branches.', 'Added after the test: stop the scheduled job that sends at 6 pm.', 'Empty the queue of messages that wait to go out.', 'Check with the message service that nothing was sent in the last minute.', 'Staff send the standard letter.'] }],
        ['FN-01', 'Finance controller', 39, { target_minutes: '240', steps: ['Tell the finance team that the last approved provision rates apply.', 'Take the model out of the month-end run.', 'Check the provision report against the approved rates.'] }],
      ].map(([ref, who, n, d]) => [ref, 'switch_off', { stand_in: null, back_on: null, ...d, steps: d.steps.join('\n') }, who, n]),
      ['FR-02', 'contract', { contract: 'Face match licence, signed last year', documents: '4.1', audit: '9.1, with the RBI named in 9.2', continuity: '12.1, support at any hour', exit: '14.2, 60 days with photos deleted' }, 'Vendor manager', 58],
      ['FR-02', 'notice', { words: 'We use an automated check to compare your photo with your ID. You can ask for one of our staff to do it instead.', place: 'The screen before the photo is taken, in English and Hindi', person: 'The button "Ask our staff" on the same screen. A person calls back within one working day.' }, 'Head of operations', 30],
      ['FR-02', 'stress', { tried: 'Printed photos, photos on another screen, a paper mask, very low light and a photo of a photo. 200 tries in all.', tested_on: at(47), tested_by: 'Model validation team', found: '194 of 200 were turned away. The six that passed were all in very low light.', held: 'Partly', next: 'Ask for a second photo in low light before anyone passes.' }, 'Model validation team', 46],
      ['CR-01', 'stress', { tried: 'Empty income, income of 10 crore, age 17, a bureau file from the wrong month, and incomes lowered by a tenth.', tested_on: at(41), tested_by: 'Model validation team', found: 'Impossible values went to a credit officer. With lower incomes, approvals fell by 4 points and the order of the customers stayed.', held: 'Yes', next: null }, 'Model validation team', 39],
      ['CR-01', 'explain', { needed: 'The main reasons for each result', reached: 'The main reasons for each result', why: 'A customer who is refused can be told the main reasons, and an officer sees them on the screen.', controls: null }, 'Head of retail credit', 39],
      ['FR-02', 'explain', { needed: 'The main reasons for each result', reached: 'Only how it works in general', why: 'It gives a number for how alike two photos are, and no reason.', controls: 'Nobody is refused by it alone. A person compares the photos and writes down what they saw.' }, 'Head of operations', 30],
      ['CR-01', 'document', { where: 'Personal loan scorecard, model document 4.1, in the credit policy folder', written_by: 'Model development team', written_on: at(60), agreed_by: 'Head of retail credit' }, 'Model development team', 38],
      ['CR-01', 'training', { who: '24 credit officers and 3 team leads', what: 'What the score looks at, where it is weak, when to overrule it and how to write down why.', trained_on: at(50), by: 'Model risk team', checked: 'Ten sample files each. 21 of 24 passed the first time, the others after a second session.', next_due: at(-315) }, 'Head of retail credit', 38],
      ['CR-02', 'exit_plan', { replacement: 'A second bureau whose score is already bought for one product.', notice: '90 days', time: 'About 8 weeks', data_back: 'Scores of the last 3 years come as a file each quarter.', owner: 'Credit operations manager', rehearsed_on: null, review_on: at(-150) }, 'Vendor manager', 38],
      ['CO-02', 'built_on', { base: 'An open language model with 7 billion parameters, from the page of its publisher', revision: 'The revision of March. The fingerprints of its files are in the release note.', licence: 'Apache 2.0. Commercial use is allowed.', libraries: null, service: 'Our own servers', watched: 'The digital team reads the publisher\'s page on the first Monday of each month.' }, 'Digital team lead', 38],
      ['CS-01', 'data_place', { service: 'The chatbot company, on a public cloud', sent: 'What the customer types, with the phone number cut out', countries: 'Not told by the vendor yet', abroad: 'Not known', kept: null, allowed: null }, 'Vendor manager', 25],
      ['CS-01', 'contract', { contract: 'Chatbot terms of service, accepted online', documents: '3', audit: null, exit: '12' }, 'Vendor manager', 25],
    ],
    files: [
      { ref: 'FR-02', about: 'validation', n: 264, by: 'Model validation team', name: 'Validation of the face match, signed.pdf', bytes: await paper('Validation of the face match, version 3.2', ['Outcome: fit with conditions.', 'We tested 2,000 made-up pairs of photos. In good light it was right in 99 of 100 cases, in low light in 91 of 100.', 'Condition: ask for a second photo before a customer is turned away.', 'The person who signs did not build, buy, own or use this model.'], { who: 'Example head of validation', on: at(266) }) },
      { ref: 'CR-01', about: 'validation', n: 38, by: 'Model validation team', name: 'Validation of the scorecard, signed.pdf', bytes: await paper('Validation of the personal loan scorecard, version 4.1', ['Outcome: fit with conditions.', 'We checked the data, the method and the results on 11,680 loans of last year. The score ranks customers well: 14 in 100 went bad in the lowest band, 1 in 100 in the highest.', 'Conditions: a separate cut-off for people new to credit, and a written reason for each override.', 'The person who signs did not build, own or use this model.'], { who: 'Example head of validation', on: at(40) }) },
      { ref: 'CR-01', about: 'validation', n: 38, by: 'Model validation team', name: 'Results by score band.csv', bytes: bands() },
      { ref: 'CR-02', about: 'contract', n: 58, by: 'Vendor manager', name: 'Bureau services agreement, clauses 7, 11, 15 and 18.pdf', bytes: await paper('Bureau services agreement, extract', ['7.2 The supplier gives the lender documents that describe the score and its limits.', '11.1 The lender may audit the supplier once a year. 11.3 The same right belongs to the Reserve Bank of India.', '15.2 The supplier keeps a second data centre, and runs the service for 60 days more if it stops the business.', '18 Either side may leave with 90 days of notice. The supplier returns the data.']) },
      { ref: 'FR-02', about: 'contract', n: 58, by: 'Vendor manager', name: 'Face match licence, clauses 4, 9, 12 and 14.pdf', bytes: await paper('Face match licence, extract', ['4.1 The supplier gives the lender a description of the method, its limits and its test results.', '9.1 The lender may audit the supplier with 30 days of notice. 9.2 The same right belongs to the Reserve Bank of India.', '12.1 The supplier answers at any hour, and has the service back within four hours.', '14.2 The lender may leave with 60 days of notice. The supplier deletes all photos and confirms it in writing.']) },
      { ref: 'FR-02', about: 'notice', n: 30, by: 'Head of operations', name: 'Wording on the photo screen.txt', bytes: Buffer.from('Made-up example, only for the Halvor demo.\n\nWe use an automated check to compare your photo with your ID. You can ask for one of our staff to do it instead.\n[Ask our staff]\n') },
      { ref: 'CR-02', about: 'incident', n: 62, by: 'Credit operations', name: 'Email from the bureau partner.eml', bytes: Buffer.from('From: support@bureau-partner.invalid\r\nTo: credit.operations@example-finance.invalid\r\nSubject: Missing file\r\n\r\nMade-up example, only for the Halvor demo.\r\n\r\nThe nightly file was not sent. We are sorry. The right file is in place now.\r\n') },
      { ref: 'CR-01', about: 'drill', n: 42, by: 'Operations manager', name: 'Switch-off log CR-01.txt', bytes: Buffer.from('Made-up example, only for the Halvor demo.\n\n11:04 setting scorecard.enabled set to false\n11:06 last call answered\n11:11 no calls in five minutes, queue with officers\n') },
      { gap: 'board_committee', about: 'gap', n: 14, by: 'Company secretary', name: 'Risk committee terms, section 6.pdf', bytes: await paper('Risk committee of the Board: terms, section 6', ['The committee approves the indicators for model risk, reviews the risk tiers each year and reads every validation of a high-risk model.']) },
    ],
  };
}

/**
 * The tour, in the order a buyer asks, and the other places worth a look.
 * `ids` maps a Model ID to its page, `review` is the finished review. `at` is
 * the part of the page to scroll to.
 */
function tour(ids, review) {
  const page = (ref, tab) => `/models/${ids[ref.toLowerCase()] || ''}${tab ? `?tab=${tab}` : ''}`;
  return {
    tour: [
      { title: 'What you have, and what is wrong', href: '/models', at: 'mi-list', say: 'Every model in one list, live and retired, built here or bought, with its risk tier, its owner and what is still open. The four numbers at the top are what needs a person today.' },
      { title: 'One model, with its proof', href: page('FR-02', 'proof'), at: null, say: 'The contract clauses, the words that customers see, and who takes over by hand. Each has the file behind it, who added it and when. Open one.' },
      { title: 'Who approved it?', href: page('FR-01'), at: 'mi-tier-h', say: 'The score gave Medium. The head of model risk raised it to High, and the reason stays. Below that, under "Going live", is who let it stay in use, and why.' },
      { title: 'What went wrong, and was it put right?', href: page('CR-02', 'incidents'), at: 'mi-inc-h', say: 'Three days of applications were scored on old data. You see how many customers it touched, the cause and what was done for them. Nobody can tidy the story later.' },
      { title: 'What changed since the last meeting?', href: '/models/compare', at: null, say: 'Two dates, and everything that moved between them, model by model. It is ready as a PDF for the committee.' },
      { title: 'What will the RBI ask?', href: '/models/gaps?gap=contracts', at: 'mi-gap-contracts', say: 'Each requirement by paragraph, with its owner and date. This one is open: two contracts still lack terms. The clauses and files of the others are right below it.' },
      { title: 'Can you switch each one off?', href: '/models/switch-off', at: null, say: 'For every live model: who may stop it, the steps, what takes over, and whether anyone has tried. Your team turns the model off. Halvor keeps the plan and the proof.' },
      { title: 'The report your Board gets', href: `/models/full-review?id=${review || ''}`, at: null, say: 'A finished review of all 35 requirements, checked by a second person. Its findings are the same ones that you saw in the tracker. Download the report.' },
    ],
    more: [
      { title: 'Is it still working?', href: page('FR-01', 'performance'), at: 'mi-perf-h' },
      { title: 'Is it fair to every customer?', href: page('CR-01', 'fairness'), at: 'mi-fair-h' },
      { title: 'Can you trust a score that you bought?', href: page('CR-02', 'performance'), at: 'mi-second-h' },
      { title: 'Do people overrule it, and are they right?', href: page('CR-01', 'performance'), at: 'mi-over-h' },
      { title: 'A model that nobody approved', href: page('CS-01'), at: 'mi-live-h' },
      { title: 'A finding that waits for a decision', href: page('FR-01', 'validation'), at: null },
      { title: 'One switch-off test, in detail', href: page('CR-01', 'switch'), at: 'mi-off-h' },
      { title: 'What did your vendors send?', href: '/models/vendors', at: null },
      { title: 'Has anyone changed the history?', href: '/models/team', at: 'mi-rc-h' },
      { title: 'The quick check, for your own company', href: '/models/readiness', at: null },
    ],
  };
}

module.exports = { NAME, dated, lender, review, checks, fairness, challenge, overrides, incident, drills, vendors, proof, tour, addDays };

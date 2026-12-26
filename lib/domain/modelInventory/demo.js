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
const { openPdf, L, SOFT } = require('./pdfKit');

const NAME = 'Example Finance Limited';
const addDays = (today, n) => (n === null || n === undefined ? null : new Date(Date.parse(today) + n * 864e5).toISOString().slice(0, 10));
const DATES = ['commissioned_on', 'last_validated_on', 'exception_ends_on', 'decommissioned_on', 'scored_on', 'decided_on', 'tested_on', 'due_on'];
const dated = (row, today) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, DATES.includes(k) ? addDays(today, v) : v]));

/** The lender with real dates, counted from today. */
const lender = (today) => ({
  models: LENDER.models.map((m) => ({ values: dated(m.values, today), scoring: m.scoring ? dated(m.scoring, today) : null, approval: m.approval ? dated(m.approval, today) : null })),
  tests: LENDER.tests.map((t) => dated(t, today)), gaps: LENDER.gaps.map((g) => dated(g, today)),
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

/** A made-up proof file that opens as a real PDF and says what it is. */
async function paper(title, lines) {
  const { write, para, finish, at } = openPdf({ title, organisation: NAME });
  write(`${NAME} (made-up lender, for demonstration)`, L, at.y, { size: 10, color: SOFT }); at.y += 24;
  para(title, { f: 'serif', size: 24, after: 10 });
  for (const l of lines) para(l, { size: 10.5 });
  return finish('A made-up file, only for the Halvor demo.');
}

/** What stands behind the answers of the made-up lender: who let each model go live, the detail of each yes, and the files. */
async function proof(today) {
  const at = (n) => addDays(today, -n), head = 'Chief risk officer';
  return {
    // CS-01 and FN-02 are live with no approval, so the demo shows what that looks like.
    approvals: [['CR-01', 380], ['CR-02', 380], ['CR-03', 300], ['FR-01', 400], ['FR-02', 210], ['CO-01', 240], ['FN-01', 365]].map(([ref, n]) => ({ ref, on: at(n), to_status: 'Live', ends_on: null, done_by: head, reason: 'The validation was read and the owner accepts the limits on its use.' }))
      .concat({ ref: 'CO-02', on: at(100), to_status: 'Live with exception', ends_on: at(9), done_by: head, reason: 'May run in one region for three months while the validation is finished. Every message is read by a person before it goes out.' }),
    claims: [
      ['CR-02', 'contract', { contract: 'Bureau services agreement, signed two years ago', documents: '7.2', audit: '11.1, with the RBI named in 11.3', exit: '18, 90 days with data returned' }, 'Vendor manager', 58],
      ['CR-02', 'fallback', { what: 'Manual credit check.', run_by: 'Credit operations manager', tried_on: at(71), went: 'It ran for one day during the bureau file incident.' }, 'Credit operations manager', 60],
      ['CR-01', 'fallback', { what: 'Applications go to a credit officer.', run_by: 'Operations manager', tried_on: at(42), went: 'Officers handled the queue during the drill.' }, 'Operations manager', 41],
      ...[['CR-03', 'Standard rate card.', 'Vehicle loan desk'], ['FR-01', 'All applications go to manual review.', 'Fraud team'], ['FR-02', 'Staff compare the photo by hand.', 'Branch staff'], ['CO-01', 'Calls go by days overdue.', 'Collections manager'], ['CO-02', 'Staff use the standard letter.', 'Collections manager'],
        ['CS-01', 'Calls go to the contact centre.', 'Contact centre lead'], ['FN-01', 'Last approved provision rates.', 'Finance controller'], ['FN-02', 'Contract dates only.', 'Treasury desk']].map(([ref, what, who], i) => [ref, 'fallback', { what, run_by: who, tried_on: at(50 + i * 9), went: 'It worked for half a day.' }, who, 40 + i]),
      ['FR-02', 'contract', { contract: 'Face match licence, signed last year', documents: '4.1', audit: '9', exit: '14.2' }, 'Vendor manager', 58],
      ['FR-02', 'notice', { words: 'We use an automated check to compare your photo with your ID. You can ask for one of our staff to do it instead.', place: 'The screen before the photo is taken, in English and Hindi', person: 'The button "Ask our staff" on the same screen. A person calls back within one working day.' }, 'Head of operations', 30],
      ['CS-01', 'contract', { contract: 'Chatbot terms of service, accepted online', documents: '3', audit: null, exit: '12' }, 'Vendor manager', 25],
    ],
    files: [
      { ref: 'CR-01', about: 'validation', n: 38, by: 'Model validation team', name: 'Validation report CR-01, signed.pdf', bytes: await paper('Validation of the personal loan scorecard', ['Outcome: fit with conditions.', 'Signed by the head of model validation. This person does not build, own or use the model.']) },
      { ref: 'CR-02', about: 'contract', n: 58, by: 'Vendor manager', name: 'Bureau services agreement, clauses 7, 11 and 18.pdf', bytes: await paper('Bureau services agreement, extract', ['7.2 The supplier gives the lender documents that describe the score and its limits.', '11.1 The lender may audit the supplier once a year. 11.3 The same right belongs to the Reserve Bank of India.', '18 Either side may leave with 90 days of notice. The supplier returns the data.']) },
      { ref: 'CR-02', about: 'incident', n: 62, by: 'Credit operations', name: 'Email from the bureau partner.eml', bytes: Buffer.from('From: support@bureau-partner.invalid\r\nTo: credit.operations@example-finance.invalid\r\nSubject: Missing file\r\n\r\nThe nightly file was not sent. We are sorry. The right file is in place now.\r\n(A made-up email, only for the Halvor demo.)\r\n') },
      { ref: 'CR-01', about: 'drill', n: 42, by: 'Operations manager', name: 'Switch-off log CR-01.txt', bytes: Buffer.from('11:04 setting scorecard.enabled set to false\n11:06 last call answered\n11:11 no calls in five minutes, queue with officers\n(A made-up log, only for the Halvor demo.)\n') },
      { ref: 'FR-02', about: 'notice', n: 30, by: 'Head of operations', name: 'Wording on the photo screen.txt', bytes: Buffer.from('We use an automated check to compare your photo with your ID. You can ask for one of our staff to do it instead.\n[Ask our staff]\n(Made up, only for the Halvor demo.)\n') },
      { gap: 'board_committee', about: 'gap', n: 90, by: 'Company secretary', name: 'Risk committee terms, section 6.pdf', bytes: await paper('Risk committee of the Board: terms, section 6', ['The committee approves the indicators for model risk, reviews the risk tiers each year and reads every validation of a high-risk model.']) },
    ],
  };
}

/** Each stop of the tour. `ids` maps a Model ID to its page. */
const tour = (ids) => {
  const page = (ref, tab) => `/models/${ids[ref.toLowerCase()] || ''}${tab ? `?tab=${tab}` : ''}`;
  return [
    { title: 'Every model in one list', href: '/models', say: 'Live and retired, built here or bought. Halvor counts what is missing and what needs fixing.' },
    { title: 'How risky is it, and who said so?', href: page('FR-01'), say: 'Eleven short questions give the tier. A person approves it or changes it, with a reason that stays.' },
    { title: 'Who let it go live?', href: page('CS-01'), say: 'Nobody did, so Halvor says so everywhere. Only an Approver can put a model live, with a name, a reason and an end date for any exception.' },
    { title: 'Is it still working?', href: page('FR-01', 'performance'), say: 'The customers have changed since this model was built, and it now tells good from bad less well.' },
    { title: 'Is it fair to every customer?', href: page('CR-01', 'fairness'), say: 'People over 55 are approved much less often, though those approved repay as well as the rest. Halvor shows the gap. A person decides what it means.' },
    { title: 'Can you trust a score you bought?', href: page('CR-02', 'performance'), say: 'The bureau partner will not explain its method. Next to the lender\'s own scorecard, on the same loans, its score finds fewer of the bad ones.' },
    { title: 'Do people overrule it, and are they right?', href: page('CR-01', 'performance'), say: 'Officers decide against the scorecard now and then. The loans they approved against it went bad more often.' },
    { title: 'What went wrong, and was it put right?', href: page('CR-02', 'incidents'), say: 'What happened, how many customers it touched, the cause and what was done for them. Lines are only added, so nobody can tidy the story later.' },
    { title: 'A problem gets an owner and a date', href: page('FR-01', 'validation'), say: 'Halvor wrote this finding from the check. Raise it or turn it down. Nothing is decided without a person.' },
    { title: 'Can you switch it off?', href: page('FR-01', 'switch'), say: 'Who can stop it, what takes over, and proof that it was tested.' },
    { title: 'What did your vendors send?', href: '/models/vendors', say: 'Each vendor with its models, what it has sent and what it will not send. The questions for it are a Word file.' },
    { title: 'What the RBI asks for', href: '/models/gaps', say: 'Each requirement by paragraph. Open 45 on vendor contracts to see the clause numbers, the file, who added it and when. The evidence report prints the same.' },
    { title: 'What a full review looks like', href: '/models/full-review', say: 'A finished review with proof for every judgement. Download the report the Board gets, and the draft policy in Word.' },
    { title: 'Has anyone changed the history?', href: '/models/team', say: 'Run the record check. It finds lines that were changed or removed in the database.' },
    { title: 'Where does your company stand?', href: '/models/readiness', say: 'Take the readiness check together. It takes about five minutes and ends in a report. Download it before you leave the demo.' },
  ];
};

module.exports = { NAME, lender, review, checks, fairness, challenge, overrides, incident, drills, vendors, proof, tour, addDays };

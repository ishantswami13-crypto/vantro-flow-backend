'use strict';
// lib/domain/modelInventory/demo.js — what is in the demo lender, and the tour
// that walks a visitor through it.

const crypto = require('crypto');
const LENDER = require('./demoLender.json');
const REVIEW = require('./demoReview.json');
const P = require('./performance');
const F = require('./fairness');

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

/** What the made-up vendors have sent so far. */
const vendors = (today) => {
  const it = (status, ago, note = null) => ({ status, on: addDays(today, -ago), note });
  return [
    { name: 'Bureau partner', role: 'Credit bureau', contact: 'Account manager', items: { docs: it('Received', 60), results: it('Received', 60), audit: it('Received', 60), exit: it('Received', 60), changes: it('Received', 60), validation: it('Refused', 41, 'They say that the method is secret.') } },
    { name: 'Fraud partner', role: 'Vendor', contact: 'Customer success manager', items: { docs: it('Received', 50), validation: it('Asked', 44), results: it('Asked', 44), audit: it('Asked', 20), exit: it('Asked', 20) } },
  ];
};

/** Each stop of the tour. `ids` maps a Model ID to its page. */
const tour = (ids) => {
  const page = (ref, tab) => `/models/${ids[ref.toLowerCase()] || ''}${tab ? `?tab=${tab}` : ''}`;
  return [
    { title: 'Every model in one list', href: '/models', say: 'Live and retired, built here or bought. Halvor counts what is missing and what needs fixing.' },
    { title: 'How risky is it, and who said so?', href: page('FR-01'), say: 'Eleven short questions give the tier. A person approves it or changes it, with a reason that stays.' },
    { title: 'Is it still working?', href: page('FR-01', 'performance'), say: 'The customers have changed since this model was built, and it now tells good from bad less well.' },
    { title: 'Is it fair to every customer?', href: page('CR-01', 'fairness'), say: 'People over 55 are approved much less often, though those approved repay as well as the rest. Halvor shows the gap. A person decides what it means.' },
    { title: 'A problem gets an owner and a date', href: page('FR-01', 'validation'), say: 'Halvor wrote this finding from the check. Raise it or turn it down. Nothing is decided without a person.' },
    { title: 'Can you switch it off?', href: page('FR-01', 'switch'), say: 'Who can stop it, what takes over, and proof that it was tested.' },
    { title: 'What did your vendors send?', href: '/models/vendors', say: 'Each vendor with its models, what it has sent and what it will not send. The questions for it are a Word file.' },
    { title: 'What the RBI asks for', href: '/models/gaps', say: 'Each requirement by paragraph, with an owner. Download the evidence report to see what you can show today.' },
    { title: 'What a full review looks like', href: '/models/full-review', say: 'A finished review with proof for every judgement. Download the report the Board gets, and the draft policy in Word.' },
    { title: 'Has anyone changed the history?', href: '/models/team', say: 'Run the record check. It finds lines that were changed or removed in the database.' },
    { title: 'Where does your company stand?', href: '/models/readiness', say: 'Take the readiness check together. It takes about five minutes and ends in a report. Download it before you leave the demo.' },
  ];
};

module.exports = { NAME, lender, review, checks, fairness, vendors, tour, addDays };

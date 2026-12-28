// FILE: tests/modelInventory.round11.test.js
// What experts in AI agents, collections, co-lending, Word reports, bureau
// scores and fraud found: an agent hidden behind another type, a tool that
// threatens, a summary that left out the bad news, and a cut-off nobody watched.
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.round11.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../lib/domain/modelInventory/performance');
const A = require('../lib/domain/modelInventory/deep/answers');
const { CLAIMS, canRefuse, canHarm } = require('../lib/domain/modelInventory/proof');
const { pointsOf, needsFairness } = require('../lib/domain/modelInventory/points');
const { computeModel, summarise, todayIST, addMonths } = require('../lib/domain/modelInventory/logic');
const { vendorList } = require('../lib/domain/modelInventory/vendors');
const { planFor } = require('../lib/domain/modelInventory/validationPlan');
const { measures, forWhat, partnerSummary } = require('../lib/domain/modelInventory/partnerSummary');
const { modelDocument, tests: testsOf } = require('../lib/domain/modelInventory/modelDocument');
const { DEFAULT_SETTINGS } = require('../lib/domain/modelInventory/catalog');

const today = todayIST(), soon = addMonths(today, 6);
const LIFE = { validations: [], findings: [], changes: [], checks: [], incidents: [], fairness: [], challenges: [], overrides: [] };
const model = (x) => { const m = { id: '1', name: 'M', model_ref: 'M', kind: 'Model', status: 'Live', proofs: [], claims: {}, scores: null, life: LIFE, ...x }; return { ...m, ...computeModel(m, { lastPass: m.pass || null, lastTest: m.last || null, life: null }), signals: m.signals || null }; };
const point = (m, key) => pointsOf(m).find((p) => p.key === key);

test('an AI that acts by itself needs limits, whatever type it was given', () => {
  const chat = (x) => model({ model_type: 'Generative AI', ...x });
  assert.equal(point(chat({}), 'agent_limits').missing[0].field, 'acts_alone', 'nobody said, so it is asked');
  assert.equal(point(chat({ acts_alone: 'No' }), 'agent_limits'), undefined);
  assert.equal(point(chat({ acts_alone: 'Yes' }), 'agent_limits').missing[0].at, 'proof');
  assert.equal(point(model({ model_type: 'Machine learning' }), 'agent_limits'), undefined, 'a scorecard is not asked');
  assert.equal(CLAIMS.agent.only(chat({ acts_alone: 'Yes' })), null);
  assert.equal(CLAIMS.agent.only(chat({ acts_alone: 'No' })).field, 'acts_alone');
  assert.equal(chat({ acts_alone: 'Yes', scores: null }).route, 'Senior management committee');
  assert.equal(summarise([model({ model_type: 'Other AI', acts_alone: 'Yes' })]).facts.liveAgents, 1);

  const whole = { alone: 'Answer', person: 'Refunds', never: 'Threaten', reach: 'Ledger: read', limits: '50 messages an hour', allowed_by: 'CRO', log: 'Splunk', next_review: soon };
  assert.deepEqual(CLAIMS.agent.lacks(whole, today), []);
  for (const log of ['Not logged', 'none', 'No logs yet', 'not recorded anywhere']) assert.deepEqual(CLAIMS.agent.lacks({ ...whole, log }, today), ['Where its actions are logged'], log);
  assert.deepEqual(CLAIMS.agent.lacks({ ...whole, log: 'Notebook of the operations team' }, today), []);
  assert.equal(CLAIMS.agent.check({ ...whole, next_review: '2099-01-01' }).field, 'next_review');
  assert.equal(CLAIMS.agent.check({ ...whole, review_result: 'Fine' }).field, 'reviewed_on');
  assert.match(CLAIMS.agent.say({ ...whole, reviewed_on: today, reviewed_by: 'Asha', review_result: 'One right taken away' }), /Access last reviewed on .* by Asha: One right taken away\./);
});

test('a model that decides whom to call refuses nobody, and its conduct is tested', () => {
  const scores = [3, 2, 3, 2, 2, 2, 2, 2, 2, 2, 2];
  const calls = model({ name: 'Collections call priority', intended_use: 'Ranks overdue loans for calling', model_type: 'Machine learning', scores });
  assert.deepEqual([canHarm(calls), canRefuse(calls), needsFairness(calls), !!point(calls, 'reasons')], [true, false, true, false]);
  assert.equal(canRefuse(model({ name: 'Settlement offer model', business_area: 'Collections', intended_use: 'Approves settlements', scores })), true);
  assert.equal(canRefuse(model({ name: 'Personal loan scorecard', intended_use: 'Scores new applications', scores })), true);
  const steps = (m) => planFor(m).parts.flatMap((p) => p.steps.map((s) => s.text)).join('\n');
  assert.match(steps(calls), /called, visited or passed on/); assert.match(steps(calls), /8 in the morning/);
  assert.match(steps(model({ name: 'Payment reminder writer', model_type: 'Generative AI' })), /threaten, shame or lie/);
  assert.doesNotMatch(steps(model({ name: 'Personal loan scorecard', model_type: 'Statistical' })), /threaten|8 in the morning/);
});

test('marked answers: one that breaks a rule is one too many', () => {
  const file = (marks) => ({ live: Buffer.from(`id,mark,kind\n${marks.map((m, i) => `${i + 1},${m},${i % 2 ? 'Traps' : 'Fees'}`).join('\n')}`) });
  const marks = Array.from({ length: 100 }, () => 'right'); marks[7] = 'Breaks a rule'; marks[8] = 'wrong';
  const r = A.run(file(marks), { id: 'id', mark: 'mark', topic: 'kind' });
  assert.equal(r.state, 'Over'); assert.match(r.result.headline, /^1 answer of 100 broke a rule\. One is too many\. Another 1 was wrong/);
  assert.match(r.result.points[0], /"Traps" 1/); assert.deepEqual(r.result.tables[0].columns.at(-1), 'Broke a rule');
  const f = A.findings({ ...r, label: 'July' }, { tier: 'Low' })[0];
  assert.deepEqual([f.severity, f.title], ['High', '1 answer broke a rule, July']);
  const clean = A.run(file(marks.map(() => 'right')), { id: 'id', mark: 'mark' });
  assert.equal(clean.result.numbers.length, 4, 'the count shows only when there is one');
});

test('a cut-off is watched, and so is a yes or no score', () => {
  const make = (n, share, hitsOfBad) => { const scores = [], bad = []; for (let i = 0; i < n; i++) { const isBad = i % 20 === 0, flagged = isBad ? (i / 20) % 10 < hitsOfBad * 10 : (i * 7919) % 1000 < share * 1000; scores.push(flagged ? 90 - (i % 5) : 10 + (i % 40)); bad.push(isBad); } return { scores, bad, blank: 0 }; };
  const limits = P.checkLimits({ cutoff: '80' }).value, o = { higherIsSafer: false, limits };
  assert.equal(limits.cutoff, 80); assert.ok(P.checkLimits({ cutoff: 'x' }).error); assert.equal('cutoff' in P.checkLimits({}).value, false);
  const ref = P.runCheck(make(10000, 0.05, 0.8), o).result;
  assert.deepEqual([ref.cut.at, ref.cut.caught, ref.cut.own], [80, 0.8, false]); assert.ok(ref.cut.right > 0.4 && ref.cut.right < 0.5);
  const later = P.runCheck(make(10000, 0.05, 0.5), { ...o, reference: ref });
  assert.match(later.result.reasons.join(' '), /The cut-off of 80 finds fewer of the bad ones: 50\.0%, against 80\.0%/);
  const flood = P.runCheck(make(10000, 0.25, 0.8), { ...o, reference: ref });
  assert.equal(flood.state, 'Over'); assert.match(flood.result.reasons.join(' '), /More are at or above the cut-off of 80/);
  const yes = (k) => ({ scores: Array.from({ length: 4000 }, (_, i) => (i % 1000 < k ? 1 : 0)), bad: null, blank: 0 });
  const r2 = P.runCheck(yes(20), { higherIsSafer: false }).result;
  assert.deepEqual([r2.cut.at, r2.cut.share, r2.cut.own], [1, 0.02, true]);
  const up = P.runCheck(yes(60), { higherIsSafer: false, reference: r2 });
  assert.equal(up.state, 'Over'); assert.match(up.result.reasons.join(' '), /6\.0%, against 2\.0%/);
  assert.equal(P.runCheck(yes(20), { higherIsSafer: false, reference: { ...r2, cut: undefined } }).state, 'Within', 'an old reference without a cut-off claims nothing');
});

test('a vendor counts for the models that take its score as an input', () => {
  const list = [model({ id: 'a', name: 'Credit bureau score', model_ref: 'CR-02', vendor: 'Bureau One', source: 'Vendor' }), model({ id: 'b', name: 'Scorecard', model_ref: 'CR-01', inputs_from: 'Loan ledger, bureau score' }),
    model({ id: 'c', name: 'ECL', model_ref: 'FN-01', inputs_from: 'Feed from Bureau One' }), model({ id: 'd', name: 'Chatbot', model_ref: 'CS-01', inputs_from: 'Loan ledger' })];
  const v = vendorList([], list, DEFAULT_SETTINGS, today)[0];
  assert.deepEqual([v.live, v.fed.map((m) => m.model_ref), v.share], [1, ['CR-01', 'FN-01'], 0.75]);
  assert.match(v.points.join(' '), /75% of your live models rely on it, 2 of them through an input/);
  const l = summarise(list).limits.find((x) => x.key === 'oneVendor');
  assert.deepEqual([l.count, l.over, l.note], [3, true, '2 of them take a result from it as an input']);
});

test('the page for a partner shows the bad news too, and can be about one partner', async () => {
  const m = [model({ id: 'a', used_for: 'Personal loans, Bank Alpha', signals: { check: { state: 'Over' }, fairness: [{ state: 'Over' }] } }), model({ id: 'b', used_for: 'Not public' })];
  m[0].attention = ['Live without approval', 'Performance outside its limits', 'One group approved much less often'];
  const now = Object.fromEntries(measures(m).map((r) => [r.measure, [r.now, r.of]]));
  assert.deepEqual(now['Live models that a named person approved, as they are now'], [1, 2]);
  assert.deepEqual(now['Of those, inside their limits at the last check'], [0, 1]);
  assert.deepEqual(now['Of those, without one group that does much worse'], [0, 1]);
  assert.deepEqual([forWhat(m[0]), forWhat(m[1])], [['Personal loans', 'Bank Alpha'], []]);
  const pdf = await partnerSummary({ organisation: 'Test Finance', today, models: m, usedFor: 'bank alpha', summary: summarise(m), evidence: { counts: { total: 1, shown: 0, written: 0, open: 1, na: 0 } }, final: null, seal: null });
  assert.equal(pdf.subarray(0, 4).toString(), '%PDF');
});

test('the model document tells of a failed switch-off, a change that waits, and keeps the record\'s own brackets', () => {
  const m = model({ name: 'Score [new]', intended_use: 'Loans [see policy 4]', scores: null, last: { on: today, result: 'Fail', stopped: false, nothing_calls: true, fallback_worked: true }, pass: '2026-01-05', life: { ...LIFE, changes: [{ status: 'Asked', what: 'New cut-off', size: 'Big' }] } });
  assert.match(testsOf(m)[0][2], /^Did not pass: it did not stop\. It last passed on 5 Jan 2026\.$/);
  const d = modelDocument({ organisation: 'Test Finance', today, model: m }), text = d.buf.toString('utf8');
  assert.match(text, /New cut-off/); assert.match(text, /Waits for approval/); assert.doesNotMatch(text, /No change is on record/);
  assert.match(text, /Loans \[see policy 4\]/); assert.doesNotMatch(text, /highlight[^>]*><\/w:rPr><w:t[^>]*>\[see policy 4\]/);
  const plain = modelDocument({ organisation: 'Test Finance', today, model: { ...m, name: 'Score', intended_use: 'Loans' } });
  assert.equal(d.blanks, plain.blanks);
});

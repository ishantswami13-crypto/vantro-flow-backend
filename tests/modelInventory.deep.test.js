// FILE: tests/modelInventory.deep.test.js
// The four deep tests on a made-up lender: clean files stay quiet, planted
// faults are found, no loan number gets into a result, and odd files are
// refused with a sentence. No database needed.
//
// Run: node --test tests/modelInventory.deep.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('./helpers/madeUpLender');
const { openCases, toNumber, toDate } = require('../lib/domain/modelInventory/deep/caseFile');
const { checkCard, readCard, cardTemplate } = require('../lib/domain/modelInventory/deep/card');
const replay = require('../lib/domain/modelInventory/deep/replay');
const weak = require('../lib/domain/modelInventory/deep/weakSpots');
const retest = require('../lib/domain/modelInventory/deep/retest');
const answers = require('../lib/domain/modelInventory/deep/answers');
const provisions = require('../lib/domain/modelInventory/deep/provisions');
const { TESTS, work } = require('../lib/domain/modelInventory/deep');
const { deepReport } = require('../lib/domain/modelInventory/deep/report');

const card = checkCard(M.CARD).value;
const ok = (r) => { assert.equal(r.error, undefined, r.error); return r; };
/** Every result has the promised shape, holds no loan number, and is the same when run again. */
function sound(run) {
  const r = ok(run());
  assert.ok(['Within', 'Watch', 'Over', 'Cannot tell'].includes(r.state));
  for (const k of ['numbers', 'tables', 'points', 'cannot']) assert.ok(Array.isArray(r.result[k]), k);
  assert.ok(r.result.cannot.length, 'says what it does not show');
  const all = JSON.stringify(r.result);
  assert.ok(!/L1\d{5}|case-\d/.test(all), 'no loan number in the result');
  assert.ok(!/compliant|under-provided|proven cause|avoidable|undefined|NaN/i.test(all), all.match(/.{40}(compliant|under-provided|proven cause|avoidable|undefined|NaN).{20}/i)?.[0]);
  assert.equal(JSON.stringify(run().result), all, 'same file, same result');
  return r;
}

test('files: personal data, odd files and Excel files are refused; Indian numbers and dates are read', () => {
  const refused = (t) => openCases(Buffer.from(t)).error;
  assert.match(refused('id,pan\n1,2\n'), /pan/i);
  assert.match(refused(`id,x\n${Array.from({ length: 9 }, (_, i) => `${i},${6 + (i % 4)}${i}7654321${i}`).join('\n')}`), /phone/i);
  assert.match(refused(`id,x\n${Array.from({ length: 9 }, (_, i) => `${i},a${i}@example.com`).join('\n')}`), /email/i);
  assert.ok(refused(''));
  assert.ok(openCases(Buffer.from([0x50, 0x4b, 3, 4, 0, 0])).error, 'xlsx');
  assert.equal(refused('id,product_name\n1,Two-wheeler\n'), undefined, 'a product name is not a person');
  assert.deepEqual([toNumber('₹ 1,25,000'), toNumber('45%'), toNumber('abc')], [125000, 0.45, null]);
  assert.equal(toDate('31/03/2026'), '2026-03-31');
});

test('points table: read from CSV or JSON, checked for gaps and overlaps', () => {
  const t = ok(readCard(Buffer.from(cardTemplate())));
  assert.deepEqual(ok(checkCard(JSON.parse(JSON.stringify(t.value)))).value, t.value, 'what is stored can be checked again');
  const csv = (s) => readCard(Buffer.from(`characteristic,from,to,values,points\n${s}`), { higher_is_safer: true });
  assert.ok(csv('a,1,5,,0\na,4,9,,1').error, 'overlap');
  assert.ok(csv('a,1,5,,0\na,8,9,,1').error, 'gap');
  assert.ok(checkCard({}).error);
});

test('replay: the planted fault is found to the loan, and a clean file is clean', () => {
  const l = M.lender({ blankFrom: '2026-04-01' }), wrong = l.rows.filter((r) => r.score !== r.approved).length;
  assert.ok(wrong > 500);
  const r = sound(() => replay.run({ live: l.file }, { ...M.REPLAY, card }));
  assert.equal(r.state, 'Over');
  assert.match(r.result.headline, new RegExp(`${wrong.toLocaleString('en-IN')} of 6,000.*bureau_score is blank.*28 points too low since 01-04-2026`));
  assert.equal(replay.findings(r, { tier: 'High' })[0].severity, 'High');
  const a = replay.affectedCsv({ live: l.file }, { ...M.REPLAY, card });
  assert.equal(a.count, wrong);
  assert.match(a.csv, /L1\d{5}/, 'the list for the lender does name the loans');

  const clean = sound(() => replay.run({ live: M.lender({ seed: 2 }).file }, { ...M.REPLAY, card }));
  assert.equal(clean.state, 'Within');
  assert.deepEqual(replay.findings(clean, {}), []);
});

test('replay: a scattered error with no pattern is still counted, and a formula in a cell is made harmless', () => {
  const l = M.lender({ n: 3000 });
  l.rows.forEach((r, i) => { if (i % 100 === 0) r.score += 5; });
  l.rows[0].loan_id = '=1+1';
  const r = ok(replay.run({ live: M.toCsv(l.rows, l.cols) }, { ...M.REPLAY, card }));
  assert.notEqual(r.state, 'Within');
  assert.match(r.result.headline, /30 of 3,000/);
  assert.ok(!/(^|\n)"?=1/.test(replay.affectedCsv({ live: M.toCsv(l.rows, l.cols) }, { ...M.REPLAY, card }).csv));
  assert.ok(replay.run({ live: l.file }, { ...M.REPLAY, score: 'nothing', card }).error);
  assert.ok(replay.run({ live: l.file }, { ...M.REPLAY, id: 'product', card }).error, 'a loan number that repeats');
});

test('replay: one loan is added up line by line', () => {
  const s = replay.scoreOne(card, { bureau_score: '', foir: '0.35', months_in_job: '40', residence: 'Owned' });
  assert.deepEqual([s.score, s.lines.find((x) => x.column === 'bureau_score').points], [320 + 28 + 31 + 24 + 26, 28]);
});

test('weak spots: the planted group is named, the parts add up, clean files are quiet', () => {
  const l = M.lender({ weak: 4, overrides: 0.25, n: 12000 }), r = sound(() => weak.run({ live: l.file }, M.WEAK));
  assert.equal(r.state, 'Over');
  assert.match(r.result.headline, /channel Dealer with product Two-wheeler/);
  const f = weak.findings(r, { tier: 'High' }).map((x) => x.title).join('\n');
  assert.match(f, /channel Dealer with product Two-wheeler/);
  assert.match(f, /refusals are approved anyway.*channel Dealer/);
  // The groups that carry no fault are not named.
  assert.ok(!/residence|Branch|App/.test(f), f);
  for (let seed = 11; seed < 17; seed++) {
    const c = ok(weak.run({ live: M.lender({ seed, n: 12000 }).file }, M.WEAK));
    assert.deepEqual(weak.findings(c, {}).filter((x) => /worse/.test(x.title)), [], `seed ${seed}`);
  }
  // Few bad loans: it says so instead of giving a clean bill.
  const few = ok(weak.run({ live: M.lender({ n: 1500, base: -4 }).file }, M.WEAK));
  assert.equal(few.state, 'Cannot tell');
});

const cases = (seed, { shift = 0, noise = 0 } = {}) => {
  const R = M.dice(seed), J = M.dice(seed + 77);
  return M.toCsv(Array.from({ length: 500 }, (_, i) => { const b = R() < 0.2 ? '' : 300 + Math.floor(R() * 600); return { case_id: `case-${i}`, bureau_score: b, city: ['Pune', 'Nagpur', 'Surat'][Math.floor(R() * 3)], answer: Math.round((b || 500) / 2 + R() * 100 + (b === '' ? shift : 0) + (J() - 0.5) * noise) }; }));
};
test('retest: a change is found with its lead, the same answers are quiet, altered inputs are not blamed on the model', () => {
  const o = { id: 'case_id', answer: 'answer', runs: [{ label: 'January', on: '2026-01-15' }, { label: 'June', on: '2026-06-15' }] };
  const r = sound(() => retest.run({ runs: [cases(3), cases(3, { shift: 60 })] }, o));
  assert.equal(r.state, 'Over');
  assert.match(JSON.stringify(r.result), /bureau_score is blank/);
  assert.equal(retest.findings(r, { vendor: 'FraudCo' }).length, 1);
  assert.equal(sound(() => retest.run({ runs: [cases(3), cases(3)] }, o)).state, 'Within');
  const changed = cases(3).toString().replace('Pune', 'Delhi');
  const a = retest.run({ runs: [cases(3), Buffer.from(changed)] }, o);
  assert.ok(a.error || !retest.findings(a, {}).length, 'the inputs changed, not the model');
  const p = ok(retest.panel({ columns: [{ name: 'bureau_score', kind: 'number', from: 300, to: 900 }], cases: 100 }));
  assert.equal(openCases(Buffer.from(p.csv)).count, p.cases);
});

const O = { grade: 'grade', loans: 'loans', exposure: 'ead', pd: 'pd', lgd: 'lgd', defaults: 'seen', unit: 'Rs crore', window_months: 12, pd_months: 12 };
const YES = { same_definition: true, same_window: true, same_loans: true, stage_one: true };
const grades = (seen) => M.toCsv(['A', 'B', 'C', 'D'].map((g, i) => ({ grade: g, loans: 2000, ead: 100, pd: [0.01, 0.02, 0.05, 0.1][i], lgd: 0.5, seen: seen[i] })));
test('provisions: more defaults than the PD is a question for the CFO, and only once the basis is confirmed', () => {
  const high = grades([21, 39, 210, 420]);
  const r = sound(() => provisions.run({ grades: high }, { ...O, confirmed: YES }));
  assert.equal(r.state, 'Over');
  // By hand: (210/2000 - 5%) x 100 x 50% + (420/2000 - 10%) x 100 x 50% = 2.75 + 5.5 = 8.25, and A and B cancel to about 0.
  assert.match(r.result.headline, /8\.[23]/);
  assert.ok(provisions.findings(r, {}).length);
  const no = ok(provisions.run({ grades: high }, O));
  assert.equal(no.state, 'Cannot tell');
  assert.ok(!/crore higher/.test(JSON.stringify(no.result)), 'no rupees without the basis');
  assert.equal(ok(provisions.run({ grades: grades([20, 41, 98, 203]) }, { ...O, confirmed: YES })).state, 'Within');
  assert.ok(provisions.run({ grades: grades([20, 41, 98, 2001]) }, { ...O, confirmed: YES }).error, 'more defaults than loans');
});

/** n marked answers: the first `made` are made up, the next `wrong` wrong, in two kinds of question. */
const answered = (n, made, wrong) => Buffer.from(`no,mark,kind,by\n${Array.from({ length: n }, (_, i) => `q${i + 1},${i < made ? 'made up' : i < made + wrong ? 'Wrong' : 'right'},${i % 4 ? 'fees' : 'traps'},${i % 2 ? 'Asha' : 'Ravi'}`).join('\n')}\n`);

test('marked answers: a person judges, Halvor counts, and few questions prove little', () => {
  const o = { id: 'no', mark: 'mark', topic: 'kind', marker: 'by' }, run = (f, x = {}) => answers.run({ live: f }, { ...o, ...x });
  // 0 made up in 59 is the smallest count that puts the share under 5% (1 - 0.95^(1/59) = 4.95%).
  assert.equal(answers.needed(0.05), 59);
  assert.ok(Math.abs(answers.atMost(0, 59) - (1 - 0.05 ** (1 / 59))) < 1e-9);
  // One side, 95%, 5 of 100: 10.225%, worked out apart, by adding up the binomial chances.
  assert.ok(Math.abs(answers.atMost(5, 100) - 0.10225) < 2e-4, answers.atMost(5, 100));
  assert.equal(ok(run(answered(40, 0, 0))).state, 'Cannot tell');
  assert.equal(ok(run(answered(200, 0, 0))).state, 'Within');
  assert.equal(ok(run(answered(100, 6, 0))).state, 'Watch', 'over the limit, but it could be chance');
  sound(() => run(answered(200, 30, 4)));
  const r = ok(run(answered(200, 30, 4)));
  assert.equal(r.state, 'Over'); assert.match(r.result.headline, /^30 of 200 answers were made up \(15%\)\. The limit you set is 5%\.$/);
  assert.match(answers.findings({ state: r.state, result: r.result, label: 'Dec' }, { tier: 'High' })[0].title, /Made-up answers above the limit, Dec/);
  assert.match(run(answered(20, 0, 0)).error, /at least|too few|rows/i);
  assert.match(run(Buffer.from(`no,mark\n${Array.from({ length: 40 }, (_, i) => `q${i},${i === 7 ? 'maybe' : 'right'}`).join('\n')}`), { topic: null, marker: null }).error, /Row 8: the mark must be right, wrong, made up or breaks a rule/);
  assert.match(run(answered(40, 0, 0), { made_limit: 20, bad_limit: 10 }).error, /cannot be lower/);
  assert.deepEqual(answers.look({ live: answered(40, 1, 1) }).guess, { id: 'no', mark: 'mark', topic: 'kind', marker: 'by' });
});

test('each test runs in a thread of its own, two at most, and prints as a PDF', async () => {
  const live = M.lender({ n: 2000, blankFrom: '2026-04-01' }).file, o = { ...M.REPLAY, card };
  const [a, b, c] = await Promise.all([0, 1, 2].map(() => work('replay', 'run', [live], o)));
  assert.deepEqual([a.state, b.state, c.busy], ['Over', 'Over', true]);
  assert.ok((await work('replay', 'run', [Buffer.from('nonsense')], o)).error);
  const runs = { replay: a, 'weak-spots': await work('weak-spots', 'run', [M.lender({ weak: 4, n: 9000 }).file], M.WEAK), retest: await work('retest', 'run', [cases(3), cases(3, { shift: 60 })], { id: 'case_id', answer: 'answer' }), provisions: await work('provisions', 'run', [grades([21, 39, 210, 420])], { ...O, confirmed: YES }), answers: await work('answers', 'run', [answered(120, 9, 6)], { id: 'no', mark: 'mark', topic: 'kind' }),
    values: await work('values', 'run', [Buffer.from(['case,read,true,bank', ...Array.from({ length: 80 }, (_, i) => `${i},${i % 9 ? 500 : 50},500,${i % 2 ? 'A' : 'B'}`)].join('\n'))], { read: 'read', real: 'true', group: 'bank', how: 'same' }) };
  for (const kind of Object.keys(TESTS)) {
    const pdf = await deepReport({ organisation: 'Suvarna Finserv', today: '2026-12-26', model: { name: 'Score', model_ref: 'M-001' }, test: { ...ok(runs[kind]), kind, label: 'Jan to Sep', data_to: '2026-09-27', on: '2026-12-26', run_by: 'Asha', files: [{ sha256: 'a'.repeat(64) }] }, preparedBy: 'a@b.invalid' });
    assert.equal(pdf.subarray(0, 4).toString(), '%PDF', kind);
    if (process.env.DEEP_PDF_DIR) require('fs').writeFileSync(`${process.env.DEEP_PDF_DIR}/${kind}.pdf`, pdf);
  }
});

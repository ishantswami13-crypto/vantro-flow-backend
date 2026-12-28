// FILE: tests/modelInventory.round13.test.js
// What experts in early warning, vintages, provisions, treasury, climate, money
// laundering, complaints, fraud and audit found: loans counted twice or too
// young to go bad, an input that quietly stopped, a price nobody compared, a
// limit an Editor could raise, and a model that just disappeared.
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.round13.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../lib/domain/modelInventory/performance');
const F = require('../lib/domain/modelInventory/fairness');
const { CLAIMS } = require('../lib/domain/modelInventory/proof');
const { letter } = require('../lib/domain/modelInventory/reasonCodes');
const { planFor } = require('../lib/domain/modelInventory/validationPlan');
const { todayIST, addMonths } = require('../lib/domain/modelInventory/logic');
const { getPool } = require('../lib/db/pg');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');

const csv = (head, rows) => Buffer.from([head, ...rows].join('\n'));
/** The same numbers on every run. */
const dice = (seed) => { let s = seed; return () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; }; };
const how = { higherIsSafer: true, limits: P.DEFAULT_LIMITS };

test('a file copied under itself is refused, and a loan that is there twice counts once', () => {
  const r = dice(3), rows = Array.from({ length: 400 }, (_, i) => `L${i},${(300 + r() * 600).toFixed(2)},${r() < 0.1 ? 1 : 0}`);
  assert.match(P.readScores(csv('id,score,bad', [...rows, ...rows]), { score: 'score', outcome: 'bad' }).error, /there 2 times over/);
  const once = P.readScores(csv('id,score,bad', [...rows, ...rows.slice(0, 25)]), { score: 'score', outcome: 'bad', id: 'id' });
  assert.equal(once.error, undefined); assert.equal(once.scores.length, 400); assert.equal(once.left.twice, 25);
});

test('refused people and loans too young to go bad are left out of the outcomes, and it says so', () => {
  const r = dice(5), rows = Array.from({ length: 1200 }, (_, i) => { const s = Math.round(300 + r() * 600), yes = i % 4 !== 0, on = i % 3 ? '2025-01-15' : '2026-05-10'; return [s, yes ? 'Approved' : 'Refused', on, yes && r() < 0.15 ? 1 : 0].join(','); });
  const f = P.readScores(csv('score,decision,given,bad', rows), { score: 'score', outcome: 'bad', decision: 'decision', booked: 'given', within: 12, data_to: '2026-06-30' });
  assert.equal(f.error, undefined);
  const { result } = P.runCheck(f, how), said = result.left.said.join(' ');
  assert.equal(result.rows, 1200, 'every score counts for the shift'); assert.equal(result.known, 600, 'only given loans that are old enough have an outcome');
  assert.match(said, /300 people were refused/); assert.match(said, /younger than 12 months/);
});

test('an input that stops coming in is a failure, and one that moves is a warning', () => {
  const r = dice(7), rows = (n, income, gone) => Array.from({ length: n }, () => `${Math.round(300 + r() * 600)},${r() < gone ? '' : Math.round(income * (0.5 + r()))}`);
  const cols = { score: 'score', inputs: ['income'] }, read = (l) => P.readScores(csv('score,income', l), cols);
  const reference = P.runCheck(read(rows(3000, 30000, 0.01)), how).result;
  assert.equal(reference.feeds[0].name, 'income');
  const check = (l) => P.runCheck(P.readScores(csv('score,income', l), { ...cols, optional_inputs: true }), { ...how, reference });
  assert.equal(check(rows(3000, 30000, 0.01)).state, 'Within');
  const gone = check(rows(3000, 30000, 0.4)); assert.equal(gone.state, 'Over'); assert.ok(gone.result.reasons.some((x) => /"income" is missing in/.test(x)));
  const moved = check(rows(3000, 60000, 0.01)); assert.equal(moved.state, 'Watch'); assert.ok(moved.result.reasons.some((x) => /"income" has moved a lot/.test(x)));
});

test('a price is compared inside the same risk band, and without a band it is no more than a warning', () => {
  const r = dice(9), rows = (extra) => Array.from({ length: 2400 }, (_, i) => { const g = i % 2 ? 'Women' : 'Men', b = i % 3 ? 'Low' : 'High'; return `1,${g},${b},${((b === 'High' ? 24 : 16) + (g === 'Women' ? extra : 0) + r()).toFixed(2)}`; });
  const run = (extra, band) => F.compare(F.readGroups(csv('ok,group,band,rate', rows(extra)), { decision: 'ok', group: 'group', price: 'rate', ...(band && { band: 'band' }) }));
  assert.equal(run(0, true).state, 'Within');
  const dear = run(3, true); assert.equal(dear.state, 'Over'); assert.match(dear.result.price.why.join(' '), /Women pay .* in the same risk bands/);
  assert.equal(run(3, false).state, 'Watch');
});

test('a claim that hides a gap is refused: a test that failed, an explanation that falls short', () => {
  const stress = { tried: 'x', tested_on: '2026-01-01', tested_by: 'A', found: 'y' };
  assert.equal(CLAIMS.stress.check({ ...stress, held: 'No' }).field, 'next'); assert.equal(CLAIMS.stress.check({ ...stress, held: 'Yes' }), null);
  assert.equal(CLAIMS.stress.whole({ ...stress, held: 'Partly', next: 'z' }), false);
  const [full, , , none] = require('../lib/domain/modelInventory/proof').EXPLAIN;
  assert.equal(CLAIMS.explain.check({ needed: full, reached: none }).field, 'controls'); assert.equal(CLAIMS.explain.check({ needed: none, reached: full }), null);
});

test('a refusal letter names the grievance officer, the days and the RBI Ombudsman', () => {
  const codes = 'R01: Your income is too low for this loan amount.\nR02: You have missed payments in the last 12 months.\nR03: Your business is younger than two years.';
  const { text } = letter(codes, 'R02', 'Lender', { officer: 'Office of grievances, 022 0000 0000', reply_days: '21' });
  assert.match(text, /Office of grievances, 022 0000 0000/); assert.match(text, /within 21 days/); assert.match(text, /cms\.rbi\.org\.in/);
});

test('forecast, climate and money laundering models get a plan of their own, and a credit score does not', () => {
  const steps = (x) => JSON.stringify(planFor({ kind: 'Model', model_type: 'Statistical', status: 'Live', claims: {}, proofs: [], life: null, ...x }));
  const score = steps({ name: 'Personal loan score', intended_use: 'Decides on personal loans' });
  for (const x of [{ name: 'Liquidity forecast', intended_use: 'Forecasts cash outflow for treasury' }, { name: 'Flood risk of branches', intended_use: 'Physical climate risk of collateral' }, { name: 'AML alerts', intended_use: 'Finds money laundering in transactions' }]) assert.notEqual(steps(x), score, x.name);
});

const ready = !!process.env.DATABASE_URL && !!process.env.JWT_SECRET;
test('over HTTP: complaints, losses, changes made early, limits, the same loans twice, and retiring a model', { skip: ready ? false : 'needs DATABASE_URL and JWT_SECRET' }, async () => {
  assert.equal((await dbReady()).ok, true);
  const pool = getPool(), today = todayIST(), srv = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true' });
  const a = await createTenant(pool, 'r13a'), b = await createTenant(pool, 'r13b');
  const as = (u) => async (method, url, body) => {
    const form = body instanceof FormData;
    const res = await fetch(`${srv.base}/api/model-inventory${url}`, { method, headers: { Authorization: `Bearer ${tokenFor(u)}`, ...(body && !form && { 'Content-Type': 'application/json' }) }, body: form ? body : body && JSON.stringify(body) });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const A = as(a), B = as(b);
  const form = (rows, fields) => { const f = new FormData(); f.set('file', new Blob([csv('score,income', rows)]), 's.csv'); for (const [k, v] of Object.entries(fields)) f.set(k, v); return f; };
  try {
    const add = (await A('POST', '/models', { model_ref: 'M-1', name: 'Loan score', kind: 'Model', kind_reason: 'It is fitted on past loans', model_type: 'Statistical', status: 'Live', commissioned_on: addMonths(today, -24) })); assert.equal(add.status, 201, JSON.stringify(add.body)); const id = add.body.model.id;

    // A complaint with a day for the answer, then money, also after it is closed.
    const late = addMonths(today, -1), noticed = addMonths(today, -2);
    const c = await A('POST', `/models/${id}/incidents`, { kind: 'Customer complaint', severity: 'Medium', title: 'Wrong refusal', happened_on: noticed, noticed_on: noticed, reported_by: 'Asha', complaint_no: 'C-1', reply_due_on: late });
    assert.equal(c.status, 201); const inc = c.body.model.life.incidents[0].id, step = (x) => A('POST', `/incidents/${inc}/steps`, { done_by: 'Asha', ...x });
    assert.ok((await A('GET', '/waiting?name=Asha')).body && JSON.stringify((await A('GET', '/waiting?name=Asha')).body).includes('Answer the customer, complaint C-1'));
    assert.equal((await step({ kind: 'Money', loss: '1000', recovered: '2000', note: 'The refund we paid' })).body.field, 'recovered');
    assert.equal((await step({ kind: 'Answered', step_on: today, note: 'We looked again and approved the loan' })).status, 201);
    assert.equal((await step({ kind: 'Closed', cause: 'A wrong bureau file', put_right: 'The loan was approved' })).status, 201);
    const paid = await step({ kind: 'Money', loss: '1,25,000', loss_type: 'Execution, delivery and process', note: 'The refund and the interest' });
    assert.equal(paid.status, 201); assert.equal(paid.body.model.life.incidents[0].loss, 125000); assert.equal(paid.body.model.life.incidents[0].state, 'Closed');
    assert.equal((await B('POST', `/incidents/${inc}/steps`, { kind: 'Money', loss: '1', done_by: 'x', note: 'Somebody else' })).status, 404, 'another lender sees nothing');

    // A change that was already made keeps the day it was made.
    const made = addMonths(today, -1), asked = await A('POST', `/models/${id}/changes`, { size: 'Small', what: 'A new income field was added', why: 'The bureau changed its format', asked_by: 'Asha', already_on: made });
    assert.equal(asked.status, 201); const chg = asked.body.model.life.changes[0]; assert.equal(chg.already_on, made);
    assert.equal((await A('POST', `/changes/${chg.id}/step`, { status: 'Approved', by: 'Ravi', reason: 'Tested on last month and nothing moved' })).status, 200);
    assert.equal((await A('POST', `/changes/${chg.id}/step`, { status: 'Made', by: 'Ravi', version_after: '2', made_on: today })).body.field, 'made_on');
    assert.equal((await A('POST', `/changes/${chg.id}/step`, { status: 'Made', by: 'Ravi', version_after: '2', made_on: made })).status, 200);

    // The same loans under a later date say nothing new.
    const r = dice(11), loans = (n) => Array.from({ length: n }, () => `${Math.round(300 + r() * 600)},${Math.round(20000 + r() * 40000)}`), first = loans(800), second = loans(800);
    const base = { score: 'score', run_by: 'Asha' }, ref = await A('POST', `/models/${id}/checks`, form(first, { ...base, label: 'Build', data_to: addMonths(today, -6), reference: 'true', higher_is_safer: 'true', psiWatch: '0.1', psiOver: '0.25', giniDrop: '0.1', inputs: '["income"]' }));
    assert.equal(ref.status, 201, JSON.stringify(ref.body));
    const same = await A('POST', `/models/${id}/checks`, form(first, { ...base, label: 'June', data_to: today })); assert.equal(same.body.code, 'SAME_FILE');
    const ok = await A('POST', `/models/${id}/checks`, form(second, { ...base, label: 'June', data_to: addMonths(today, -3) }));
    assert.equal(ok.status, 201, JSON.stringify(ok.body)); assert.equal(ok.body.model.life.checks.find((x) => !x.is_reference).result.feeds[0].name, 'income');
    const scored = await A('PUT', `/models/${id}/scores`, { scores: Array(11).fill(3), scored_by: 'Asha', score_note: 'All high' }); assert.equal(scored.status, 200, JSON.stringify(scored.body)); assert.ok(scored.body.model.next_check_on > addMonths(today, -3));
    const twice = await A('POST', `/models/${id}/checks`, form([...second].reverse(), { ...base, label: 'July', data_to: today })); assert.equal(twice.body.code, 'SAME_FILE', 'also in another order');

    // Out of use for good: the record stays and cannot be thrown away.
    const gone = { claim: 'retired', retired_on: today, why: 'A new score took over in July', approved_by: 'Risk committee', checked: 'No call in the log for 60 days', said_by: 'Asha' };
    const off = await A('POST', `/models/${id}/claims`, gone); assert.ok(off.status < 300, JSON.stringify(off.body)); assert.equal(off.body.model.status, 'Decommissioned'); assert.equal(off.body.model.decommissioned_on, today);
    assert.equal((await A('DELETE', `/models/${id}`, { reason: 'Not needed any more here' })).status >= 400, true);

    // What a point means here is kept when somebody saves only the numbers.
    const s = (await A('GET', '')).body, name = s.lists.factors[0].name, set = { ...s.settings, meanings: { [name]: '3 is above 100 crore' } };
    assert.equal((await A('PUT', '/settings', set)).status, 200);
    const { meanings: _words, ...numbers } = set; assert.equal((await A('PUT', '/settings', numbers)).body.settings.meanings[name], '3 is above 100 crore');
    assert.ok(s.lists.lossTypes.length === 7 && s.lists.explain.length === 4);
  } finally {
    await srv.stop();
    for (const u of [a, b]) await deleteTenant(pool, u.id);
  }
});

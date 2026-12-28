// FILE: tests/modelInventory.limits.test.js
// What an AI agent may do (paragraph 54(ii)) and the reasons a customer is
// given for a refusal (paragraph 49).
//
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.limits.test.js
// The HTTP part skips (never passes silently) without a database.

const test = require('node:test');
const assert = require('node:assert/strict');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');
const { getPool } = require('../lib/db/pg');
const P = require('../lib/domain/modelInventory/proof');
const R = require('../lib/domain/modelInventory/reasonCodes');
const { computeModel, todayIST, addMonths } = require('../lib/domain/modelInventory/logic');
const { evidence } = require('../lib/domain/modelInventory/evidence');
const { pointsOf } = require('../lib/domain/modelInventory/points');

const today = todayIST(), soon = addMonths(today, 6), past = addMonths(today, -1);
const LIMITS = { alone: 'Send a reminder before the due date.', person: 'Any waiver.', never: 'Threaten a customer.', reach: 'Loan system: read\nSMS gateway - write', limits: '500 messages a day', allowed_by: 'Head of collections', allowed_on: today, log: 'agent_actions table', next_review: soon };
const CODES = 'R01: Your income is too low for this loan amount.\nR02 - You missed three or more EMIs in the last year\nR03\tYour loans already take more than half of your income';
const REASONS = { method: 'The three factors that lowered the score most.', codes: CODES, who: 'Credit manager', kept: 'Eight years', checked_on: today };
// Role in the decision 3, effect on customers 3.
const HARD = [3, 2, 3, 2, 2, 2, 1, 1, 1, 1, 1], SOFT = [1, 2, 3, 2, 2, 2, 1, 1, 1, 1, 1];

test('each system says what the agent may do there', () => {
  assert.deepEqual(P.readReach('Loan system: read\nSMS gateway - Write.\n\nCRM read/write\nCollections notes = read only').rows, [{ system: 'Loan system', access: 'read' }, { system: 'SMS gateway', access: 'write' }, { system: 'CRM', access: 'read and write' }, { system: 'Collections notes', access: 'read' }]);
  assert.match(P.readReach('Loan system: read\nCRM').error, /^Line 2 /);
  assert.deepEqual(P.readReach('').rows, []);
});

test('the list of reasons holds words a customer can use', () => {
  assert.deepEqual(R.readCodes(CODES).codes.map((c) => c.code), ['R01', 'R02', 'R03']);
  const three = (l) => R.readCodes(`${CODES}\n${l}`).error;
  for (const [l, why] of [['R04:', /has no words/], ['R04: Low income', /too short/], ['R04: Your max_dpd_12m is over the limit', /name of a field/], ['R04: Your FOIR is over our limit', /"FOIR"/], ['R04: Does not meet our internal policy', /does not say/], ['R04: You were declined by the system', /does not say/], ['r01: Your income is too low again', /twice/], ['Your income', /has no code/]]) assert.match(three(l) || 'no error', why, l);
  assert.equal(three('R04: Your PAN and KYC details do not match'), undefined);
  assert.match(R.readCodes('R01: Your income is too low\nR02: You missed three EMIs').error, /at least 3/);
  assert.match(R.readCodes(Array.from({ length: 41 }, (_, i) => `R${i}: Your income is too low for this`).join('\n')).error, /up to 40/);
});

test('the letter uses their words, in the order given, and never guesses', () => {
  const r = R.letter(CODES, ' r03, R01;R03 ', 'Example Finance');
  assert.match(r.text, /The main reasons are:\n\n1\. Your loans already take more than half of your income\.\n2\. Your income is too low for this loan amount\.\n\n/);
  assert.match(r.text, /Example Finance$/);
  assert.match(R.letter(CODES, 'R02', 'X').text, /The main reason is:/);
  assert.match(R.letter(CODES, 'R01 R99', 'X').error, /^R99 is not on the list/);
  assert.ok(R.letter(CODES, ' ', 'X').error);
});

const model = (x) => { const m = { id: '1', name: 'M', model_ref: 'M', kind: 'Model', status: 'Live', proofs: [], claims: {}, scores: null, ...x }; return { ...m, ...computeModel(m, { lastPass: m.pass || null }) }; };
const state = (key, models) => evidence({ gaps: [{ key, status: 'Not started' }], models, summary: { facts: {}, byTier: {}, limits: [] }, today }).rows[0];
const lacking = (m, key) => pointsOf(m).find((p) => p.key === key)?.missing.map((x) => x.text);

test('an agent counts as shown only with complete limits and proof', () => {
  const agent = (detail, x = {}) => model({ model_type: 'Agentic AI', claims: detail ? { agent: { detail } } : {}, ...x }), file = { proofs: [{ about: 'agent', taken_back: null }] };
  assert.equal(lacking(model({ model_type: 'Machine learning' }), 'agent_limits'), undefined);
  assert.equal(lacking(agent(null), 'agent_limits').length, 1);
  assert.deepEqual(lacking(agent(LIMITS), 'agent_limits'), []);
  assert.deepEqual(lacking(agent({ ...LIMITS, next_review: past }), 'agent_limits'), ['A new review of its access, which is overdue']);
  for (const k of ['alone', 'person', 'never', 'reach', 'limits', 'allowed_by', 'log', 'next_review']) assert.equal(lacking(agent({ ...LIMITS, [k]: null }), 'agent_limits').length, 1, k);
  for (const k of ['allowed_on', 'reviewed_on']) assert.deepEqual(lacking(agent({ ...LIMITS, [k]: null }), 'agent_limits'), [], k);

  assert.deepEqual([agent(null), agent(LIMITS), agent(LIMITS, file), agent(LIMITS, { pass: today }), agent({ ...LIMITS, log: null }, file)].map((m) => state('agents', [m]).state), ['Open', 'Open', 'Shown', 'Shown', 'Open']);
  assert.equal(state('agents', [agent(LIMITS, file), agent(LIMITS)]).state, 'Open', 'every live agent');
  assert.equal(state('agents', [agent(LIMITS, { proofs: [{ about: 'agent', taken_back: {} }] })]).state, 'Open', 'a file that was taken back is no proof');
  assert.equal(state('agents', [model({ model_type: 'Statistical' })]).state, 'Open', 'no agent is no proof');
  assert.match(state('agents', [agent({ ...LIMITS, next_review: past }, file)]).open[0].text, /overdue/);
});

test('reasons are asked for where a model can refuse or harm', () => {
  const m = (scores, detail) => model({ scores, claims: detail ? { reasons: { detail } } : {} });
  assert.deepEqual([lacking(m(null), 'reasons'), lacking(m(SOFT), 'reasons')], [undefined, undefined]);
  assert.equal(lacking(m(HARD), 'reasons').length, 1);
  assert.deepEqual(lacking(m(HARD, REASONS), 'reasons'), []);
  assert.deepEqual(lacking(m(HARD, { ...REASONS, checked_on: null, who: null }), 'reasons'), ['Who can explain a single case', 'When the reasons were last checked against real cases']);
  assert.match(state('explain', [m(HARD, REASONS), m(HARD)]).lines[0], /^1 of 2 live models/);
  assert.equal(state('explain', [m(HARD, REASONS)]).state, 'Open', 'a list of reasons does not show how explainable each model must be');
});

const ready = !!process.env.DATABASE_URL && !!process.env.JWT_SECRET;
test('over HTTP: limits, the card, reasons and the letter', { skip: ready ? false : 'needs DATABASE_URL and JWT_SECRET' }, async (t) => {
  assert.equal((await dbReady()).ok, true);
  const pool = getPool(), srv = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true' });
  const people = [];
  for (const n of ['lma', 'lmb', 'lme', 'lmv']) people.push(await createTenant(pool, n));
  const [a, , ed, vi] = people;
  const [A, B, E, VI] = people.map((u) => async (method, url, body) => {
    const form = body instanceof FormData, res = await fetch(`${srv.base}/api/model-inventory${url}`, { method, headers: { Authorization: `Bearer ${tokenFor(u)}`, ...(form ? {} : { 'Content-Type': 'application/json' }) }, body: form ? body : body && JSON.stringify(body) });
    const buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, buf, body: /json/.test(res.headers.get('content-type') || '') ? JSON.parse(buf) : null };
  });
  const attach = (id, about) => { const f = new FormData(); f.append('about', about); f.append('added_by', 'Asha'); f.append('file', new Blob([`%PDF-1.4 ${about}\nstartxref\n0\n%%EOF`]), `${about}.pdf`); return E('POST', `/models/${id}/proofs`, f); };
  try {
    for (const [u, access] of [[ed, 'Editor'], [vi, 'Viewer']]) await pool.query(`INSERT INTO mi_members (member_id, user_id, access) VALUES ($1, $2, $3)`, [u.id, a.id, access]);
    const other = (await A('POST', '/models', { model_ref: 'S-1', name: 'Loan score', kind: 'Model', model_type: 'Machine learning', status: 'Live' })).body.model.id;

    await t.test('the limits of an agent', async () => {
      const id = (await A('POST', '/models', { model_ref: 'AG-1', name: 'Reminder agent', kind: 'Model', model_type: 'Agentic AI', status: 'Live' })).body.model.id, url = `/models/${id}/claims`, c = { claim: 'agent', said_by: 'Asha', ...LIMITS };
      assert.equal((await VI('POST', `/models/${id}/agent-card`)).status, 409, 'nothing to print yet');
      assert.equal((await VI('POST', url, c)).status, 403);
      assert.equal((await B('POST', url, c)).status, 404);
      assert.equal((await E('POST', `/models/${other}/claims`, c)).body.field, 'acts_alone');
      for (const [bad, field] of [[{ alone: '' }, 'alone'], [{ reach: 'Loan system' }, 'reach'], [{ next_review: past }, 'next_review'], [{ allowed_on: soon }, 'allowed_on']]) { const r = await E('POST', url, { ...c, ...bad }); assert.deepEqual([r.status, r.body.field], [400, field]); }
      const r = await E('POST', url, c);
      assert.deepEqual([r.status, r.body.model.claims.agent.detail.reach], [201, 'Loan system: read\nSMS gateway: write']);
      const gap = async () => (await A('POST', '/evidence')).status && (await A('GET', '/gaps')).body.gaps.find((g) => g.key === 'agents').state;
      assert.equal(await gap(), 'Open');
      assert.equal((await attach(id, 'agent')).status, 201);
      assert.equal(await gap(), 'Shown');
      const p = (await VI('GET', `/models/${id}/points/agent_limits/proof`)).body.items[0];
      assert.match(p.claim, /Must never: Threaten a customer\. Can reach: Loan system: read; SMS gateway: write\./);
      assert.equal(p.files.length, 1);
      const pdf = await VI('POST', `/models/${id}/agent-card`);
      assert.deepEqual([pdf.status, pdf.buf.subarray(0, 4).toString()], [200, '%PDF']);
      assert.equal(pdf.buf.toString('latin1').match(/\/Type \/Page\b/g).length, 1, 'one page');
      assert.equal((await B('POST', `/models/${id}/agent-card`)).status, 404);
      assert.ok((await A('GET', `/models/${id}`)).body.events.some((e) => e.kind === 'agent_card'));
    });

    await t.test('reasons for a refusal', async () => {
      const url = `/models/${other}/claims`, c = { claim: 'reasons', said_by: 'Asha', ...REASONS };
      await E('PUT', `/models/${other}/scores`, { scores: Array(11).fill(1), scored_by: 'Asha' });
      assert.equal((await E('POST', url, c)).body.field, 'scores', 'its scores say that it refuses nobody');
      await E('PUT', `/models/${other}/scores`, { scores: HARD, scored_by: 'Asha' });
      assert.equal((await VI('POST', `/models/${other}/refusal-words`, { codes: 'R01' })).status, 409);
      const bad = await E('POST', url, { ...c, codes: `${CODES}\nR04: Your FOIR is over our limit` });
      assert.deepEqual([bad.status, bad.body.field], [400, 'codes']);
      const forty = Array.from({ length: 40 }, (_, i) => `R${i + 1}: Your income over the last twelve months is too low for a loan of this size and for this many months, so the EMI would be too high.`).join('\n');
      assert.equal((await E('POST', url, { ...c, codes: forty })).status, 201, 'a full list fits');
      assert.equal((await E('POST', url, c)).status, 201);
      assert.equal((await attach(other, 'reasons')).status, 201);
      const p = (await VI('GET', `/models/${other}/points/reasons/proof`)).body.items[0];
      assert.match(p.claim, /^3 reasons with the words a customer sees/);
      const w = await VI('POST', `/models/${other}/refusal-words`, { codes: 'R02' });
      assert.match(w.body.text, /1\. You missed three or more EMIs in the last year\./);
      assert.equal((await VI('POST', `/models/${other}/refusal-words`, { codes: 'R77' })).status, 400);
      assert.equal((await B('POST', `/models/${other}/refusal-words`, { codes: 'R02' })).status, 404);
      const points = (await VI('GET', '/points')).body.models.find((m) => m.id === other).points.find((x) => x.key === 'reasons');
      assert.deepEqual([points.paragraph, points.missing], ['49(1)', []]);
      assert.deepEqual((await A('GET', '/trust')).body.problems, []);
    });
  } finally {
    for (const p of people) await deleteTenant(pool, p.id);
    await srv.stop?.();
    await pool.end();
  }
});

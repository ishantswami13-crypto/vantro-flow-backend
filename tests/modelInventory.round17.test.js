'use strict';
// tests/modelInventory.round17.test.js — what experts in contracts, treasury,
// collections, data quality, monitoring, refusal letters and Urdu found.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const V = require('../lib/domain/modelInventory/validate');
const PL = require('../lib/domain/modelInventory/validationPlan');
const PR = require('../lib/domain/modelInventory/proof');
const P = require('../lib/domain/modelInventory/performance');
const T = require('../lib/domain/modelInventory/pdfText');
const { guessUnit, UNITS } = require('../lib/domain/modelInventory/deep/rupees');
const { getPool } = require('../lib/db/pg');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');

test('a date or a number of days is not the number of a clause', () => {
  for (const t of ['Vendor will not allow it, email of 3 April 2026', 'Only if the vendor agrees, asked on 3 April', 'Only if the vendor agrees (within 2 working days)', 'Asked on 03/04/2026', 'Asked in 2026, no answer', 'Vendor said on April 3, 2026 that it will think about it', 'After 3 reminders']) assert.equal(V.isClause(t), false, t);
  for (const t of ['Clause 9', 'cl. 4 of the addendum', '14.2 of the addendum', 'Para IV of the master agreement', 'Schedule B', '7', '12, 14 and 15', '9(b)', 'Audit at any time (14.2)', 'Section 12 of the agreement of 3 April 2026, within 30 days']) assert.equal(V.isClause(t), true, t);
});

test('a model gets the plan of what it does, not of a word in its name', () => {
  const m = (name, intended_use) => ({ name, intended_use });
  for (const x of [m('Cash flow lending model', 'Approves loans to traders from the cash flows in their bank account'), m('Collection allocation model', 'Sends field visits, using account cash flows')]) assert.equal(PL.isForecast(x), false, x.name);
  for (const x of [m('Cash flow forecast', 'Money in and out over 90 days'), m('Treasury model', 'Cash flows by time band'), m('Prepayment model', 'Predicts early repayment using credit score')]) assert.equal(PL.isForecast(x), true, x.name);
  for (const x of [m('Perfios bank statement analyser', 'Extracts salary, balances and bounces from bank statements for underwriting'), m('Statement analyser', 'Reads bank statements to help underwriting')]) assert.equal(PL.isReader(x), true, x.name);
  for (const x of [m('Bank statement scorecard', 'Extracts salary from bank statements'), m('Cash flow underwriting model', 'Reads bank statements and estimates non-repayment')]) assert.equal(PL.isReader(x), false, x.name);
});

test('a score for new loans can refuse, whatever it predicts, and a call list cannot', () => {
  const m = (intended_use, name = 'Score') => ({ name, intended_use, scores: [3, 3, 3] });
  assert.equal(PR.chases(m('Scores each new loan application for the chance of going 90 days overdue')), false);
  assert.equal(PR.canRefuse(m('Scores each new loan application for the chance of going 90 days overdue')), true);
  assert.equal(PR.canRefuse(m('Ranks overdue loans by whom to call first. Not used to approve loans.')), false);
  assert.equal(PR.canRefuse(m('Ranks loans 30 days overdue by whom to call first')), false);
  assert.equal(PR.canRefuse(m('Decides which overdue loans are restructured')), true);
  for (const log of ['Logging is not set up', 'Actions are not being logged at present', 'Not logged']) assert.ok(PR.CLAIMS.agent.lacks({ log }, '2026-12-28').includes('Where its actions are logged'), log);
  assert.equal(PR.CLAIMS.agent.lacks({ log: 'Splunk, index agents' }, '2026-12-28').includes('Where its actions are logged'), false);
});

test('an amount in millions is not read as rupees', () => {
  for (const h of ['loan_amount_rs_mn', 'INR Mn', 'Amount (Rs million)', 'amountInrMillions']) assert.equal(guessUnit(h), 'Rs million', h);
  assert.deepEqual([guessUnit('amount_rs_lakh'), guessUnit('amount_rs'), UNITS['Rs million']], ['Rs lakh', 'Rs', 1e6]);
});

test('an input that is gone from the file is something to look at', () => {
  const rows = (head, f) => Buffer.from([head, ...Array.from({ length: 1200 }, (_, i) => f(i))].join('\n')), how = { higherIsSafer: true, limits: P.DEFAULT_LIMITS };
  const all = P.readScores(rows('score,bad,income', (i) => `${400 + (i * 37) % 397},${(i * 37) % 397 < 60 && i % 3 ? 1 : 0},${20000 + (i * 91) % 50000}`), { score: 'score', outcome: 'bad', inputs: ['income'] });
  const less = P.readScores(rows('score,bad', (i) => `${400 + (i * 37) % 397},${(i * 37) % 397 < 60 && i % 3 ? 1 : 0}`), { score: 'score', outcome: 'bad', inputs: ['income'], optional_inputs: true });
  assert.ok(!all.error && !less.error, all.error || less.error);
  const r = P.runCheck(less, { ...how, reference: P.runCheck(all, how).result });
  assert.equal(r.state, 'Watch'); assert.match(r.result.reasons.join(' '), /"income" is in the reference and not in this file/);
});

test('Urdu stands on the paper from the right, and its numbers from the left', () => {
  const seen = (s) => T.pieces(s).map((p) => T.inPlace(p, 'sans').map((r) => r.text).join('')).join('');
  assert.equal(seen('اردو قرض ماڈل'), 'ماڈل قرض اردو');
  assert.equal(seen('عمر ۲۵ سال'), 'سال ۲۵ عمر');
  assert.equal(seen('قرض 25 ماڈل, then 10'), 'ماڈل 25 قرض, then 10');
  assert.equal(seen('(اردو قرض)'), '(قرض اردو)');
  assert.equal(seen('Loan 12 (new)'), 'Loan 12 (new)');
  assert.deepEqual(T.inPlace('۲۵', 'sans').map((r) => r.text), ['۲', '۵'], 'digit by digit, or the font turns them round');
});

test('over HTTP: the reasons of an older version do not reach a customer', async (t) => {
  const ready = await dbReady();
  if (!ready.ok) { t.skip(ready.reason); return; }
  const pool = getPool(), a = await createTenant(pool, 'r17-a'), server = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true' });
  const A = async (method, url, body) => {
    const r = await fetch(`${server.base}/api/model-inventory${url}`, { method, headers: { Authorization: `Bearer ${tokenFor(a)}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    const buf = Buffer.from(await r.arrayBuffer()); let json = null;
    try { json = JSON.parse(buf.toString()); } catch { /* a file */ }
    return { status: r.status, body: json, buf };
  };
  try {
    const { body: { model: { id } } } = await A('POST', '/models', { model_ref: 'S-1', name: 'Loan score', kind: 'Model', status: 'Proposed', version: '1.0', owner: 'Asha', intended_use: 'Approves or refuses loans' });
    const reasons = { claim: 'reasons', said_by: 'Asha', method: 'The three factors that lowered the score the most', codes: 'R01: Your income is too low for this loan\nR02: You missed payments on other loans\nR03: You asked for many loans in a short time' };
    const scored = await A('PUT', `/models/${id}/scores`, { scores: Array(11).fill(3), scored_by: 'Asha' });
    const saved = await A('POST', `/models/${id}/claims`, reasons);
    if (scored.status >= 300 || saved.status >= 300) assert.fail(JSON.stringify([scored.status, scored.body, saved.body]));
    assert.equal((await A('POST', `/models/${id}/refusal-words`, { codes: 'R01' })).status, 200);
    const row = (await A('GET', `/models/${id}`)).body.model;
    const moved = await A('PATCH', `/models/${id}`, { version: '2.0', updated_at: row.updated_at });
    assert.ok(moved.status < 300, JSON.stringify(moved.body));
    const no = await A('POST', `/models/${id}/refusal-words`, { codes: 'R01' });
    assert.deepEqual([no.status, no.body.code], [409, 'OLD_REASONS']); assert.match(no.body.error, /version 1\.0, and version 2\.0 is in use/);
    assert.equal((await A('POST', `/models/${id}/claims`, reasons)).status < 300, true);
    assert.equal((await A('POST', `/models/${id}/refusal-words`, { codes: 'R01' })).status, 200, 'saved again, it can be used');
    assert.equal((await A('POST', `/models/${id}/staff-page`, {})).buf.subarray(0, 5).toString(), '%PDF-');
  } finally { await server.stop(); await deleteTenant(pool, a.id); }
});

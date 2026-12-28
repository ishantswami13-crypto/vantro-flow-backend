// FILE: tests/modelInventory.round14.test.js
// What experts 61 to 99 found first: amounts read in the wrong unit, two people
// saving over each other, the same finding twice, names in other scripts, and
// nobody could see who signed in.
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.round14.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { passwordProblem } = require('../lib/auth/passwordRule');
const { deviceOf } = require('../lib/auth/signInLog');
const R = require('../lib/domain/modelInventory/deep/rupees');
const P = require('../lib/domain/modelInventory/performance');
const { printable } = require('../lib/domain/modelInventory/pdfKit');
const { getPool } = require('../lib/db/pg');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');

test('a new password must be long, and not a common word or the company with a year', () => {
  process.env.PASSWORD_MIN_LENGTH = '12';
  try {
    const about = ['ravi@samplefinance.in', 'Sample Finance'];
    for (const bad of ['short', 'password1234', 'Password@2026', '111111111111', '123456789012', 'SampleFinance1', 'a'.repeat(201)]) assert.ok(passwordProblem(bad, about), bad);
    for (const good of ['blue kettle horizon', 'Xk93jfL2mQpz', 'नीला पतीला और चाँद']) assert.equal(passwordProblem(good, about), null, good);
    assert.ok(passwordProblem(undefined)); assert.ok(passwordProblem(['x'.repeat(20)]));
  } finally { delete process.env.PASSWORD_MIN_LENGTH; }
  assert.equal(passwordProblem('kettle77'), null, '8 elsewhere');
  assert.equal(deviceOf('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36 Edg/130.0'), 'Edge on Windows');
});

test('a second script in one line is printed, and a stray quote names its line', () => {
  assert.equal(printable('வங்கி क'), 'வங்கி क');
  assert.throws(() => P.readScores(Buffer.from('id,score\nA1,"600\nA2,610\n'), { score: 'score' }), /Line 2 .*never closed/);
});

test('rupees, lakh and crore come out as the same money', () => {
  assert.deepEqual([...R.readAmounts(['2.5', ''], 'Loan amount (lakh)').values], [250000, NaN]);
  assert.deepEqual([...R.readAmounts(['Rs. 2,50,000/-'], 'sanctioned').values], [250000]);
  assert.match(R.readAmounts(['2.5', '3'], 'sanctioned').error, /Rs, thousands, lakh or crore/, 'nobody guesses');
  assert.deepEqual([...R.readAmounts(['2.5'], 'sanctioned', 'Rs crore').values], [25000000]);
  assert.equal(R.money(9999999), 'Rs 1.0 crore');
});

test('over HTTP: who signed in, a password from somebody else, and saves that cross', async (t) => {
  const pool = getPool(); if (!(await dbReady(pool))) return t.skip('no database');
  const a = await createTenant(pool, 'r14-a'), b = await createTenant(pool, 'r14-b');
  const server = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true' });
  try {
    await pool.query('UPDATE users SET password_hash = $2 WHERE id = $1', [a.id, await bcrypt.hash('blue kettle horizon', 4)]);
    const call = async (method, path, body, who = a) => { const r = await fetch(`${server.base}${path}`, { method, headers: { 'Content-Type': 'application/json', ...(who && { Authorization: `Bearer ${tokenFor(who)}` }) }, body: body && JSON.stringify(body) }); const text = await r.text(); let j; try { j = JSON.parse(text); } catch { j = text; } return { status: r.status, body: j }; };
    const inv = (m, p, body, who) => call(m, `/api/model-inventory${p}`, body, who);
    assert.equal((await call('POST', '/api/auth/login', { email: a.email, password: 'not this one' }, null)).status, 401);
    assert.equal((await call('POST', '/api/auth/login', { email: 'nobody@example.invalid', password: 'x' }, null)).status, 401);
    assert.equal((await call('POST', '/api/auth/login', { email: a.email, password: 'blue kettle horizon' }, null)).status, 200);
    const log = await inv('GET', '/team/sign-ins');
    assert.equal(log.status, 200, JSON.stringify(log.body)); assert.deepEqual(log.body.lines.map((l) => l.what), ['signed_in', 'wrong_password']);
    assert.ok(log.body.lines[0].ip); assert.equal(JSON.stringify(log.body).includes('not this one'), false);
    assert.deepEqual((await inv('GET', '/team/sign-ins', null, b)).body, { total: 0, lines: [] }, 'another lender sees nothing');
    assert.match((await inv('GET', '/team/sign-ins?file=csv')).body, /Wrong password/);
    await assert.rejects(pool.query('UPDATE mi_sign_log SET what = $1 WHERE user_id = $2', ['signed_in', a.id]), /cannot be changed/);
    // A Viewer of the team is told no, and the sign-in of a member lands with the team.
    await pool.query(`INSERT INTO mi_members (member_id, user_id, access) VALUES ($1, $2, 'Viewer')`, [b.id, a.id]);
    assert.equal((await inv('GET', '/team/sign-ins', null, b)).status, 403);
    // A password that somebody else chose opens nothing until its owner has a new one.
    await pool.query('UPDATE users SET password_from_other = TRUE, password_hash = $2 WHERE id = $1', [b.id, await bcrypt.hash('given by the server', 4)]);
    assert.equal((await inv('GET', '', null, b)).body.code, 'NEEDS_OWN_PASSWORD');
    assert.equal((await call('POST', '/api/auth/change-password', { current_password: 'given by the server', new_password: 'seven green lamps' }, b)).status, 200);
    assert.notEqual((await inv('GET', '', null, b)).body.code, 'NEEDS_OWN_PASSWORD');
    assert.equal((await inv('GET', '/team/sign-ins')).body.lines[0].what, 'password_changed');

    const made = await inv('POST', '/models', { model_ref: 'M-1', name: 'Card', kind: 'Model', owner: 'Asha' });
    const id = made.body.model?.id || made.body.id; assert.ok(id, JSON.stringify(made.body).slice(0, 200));
    const n = 11, first = Array(n).fill(2);
    assert.equal((await inv('PUT', `/models/${id}/scores`, { scores: first, scored_by: 'Asha', was: null })).status, 200);
    assert.equal((await inv('PUT', `/models/${id}/scores`, { scores: Array(n).fill(3), scored_by: 'Ravi', was: null })).status, 409, 'scored by somebody else meanwhile');
    assert.equal((await inv('PUT', `/models/${id}/scores`, { scores: Array(n).fill(3), scored_by: 'Ravi', was: first })).status, 200);
    const f = { title: 'No reject inference', severity: 'Medium', source: 'Audit', raised_by: 'Asha', owner: 'Ravi', raised_on: '2026-12-01', due_on: '2027-01-31' };
    const one = await inv('POST', `/models/${id}/findings`, f); assert.ok(one.status < 300, JSON.stringify(one.body));
    const two = await inv('POST', `/models/${id}/findings`, f); assert.equal(two.status, 409); assert.equal(two.body.code, 'TWICE');
  } finally { await server.stop?.(); await server.close?.(); await deleteTenant(pool, a.id).catch(() => {}); await deleteTenant(pool, b.id).catch(() => {}); }
});

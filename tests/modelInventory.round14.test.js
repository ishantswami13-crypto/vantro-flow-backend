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
const Proof = require('../lib/domain/modelInventory/proof');
const INC = require('../lib/domain/modelInventory/incidents');
const { waiting } = require('../lib/domain/modelInventory/waiting');
const { DEFAULT_SETTINGS } = require('../lib/domain/modelInventory/catalog');
const { zip } = require('../lib/domain/modelInventory/docx');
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
  assert.match(R.readAmounts(['2.5', '3'], 'sanctioned').error, /Rs, thousands, lakh, millions or crore/, 'nobody guesses');
  assert.deepEqual([...R.readAmounts(['2.5'], 'sanctioned', 'Rs crore').values], [25000000]);
  assert.equal(R.money(9999999), 'Rs 1.0 crore');
});

test('a damaged file, a zip under another name and hidden macros are refused as proof', () => {
  const book = (...parts) => zip(parts.map((p) => [p, Buffer.from('<x/>')])), ok = (name, b) => Proof.fileType(name, b).type, no = (name, b) => Proof.fileType(name, b).error;
  assert.ok(ok('a.xlsx', book('xl/workbook.xml'))); assert.ok(ok('a.docx', book('word/document.xml'))); assert.ok(ok('a.ods', book('content.xml')));
  assert.match(no('a.docx', book('photo.jpg')), /damaged or incomplete/); assert.match(no('a.xlsx', book('word/document.xml')), /damaged/);
  assert.match(no('a.pdf', Buffer.from('%PDF-1.7 the rest never arrived')), /damaged/);
  assert.match(no('a.xlsx', book('xl/workbook.xml', 'xl/vbaProject.bin')), /macros/); assert.ok(ok('a.xlsm', book('xl/workbook.xml', 'xl/vbaProject.bin')));
});

test('a complaint waits until the customer has an answer, also when it is closed, and then for the Ombudsman', () => {
  const base = { id: 'i', kind: 'Customer complaint', severity: 'Low', title: 'Refused with no reason', happened_on: '2026-12-01', noticed_on: '2026-12-02', reported_by: 'Asha', customers: 1 };
  const step = (kind, more = {}) => ({ kind, step_on: '2026-12-05', note: 'n', done_by: 'Ravi', customers: null, ...more }), closed = step('Closed', { cause: 'c', put_right: 'p' });
  const list = (steps) => { const i = INC.settle({ ...base, steps }); return { i, due: waiting({ models: [{ id: 'm', name: 'M', status: 'Live', life: { incidents: [i] }, attention: [], missing: [] }], gaps: [], settings: DEFAULT_SETTINGS, today: '2026-12-20' }, { access: 'Admin', email: 'a@x.in' }) }; };
  const said = (x) => JSON.stringify(x.due);
  assert.match(said(list([closed])), /Answer the customer/); assert.doesNotMatch(said(list([step('Answered'), closed])), /Answer the customer/);
  const o = list([step('Answered', { outcome: 'Not agreed' }), closed, step('Ombudsman', { outcome: 'Still waiting', reference: 'N-77', due_on: '2026-12-28' })]);
  assert.match(said(o), /Answer the Ombudsman, case N-77/); assert.match(INC.inWords(o.i), /not agreed.*Ombudsman, case N-77: still waiting/);
  assert.doesNotMatch(said(list([step('Answered'), closed, step('Ombudsman', { outcome: 'For us', due_on: '2026-12-28' })])), /Ombudsman/);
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

    // Behind a model: what it is built on, and where data goes.
    const claim = (b) => inv('POST', `/models/${id}/claims`, { said_by: 'Asha', ...b });
    assert.equal((await claim({ claim: 'data_place', service: 'A cloud', sent: 'Names', countries: 'India and Ireland', abroad: 'Yes' })).body.field, 'allowed');
    for (const b of [{ claim: 'data_place', service: 'A cloud', sent: 'Names', countries: 'India', abroad: 'No' }, { claim: 'built_on', base: 'An open model' }, { claim: 'exit_plan', replacement: 'Another vendor', notice: '90 days', time: '8 weeks', data_back: 'A file each month', owner: 'Ravi' },
      { claim: 'training', who: 'Ten officers', what: 'When to overrule it', trained_on: '2026-12-01', by: 'Asha' }, { claim: 'document', where: 'Policy folder', written_by: 'Ravi', written_on: '2026-12-01' }, { claim: 'approved_file', place: 'Share', who_changes: 'Ravi' }]) { const r = await claim(b); assert.equal(r.status, 201, `${b.claim} ${JSON.stringify(r.body).slice(0, 200)}`); }
    // A complaint after it was closed.
    const c = await inv('POST', `/models/${id}/incidents`, { kind: 'Customer complaint', severity: 'Low', title: 'Refused with no reason', happened_on: '2026-12-01', noticed_on: '2026-12-02', reported_by: 'Asha' });
    const inc = c.body.model.life.incidents[0].id, step = (b) => inv('POST', `/incidents/${inc}/steps`, { done_by: 'Asha', note: 'Told them the reasons', ...b });
    assert.equal((await step({ kind: 'Closed', cause: 'Wrong code', put_right: 'Called back' })).status, 201);
    assert.equal((await step({ kind: 'Answered', step_on: '2026-12-03', outcome: 'Agreed in part' })).status, 201); assert.equal((await step({ kind: 'Answered', step_on: '2026-12-04' })).status, 201, 'a second answer');
    assert.equal((await step({ kind: 'Ombudsman', step_on: '2026-12-05', outcome: 'Maybe' })).status, 400);
    const o = await step({ kind: 'Ombudsman', step_on: '2026-12-05', outcome: 'For the customer', reference: 'N-1' }); assert.equal(o.status, 201); assert.equal(o.body.model.life.incidents[0].ombudsman.outcome, 'For the customer');
    assert.equal((await step({ kind: 'Money', loss: '100', recovered: '50', from_insurer: '80' })).body.field, 'from_insurer');
    // The rule that a second person must approve is not switched off without a word.
    await pool.query(`UPDATE mi_members SET access = 'Approver' WHERE member_id = $1`, [b.id]);
    assert.equal((await inv('PUT', '/team/two-people', { on: true })).status, 200); assert.equal((await inv('PUT', '/team/two-people', { on: false })).body.field, 'why');
    assert.equal((await inv('POST', `/models/${id}/switch`, { action: 'off', decided_by: 'Asha', reason: 'It gave the same score to everyone' })).status, 201);
    assert.equal((await inv('POST', `/models/${id}/switch`, { action: 'on', decided_by: 'Asha', reason: 'It works again now' })).body.code, 'SECOND_PERSON');
    assert.equal((await inv('POST', `/models/${id}/switch`, { action: 'on', decided_by: 'Ravi', reason: 'It works again now' }, b)).status, 201);
    const paper = await inv('POST', `/models/${id}/document`); assert.equal(paper.status, 200);
  } finally { await server.stop?.(); await server.close?.(); await deleteTenant(pool, a.id).catch(() => {}); await deleteTenant(pool, b.id).catch(() => {}); }
});

// FILE: tests/modelInventory.validation.test.js
// What makes a validation one that a validator would sign: the findings and
// test runs that belong to it, true dates, real independence, proof before a
// High finding closes, and a report that shows all of it from the record.
//
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.validation.test.js
// The HTTP part skips (never passes silently) without a database.

const test = require('node:test');
const assert = require('node:assert/strict');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');
const { getPool } = require('../lib/db/pg');
const L = require('../lib/domain/modelInventory/logic');
const LC = require('../lib/domain/modelInventory/lifecycle');
const F = require('../lib/domain/modelInventory/fairness');
const WP = require('../lib/domain/modelInventory/workpaper');
const V = require('../lib/domain/modelInventory/validate');
const P = require('../lib/domain/modelInventory/proof');
const { documentText } = require('../lib/domain/modelInventory/documentText');

const text = async (pdf) => { const r = await documentText(pdf, 'report.pdf'); assert.ok(!r.error, r.error); return (r.text || r).replace(/\s+/g, ' '); };

test('fairness: one number in the sentence, the table and the report', () => {
  // 6,374.6 in 10,000 is 63.7%. Rounded to four places first it became 63.75%, so 63.8%.
  const { state, result } = F.compare({ groups: [{ name: 'Women', n: 100000, approved: 51000, known: 0, bad: 0 }, { name: 'Men', n: 100000, approved: 80006, known: 0, bad: 0 }], rows: 200000, blank: 0 });
  const g = result.groups.find((x) => x.name === 'Women');
  assert.equal(Math.round(g.ratio * 1000) / 10, 63.7);
  assert.match(result.reasons[0], /That is 63\.7% of the highest rate/);
  const m = { life: { ...LC.empty(), fairness: [{ id: 'f', attribute: 'Gender', label: 'Q1', data_to: '2026-01-31', least_ratio: 0.8, run_by: 'Asha', state, result, created_at: '2026-02-01T00:00:00Z' }] } };
  const [run] = WP.runsOf([{ kind: 'fairness', id: 'f' }], m, []);
  assert.deepEqual(run.rows[1], ['Women', '1,00,000', '51,000', '51%', '63.7%']);
  // A test saved before this, with its rates already rounded, reads the same.
  g.ratio = 0.6375; assert.equal(WP.runsOf([{ kind: 'fairness', id: 'f' }], m, [])[0].rows[1][4], '63.7%');
});

test('dates that cannot be true, and who is not independent', () => {
  assert.match(V.tooOld('2000-01-01', 'The date', null), /before 2015/);
  assert.match(V.tooOld('2020-05-31', 'The date', '2023-06-01'), /more than 3 years before .* 01\/06\/2023/);
  assert.equal(V.tooOld('2020-06-01', 'The date', '2023-06-01'), null);
  const m = { owner: 'Asha Rao', developer: 'R. Iyer' }, me = { email: 'v@x.in', name: 'Vikram' };
  assert.match(LC.notIndependent(m, ' asha  RAO ', me, null), /is the owner/);
  assert.match(LC.notIndependent(m, 'R Iyer', me, null), /is the developer/);
  assert.match(LC.notIndependent(m, 'V. Shah', { email: 'a@x.in', name: 'Asha Rao' }, null), /belongs to the owner/);
  assert.match(LC.notIndependent(m, 'V. Shah', me, 'V@x.in'), /scored the model/);
  assert.equal(LC.notIndependent(m, 'V. Shah', me, 'other@x.in'), null);
  assert.equal(LC.notIndependent({}, 'V. Shah', { email: null, name: null }, null), null, 'an empty name matches nobody');
});

test('workings may be code, always kept as plain text', () => {
  for (const x of ['py', 'ipynb', 'R', 'sas', 'sql', 'json']) assert.deepEqual(P.fileType(`work.${x}`, Buffer.from('select 1')), { type: 'text/plain' }, x);
  assert.match(P.fileType('work.py', Buffer.from('select 1\0')).error, /not a real \.py file/);
  for (const x of ['html', 'svg', 'js', 'exe']) assert.ok(P.fileType(`a.${x}`, Buffer.from('x')).error, x);
});

const ready = dbReady() && !!process.env.JWT_SECRET;
test('over HTTP: a validation holds its findings, runs and files, and the report prints them', { skip: ready ? false : 'needs DATABASE_URL and JWT_SECRET' }, async (t) => {
  const pool = getPool();
  const srv = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true' });
  const a = await createTenant(pool, 'vala'), b = await createTenant(pool, 'valb'), c = await createTenant(pool, 'valc');
  const as = (u) => async (method, url, body) => {
    const form = body instanceof FormData, res = await fetch(`${srv.base}/api/model-inventory${url}`, { method, headers: { Authorization: `Bearer ${tokenFor(u)}`, ...(form ? {} : { 'Content-Type': 'application/json' }) }, body: form ? body : body && JSON.stringify(body) });
    const buf = Buffer.from(await res.arrayBuffer()); let json = null; try { json = JSON.parse(buf); } catch { /* a file */ }
    return { status: res.status, body: json, buf, type: res.headers.get('content-type'), name: res.headers.get('content-disposition') };
  };
  const A = as(a), B = as(b), C = as(c), today = L.todayIST(), ago = (n) => new Date(Date.parse(today) - n * 864e5).toISOString().slice(0, 10);
  const form = (name, bytes, fields) => { const f = new FormData(); f.append('file', new Blob([bytes]), name); for (const [k, v] of Object.entries(fields)) f.append(k, v); return f; };
  const val = (o = {}) => ({ reason: 'Periodic', finished_on: today, validator: 'V. Shah', independent: true, outcome: 'Fit with conditions', summary: 'Checked data and results.', ...o });
  try {
    const id = (await A('POST', '/models', { model_ref: 'S-1', name: 'Loan score', status: 'Live', kind: 'Model', model_type: 'Machine learning', owner: 'Asha', developer: 'Ravi', commissioned_on: ago(400) })).body.model.id;
    const add = (o) => A('POST', `/models/${id}/validations`, val(o));
    const at = (r) => r.body.model;
    let r, vid;

    await t.test('dates and independence are refused with a sentence', async () => {
      for (const [o, re] of [[{ finished_on: '2000-01-01' }, /before 2015/], [{ finished_on: ago(400 + 1200) }, /more than 3 years/], [{ validator: 'ASHA' }, /owner/], [{ validator: 'ravi' }, /developer/]]) {
        r = await add({ findings: [{ title: 'No vintage split', severity: 'Low', owner: 'Asha', due_on: today }], ...o });
        assert.equal(r.status, 400); assert.match(r.body.error, re);
      }
      assert.match((await A('POST', `/models/${id}/switch-tests`, { tested_on: '1990-01-01', result: 'Fail', tested_by: 'x' })).body.error, /before 2015/);
      await A('PUT', `/models/${id}/scores`, { scores: Array(11).fill(3), scored_by: 'Someone' });
      await pool.query(`INSERT INTO mi_account (user_id, two_people) VALUES ($1, TRUE) ON CONFLICT (user_id) DO UPDATE SET two_people = TRUE`, [a.id]);
      r = await add({ findings: [{ title: 'No vintage split', severity: 'Low', owner: 'Asha', due_on: today }] });
      await pool.query(`UPDATE mi_account SET two_people = FALSE WHERE user_id = $1`, [a.id]);
      assert.equal(r.body.code, 'NOT_INDEPENDENT'); assert.match(r.body.error, /This sign-in scored the model/);
      assert.equal(at(await A('GET', `/models/${id}`)).life.validations.length, 0);
    });

    // A second person with their own sign-in records the validation.
    const link = await A('POST', '/team/invites', { email: b.email, access: 'Approver' });
    assert.equal((await B('POST', '/team/join', { code: link.body.code })).status, 201, JSON.stringify(link.body));

    await t.test('findings from tests and the ticked runs become part of it', async () => {
      const rows = ['ok,grp', ...[['Men', 1000, 800], ['Women', 1000, 510]].flatMap(([g, n, y]) => Array.from({ length: n }, (_, i) => `${i < y ? 1 : 0},${g}`))].join('\n');
      r = await A('POST', `/models/${id}/fairness`, form('d.csv', rows, { decision: 'ok', group: 'grp', attribute: 'Gender', label: 'Q1', data_to: ago(2), run_by: 'Asha' }));
      const s = r.body.suggestions[0];
      r = await A('POST', `/suggestions/${s.id}`, { accept: true, decided_by: 'Asha' });
      const fair = at(r).life.findings[0];
      assert.deepEqual([fair.severity, fair.validation_id], ['High', null]);
      await A('POST', `/models/${id}/findings`, { title: 'Left for later', severity: 'Low', source: 'Audit', raised_on: today, raised_by: 'Asha' });
      await A('POST', `/models/${id}/switch-tests`, { tested_on: ago(1), result: 'Pass', stopped: true, nothing_calls: true, fallback_worked: true, minutes_to_stop: 12, tested_by: 'Ops', how: 'On the test system' });
      const d = await B('GET', `/models/${id}`), runs = [{ kind: 'fairness', id: at(d).life.fairness[0].id }, { kind: 'switch', id: d.body.tests[0].id }];
      const send = (o) => B('POST', `/models/${id}/validations`, val(o));
      assert.equal((await send({ attach: [] })).status, 400, 'not fit for use still needs a finding');
      assert.equal((await send({ attach: ['nope'] })).status, 400);
      assert.equal((await send({ attach: [d.body.model.id] })).status, 409);
      assert.equal((await send({ attach: [fair.id], runs: [{ kind: 'check', id: d.body.model.id }] })).status, 400);
      assert.match((await send({ attach: [fair.id], runs, finished_on: ago(5) })).body.error, /after the validation finished/);
      r = await send({ attach: [fair.id], runs });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      vid = at(r).life.validations[0].id;
      assert.equal(at(r).life.findings.find((f) => f.id === fair.id).validation_id, vid);
      assert.deepEqual([at(r).validator, at(r).last_validated_on, at(r).missing.includes('Validator')], ['V. Shah', today, false]);
      const e = r.body.events.find((x) => x.kind === 'validated').detail;
      assert.deepEqual([e.runs, e.attached, e.findings, e.changes.validator], [runs, [fair.id], 1, [null, 'V. Shah']]);
      assert.equal((await send({ attach: [fair.id] })).body.code, 'STATE_CHANGED', 'one finding belongs to one validation');
      assert.deepEqual((await A('GET', '/trust')).body.problems, []);
    });

    await t.test('a High finding closes only with proof, a real note, and by someone else', async () => {
      const f = at(r).life.findings.find((x) => x.severity === 'High');
      const close = (who, o = {}) => who('PATCH', `/findings/${f.id}`, { status: 'Fixed', closed_by: 'CRO', closing_note: 'New cut-off, tested again on March data', ...o });
      r = await close(B); assert.deepEqual([r.status, r.body.code], [409, 'PROOF_NEEDED']); assert.match(r.body.error, /Attach a file that proves the fix/);
      assert.equal((await A('PATCH', `/findings/${f.id}`, { severity: 'Low', done_by: 'CRO', why: 'Few loans are touched' })).status, 200);
      assert.equal((await close(B)).body.code, 'PROOF_NEEDED', 'lowering it first does not help');
      await A('PATCH', `/findings/${f.id}`, { severity: 'High' });
      r = await A('POST', `/models/${id}/proofs`, form('retest.py', 'print("<script>")', { about: 'finding', ref_id: f.id, added_by: 'Asha' }));
      assert.equal(r.status, 201, JSON.stringify(r.body));
      const p = at(r).proofs[0], file = await A('GET', `/proofs/${p.id}/file`);
      assert.match(file.type, /^text\/plain/); assert.match(file.name, /^attachment/);
      assert.match((await close(B, { closing_note: 'done' })).body.error, /at least 15 characters how it was fixed/);
      assert.match((await close(B, { status: 'Risk accepted', closing_note: 'ok' })).body.error, /[Ww]hy the risk is accepted/);
      assert.equal((await A('PUT', '/team/two-people', { on: true })).status, 200);
      for (const status of ['Fixed', 'Risk accepted']) { r = await close(A, { status }); assert.deepEqual([r.status, r.body.code], [403, 'SECOND_PERSON']); }
      r = await close(B); assert.equal(r.status, 200, JSON.stringify(r.body));
    });

    await t.test('the report and the committee paper print it from the record', async () => {
      const web = (await B('GET', `/validations/${vid}`)).body;
      assert.deepEqual([web.runs.length, web.findings.length, web.loose.map((f) => f.title), web.files.length], [2, 1, ['Left for later'], 1]);
      const pdf = await B('GET', `/validations/${vid}/pdf`);
      if (process.env.KEEP_PAPERS) require('fs').writeFileSync(`${process.env.KEEP_PAPERS}/validation.pdf`, pdf.buf);
      const say = await text(pdf.buf);
      for (const x of ['One group is approved much less often: Gender, Q1', 'Fixed on', 'Left for later', 'Workpaper', '63.8%', 'Too low' && 'Result: One group is approved much less often', 'Switch-off test on', '12', 'retest.py', web.files[0].sha256.slice(0, 40), a.email.slice(0, 8)]) assert.ok(say.includes(x), `${x} in ${say}`);
      const paper = await B('POST', `/models/${id}/paper`, {});
      if (process.env.KEEP_PAPERS) require('fs').writeFileSync(`${process.env.KEEP_PAPERS}/paper.pdf`, paper.buf);
      const p = await text(paper.buf);
      for (const x of ['Closed since the last validation', 'New cut-off, tested again on March data', 'CRO', 'retest.py']) assert.ok(p.includes(x), x);
    });

    await t.test('another lender cannot reach any of it', async () => {
      assert.equal((await C('GET', `/validations/${vid}`)).status, 404);
      const mine = (await C('POST', '/models', { model_ref: 'S-1', name: 'x', status: 'Proposed', kind: 'Model' })).body.model.id, theirs = at(await A('GET', `/models/${id}`)).life;
      assert.equal((await C('POST', `/models/${mine}/validations`, val({ attach: [theirs.findings.find((f) => f.status === 'Open').id] }))).status, 409);
      assert.equal((await C('POST', `/models/${mine}/validations`, val({ outcome: 'Fit for use', runs: [{ kind: 'fairness', id: theirs.fairness[0].id }] }))).status, 400);
    });
  } finally {
    await srv.stop();
    for (const u of [a, b, c]) await deleteTenant(pool, u.id);
  }
});

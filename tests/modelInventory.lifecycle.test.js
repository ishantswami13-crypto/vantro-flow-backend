// FILE: tests/modelInventory.lifecycle.test.js
// Validations, findings, changes, performance checks, and written validation
// reports with drafts from a local AI model.
//
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.lifecycle.test.js
// Skips (never passes silently) without a database.

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const XLSX = require('xlsx');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');
const { getPool } = require('../lib/db/pg');
const L = require('../lib/domain/modelInventory/logic');
const P = require('../lib/domain/modelInventory/performance');
const AI = require('../lib/domain/modelInventory/localAi');

const API = '/api/model-inventory';
const client = (base, user) => async (method, url, body) => {
  const form = body instanceof FormData;
  const r = await fetch(`${base}${API}${url}`, { method, headers: { Authorization: `Bearer ${tokenFor(user)}`, ...(form ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : form ? body : JSON.stringify(body) });
  const buf = Buffer.from(await r.arrayBuffer());
  let json = null;
  try { json = JSON.parse(buf.toString()); } catch { /* a file */ }
  return { status: r.status, body: json, buf };
};
const csv = (rows, head = 'score,bad') => Buffer.from([head, ...rows.map((r) => r.join(','))].join('\n'));
// Scores 0 to 999; the lower the score, the more often it goes bad.
const sample = (shift = 0, flat = false) => Array.from({ length: 1000 }, (_, i) => [i + shift, (flat ? i % 5 === 0 : i < 400 ? i % 3 === 0 : i % 20 === 0) ? 1 : 0]);

test('performance: PSI, Gini and KS on data with known answers', () => {
  const same = P.readScores(csv(sample()), { score: 'Score', outcome: 'BAD' });
  assert.equal(same.scores.length, 1000);
  const ref = P.runCheck(same, { higherIsSafer: true });
  assert.equal(ref.state, 'Reference');
  assert.equal(ref.result.edges.length, 9);
  assert.ok(ref.result.spread.every((s) => Math.abs(s - 0.1) < 0.002), 'ten equal groups');
  const again = P.runCheck(same, { higherIsSafer: true, reference: ref.result });
  assert.deepEqual([again.state, again.result.psi, again.result.giniChange], ['Within', 0, 0]);
  assert.equal(P.runCheck(P.readScores(csv(sample(300)), { score: 'score', outcome: 'bad' }), { higherIsSafer: true, reference: ref.result }).state, 'Over');
  const weak = P.runCheck(P.readScores(csv(sample(0, true)), { score: 'score', outcome: 'bad' }), { higherIsSafer: true, reference: ref.result });
  assert.equal(weak.state, 'Over');
  assert.equal(weak.result.psi, 0, 'same customers, weaker score');

  // By hand: PSI of 50/50 against 60/40 is 0.1 ln 1.2 + -0.1 ln 0.8.
  assert.ok(Math.abs(P.psi([0.5, 0.5], [0.6, 0.4]) - (0.1 * Math.log(1.2) - 0.1 * Math.log(0.8))) < 1e-12);
  const perfect = [...Array(50).fill(1), ...Array(50).fill(9)], bad = perfect.map((s) => s === 1);
  assert.deepEqual([P.power(perfect, bad, true).gini, P.power(perfect, bad, true).ks], [1, 1]);
  assert.equal(P.power(perfect, bad, false).gini, -1);
  const tied = P.power(Array(100).fill(5), bad, true);
  assert.deepEqual([tied.gini, tied.ks], [0, 0], 'one score for everyone is a guess');
});

test('performance: files that cannot give an honest answer are refused', () => {
  const read = (b, c = { score: 'score', outcome: 'bad' }) => P.readScores(b, c);
  assert.match(read(csv(sample().slice(0, 50))).error, /At least 100/);
  assert.match(read(csv([['x', 1]])).error, /Line 2.*not a number/);
  assert.match(read(csv([[1, 'maybe']])).error, /must be 1/);
  assert.match(read(csv(sample()), { score: 'nope' }).error, /Choose the column/);
  assert.match(read(csv(sample()), { score: 'score', outcome: 'score' }).error, /different columns/);
  const none = P.runCheck(read(csv(sample()), { score: 'score' }), { higherIsSafer: true });
  assert.deepEqual([none.result.gini, none.result.powerNote], [null, 'The file has no outcomes.']);
  const quoted = Buffer.from('\ufeff"score";"bad"\r\n' + sample().map(([s, b]) => `"${s}";${b}`).join('\r\n'));
  assert.equal(read(quoted).scores.length, 1000);
  assert.ok(P.checkLimits({ psiWatch: '0.3', psiOver: '0.2' }).error);
  assert.ok(P.checkLimits({ giniDrop: 'x' }).error);
});

test('local AI: private addresses only, odd figures marked', async () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.9', '::1', 'fd00::1']) assert.equal(await AI.isPrivateHost(ip), true, ip);
  for (const ip of ['8.8.8.8', '169.254.169.254', '172.32.0.1', '0.0.0.0', '2001:4860:4860::8888']) assert.equal(await AI.isPrivateHost(ip), false, ip);
  assert.equal(await AI.isPrivateHost('mixed.test', async () => [{ address: '10.0.0.1', family: 4 }, { address: '8.8.8.8', family: 4 }]), false);
  assert.deepEqual(AI.oddNumbers('PSI was 0.31 on 1,000 rows, Gini 0.99.', { psi: 0.31, rows: 1000 }), ['0.99']);
  assert.equal(AI.config({ MODEL_AI_URL: 'http://127.0.0.1:1', MODEL_AI_MODEL: 'm' }).available, false, 'off unless the flag is on');
  assert.equal(AI.config({ FEATURE_MODEL_AI_DRAFTS_ENABLED: 'true', MODEL_AI_URL: 'http://127.0.0.1:1/v1/', MODEL_AI_MODEL: 'm' }).url, 'http://127.0.0.1:1/v1/chat/completions');
  await assert.rejects(AI.draft('purpose', {}, { env: { FEATURE_MODEL_AI_DRAFTS_ENABLED: 'true', MODEL_AI_URL: 'https://8.8.8.8', MODEL_AI_MODEL: 'm' } }), /not on a private network/);
});

test('validations, findings, changes, checks and reports, over HTTP', async (t) => {
  const ready = await dbReady();
  if (!ready.ok) { t.skip(ready.reason); return; }
  const pool = getPool();
  const a = await createTenant(pool, 'mi-lc-a'), b = await createTenant(pool, 'mi-lc-b');
  const asked = [];
  let answer = 'The model was found Fit with conditions. PSI was 7.77.';
  const llm = http.createServer((req, res) => { let d = ''; req.on('data', (c) => { d += c; }); req.on('end', () => { asked.push(JSON.parse(d)); if (answer === null) { res.statusCode = 500; return res.end(); } res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ choices: [{ message: { content: `<think>hidden</think>${answer}` } }] })); }); });
  await new Promise((ok) => llm.listen(0, '127.0.0.1', ok));
  const srv = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true', FEATURE_MODEL_AI_DRAFTS_ENABLED: 'true', MODEL_AI_URL: `http://127.0.0.1:${llm.address().port}`, MODEL_AI_MODEL: 'open-model-7b' });
  const today = L.todayIST(), ago = (n) => L.addDays ? L.addDays(today, -n) : new Date(Date.parse(today) - n * 864e5).toISOString().slice(0, 10);
  try {
    const A = client(srv.base, a), B = client(srv.base, b);
    const add = async (ref, extra) => (await A('POST', '/models', { model_ref: ref, name: `Model ${ref}`, status: 'Live', kind: 'Model', model_type: 'Machine learning', version: '1.0', ...extra })).body.model.id;
    const id = await add('L-1', { owner: 'Asha' });
    const at = (m) => m.body.model;
    const has = (m, c) => at(m).attention.includes(c);
    let r;
    const val = (o = {}) => ({ reason: 'Periodic', finished_on: ago(10), validator: 'Ravi', independent: true, outcome: 'Fit for use', summary: 'Checked data and results.', ...o });

    await t.test('a validation needs its facts, and a finding unless it is fit for use', async () => {
      for (const bad of [{ outcome: 'Fine' }, { finished_on: '2999-01-01' }, { validator: '' }, { summary: '' }, { independent: undefined }, { outcome: 'Not fit for use' }]) assert.equal((await A('POST', `/models/${id}/validations`, val(bad))).status, 400, JSON.stringify(bad));
      r = await A('POST', `/models/${id}/validations`, val({ outcome: 'Not fit for use', finished_on: ago(120), findings: [{ title: 'Income is self-declared', severity: 'High', owner: 'Asha', due_on: ago(5) }] }));
      assert.equal(r.status, 201);
      assert.equal(at(r).last_validated_on, ago(120), 'the inventory date follows');
      for (const c of ['Finding overdue', 'Validation not reported in time', 'Not fit for use, but live']) assert.ok(has(r, c), c);
    });

    await t.test('an older validation added late does not move the date back', async () => {
      r = await A('POST', `/models/${id}/validations`, val({ finished_on: ago(300) }));
      assert.equal(at(r).last_validated_on, ago(120));
      assert.ok(has(r, 'Not fit for use, but live'), 'the newest outcome counts');
    });

    await t.test('reporting to the committee is recorded once and cannot be rewritten', async () => {
      const [v, old] = at(r).life.validations;
      assert.equal((await A('POST', `/validations/${v.id}/reported`, { reported_on: ago(121), reported_to: 'RMC' })).status, 400);
      assert.equal((await A('POST', `/validations/${v.id}/reported`, { reported_on: ago(1), reported_to: 'Risk committee' })).status, 200);
      r = await A('POST', `/validations/${old.id}/reported`, { reported_on: ago(1), reported_to: 'Risk committee' });
      assert.ok(!has(r, 'Validation not reported in time'));
      assert.equal((await A('POST', `/validations/${v.id}/reported`, { reported_on: today, reported_to: 'x' })).status, 409);
      await assert.rejects(pool.query(`UPDATE mi_validations SET outcome = 'Fit for use' WHERE id = $1`, [v.id]), /cannot be changed/);
    });

    await t.test('findings: edit, close with who and why, open again', async () => {
      const f = at(r).life.findings[0];
      assert.equal((await A('PATCH', `/findings/${f.id}`, { status: 'Fixed', closed_by: 'Asha' })).status, 400);
      assert.equal((await A('PATCH', `/findings/${f.id}`, { due_on: ago(-20) })).status, 400, 'more time needs a name and a reason');
      r = await A('PATCH', `/findings/${f.id}`, { due_on: ago(-20), done_by: 'CRO', why: 'The new data comes next month' });
      assert.ok(!has(r, 'Finding overdue'));
      const rv = (await A('GET', '/reviews')).body;
      assert.ok(JSON.stringify(rv).includes('Income is self-declared'));
      r = await A('PATCH', `/findings/${f.id}`, { status: 'Risk accepted', closed_by: 'CRO', closing_note: 'Low amounts only' });
      assert.deepEqual([at(r).life.findings[0].status, at(r).life.findings[0].closed_on], ['Risk accepted', today]);
      assert.equal((await A('PATCH', `/findings/${f.id}`, { title: 'x' })).status, 409);
      r = await A('PATCH', `/findings/${f.id}`, { status: 'Open', closed_by: 'CRO', closing_note: 'Amounts went up' });
      assert.equal(at(r).life.findings[0].closed_by, null);
      assert.equal((await A('POST', `/models/${id}/findings`, { title: 'x', severity: 'Low', source: 'Validation', raised_on: today, raised_by: 'A' })).status, 400, 'those come with a validation');
      assert.equal((await A('POST', `/models/${id}/findings`, { title: 'Customer complained', severity: 'Low', source: 'Complaint', raised_on: today, raised_by: 'Branch' })).status, 201);
    });

    await t.test('changes: approved before made, and a big one needs a new validation', async () => {
      r = await A('POST', `/models/${id}/changes`, { size: 'Big', what: 'New bureau data', why: 'Better reach', asked_by: 'Asha' });
      assert.ok(has(r, 'Change waiting for approval'));
      const c = at(r).life.changes[0], step = (body) => A('POST', `/changes/${c.id}/step`, body);
      const made = { status: 'Made', made_on: today, by: 'Dev', version_after: '2.0' };
      assert.equal((await step(made)).status, 409);
      assert.equal((await step({ status: 'Approved', by: 'CRO' })).status, 400);
      assert.equal((await step({ status: 'constructor' })).status, 400);
      assert.equal((await step({ status: 'Approved', by: 'CRO', reason: 'Tested' })).status, 200);
      assert.equal((await step({ ...made, made_on: ago(3) })).status, 400, 'not before it was approved');
      r = await step(made);
      assert.deepEqual([at(r).version, at(r).life.changes[0].version_before], ['2.0', '1.0']);
      assert.ok(has(r, 'Not validated since a big change'));
      assert.equal((await step({ status: 'Dropped', by: 'x', reason: 'y' })).status, 409);
      r = await A('POST', `/models/${id}/validations`, val({ reason: 'After a change', version: '2.0', finished_on: today, outcome: 'Fit with conditions', findings: [{ title: 'Watch new branches', severity: 'Medium', owner: 'Asha', due_on: today }] }));
      assert.ok(!has(r, 'Not validated since a big change') && !has(r, 'Not fit for use, but live'));
    });

    const file = (rows, fields, name = 'scores.csv') => { const f = new FormData(); f.set('file', new Blob([csv(rows)]), name); for (const [k, v] of Object.entries(fields)) f.set(k, v); return f; };
    const base = { score: 'score', outcome: 'bad', label: 'Q1', data_to: ago(30), run_by: 'Dev' };
    await t.test('performance checks need a reference first and keep results, not rows', async () => {
      const post = (f, q = '') => A('POST', `/models/${id}/checks${q}`, f);
      assert.deepEqual((await post(file(sample(), {}), '?columns=1')).body.headings, ['score', 'bad']);
      assert.equal((await post(file(sample(), base))).body.code, 'NO_REFERENCE');
      assert.equal((await post(file(sample(), { ...base, reference: 'true' }))).status, 400, 'direction is asked for');
      assert.equal((await post(file(sample(), base, 'a.xlsx'))).status, 400);
      assert.equal((await post(file(sample(), { ...base, reference: 'true', higher_is_safer: 'true', label: 'Build sample' }))).status, 201);
      r = await post(file(sample(300), base));
      assert.equal(r.status, 201);
      assert.ok(has(r, 'Performance outside its limits'));
      const row = (await pool.query(`SELECT result FROM mi_checks WHERE user_id = $1 AND NOT is_reference`, [a.id])).rows[0];
      assert.ok(JSON.stringify(row.result).length < 2000);
      await assert.rejects(pool.query(`UPDATE mi_checks SET state = 'Within' WHERE user_id = $1`, [a.id]));
    });

    const vid = at(r).life.validations[0].id;
    await t.test('AI drafts: off until switched on, and never in the report until accepted', async () => {
      const draft = (section = 'results') => A('POST', `/validations/${vid}/drafts`, { section, asked_by: 'Ravi' });
      assert.equal((await draft()).body.code, 'AI_OFF');
      assert.equal(asked.length, 0);
      assert.equal((await A('POST', '/ai-switch', { on: true, decided_by: 'CRO' })).status, 400);
      assert.equal((await A('POST', '/ai-switch', { on: true, decided_by: 'CRO', reason: 'Trial' })).body.ai.on, true);
      let v = await draft();
      assert.equal(v.status, 201, JSON.stringify(v.body));
      const s = () => v.body.sections.find((x) => x.key === 'results');
      assert.deepEqual([s().draft.body, s().draft.odd_numbers, s().written], [answer, ['7.77'], null]);
      assert.ok(!JSON.stringify(asked[0]).includes(a.email), 'no account details are sent');
      const first = s().draft.id;
      v = await A('PUT', `/validations/${vid}/sections`, { section: 'results', body: 'PSI was over the limit.', written_by: 'Ravi', draft_id: first });
      assert.deepEqual([s().written.body, s().written.ai, s().draft], ['PSI was over the limit.', 'open-model-7b', null]);
      assert.equal((await A('POST', `/drafts/${first}/reject`, { decided_by: 'x' })).status, 409);
      v = await A('PUT', `/validations/${vid}/sections`, { section: 'results', body: 'PSI was well over the limit.', written_by: 'Ravi' });
      assert.equal(s().written.ai, 'open-model-7b', 'an edit stays marked');
      v = await draft();
      v = await A('POST', `/drafts/${s().draft.id}/reject`, { decided_by: 'Ravi' });
      assert.deepEqual([s().draft, s().written.body], [null, 'PSI was well over the limit.']);
      answer = null;
      assert.equal((await draft()).status, 502);
      await A('POST', '/ai-switch', { on: false, decided_by: 'CRO', reason: 'Trial over' });
      const n = asked.length;
      assert.equal((await draft()).body.code, 'AI_OFF');
      assert.equal(asked.length, n, 'nothing is sent once it is off');
    });

    await t.test('the PDFs, the export and the past all agree', async () => {
      const pdf = await A('GET', `/validations/${vid}/pdf`);
      assert.equal(pdf.buf.subarray(0, 5).toString(), '%PDF-');
      const now = await A('GET', `/as-of?date=${today}`), live = await A('GET', '');
      assert.deepEqual(now.body.models.find((m) => m.id === id).attention, live.body.models.find((m) => m.id === id).attention);
      assert.equal(live.body.models[0].life, undefined, 'the list stays small');
      const book = XLSX.read((await A('GET', `/as-of?date=${today}&file=xlsx`)).buf);
      assert.equal(XLSX.utils.sheet_to_json(book.Sheets.Validations).length, 3);
      assert.equal(XLSX.utils.sheet_to_json(book.Sheets.Findings).length, 3);
    });

    await t.test('another lender sees and changes nothing', async () => {
      const life = at(r).life;
      const tries = [['POST', `/models/${id}/validations`, val()], ['POST', `/validations/${vid}/reported`, { reported_on: today, reported_to: 'x' }], ['GET', `/validations/${vid}`], ['GET', `/validations/${vid}/pdf`],
        ['PUT', `/validations/${vid}/sections`, { section: 'results', body: 'x', written_by: 'x' }], ['PATCH', `/findings/${life.findings[0].id}`, { title: 'x' }], ['POST', `/changes/${life.changes[0].id}/step`, { status: 'Dropped', by: 'x', reason: 'x' }],
        ['POST', `/models/${id}/findings`, { title: 'A finding', severity: 'Low', source: 'Audit', raised_on: today, raised_by: 'x' }], ['POST', `/models/${id}/changes`, { size: 'Small', what: 'New data', why: 'It is old', asked_by: 'x' }], ['POST', `/models/${id}/checks`, file(sample(), { ...base, reference: 'true', higher_is_safer: 'true' })]];
      for (const [m, u, body] of tries) assert.equal((await B(m, u, body)).status, 404, `${m} ${u}`);
    });

    await t.test('a model with work on record cannot be deleted', async () => {
      assert.equal((await A('DELETE', `/models/${id}`)).status, 409);
      const rule = await add('R-1', { kind: 'Rule' });
      assert.equal((await A('POST', `/models/${rule}/validations`, val())).status, 400);
    });
  } finally {
    await srv.stop();
    await new Promise((ok) => llm.close(ok));
    await deleteTenant(pool, a.id); await deleteTenant(pool, b.id);
  }
});

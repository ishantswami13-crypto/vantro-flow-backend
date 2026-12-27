// FILE: tests/modelInventory.round3.test.js
// What the third round of testers got past, or were told wrongly: a finding made
// softer by the person it is about, proof taken back after the closing, a check
// that tested nothing called good, and starting values called the lender's own.
//
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.round3.test.js
// The HTTP part skips (never passes silently) without a database.

const test = require('node:test');
const assert = require('node:assert/strict');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');
const { getPool } = require('../lib/db/pg');
const L = require('../lib/domain/modelInventory/logic');
const LC = require('../lib/domain/modelInventory/lifecycle');
const P = require('../lib/domain/modelInventory/performance');
const V = require('../lib/domain/modelInventory/validate');
const { DEFAULT_SETTINGS } = require('../lib/domain/modelInventory/catalog');
const { readWorkbook } = require('../lib/domain/modelInventory/importWorkbook');
const { documentText } = require('../lib/domain/modelInventory/documentText');

const text = async (buf, name = 'x.pdf') => { const r = await documentText(buf, name); assert.ok(!r.error, r.error); return (r.text || r).replace(/\s+/g, ' '); };
const csv = (rows) => Buffer.from(rows.map((r) => r.join(',')).join('\n'));
/** Loans where a high score is good, or the other way round. */
const loans = (good = true) => csv([['score', 'bad'], ...Array.from({ length: 400 }, (_, i) => [300 + i, (good ? i < 120 : i > 280) && i % 3 ? 1 : 0])]);

test('two keys in turn are not a reason', () => {
  for (const v of ['okokokok', 'asasasasas', 'aaaa']) assert.match(V.text(v, 'A reason', 300, { explain: true }).error, /write a few words/, v);
  for (const v of ['ok, fixed in v2', 'Mumbai office', 'done by Asha', 'NPA model']) assert.equal(V.text(v, 'A reason', 300, { explain: true }).error, undefined, v);
});

test('an Excel file named .csv is refused, and a check without outcomes says what it did not test', () => {
  assert.throws(() => P.openCsv(Buffer.from('PK\u0003\u0004rest')), (e) => e.notCsv && /not a CSV file/.test(e.message));
  assert.throws(() => P.openCsv(Buffer.from([65, 0, 66, 0])), (e) => e.notCsv);
  const limits = P.checkLimits({}).value, ref = P.runCheck(P.readScores(loans(), { score: 'score', outcome: 'bad' }), { higherIsSafer: true, reference: null, limits });
  assert.equal(P.guessing(ref.result), null);
  assert.match(P.guessing(P.runCheck(P.readScores(loans(false), { score: 'score', outcome: 'bad' }), { higherIsSafer: true, reference: null, limits }).result), /no better than guessing/);
  const plain = P.runCheck(P.readScores(loans(), { score: 'score' }), { higherIsSafer: true, reference: ref.result, limits });
  assert.equal(plain.state, 'Within');
  assert.match(plain.result.reasons.join(' '), /Only the shift was tested/);
});

test('a version nobody validated is a point to fix, and a small approved change is not', () => {
  const model = (version, changes = []) => {
    const m = { id: 'm', name: 'Score', model_ref: 'S', kind: 'Model', status: 'Live', version, scores: Array(11).fill(1) };
    const life = { ...LC.empty(), changes, validations: [{ id: 'v', version: '1.0', finished_on: '2026-05-01', reported_on: '2026-05-02', outcome: 'Fit for use' }] };
    return L.computeModel(m, { life, today: '2026-06-10' }).attention;
  };
  const change = (size) => ({ id: 'c', status: 'Made', size, version_before: '1.0', version_after: '1.1', made_on: '2026-05-10', created_at: '2026-05-10' });
  assert.ok(!model('1.0').includes('This version was not validated'));
  assert.ok(model('1.1').includes('This version was not validated'));
  assert.ok(!model('1.1', [change('Small')]).includes('This version was not validated'));
  const big = model('1.1', [change('Big')]);
  assert.deepEqual([big.includes('Not validated since a big change'), big.includes('This version was not validated')], [true, false], 'said once');
});

test('a model without a tier is late once the longest interval has passed', () => {
  const at = (last_validated_on) => L.computeModel({ id: 'm', name: 'S', model_ref: 'S', kind: 'Model', status: 'Live', scores: null, last_validated_on }, { today: '2026-06-10' }).attention.includes('Validation overdue');
  const longest = Math.max(...Object.values(DEFAULT_SETTINGS.months).map((x) => x.validate));
  assert.deepEqual([at(L.addMonths('2026-06-10', -longest - 1)), at(L.addMonths('2026-06-10', -longest + 1))], [true, false]);
});

test('headings and words people use in their own lists are read', async () => {
  const list = csv([['Ref', 'What we call it', 'Looked after by', 'Where it stands', 'How critical', 'Last checked', 'Type'],
    ['P-1', 'Credit policy', 'Meera', 'Live', 'High', '2026-01-15', 'Policy rules'], ['P-2', 'Loan score', 'Ravi', 'Live', 'Low', '2026-02-15', 'Statistical']]), today = '2026-06-10';
  const { match: [m] } = await readWorkbook(list, 'list.csv', { today }), book = await readWorkbook(list, 'list.csv', { today, columns: JSON.stringify({ sheet: m.sheet, row: m.row, map: m.map }) });
  const [rule, model] = book.models;
  assert.deepEqual([rule.name, rule.values.owner, rule.values.status, rule.claimed, rule.values.last_validated_on, rule.values.kind, rule.values.model_type], ['Credit policy', 'Meera', 'Live', 'High', '2026-01-15', 'Rule', undefined]);
  assert.deepEqual([model.values.kind, model.values.model_type], ['Model', 'Statistical']);
  assert.ok(book.notes.some((n) => /"Policy rules" in .* was read as a fixed rule/.test(n)), book.notes.join(' '));
});

const ready = dbReady() && !!process.env.JWT_SECRET;
test('over HTTP', { skip: ready ? false : 'needs DATABASE_URL and JWT_SECRET' }, async (t) => {
  const pool = getPool(), srv = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true' }), people = [];
  for (const x of ['r3o', 'r3e', 'r3a', 'r3z']) people.push(await createTenant(pool, x));
  const [o, e, a] = people, [O, E, A, Z] = people.map((u) => async (method, url, body) => {
    const form = body instanceof FormData, res = await fetch(`${srv.base}/api/model-inventory${url}`, { method, headers: { Authorization: `Bearer ${tokenFor(u)}`, ...(form ? {} : { 'Content-Type': 'application/json' }) }, body: form ? body : body && JSON.stringify(body) }), buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, buf, body: /json/.test(res.headers.get('content-type') || '') ? JSON.parse(buf) : null };
  });
  const today = L.todayIST(), day = (n) => new Date(Date.parse(today) + n * 864e5).toISOString().slice(0, 10);
  const form = (name, bytes, fields) => { const f = new FormData(); f.append('file', new Blob([bytes]), name); for (const [k, v] of Object.entries(fields)) f.append(k, v); return f; };
  try {
    for (const [u, access] of [[e, 'Editor'], [a, 'Approver']]) await pool.query(`INSERT INTO mi_members (member_id, user_id, access) VALUES ($1, $2, $3)`, [u.id, o.id, access]);
    await O('PUT', '/team/two-people', { on: true });
    const add = async (ref, name, x = {}) => (await E('POST', '/models', { model_ref: ref, name, kind: 'Model', status: 'To confirm', owner: 'Asha', ...x })).body.model.id;
    const id = await add('M-10', 'Loan score'), two = await add('M-2', 'Fraud score'), three = await add('M-3', 'Old score'), rule = await add('M-4', 'Age limit', { kind: 'Rule' });
    let r;

    await t.test('M-2 comes before M-10', async () => {
      assert.deepEqual((await O('GET', '')).body.models.map((m) => m.model_ref), ['M-2', 'M-3', 'M-4', 'M-10']);
    });

    await t.test('which entries already run: an Editor asks, an Approver states, and neither approves anything', async () => {
      const row = (x, answer, more = {}) => ({ id: x, answer, ...more });
      assert.equal((await E('POST', '/in-use', { rows: [row(id, 'yes')] })).status, 400, 'a name is needed');
      assert.equal((await Z('POST', '/in-use', { done_by: 'Zed', rows: [row(id, 'yes')] })).status, 404, 'another lender');
      assert.equal((await E('POST', '/in-use', { done_by: 'Ed', rows: [row(id, 'maybe')] })).status, 400);
      assert.equal((await E('POST', '/in-use', { done_by: 'Ed', rows: [row(three, 'no'), row(id, 'yes', { since: day(5) })] })).status, 400, 'a date ahead');
      assert.equal((await O('GET', `/models/${three}`)).body.model.status, 'To confirm', 'all or nothing');
      r = await E('POST', '/in-use', { done_by: 'Ed', rows: [row(id, 'yes', { since: day(-90) }), row(three, 'no')] });
      assert.deepEqual([r.status, r.body], [200, { live: 0, waits: 1, other: 1 }], JSON.stringify(r.body));
      let m = (await O('GET', `/models/${id}`)).body.model;
      assert.deepEqual([m.status, m.commissioned_on, m.go_live.ask.to_status, m.go_live.ask.done_by], ['To confirm', day(-90), 'Live', 'Ed']);
      r = await A('POST', '/in-use', { done_by: 'Ravi', rows: [row(two, 'yes', { since: day(-400), validated: day(-300), owner: 'Meera' }), row(rule, 'yes'), row(id, 'yes')] });
      assert.deepEqual([r.status, r.body], [200, { live: 3, waits: 0, other: 0 }], JSON.stringify(r.body));
      m = (await O('GET', `/models/${two}`)).body.model;
      assert.deepEqual([m.status, m.owner, m.last_validated_on, !!m.go_live.approval, m.attention.includes('Live without approval')], ['Live', 'Meera', day(-300), false, true]);
      assert.equal((await A('POST', '/in-use', { done_by: 'Ravi', rows: [row(two, 'gone')] })).body.code, 'STATE_CHANGED');
    });

    await t.test('a finding is made softer only by an Approver who did not score the model, with a name and a reason', async () => {
      await A('PUT', `/models/${id}/scores`, { scores: Array(11).fill(2), scored_by: 'Ravi' });
      r = await E('POST', `/models/${id}/findings`, { title: 'Income is not checked', severity: 'High', source: 'Audit', raised_on: today, raised_by: 'Ed', owner: 'Asha', due_on: day(10) });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      const f = r.body.model.life.findings[0], edit = (who, x) => who('PATCH', `/findings/${f.id}`, x), signed = { done_by: 'Someone', why: 'Only forty loans are touched' };
      for (const x of [{ severity: 'Low' }, { due_on: day(60) }, { due_on: null }]) assert.deepEqual([(await edit(E, { ...x, ...signed })).status, (await edit(A, { ...x, ...signed })).body.code], [403, 'SECOND_PERSON'], JSON.stringify(x));
      assert.equal((await edit(O, { severity: 'Low' })).status, 400);
      assert.equal((await edit(E, { due_on: day(5) })).status, 200, 'sooner is no favour');
      // Other words for a High finding can make it small, so they are signed too.
      assert.deepEqual([(await edit(E, { title: 'Income is self-declared', ...signed })).status, (await edit(O, { title: 'Income is self-declared' })).status, (await edit(O, { title: 'Income is self-declared', done_by: 'CRO', why: 'The auditor used these words' })).status], [403, 400, 200]);
      assert.equal((await edit(O, { severity: 'Low', due_on: day(60), ...signed })).status, 200);
      const said = async () => (await O('GET', '/gaps')).body.inspector;
      let all = JSON.stringify(await said());
      assert.match(all, /from High to Low, due .* instead of .*Someone: Only forty loans are touched/);
      assert.match(all, /it said \\"Income is not checked\\" before/);
      r = await O('PATCH', `/findings/${f.id}`, { status: 'Risk accepted', closed_by: 'CRO', agreed_by: 'Meera Iyer', closing_note: 'The number of loans is small' });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      all = JSON.stringify(await said());
      assert.match(all, /It was High before, and Low when it was accepted/);
    });

    await t.test('the only proof behind a High finding stays while it is closed', async () => {
      r = await E('POST', `/models/${two}/findings`, { title: 'Old data', severity: 'High', source: 'Audit', raised_on: today, raised_by: 'Ed' });
      const f = r.body.model.life.findings[0], file = async (name) => (await E('POST', `/models/${two}/proofs`, form(name, `Tested again, ${name}`, { about: 'finding', ref_id: f.id, added_by: 'Ed' }))).body.model.proofs[0].id;
      const p = await file('retest.txt'), back = (x) => O('POST', `/proofs/${x}/take-back`, { reason: 'Wrong file was attached', taken_by: 'CRO' });
      r = await O('PATCH', `/findings/${f.id}`, { status: 'Fixed', closed_by: 'CRO', agreed_by: 'Meera Iyer', closing_note: 'New data since May, tested again' });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      r = await back(p); assert.deepEqual([r.status, r.body.code], [409, 'PROOF_NEEDED'], JSON.stringify(r.body));
      await file('better.txt');
      r = await back(p); assert.ok(r.status < 300, JSON.stringify(r.body));
    });

    await t.test('a check that guesses is asked about, an old date and an Excel file are refused', async () => {
      const check = (bytes, x = {}) => E('POST', `/models/${two}/checks`, form('s.csv', bytes, { label: 'Build sample', data_to: day(-30), run_by: 'Ed', reference: 'true', score: 'score', outcome: 'bad', higher_is_safer: 'true', real_scores: 'true', bad_means: '90 days late', ...x }));
      r = await check(loans(false)); assert.deepEqual([r.status, r.body.code], [400, 'GUESSING'], JSON.stringify(r.body));
      assert.equal((await check(Buffer.from('PK\u0003\u0004x'))).body.code, 'NOT_CSV');
      r = await check(loans()); assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.match((await check(loans(), { reference: 'false', data_to: '2009-01-01' })).body.error, /more than 10 years ago/);
      assert.equal((await check(loans(false), { sure: 'true' })).status, 201, 'a person can still say it is right');
    });

    await t.test('one owner and one date for every requirement without one', async () => {
      await E('PATCH', '/gaps/policy', { owner: 'Meera' });
      assert.equal((await E('POST', '/gaps/assign', {})).status, 400);
      assert.equal((await E('POST', '/gaps/assign', { owner: 'Asha', due_on: day(-1) })).status, 400);
      r = await E('POST', '/gaps/assign', { owner: 'Asha', due_on: day(90) });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const gaps = (await O('GET', '/gaps')).body.gaps, open = gaps.filter((g) => g.state === 'Open');
      assert.ok(open.length && open.every((g) => g.owner && g.due_on === day(90)));
      assert.equal(gaps.find((g) => g.key === 'policy').owner, 'Meera', 'what somebody filled in stays');
      assert.equal((await E('POST', '/gaps/assign', { owner: 'Asha', due_on: day(90) })).body.changed, 0);
    });

    await t.test('starting values are not called the lender\'s own until somebody saves them', async () => {
      const board = async () => text((await O('POST', '/report', {})).buf);
      let say = await board();
      assert.match(say, /Nobody has confirmed the limits/); assert.ok(!/Set by you in Settings/.test(say));
      const now = (await O('GET', '')).body; assert.equal(now.settings_saved, false);
      assert.equal((await O('PUT', '/settings', now.settings)).status, 200);
      assert.equal((await O('GET', '')).body.settings_saved, true);
      say = await board();
      assert.match(say, /Set by you in Settings/); assert.ok(!/Nobody has confirmed the limits/.test(say));
    });
  } finally {
    for (const u of people) await deleteTenant(pool, u.id);
    await srv.stop?.(); await srv.close?.(); await pool.end();
  }
});

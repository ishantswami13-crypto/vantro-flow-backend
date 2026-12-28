// FILE: tests/modelInventory.round6.test.js
// What the sixth round of testers got past, or were told wrongly: a High model
// lowered by one sign-in, "Fit for use" over a test that found something, two
// people deciding at once, a tolerance typed in that hid a change, and "In-house"
// read as the name of a vendor.
//
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.round6.test.js
// The HTTP part skips (never passes silently) without a database.

const test = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');
const { getPool } = require('../lib/db/pg');
const M = require('./helpers/madeUpLender');
const L = require('../lib/domain/modelInventory/logic');
const { readWorkbook } = require('../lib/domain/modelInventory/importWorkbook');
const { vendorCell } = require('../lib/domain/modelInventory/ownList');
const guess = require('../lib/domain/modelInventory/importGuess');
const { byHand } = require('../lib/domain/modelInventory/deep/byHand');
const { checkCard } = require('../lib/domain/modelInventory/deep/card');
const retest = require('../lib/domain/modelInventory/deep/retest');
const replay = require('../lib/domain/modelInventory/deep/replay');
const weak = require('../lib/domain/modelInventory/deep/weakSpots');
const { documentText } = require('../lib/domain/modelInventory/documentText');

const today = L.todayIST(), day = (n) => new Date(Date.parse(today) + n * 864e5).toISOString().slice(0, 10);
const sheet = (rows) => { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'Models'); return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }); };

test('a vendor column that says "In-house" names no vendor, and a type column says what the entry is', async () => {
  assert.deepEqual(['In-house', 'in house', 'None', 'FICO'].map(vendorCell), ['In-house', 'In-house', 'none', 'named']);
  const buf = sheet([['Model ID', 'Model Name', 'Type', 'Vendor Name'], ['A-1', 'Loan score', 'Scorecard', 'In-house'], ['A-2', 'Fraud check', 'ML model', 'FraudCo'], ['A-3', 'Loss estimate', 'LGD model', 'None']]);
  const first = await readWorkbook(buf, 'x.xlsx', { today }), [m] = first.match || [];
  const r = m ? await readWorkbook(buf, 'x.xlsx', { today, columns: JSON.stringify({ sheet: m.sheet, row: m.row, map: m.map }) }) : first;
  assert.deepEqual(r.models.map((x) => [x.values.vendor || null, x.values.source || null, x.values.kind || null]), [[null, 'In-house', 'Model'], ['FraudCo', 'Vendor', 'Model'], [null, null, 'Model']], '"None" says there is no vendor, not who built it');
  assert.match(r.notes.join(' '), /In-house/, 'every reading is told');
});

test('what a list leaves out is suggested from its own words, and only a person answers it', () => {
  const s = (name, over = {}) => { const r = guess.review({ name, values: { name, ...over } }); return r && Object.fromEntries(Object.entries(r.suggest).map(([k, v]) => [k, v.value])); };
  assert.deepEqual(s('CIBIL score v3'), { kind: 'Model', source: 'Vendor' });
  assert.deepEqual(s('Two wheeler application scorecard'), { kind: 'Model', model_type: 'Statistical' });
  assert.deepEqual(s('FOIR limit', { source: 'In-house' }), { kind: 'Rule' });
  assert.deepEqual(s('Collections chatbot'), { kind: 'Model', model_type: 'Generative AI' });
  assert.deepEqual(s('Policy score'), {}, 'the words point two ways, so nothing is suggested');
  assert.deepEqual(s('Pragati engine', { intended_use: 'Scorecard for shop loans' }), { kind: 'Model', model_type: 'Statistical' });
  assert.deepEqual(s('Capital planner'), {}, 'half a word is not a word');
  assert.equal(guess.review({ name: 'X', values: { kind: 'Rule', source: 'In-house' } }), null, 'a rule is not asked how it works');
  const m = { name: 'CIBIL score v3', values: { name: 'CIBIL score v3', model_type: 'Statistical' } };
  assert.match(guess.answer(m, { kind: 'Model' }).set.kind_reason, /"score" in the name/);
  assert.doesNotMatch(guess.answer(m, { kind: 'Rule' }).set.kind_reason, /in the name/, 'the words did not say so');
  assert.match(guess.answer(m, { model_type: 'Other AI' }).error, /is in the file already/);
  assert.match(guess.answer(m, { kind: 'Magic' }).error, /choose one from the list/);
});

const cases = (change = () => 0) => { const R = M.dice(5); return M.toCsv(Array.from({ length: 400 }, (_, i) => { const x = 300 + Math.floor(R() * 600); return { case_id: `c${i}`, bureau_score: x, answer: Math.round(x / 2 + 100) + change(i, x) }; })); };
test('a tolerance typed by hand is printed, and cannot hide a change', () => {
  const o = { id: 'case_id', answer: 'answer', runs: [{ label: 'January', on: '2026-01-15' }, { label: 'June', on: '2026-06-15' }] };
  const files = { runs: [cases(), cases((i) => (i % 4 === 0 ? 12 : 0))] };
  const r = retest.run(files, { ...o, move: 15 });
  assert.notEqual(r.state, 'Within');
  assert.match(r.result.headline, /100 of 400 cases moved .* than the 15 that a person typed in/);
  assert.equal(retest.findings(r, { vendor: 'FraudCo' }).length, 1);
  assert.equal(retest.run({ runs: [cases(), cases()] }, { ...o, move: 15 }).state, 'Within');
  assert.deepEqual(byHand('retest', { ...o, move: 15, cutoff: 300 }), [['Largest move that counts as the same', '15'], ['Cut-off', '300']]);
  assert.deepEqual(byHand('retest', o), []);
});

test('a rule about one value must name the row that holds it', () => {
  const card = checkCard(M.CARD).value, at = card.characteristics.find((c) => c.column === 'residence'), rows = at.bins.map((b, i) => [i, b]).filter(([, b]) => b.kind === 'in');
  const [[a, one], [b]] = rows, r = replay.run({ live: M.lender({ n: 1500 }).file }, { ...M.REPLAY, card, rule: { column: 'residence', row: b, value: one.in[0] } });
  assert.match(r.error, new RegExp(`"${one.in[0]}" is not in the row .* It is in the row`));
  assert.equal(replay.run({ live: M.lender({ n: 1500 }).file }, { ...M.REPLAY, card, rule: { column: 'residence', row: a, value: one.in[0] } }).error, undefined);
});

test('weak spots: 0 in a yes or no column is an answer, and two groups that explain the same loans are both named', () => {
  const l = M.lender({ weak: 4, n: 9000 });
  assert.deepEqual(weak.look({ live: l.file }, M.WEAK).blanks.bad_6m.map((c) => c.code), [''], 'only the empty cells');
  const all = M.toCsv(l.rows.filter((r) => String(r.bad_6m) === '1'), l.cols);
  assert.match(weak.run({ live: all }, M.WEAK).error, /went bad/);
  // Every weak loan also came through one branch, so the file cannot tell the two apart.
  const R = M.dice(9); l.rows.forEach((r) => { const hit = r.channel === 'Dealer' && r.product === 'Two-wheeler'; r.branch = (hit || R() < 0.01) ? 'Kothrud' : 'Other'; });
  const r = weak.run({ live: M.toCsv(l.rows, [...l.cols, 'branch']) }, { ...M.WEAK, groups: ['channel', 'product', 'branch'] });
  assert.equal(r.error, undefined, r.error);
  assert.match(r.result.headline, /Kothrud/); assert.match(r.result.headline, /Two-wheeler/);
  assert.match(r.result.headline, /cannot say which group is the reason/);
});

const ready = dbReady() && !!process.env.JWT_SECRET;
test('over HTTP', { skip: ready ? false : 'needs DATABASE_URL and JWT_SECRET' }, async (t) => {
  const pool = getPool(), srv = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true' });
  const [owner, ed, app] = await Promise.all(['r6-own', 'r6-ed', 'r6-app'].map((n) => createTenant(pool, n)));
  const as = (u) => async (method, url, body, file, more = {}) => {
    const headers = { Authorization: `Bearer ${tokenFor(u)}` };
    let sent = body && JSON.stringify(body);
    if (file) { sent = new FormData(); for (const [k, v] of Object.entries(more)) sent.append(k, typeof v === 'string' ? v : JSON.stringify(v)); sent.append('file', new Blob([file]), 'list.xlsx'); } else headers['Content-Type'] = 'application/json';
    const res = await fetch(`${srv.base}/api/model-inventory${url}`, { method, headers, body: sent }), buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, buf, body: /json/.test(res.headers.get('content-type') || '') ? JSON.parse(buf) : null };
  };
  const [O, E, A] = [owner, ed, app].map(as), get = async (id) => (await O('GET', `/models/${id}`)).body.model;
  const add = async (ref, over = {}) => { const r = await O('POST', '/models', { model_ref: ref, name: `${ref} score`, status: 'Live', kind: 'Model', kind_reason: 'It is estimated from data.', commissioned_on: day(-700), ...over }); assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body.model.id; };
  let r;
  try {
    for (const [u, access] of [[ed, 'Editor'], [app, 'Approver']]) await pool.query(`INSERT INTO mi_members (member_id, user_id, access) VALUES ($1, $2, $3)`, [u.id, owner.id, access]);
    const one = await add('D-1');
    await E('PUT', `/models/${one}/scores`, { scores: Array(11).fill(3), scored_by: 'Ed' });

    await t.test('a lower tier needs a decision on paper, and nobody decides over a decision they have not seen', async () => {
      const m = await get(one), seen = { score: m.calc.score, tier: m.calc.tier, decision: null }, low = { action: 'change', tier: 'Low', decided_by: 'Ravi', reason: 'It is used for few loans', seen }, url = `/models/${one}/tier-decision`;
      r = await A('POST', url, low);
      assert.deepEqual([r.status, r.body.code, r.body.field], [409, 'NEEDS_COMMITTEE', 'committee_on']);
      assert.equal((await A('POST', url, { ...low, committee_on: day(1), committee_minute: '7' })).body.field, 'committee_on', 'not a day that is still to come');
      r = await A('POST', url, { ...low, committee_on: today, committee_minute: '7/2026' });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.match(r.body.model.decision.reason, /Decided on .*, minute 7\/2026\./);
      r = await O('POST', url, { action: 'approve', decided_by: 'Meera', reason: 'The score is right', seen });
      assert.deepEqual([r.status, r.body.code], [409, 'STATE_CHANGED']);
      const board = await O('POST', '/report', { prepared_by: 'Asha' }), read = await documentText(board.buf, 'x.pdf'), said = (read.text || read).replace(/\s+/g, ' ');
      assert.match(said, /Changes to judgement/); assert.match(said, /7\/2026/);
    });

    await t.test('a ticked test that found something is explained, or it is a finding', async () => {
      r = await E('POST', `/models/${one}/switch-tests`, { tested_on: today, how: 'In the test system', stopped: false, nothing_calls: false, fallback_worked: false, result: 'Fail', tested_by: 'Ed' });
      assert.ok(r.status < 300, JSON.stringify(r.body));
      const run = r.body.tests[0], v = { outcome: 'Fit for use', reason: 'Before going live', finished_on: today, validator: 'Audit team', independent: true, summary: 'All was checked', runs: [{ kind: 'switch', id: run.id }] };
      assert.equal(run.result, 'Fail');
      r = await E('POST', `/models/${one}/validations`, v);
      assert.deepEqual([r.status, r.body.code, r.body.field], [400, 'EXPLAIN_RUNS', 'runs_why']);
      r = await E('POST', `/models/${one}/validations`, { ...v, runs_why: 'The test system had no fallback connected' });
      assert.ok(r.status < 300, JSON.stringify(r.body));
      const pdf = await O('GET', `/validations/${r.body.model.life.validations[0].id}/pdf`), read = await documentText(pdf.buf, 'x.pdf');
      assert.match((read.text || read).replace(/\s+/g, ' '), /no fallback connected/);
    });

    await t.test('other words on a finding, or no owner, are signed with a reason', async () => {
      r = await E('POST', `/models/${one}/findings`, { title: 'The score is off for renters', severity: 'Medium', source: 'Audit', raised_on: today, raised_by: 'Ed', owner: 'Asha' });
      assert.ok(r.status < 300, JSON.stringify(r.body));
      const f = r.body.model.life.findings.find((x) => /renters/.test(x.title)), url = `/findings/${f.id}`;
      assert.equal((await E('PATCH', url, { title: 'A small point' })).status, 400);
      assert.equal((await E('PATCH', url, { owner: null })).status, 400);
      r = await E('PATCH', url, { title: 'The score is off for tenants', done_by: 'Ed', why: 'Clearer word' });
      assert.equal(r.status, 200, JSON.stringify(r.body));
    });

    await t.test('an older "Not fit" with an open High finding stops a plain Live', async () => {
      const two = await add('D-2', { status: 'In validation' }), v = { reason: 'Before going live', validator: 'Audit team', independent: true, summary: 'All was checked' };
      r = await E('POST', `/models/${two}/validations`, { ...v, outcome: 'Not fit for use', finished_on: day(-2), findings: [{ title: 'It refuses good customers', severity: 'High', owner: 'Asha', due_on: day(20) }] });
      assert.ok(r.status < 300, JSON.stringify(r.body));
      r = await E('POST', `/models/${two}/validations`, { ...v, outcome: 'Fit for use', finished_on: today });
      assert.ok(r.status < 300, JSON.stringify(r.body));
      assert.match(JSON.stringify(r.body.before_live), /Not fit for use/i);
    });

    await t.test('answers given on the screen are saved with the import, and the receipt tells them from the file', async () => {
      const buf = sheet([['Model ID', 'Model Name', 'Purpose'], ['Z-1', 'Shop loan scorecard', 'Approve loans'], ['Z-2', 'Exposure limit', ''], ['Z-3', 'Pragati', '']]), send = (more, apply) => E('POST', `/import${apply ? '?apply=1' : ''}`, {}, buf, more);
      const m = (await send({})).body.match?.[0], columns = m ? { sheet: m.sheet, row: m.row, map: m.map } : undefined, base = columns ? { columns } : {};
      r = await send(base);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const ask = r.body.ask, at = (name) => ask.find((x) => x.name === name);
      assert.deepEqual([at('Shop loan scorecard').suggest.kind.value, at('Exposure limit').suggest.kind.value, at('Pragati').suggest], ['Model', 'Rule', {}]);
      const answers = { [at('Shop loan scorecard').at]: { kind: 'Model', model_type: 'Statistical', source: 'In-house' }, [at('Exposure limit').at]: { kind: 'Rule' } };
      assert.equal((await send({ ...base, answers: { [at('Pragati').at]: { kind: 'Magic' } } })).status, 400);
      const look = (await send({ ...base, answers })).body;
      assert.equal(look.answered.length, 2);
      assert.equal((await send({ ...base, fingerprint: look.fingerprint }, true)).body.code, 'PREVIEW_STALE', 'the answers belong to what was shown');
      r = await send({ ...base, answers, fingerprint: look.fingerprint }, true);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const all = (await O('GET', '/')).body.models, by = (ref) => all.find((x) => x.model_ref === ref);
      assert.deepEqual([by('Z-1').kind, by('Z-1').model_type, by('Z-1').source, by('Z-2').kind, by('Z-3').kind || null], ['Model', 'Statistical', 'In-house', 'Rule', null]);
      const csv = (await O('GET', `/imports/${r.body.import_id}?file=csv`)).buf.toString();
      assert.match(csv, /Answered on the screen,[^,]*,2,Z-1/);
      // Again with the same file: they are known now, so nothing is asked about them.
      assert.deepEqual((await send(base)).body.ask, []);
    });

    await t.test('a list over 5 MB is a sentence with the limit in it', async () => {
      r = await E('POST', '/import', {}, Buffer.alloc(5 * 1024 * 1024 + 10));
      assert.equal(r.status, 400); assert.match(r.body.error, /5 MB/);
    });
    assert.deepEqual((await O('GET', '/trust')).body.problems ?? [], []);
  } finally {
    await srv.stop();
    for (const u of [ed, app, owner]) await deleteTenant(pool, u.id);
  }
});

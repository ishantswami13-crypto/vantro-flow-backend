// FILE: tests/modelInventory.overrides.test.js
// How often people decide against a model, and whether they were right.
//
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.overrides.test.js
// The HTTP part skips (never passes silently) without a database.

const test = require('node:test');
const XLSX = require('xlsx');
const assert = require('node:assert/strict');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');
const { getPool } = require('../lib/db/pg');
const OV = require('../lib/domain/modelInventory/overrides');
const { todayIST } = require('../lib/domain/modelInventory/logic');

const rep = (n, ...row) => Array.from({ length: n }, () => row);
const csv = (rows, head = 'model,final,why,bad') => Buffer.from([head, ...rows.map((r) => r.join(','))].join('\n'));
const COLS = { model_said: 'model', decided: 'final', reason: 'why', outcome: 'bad' };
const run = (rows, most, cols = COLS) => OV.overrides(OV.readDecisions(csv(rows), cols), most);
// 600 approved by both (30 went bad), 300 refused by both, and the overrides on top.
const BASE = [...rep(570, 1, 1, '', 0), ...rep(30, 1, 1, '', 1), ...rep(300, 0, 0, '', '')];

test('counts both directions, the reasons and what became of the loans', () => {
  const { state, result: r } = run([...BASE, ...rep(48, 0, 1, 'Income proof seen', 0), ...rep(12, 'reject', 'approved', 'income proof seen', 1), ...rep(40, 1, 0, '', ''), ...rep(25, 'Refer', 1, '', 0), ...rep(3, '', 1, '', '')]);
  assert.deepEqual([r.rows, r.referred, r.blank, r.over, r.up, r.down, r.rate, r.up_bad, r.usual_bad], [1000, 25, 3, 100, 60, 40, 0.1, 0.2, 0.05]);
  assert.deepEqual(r.by_reason, [{ name: 'Income proof seen', up: 60, down: 0 }, { name: 'No reason written', up: 0, down: 40 }]);
  assert.equal(state, 'Watch', 'at the limit is fine, but these loans go bad more often');
  assert.match(r.reasons.join(' '), /100 of 1,000 decisions, 10%: 60 approved that it refused, and 40 refused that it approved.*went bad more often: 20%, against 5%.*No reason is written for 40 of the 100 decisions/);
});

test('the limit: far over, a little over, and nobody at all', () => {
  const plain = { model_said: 'model', decided: 'final' };
  assert.equal(run([...BASE, ...rep(200, 1, 0, '', '')], 0.1, plain).state, 'Over');
  const little = run([...rep(178, 1, 1, '', ''), ...rep(22, 1, 0, '', '')], 0.1, plain);
  assert.equal(little.state, 'Watch');
  assert.match(little.result.reasons[0], /could be chance/);
  const none = run(BASE, 0.1, plain);
  assert.deepEqual([none.state, none.result.reasons], ['Within', ['Nobody decided against the model in 900 decisions. Check that staff may do so, and know how.']]);
  assert.equal(OV.overrideFinding({ label: 'x', data_to: '2026-01-01', ...none }, {}), null);
  for (const x of ['0', '60', 'abc']) assert.ok(OV.mostLimit(x).error, x);
});

test('free text and odd cells are refused without repeating them', () => {
  const err = (rows, cols = COLS) => OV.readDecisions(csv(rows), cols).error;
  assert.match(err(rep(20, 1, 1, '', 0)), /At least 200 decisions/);
  const names = err([...BASE, ...Array.from({ length: 21 }, (_, i) => [0, 1, `Called Ravi ${i}`, 0])]);
  assert.match(names, /up to 20 short reasons/);
  const odd = err([...BASE, ['Ravi', 1, '', 0]]);
  assert.match(odd, /Line 902: what the model said/);
  for (const e of [names, odd]) assert.ok(!e.includes('Ravi'));
  assert.match(err(BASE, { ...COLS, decided: 'model' }), /different columns/);
});

const ready = dbReady() && !!process.env.JWT_SECRET;
test('over HTTP: only counts are kept, the papers show them, and another lender sees nothing', { skip: ready ? false : 'needs DATABASE_URL and JWT_SECRET' }, async () => {
  const pool = getPool();
  const srv = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true' });
  const a = await createTenant(pool, 'ova'), b = await createTenant(pool, 'ovb');
  const as = (u) => async (method, url, body) => {
    const form = body instanceof FormData, res = await fetch(`${srv.base}/api/model-inventory${url}`, { method, headers: { Authorization: `Bearer ${tokenFor(u)}`, ...(form ? {} : { 'Content-Type': 'application/json' }) }, body: form ? body : body && JSON.stringify(body) });
    const buf = Buffer.from(await res.arrayBuffer()); let json = null; try { json = JSON.parse(buf); } catch { /* a file */ }
    return { status: res.status, body: json, buf };
  };
  const A = as(a), B = as(b), today = todayIST(), rows = [...BASE, ...rep(200, 1, 0, 'Policy', '')];
  const send = (who, id, extra = {}, q = '') => { const f = new FormData(); f.append('file', new Blob([csv(rows)]), 'decisions.csv'); for (const [k, v] of Object.entries({ ...COLS, label: 'Last quarter', data_to: today, run_by: 'Asha', ...extra })) f.append(k, v); return who('POST', `/models/${id}/overrides${q}`, f); };
  try {
    assert.equal((await A('GET', '/status')).body.ready, true);
    const id = (await A('POST', '/models', { model_ref: 'S-1', name: 'Loan score', status: 'Live', kind: 'Model', owner: 'Head of credit' })).body.model.id;
    assert.deepEqual((await send(A, id, {}, '?columns=1')).body.headings, ['model', 'final', 'why', 'bad']);
    for (const bad of [{ label: '' }, { data_to: '2999-01-01' }, { most: '80' }, { decided: 'x' }]) assert.equal((await send(A, id, bad)).status, 400);
    const r = await send(A, id);
    assert.equal(r.status, 201);
    assert.deepEqual([r.body.model.signals.overrides.state, r.body.model.life.overrides[0].result.over, r.body.suggestions.length, r.body.events[0].kind], ['Over', 200, 1, 'overrides']);
    const silent = await send(A, id, { most: '50' });
    assert.deepEqual([silent.status, silent.body.field], [400, 'most_why'], 'an easier limit needs a reason');
    assert.equal((await send(A, id, { most: '10' })).status, 201, 'the same limit needs none');
    await assert.rejects(pool.query(`UPDATE mi_overrides SET state = 'Within' WHERE user_id = $1`, [a.id]));
    assert.deepEqual((await A('GET', '/trust')).body.problems, []);
    assert.equal((await A('GET', `/as-of?date=${today}`)).status, 200);
    const book = XLSX.read((await A('GET', `/as-of?date=${today}&file=xlsx`)).buf), other = XLSX.utils.sheet_to_json(book.Sheets['Other tests']);
    assert.deepEqual([other.length, other[0].Test, other[0].Rows, other[0].Result], [2, 'Decisions against the model', 1100, 'Over']);
    for (const u of ['/report', '/evidence', `/models/${id}/paper`]) assert.equal((await A('POST', u, {})).buf.subarray(0, 5).toString(), '%PDF-');
    const eased = await send(A, id, { most: '50', most_why: 'A new branch team checks every case by hand this quarter' });
    assert.equal(eased.status, 201, JSON.stringify(eased.body?.error));
    assert.match(eased.body.model.life.overrides[0].result.reasons.join(' '), /raised from 10% to 50% with this test, by Asha: A new branch team/);
    assert.match(JSON.stringify(eased.body.events[0]), /raised from 10% to 50%/);
    assert.equal((await send(B, id)).status, 404);
  } finally {
    await srv.stop();
    for (const u of [a, b]) await deleteTenant(pool, u.id);
  }
});

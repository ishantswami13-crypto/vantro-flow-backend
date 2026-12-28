// FILE: tests/modelInventory.drills.test.js
// RBI points for each model, and switch-off drills timed by the server.
//
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.drills.test.js
// The HTTP part skips (never passes silently) without a database.

const test = require('node:test');
const assert = require('node:assert/strict');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');
const { getPool } = require('../lib/db/pg');
const DR = require('../lib/domain/modelInventory/drills');
const SP = require('../lib/domain/modelInventory/switchPlan');
const { pointsOf, pointsList, POINTS } = require('../lib/domain/modelInventory/points');
const { computeModel, todayIST } = require('../lib/domain/modelInventory/logic');
const { FIELDS } = require('../lib/domain/modelInventory/catalog');

const full = (m, extra) => ({ ...m, ...computeModel(m, extra) });
const missing = (m) => pointsOf(m).filter((p) => p.missing.length).map((p) => p.paragraph);

test('the points follow from the record and the type of the model', () => {
  const agent = full({ name: 'Reminder agent', status: 'Live', model_type: 'Agentic AI' });
  assert.deepEqual(missing(agent), ['7(3)', '21', '21', '17, 19', '28, 30', '36', '41', '45', '46, 47', '49(3)', '50(ii)', '50(i)', '49(1)', '54(ii)', '55', '56(ii)']);
  const score = full({ name: 'Score', status: 'Proposed', model_type: 'Statistical' });
  assert.ok(!missing(score).some((p) => ['36', '49(3)', '50(ii)', '55', '56(ii)'].includes(p)), 'AI and live points do not apply');
  const rule = full({ name: 'Age limit', status: 'Live', kind: 'Rule', kind_reason: 'Fixed', intended_use: 'x', owner: 'a', approver: 'b' });
  assert.deepEqual([missing(rule), pointsOf(rule).length], [[], 4]);
  const named = { ...agent, switch_off_by: 'Head of collections', fallback: 'Staff call', claims: { fallback: { detail: { run_by: 'Branch staff' } } }, customer_facing: 'No', source: 'In-house' };
  const left = missing(full(named, { lastPass: todayIST() }));
  for (const p of ['41', '45', '50(ii)', '55', '56(ii)']) assert.ok(!left.includes(p), p);
  // Every form field that a point names is a real one, so the screen can draw it.
  const keys = new Set(FIELDS.map((f) => f.key));
  for (const p of pointsOf(agent)) for (const x of p.missing) assert.ok(x.at || keys.has(x.field), x.text);
  assert.equal(new Set(POINTS.map((p) => p.key)).size, POINTS.length);
  assert.deepEqual(pointsList([rule, agent, full({ name: 'Old', status: 'Decommissioned' })]).map((m) => m.name), ['Reminder agent', 'Age limit']);
});

test('the result of a drill follows from the answers and the target', () => {
  const yes = { stopped: true, nothing_calls: true, fallback_worked: true };
  assert.deepEqual([DR.resultOf(yes, 9, 15), DR.resultOf(yes, 9, null), DR.resultOf(yes, 15.1, 15), DR.resultOf({ ...yes, nothing_calls: false }, 9, 15), DR.resultOf({ ...yes, stopped: false }, null, 15)], ['Pass', 'Pass', 'Partly', 'Partly', 'Fail']);
  const d = DR.settle({ created_at: '2026-12-17T05:32:00Z', steps: [{ kind: 'Note', created_at: '2026-12-17T05:34:00Z' }, { kind: 'Stopped', created_at: '2026-12-17T05:41:00+00:00' }] });
  assert.deepEqual([d.state, d.minutes, d.steps[0].minute], ['Stopped', 9, 2]);
});

test('the switch-off plan holds live models only, the highest risk first, and says what is missing', () => {
  const m = (ref, x) => ({ id: ref, name: ref, model_ref: ref, status: 'Live', tier: 'Low', claims: {}, attention: [], ...x });
  const steps = { detail: { steps: '1. Turn it off\n\n 2) Check the queue', target_minutes: '15' }, said_by: 'Asha', created_at: '2026-12-01T00:00:00Z' };
  const rows = SP.planRows([
    m('L-1'), m('R-1', { kind: 'Rule' }), m('P-1', { status: 'Proposed' }), m('D-1', { status: 'Decommissioned' }),
    m('H-1', { tier: 'High', switch_off_by: 'Head', fallback: 'Staff', claims: { switch_off: steps } }), m('H-2', { tier: 'High', attention: ['Switch-off test overdue'] }),
  ], new Map([['H-1', { result: 'Pass', on: '2026-12-01', minutes: 4 }], ['H-2', { result: 'Pass', on: '2025-12-01', minutes: null }]]));
  assert.deepEqual(rows.map((r) => r.id), ['H-1', 'H-2', 'L-1']);
  assert.deepEqual([rows[0].steps, rows[0].target_minutes, rows[0].open], [['Turn it off', 'Check the queue'], 15, ['Nobody stands in when that person is away']]);
  assert.equal(rows[1].open.at(-1), 'The next test is overdue');
  assert.equal(rows[2].open.length, 4);
  assert.deepEqual(SP.counts(rows), { live: 3, named: 1, takes_over: 1, steps: 1, passed: 1 });
});

const ready = !!process.env.DATABASE_URL && !!process.env.JWT_SECRET;
test('over HTTP: add models, see what is missing, time a drill, and keep it', { skip: ready ? false : 'needs DATABASE_URL and JWT_SECRET' }, async () => {
  assert.equal((await dbReady()).ok, true);
  const pool = getPool();
  const srv = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true' });
  const a = await createTenant(pool, 'dra'), b = await createTenant(pool, 'drb');
  const as = (u) => async (method, url, body) => {
    const res = await fetch(`${srv.base}/api/model-inventory${url}`, { method, headers: { Authorization: `Bearer ${tokenFor(u)}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const A = as(a), B = as(b);
  try {
    assert.equal((await A('GET', '/status')).body.ready, true);
    const made = await A('POST', '/points/models', { name: 'Repayment reminder agent', model_type: 'Agentic AI', live: true }), id = made.body.id;
    assert.equal(made.status, 201);
    assert.deepEqual([made.body.models[0].model_ref, made.body.models[0].status, made.body.models[0].missing], ['M-001', 'Live', 17]);
    assert.equal((await A('POST', '/points/models', { name: 'repayment reminder AGENT' })).status, 409);
    for (const bad of [{ name: ' ' }, { name: 'x', model_type: 'Magic' }]) assert.equal((await A('POST', '/points/models', bad)).status, 400);
    assert.deepEqual((await B('GET', '/points')).body.models, []);
    await A('PATCH', `/models/${id}`, { switch_off_by: 'Head of collections', fallback: 'Staff call' });
    assert.equal((await A('GET', '/points')).body.models[0].missing, 16, 'the fallback still needs who runs it');

    const start = { place: 'Test system', target_minutes: '15', started_by: 'Asha' };
    for (const bad of [{ place: 'Somewhere' }, { target_minutes: '0' }, { target_minutes: '1.5' }, { started_by: '' }]) assert.equal((await A('POST', `/models/${id}/drills`, { ...start, ...bad })).status, 400, JSON.stringify(bad));
    assert.equal((await B('POST', `/models/${id}/drills`, start)).status, 404);
    const began = await A('POST', `/models/${id}/drills`, start), drill = began.body.id;
    assert.deepEqual([began.status, began.body.drills[0].state], [201, 'Running']);
    assert.equal((await A('POST', `/models/${id}/drills`, start)).status, 409, 'one at a time');
    const step = (who, body) => who('POST', `/drills/${drill}/steps`, body);
    const yes = { kind: 'Finished', stopped: true, nothing_calls: true, fallback_worked: true, done_by: 'Ravi' };
    assert.equal((await step(B, { kind: 'Stopped' })).status, 404);
    for (const bad of [{ kind: 'Paused' }, { kind: 'Note' }, { ...yes }]) assert.equal((await step(A, bad)).status, 400, JSON.stringify(bad));
    assert.equal((await step(A, { kind: 'Note', note: 'Setting turned off' })).status, 201);
    // Two people press Stop together: one line is kept.
    assert.deepEqual((await Promise.all([step(A, { kind: 'Stopped' }), step(A, { kind: 'Stopped' })])).map((r) => r.status).sort(), [201, 409]);
    assert.equal((await step(A, { ...yes, fallback_worked: undefined })).status, 400);
    const done = (await step(A, yes)).body.drills[0];
    assert.deepEqual([done.state, done.result, done.steps.length, done.minutes < 1], ['Finished', 'Pass', 3, true]);
    assert.equal((await step(A, { kind: 'Note', note: 'late' })).status, 409);

    const m = (await A('GET', `/models/${id}`)).body;
    assert.deepEqual([m.tests.length, m.tests[0].result, m.tests[0].tested_by, m.model.last_switch_test_on], [1, 'Pass', 'Ravi', todayIST()]);
    assert.equal(m.tests[0].how, 'A drill timed in Halvor, on the test system. Target: 15 min.');
    assert.ok(!missing(m.model).includes('50(ii)'));
    assert.equal((await A('GET', '/points')).body.models[0].missing, 15);

    // It did not stop: no minutes, and a failed test. A cancelled drill leaves no test.
    const second = (await A('POST', `/models/${id}/drills`, { ...start, target_minutes: '' })).body.id;
    const failed = await A('POST', `/drills/${second}/steps`, { ...yes, stopped: false });
    assert.deepEqual([failed.body.drills[0].result, failed.body.drills[0].minutes], ['Fail', null]);
    const third = (await A('POST', `/models/${id}/drills`, start)).body.id;
    assert.equal((await A('POST', `/drills/${third}/steps`, { kind: 'Cancelled' })).body.drills[0].state, 'Cancelled');
    assert.equal((await A('GET', `/models/${id}`)).body.tests.length, 2);

    // The plan: written on the model, shown in one list, and never seen by another lender.
    const plan = { claim: 'switch_off', steps: 'Turn the setting off\nCheck that nothing calls it', target_minutes: '15', said_by: 'Asha' };
    for (const bad of [{ steps: '' }, { target_minutes: '0' }, { target_minutes: 'soon' }, { steps: Array(21).fill('Step').join('\n') }]) assert.equal((await A('POST', `/models/${id}/claims`, { ...plan, ...bad })).status, 400, JSON.stringify(bad));
    assert.equal((await B('POST', `/models/${id}/claims`, plan)).status, 404);
    assert.equal((await A('POST', `/models/${id}/claims`, plan)).status, 201);
    const row = (await A('GET', '/switch-plan')).body.rows[0];
    assert.deepEqual([row.who, row.steps.length, row.target_minutes, row.test.result, row.open], ['Head of collections', 2, 15, 'Fail', ['Nobody stands in when that person is away', 'The last test was not passed']]);
    assert.deepEqual((await B('GET', '/switch-plan')).body.rows, []);
    const pdf = await fetch(`${srv.base}/api/model-inventory/switch-plan`, { method: 'POST', headers: { Authorization: `Bearer ${tokenFor(a)}` } });
    assert.deepEqual([pdf.status, Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString()], [200, '%PDF-']);

    const other = (await A('POST', '/points/models', { name: 'Loan score' })).body.id;
    await A('POST', `/models/${other}/drills`, start);
    assert.equal((await A('DELETE', `/models/${other}`)).status, 409, 'a model with a drill stays');
    for (const t of ['mi_drills', 'mi_drill_steps']) await assert.rejects(pool.query(`UPDATE ${t} SET created_at = NOW() WHERE user_id = $1`, [a.id]));
    assert.deepEqual((await A('GET', '/trust')).body.problems, []);

    assert.equal((await A('POST', '/demo', {})).status, 201);
    const demo = (await A('GET', '/drills')).body.drills;
    assert.deepEqual(demo.map((d) => [d.model_ref, d.minutes, d.result]), [['CR-01', 4, 'Pass'], ['CO-02', 15, 'Partly']]);
    assert.deepEqual((await A('GET', '/trust')).body.problems, []);
    assert.deepEqual((await A('GET', '/switch-plan')).body.counts, { live: 10, named: 9, takes_over: 10, steps: 8, passed: 1 });
    await A('DELETE', '/demo');
  } finally {
    await srv.stop();
    for (const u of [a, b]) await deleteTenant(pool, u.id);
  }
});

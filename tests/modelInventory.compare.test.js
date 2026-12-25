// FILE: tests/modelInventory.compare.test.js
// What changed between two dates.
//
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.compare.test.js
// The HTTP part skips (never passes silently) without a database.

const test = require('node:test');
const assert = require('node:assert/strict');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');
const { getPool } = require('../lib/db/pg');
const { compare, compareReport } = require('../lib/domain/modelInventory/compare');
const { todayIST } = require('../lib/domain/modelInventory/logic');

const model = (over = {}) => ({ id: 'a', name: 'M', model_ref: 'M-1', status: 'Live', kind: 'Model', tier: 'High', tier_approved: true, decision: null, switch: null, attention: [], missing: [], signals: { open: 0 }, last_switch_test_on: null, ...over,
  life: { validations: [], findings: [], changes: [], checks: [], fairness: [], challenges: [], overrides: [], incidents: [], ...over.life } });
const lines = (a, b) => (compare([model(a)], [model(b)]).models[0]?.lines || []).map((l) => l.text);

test('each kind of change is said once, and nothing is said when nothing changed', () => {
  assert.deepEqual(compare([model()], [model()]).models, []);
  assert.equal(compare([model()], [model()]).same, 1);
  assert.deepEqual(lines({ owner: 'Asha' }, { owner: 'Bina', status: 'Decommissioned' }), ['Status went from Live to Decommissioned.', 'Owner went from Asha to Bina.']);
  assert.deepEqual(lines({ fallback: null }, { fallback: 'A person decides' }), ['What takes over when it stops was rewritten.']);
  assert.deepEqual(lines({ tier: 'Medium' }, { tier: 'High', tier_approved: false }), ['Risk tier went from Medium to High, not approved yet.']);
  assert.deepEqual(lines({ tier_approved: false }, { decision: { decided_by: 'Asha' } }), ['Risk tier High was approved by Asha.']);
  const f = (status) => ({ life: { findings: [{ id: 'f', status, severity: 'High', title: 'Drift' }] } });
  assert.deepEqual(lines({}, f('Open')), ['Finding raised, high: Drift.']);
  assert.deepEqual(lines(f('Open'), f('Fixed')), ['Finding fixed: Drift.']);
  assert.deepEqual(lines({}, f('Fixed')), ['Finding raised, high: Drift, and settled since.']);
  const c = (status) => ({ life: { changes: [{ id: 'c', status, size: 'Big', what: 'New data' }] } });
  assert.deepEqual(lines(c('Asked'), c('Made')), ['Big change made: New data']);
  assert.deepEqual(lines({ attention: ['No fallback'] }, { attention: ['Finding overdue'] }), ['New point to fix: Finding overdue.', 'No longer a point to fix: No fallback.']);
  assert.deepEqual(lines({}, { switch: { by: 'Asha', drill: true } }), ['Switched off for a drill by Asha.']);
});

test('added and deleted entries, and the numbers', () => {
  const r = compare([model(), model({ id: 'gone', model_ref: 'G' })], [model({ attention: ['Validation overdue'] }), model({ id: 'new', tier: 'Low', status: 'Proposed', missing: ['Owner'] })]);
  assert.deepEqual(r.models.map((m) => [m.id, m.kind]), [['new', 'New'], ['a', 'Changed'], ['gone', 'Removed']]);
  assert.deepEqual(r.totals.map((t) => [t.was, t.now]), [[2, 2], [2, 1], [2, 1], [0, 0], [0, 1], [0, 0], [0, 1], [0, 1]]);
});

const ready = dbReady() && !!process.env.JWT_SECRET;
test('over HTTP: from the kept history, for this lender only', { skip: ready ? false : 'needs DATABASE_URL and JWT_SECRET' }, async () => {
  const pool = getPool();
  const srv = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true' });
  const a = await createTenant(pool, 'cmpa'), b = await createTenant(pool, 'cmpb');
  const as = (u) => async (method, url, body) => {
    const res = await fetch(`${srv.base}/api/model-inventory${url}`, { method, headers: { Authorization: `Bearer ${tokenFor(u)}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    const buf = Buffer.from(await res.arrayBuffer()); let json = null; try { json = JSON.parse(buf); } catch { /* a file */ }
    return { status: res.status, body: json, buf };
  };
  const A = as(a), B = as(b), today = todayIST(), minus = (n) => new Date(Date.parse(today) - n * 864e5).toISOString().slice(0, 10);
  try {
    const add = async (ref) => (await A('POST', '/models', { model_ref: ref, name: `Model ${ref}`, status: 'Live', kind: 'Model', owner: 'Asha' })).body.model.id;
    const id = await add('C-1');
    for (const t of ['mi_model_versions', 'mi_events']) { await pool.query(`ALTER TABLE ${t} DISABLE TRIGGER USER`); await pool.query(`UPDATE ${t} SET created_at = created_at - INTERVAL '40 days' WHERE user_id = $1`, [a.id]); await pool.query(`ALTER TABLE ${t} ENABLE TRIGGER USER`); }
    await A('PATCH', `/models/${id}`, { owner: 'Bina' });
    await A('POST', `/models/${id}/validations`, { reason: 'Periodic', outcome: 'Not fit for use', finished_on: today, validator: 'V', independent: true, summary: 'Weak', findings: [{ title: 'Drift', severity: 'High' }] });
    await add('C-2');
    const r = await A('GET', `/compare?from=${minus(20)}&to=${today}`);
    assert.equal(r.status, 200);
    assert.equal(r.body.first, minus(40));
    assert.deepEqual(r.body.models.map((m) => [m.model_ref, m.kind]), [['C-2', 'New'], ['C-1', 'Changed']]);
    const text = r.body.models[1].lines.map((l) => l.text).join('\n');
    for (const want of ['Owner went from Asha to Bina.', 'not fit for use.', 'Finding raised, high: Drift.', 'Not fit for use, but live']) assert.ok(text.includes(want), want);
    assert.deepEqual((await A('GET', `/compare?from=${minus(30)}&to=${minus(20)}`)).body.models, [], 'nothing leaks back from a later day');
    const pdf = await A('GET', `/compare?from=${minus(20)}&to=${today}&file=pdf`);
    assert.equal(pdf.buf.subarray(0, 5).toString(), '%PDF-');
    for (const [from, to] of [[today, today], ['soon', today], [minus(5), minus(-1)], [minus(5), 'x'], [minus(5), minus(9)]]) assert.equal((await A('GET', `/compare?from=${from}&to=${to}`)).status, 400);
    assert.deepEqual((await B('GET', `/compare?from=${minus(20)}&to=${today}`)).body.models, []);
  } finally {
    await srv.stop();
    for (const u of [a, b]) await deleteTenant(pool, u.id);
  }
});

test('the report prints with nothing changed and with a very long list', async () => {
  const many = Array.from({ length: 80 }, (_, i) => model({ id: `n${i}`, model_ref: `N-${i}`, attention: ['No fallback', 'Vendor contract gap'] }));
  for (const [x, y] of [[[], []], [[model()], [model({ owner: 'x'.repeat(290) }), ...many]]]) {
    const pdf = await compareReport({ organisation: 'Example', from: '2026-10-01', to: '2026-12-25', first: '2026-11-01', result: compare(x, y), preparedBy: null, seal: null });
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  }
});

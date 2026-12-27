// FILE: tests/modelInventory.incidents.test.js
// What went wrong with a model, from the day it was noticed to the day it closed.
//
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.incidents.test.js
// The HTTP part skips (never passes silently) without a database.

const test = require('node:test');
const XLSX = require('xlsx');
const assert = require('node:assert/strict');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');
const { getPool } = require('../lib/db/pg');
const INC = require('../lib/domain/modelInventory/incidents');
const { todayIST } = require('../lib/domain/modelInventory/logic');

test('where an incident stands follows from its steps', () => {
  const row = { customers: null, noticed_on: '2026-01-02' };
  const open = INC.settle(row);
  assert.deepEqual([open.state, open.customers_now, INC.inWords(open)], ['Open', null, 'Customers affected: not known. Still going on.']);
  const steps = [{ kind: 'Update', step_on: '2026-01-03', customers: 1200 }, { kind: 'Stopped', step_on: '2026-01-04', customers: null }];
  const stopped = INC.settle({ ...row, steps });
  assert.deepEqual([stopped.state, stopped.stopped_on, stopped.customers_now], ['Stopped', '2026-01-04', 1200]);
  const closed = INC.settle({ ...row, steps: [...steps, { kind: 'Closed', step_on: '2026-01-09', customers: 0, cause: 'A wrong field.', put_right: 'Nothing was needed.' }] });
  assert.equal(INC.inWords(closed), 'No customer was affected. It was 1,200 before. Cause: A wrong field. Put right: Nothing was needed.');
  assert.deepEqual(INC.KINDS.map(INC.sourceOf), ['Incident', 'Incident', 'Incident', 'Complaint', 'Near miss']);
});

const ready = dbReady() && !!process.env.JWT_SECRET;
test('over HTTP: written down, stopped, closed with a cause, and never rewritten', { skip: ready ? false : 'needs DATABASE_URL and JWT_SECRET' }, async () => {
  const pool = getPool();
  const srv = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true' });
  const a = await createTenant(pool, 'ina'), b = await createTenant(pool, 'inb');
  const as = (u) => async (method, url, body) => {
    const res = await fetch(`${srv.base}/api/model-inventory${url}`, { method, headers: { Authorization: `Bearer ${tokenFor(u)}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    const buf = Buffer.from(await res.arrayBuffer()); let json = null; try { json = JSON.parse(buf); } catch { /* a file */ }
    return { status: res.status, body: json, buf };
  };
  const A = as(a), B = as(b), today = todayIST(), before = new Date(Date.parse(today) - 3 * 864e5).toISOString().slice(0, 10);
  try {
    assert.equal((await A('GET', '/status')).body.ready, true);
    const made = await A('POST', '/models', { model_ref: 'S-1', name: 'Loan score', status: 'Live', kind: 'Model', owner: 'Head of credit' }), id = made.body.model.id;
    assert.deepEqual((await A('GET', `/models/${id}`)).body.lists.incidents, INC.KINDS);
    const good = { kind: 'Wrong results', severity: 'High', title: 'Income was read as zero', happened_on: before, noticed_on: today, reported_by: 'Asha', customers: '40' };
    for (const bad of [{ kind: 'x' }, { title: '' }, { noticed_on: '2999-01-01' }, { happened_on: today, noticed_on: before }, { customers: '-1' }, { customers: '1.5' }]) assert.equal((await A('POST', `/models/${id}/incidents`, { ...good, ...bad })).status, 400, JSON.stringify(bad));
    assert.equal((await B('POST', `/models/${id}/incidents`, good)).status, 404);
    const r = await A('POST', `/models/${id}/incidents`, good), i = r.body.model.life.incidents[0];
    assert.deepEqual([r.status, i.state, i.customers_now, r.body.events[0].kind], [201, 'Open', 40, 'incident']);
    assert.ok(r.body.model.attention.includes('Incident not closed'));
    const step = (who, body) => who('POST', `/incidents/${i.id}/steps`, { done_by: 'Ravi', ...body });
    assert.equal((await step(B, { kind: 'Update', note: 'x' })).status, 404);
    for (const bad of [{ kind: 'Reopened' }, { kind: 'Update' }, { kind: 'Stopped', note: 'x' }, { kind: 'Stopped', note: 'x', step_on: '2020-01-01' }, { kind: 'Closed', cause: 'x' }]) assert.equal((await step(A, bad)).status, 400, JSON.stringify(bad));
    assert.equal((await step(A, { kind: 'Update', note: 'Counted again', customers: '1200' })).body.model.life.incidents[0].customers_now, 1200);
    assert.equal((await step(A, { kind: 'Stopped', note: 'The old rules took over', step_on: today })).body.model.life.incidents[0].state, 'Stopped');
    assert.equal((await step(A, { kind: 'Stopped', note: 'again', step_on: today })).status, 409);
    const done = await step(A, { kind: 'Closed', cause: 'A field was renamed.', put_right: 'All 1,200 were scored again.', finding: 'Check field names every night', owner: 'Data team' });
    assert.equal(done.status, 201);
    const m = done.body.model, f = m.life.findings[0];
    assert.deepEqual([m.life.incidents[0].state, m.life.incidents[0].steps.length, m.attention.includes('Incident not closed')], ['Closed', 3, false]);
    assert.deepEqual([f.source, f.severity, f.owner, f.status], ['Incident', 'High', 'Data team', 'Open']);
    assert.equal((await step(A, { kind: 'Update', note: 'late' })).status, 409);
    assert.equal((await A('DELETE', `/models/${id}`)).status, 409);
    for (const t of ['mi_incidents', 'mi_incident_steps']) await assert.rejects(pool.query(`UPDATE ${t} SET customers = 0 WHERE user_id = $1`, [a.id]));
    assert.deepEqual((await A('GET', '/trust')).body.problems, []);
    const row = XLSX.utils.sheet_to_json(XLSX.read((await A('GET', `/as-of?date=${today}&file=xlsx`)).buf).Sheets.Incidents)[0];
    assert.deepEqual([row['Customers affected'], XLSX.SSF.format('yyyy-mm-dd', row['Closed on']), row.Cause], [1200, today, 'A field was renamed.']);
    const diff = JSON.stringify((await A('GET', `/compare?from=${before}&to=${today}`)).body);
    assert.ok(diff.includes('Loan score'));
    for (const u of ['/report', '/evidence', `/models/${id}/paper`]) assert.equal((await A('POST', u, {})).buf.subarray(0, 5).toString(), '%PDF-');
    assert.equal((await A('POST', `/models/${id}/document`, {})).buf.subarray(0, 2).toString(), 'PK');
    await pool.query(`DELETE FROM mi_incident_steps WHERE user_id = $1 AND kind = 'Closed'`, [a.id]);
    assert.equal((await A('GET', '/trust')).body.problems.length, 1, 'a line taken out is noticed');
  } finally {
    await srv.stop();
    for (const u of [a, b]) await deleteTenant(pool, u.id);
  }
});

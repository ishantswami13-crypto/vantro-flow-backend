// FILE: tests/modelInventory.demo.test.js
// The demo lender and the RBI evidence report.
//
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.demo.test.js
// The HTTP part skips (never passes silently) without a database.

const test = require('node:test');
const assert = require('node:assert/strict');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');
const { getPool } = require('../lib/db/pg');
const logic = require('../lib/domain/modelInventory/logic');
const C = require('../lib/domain/modelInventory/catalog');
const D = require('../lib/domain/modelInventory/demo');
const { evidence } = require('../lib/domain/modelInventory/evidence');

const TODAY = '2026-12-24';
const model = (over = {}, extra = {}) => {
  const row = { id: over.model_ref || 'a', model_ref: 'A-1', name: 'Fraud score', status: 'Live', kind: 'Model', kind_reason: 'It predicts.', intended_use: 'Rank', model_type: 'Machine learning', source: 'In-house', owner: 'O', developer: 'D', validator: 'V', approver: 'P', commissioned_on: '2025-01-01', last_validated_on: '2026-10-01', inputs_from: 'x', feeds_into: 'y', fallback: 'By hand', switch_off_by: 'S', past_findings: 'None', scores: Array(11).fill(1), scored_by: 'R', scored_on: '2026-10-01', ...over };
  return { life: null, ...row, ...logic.computeModel(row, { settings: C.DEFAULT_SETTINGS, today: TODAY, decision: null, lastPass: null, ...extra }) };
};
const report = (models, gapRows = []) => {
  const summary = logic.summarise(models, C.DEFAULT_SETTINGS);
  return evidence({ models, summary, gaps: logic.computeGaps(gapRows, models, summary, TODAY), today: TODAY });
};
const row = (r, key) => r.rows.find((x) => x.key === key);

test('evidence: an empty inventory shows nothing, and says so', () => {
  const r = report([]);
  assert.deepEqual(r.counts, { shown: 0, written: 0, open: C.GAPS.length, na: 0, total: C.GAPS.length });
  assert.deepEqual(r.byModel, []);
});

test('evidence: shown needs the record, written needs words, and a done mark cannot hide an open point', () => {
  const r = report([model({ claims: { fallback: { detail: { run_by: 'O', tried_on: '2026-11-01' } } } })], [
    { gap_key: 'policy', status: 'Done', evidence: 'Board minute 14' }, { gap_key: 'explain', status: 'Done' }, { gap_key: 'agents', status: 'Not applicable', missing: 'No agents in use' },
    { gap_key: 'self_changing', status: 'Not applicable' }, { gap_key: 'tiering', status: 'Done', evidence: 'All scored' }, { gap_key: 'monitor', status: 'Done', evidence: 'Monthly file' },
  ]);
  assert.equal(row(r, 'fields').state, 'Shown');
  assert.equal(row(r, 'fallbacks').state, 'Written', 'nothing but what people typed');
  assert.equal(row(r, 'policy').state, 'Written');
  assert.equal(row(r, 'explain').state, 'Open', 'done without evidence is not evidence');
  assert.equal(row(r, 'agents').state, 'Not applicable');
  assert.equal(row(r, 'self_changing').state, 'Open', 'no reason given');
  assert.deepEqual([row(r, 'tiering').state, row(r, 'tiering').clash], ['Open', true], 'nobody approved the tier');
  assert.equal(row(r, 'monitor').state, 'Open', 'no check is on record');
  assert.equal(r.clashes, 3, 'tiering, monitoring, and explaining a model that nobody wrote about');
  assert.equal(row(r, 'full_list').state, 'Open', 'Halvor cannot know that a list is complete');
  assert.ok(r.byModel[0].points.some((p) => p.text === 'Approval of the risk tier' && p.paragraph === '17, 19'));
});

test('evidence: with no vendor or customer-facing models, those lines are not claimed as shown', () => {
  const r = report([model({ customer_facing: 'No' })]);
  for (const k of ['contracts', 'tell_customers']) assert.equal(row(r, k).state, 'Open', k);
});

test('demo content: no date is fixed, and the fraud score has really moved', () => {
  const a = D.lender('2026-12-24').models[0], b = D.lender('2028-02-29').models[0];
  assert.notEqual(a.values.last_validated_on, b.values.last_validated_on);
  const c = D.checks(TODAY);
  assert.deepEqual([c.reference.state, c.recent.state], ['Reference', 'Over']);
  assert.deepEqual([D.challenge(TODAY).state, D.overrides(TODAY).state, D.overrides(TODAY).result.rows], ['Over', 'Watch', D.fairness(TODAY)[0].result.rows], 'the same applications in both tests');
  assert.ok(!/20\d\d-\d\d-\d\d/.test(JSON.stringify(require('../lib/domain/modelInventory/demoLender.json'))));
});

test('a demo stays apart from the real inventory, and leaves nothing behind', async (t) => {
  const ready = await dbReady();
  if (!ready.ok) { t.skip(ready.reason); return; }
  const pool = getPool();
  const [a, b] = await Promise.all(['demo-a', 'demo-b'].map((n) => createTenant(pool, n)));
  const srv = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true' });
  const as = (u) => async (method, url, body) => {
    const r = await fetch(`${srv.base}/api/model-inventory${url}`, { method, headers: { Authorization: `Bearer ${tokenFor(u)}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    const buf = Buffer.from(await r.arrayBuffer());
    let json = null;
    try { json = JSON.parse(buf.toString()); } catch { /* a file */ }
    return { status: r.status, body: json, buf };
  };
  const demoOf = async (u) => (await pool.query('SELECT tenant_id FROM mi_demos WHERE owner_id = $1', [u.id])).rows[0]?.tenant_id;
  try {
    const [A, B] = [as(a), as(b)];
    const mine = (await A('POST', '/models', { model_ref: 'REAL-1', name: 'Real model' })).body.model.id;
    const before = (await A('GET', '/trust')).body.seal;

    const open = await A('POST', '/demo');
    assert.equal(open.status, 201, JSON.stringify(open.body));
    assert.ok(open.body.tour.every((s) => /^\/models(\/|$)/.test(s.href) && !s.href.includes('/undefined') && !s.href.startsWith('/models/?')), JSON.stringify(open.body.tour));
    const list = (await A('GET', '/')).body;
    assert.deepEqual([list.demo, list.access, list.models.length, list.models.some((m) => m.model_ref === 'REAL-1')], [true, 'Admin', 13, false]);
    assert.equal((await A('GET', `/models/${mine}`)).status, 404, 'the real record cannot be touched from the demo');
    const fraud = (await A('GET', `/models/${list.models.find((m) => m.model_ref === 'FR-01').id}`)).body;
    assert.deepEqual([fraud.suggestions.length, fraud.model.signals.check.state, fraud.model.tier], [1, 'Over', 'High']);
    assert.deepEqual((await A('GET', '/trust')).body.problems, [], 'the demo has a sound history of its own');
    assert.equal((await A('POST', '/team/invites', { email: 'x@example.invalid', access: 'Admin' })).body.code, 'DEMO');
    const pdf = await A('POST', '/evidence');
    assert.equal(pdf.buf.subarray(0, 5).toString(), '%PDF-');

    assert.deepEqual([(await B('GET', '/demo')).body, (await B('GET', '/')).body.models.length], [{ on: false }, 0], 'nobody else sees it');
    const first = await demoOf(a);
    await A('POST', '/demo');
    const second = await demoOf(a);
    assert.notEqual(first, second, 'starting again gives a fresh one');
    assert.equal((await pool.query('SELECT 1 FROM users WHERE id = $1', [first])).rowCount, 0);

    assert.deepEqual((await A('DELETE', '/demo')).body, { on: false });
    for (const [table, col] of [['users', 'id'], ['mi_models', 'user_id'], ['mi_ledger', 'user_id'], ['mi_events', 'user_id'], ['mi_checks', 'user_id']]) assert.equal((await pool.query(`SELECT 1 FROM ${table} WHERE ${col} = $1`, [second])).rowCount, 0, table);
    const real = (await A('GET', '/')).body;
    assert.deepEqual([real.demo, real.models.map((m) => m.model_ref)], [false, ['REAL-1']]);
    assert.deepEqual((await A('GET', '/trust')).body.seal, before, 'the real history did not move');

    await B('POST', '/demo');
    const left = await demoOf(b);
    await deleteTenant(pool, b.id);
    assert.equal((await pool.query('SELECT 1 FROM users WHERE id = $1', [left])).rowCount, 0, 'deleting the account takes its demo with it');
    await assert.rejects(pool.query('INSERT INTO mi_demos (owner_id, tenant_id) VALUES ($1, $1)', [a.id]));
  } finally {
    await srv.stop();
    await pool.query('DELETE FROM mi_demos WHERE owner_id = ANY($1)', [[a.id, b.id]]);
    for (const u of [a, b]) await deleteTenant(pool, u.id);
  }
});

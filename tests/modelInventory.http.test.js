// FILE: tests/modelInventory.http.test.js
// Model inventory over HTTP (lib/routes/modelInventory.js): the whole path a
// lender takes, tenant isolation, and the refusals that keep the record honest.
//
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.http.test.js
// Skips (never passes silently) without a database.

const test = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');
const { day: pdfDay } = require('../lib/domain/modelInventory/pdfKit');
const { getPool } = require('../lib/db/pg');
const C = require('../lib/domain/modelInventory/catalog');

const API = '/api/model-inventory';
function client(base, user) {
  const auth = { Authorization: `Bearer ${tokenFor(user)}` };
  const call = async (method, url, body) => {
    const form = body instanceof FormData;
    const r = await fetch(`${base}${API}${url}`, { method, headers: form ? auth : { ...auth, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : form ? body : JSON.stringify(body) });
    const buf = Buffer.from(await r.arrayBuffer());
    let json = null;
    try { json = JSON.parse(buf.toString()); } catch { /* a file */ }
    return { status: r.status, body: json, buf, type: r.headers.get('content-type') };
  };
  return call;
}
function workbook(models, scores = [], extra = {}) {
  const wb = XLSX.utils.book_new();
  const add = (name, rows) => XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), name);
  const heads = C.FIELDS.map((f) => f.heading);
  add('Inventory', [['t'], [], [], heads, ...models.map((m) => C.FIELDS.map((f) => m[f.key] ?? null))]);
  add('Risk score', [['t'], [], [], ['Model ID', 'Model name', ...C.FACTORS.map((f) => f.name), 'Tier from the score', 'Tier you choose instead', 'Reason for choosing', 'Scored by', 'Scored on', 'Tier the risk team approved', 'Approved by', 'Approved on', 'Why these scores'], ...scores]);
  for (const [n, rows] of Object.entries(extra)) add(n, rows);
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}
const upload = (buf, fingerprint, name = 'inventory.xlsx') => { const f = new FormData(); f.append('file', new Blob([buf]), name); if (fingerprint) f.append('fingerprint', fingerprint); return f; };

test('model inventory over HTTP', async (t) => {
  const ready = await dbReady();
  if (!ready.ok) { t.skip(ready.reason); return; }
  const pool = getPool();
  const a = await createTenant(pool, 'mi-a'), b = await createTenant(pool, 'mi-b');
  const srv = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true' });
  try {
    const A = client(srv.base, a), B = client(srv.base, b);
    let r;

    await t.test('needs a sign-in, and starts empty', async () => {
      assert.equal((await fetch(`${srv.base}${API}`)).status, 401);
      assert.deepEqual((await A('GET', '/status')).body, { enabled: true, ready: true, models_only: true });
      // Someone who already keeps invoices here sees every tool.
      await pool.query(`INSERT INTO invoices (user_id, customer_name, invoice_amount) VALUES ($1, 'Example buyer', 100)`, [b.id]);
      assert.equal((await B('GET', '/status')).body.models_only, false);
      r = await A('GET', '');
      assert.deepEqual([r.status, r.body.models.length, r.body.gapTotals.total], [200, 0, 35]);
    });

    let id;
    await t.test('add, refuse bad input, edit', async () => {
      assert.equal((await A('POST', '/models', { name: 'No ID' })).status, 400);
      assert.equal((await A('POST', '/models', { model_ref: 'M-1', name: 'X', status: 'Sleeping' })).status, 400);
      r = await A('POST', '/models', { model_ref: 'M-1', name: 'Loan scorecard', status: 'Live', kind: 'Model', model_type: 'Machine learning', user_id: b.id });
      assert.equal(r.status, 201);
      id = r.body.model.id;
      assert.equal(r.body.model.tier, 'Not scored');
      assert.ok(r.body.model.missing.includes('Owner'));
      assert.equal((await A('POST', '/models', { model_ref: 'm-1', name: 'Same ID' })).status, 409);
      r = await A('PATCH', `/models/${id}`, { owner: 'Asha', last_validated_on: '2026-01-31' });
      assert.equal(r.body.model.last_validated_on, '2026-01-31', 'dates do not shift with the time zone');
      assert.deepEqual(r.body.events[0].detail.changes.owner, [null, 'Asha']);
      assert.equal((await A('PATCH', `/models/${id}`, { last_validated_on: '2026-02-31' })).status, 400);
    });

    await t.test('score, then approve or change with a name and a reason', async () => {
      const url = `/models/${id}`;
      assert.equal((await A('POST', `${url}/tier-decision`, { action: 'approve', decided_by: 'R', reason: 'Agreed' })).status, 400, 'nothing to approve yet');
      assert.equal((await A('PUT', `${url}/scores`, { scores: [3, 2], scored_by: 'S' })).status, 400);
      r = await A('PUT', `${url}/scores`, { scores: [3, 2, 3, 2, 2, 2, 2, 2, 2, 2, 1], scored_by: 'Sana' });
      assert.equal(r.body.model.tier, 'High');
      assert.equal(r.body.model.tier_approved, false);
      const seen = { score: r.body.model.calc.score, tier: 'High' };
      assert.equal((await A('POST', `${url}/tier-decision`, { action: 'approve', decided_by: 'Ravi', reason: ' ', seen })).status, 400);
      assert.equal((await A('POST', `${url}/tier-decision`, { action: 'approve', decided_by: '', reason: 'Agreed', seen })).status, 400);
      assert.equal((await A('POST', `${url}/tier-decision`, { action: 'approve', decided_by: 'Ravi', reason: 'Agreed', seen: { score: 1, tier: 'Low' } })).status, 409, 'the score shown must be the score now');
      assert.equal((await A('POST', `${url}/tier-decision`, { action: 'change', tier: 'High', decided_by: 'Ravi', reason: 'Agreed', seen })).status, 400);
      const lower = { action: 'change', tier: 'Medium', decided_by: 'Ravi', reason: 'Used for a small book', seen };
      assert.equal((await A('POST', `${url}/tier-decision`, lower)).body.code, 'NEEDS_COMMITTEE', 'nobody lowers a tier without a decision on paper');
      r = await A('POST', `${url}/tier-decision`, { ...lower, committee_on: r.body.model.scored_on, committee_minute: '14/2026' });
      assert.equal(r.status, 201);
      assert.deepEqual([r.body.model.tier, r.body.model.tier_approved], ['Medium', true]);
      assert.deepEqual([r.body.decisions[0].decided_by, r.body.decisions[0].reason, r.body.decisions[0].account_email], ['Ravi', `Used for a small book. Decided on ${pdfDay(r.body.model.scored_on)}, minute 14/2026.`, a.email]);
      r = await A('PUT', `${url}/scores`, { scores: Array(11).fill(1), scored_by: 'Sana' });
      assert.deepEqual([r.body.model.calc.tier, r.body.model.tier, r.body.model.tier_approved], ['Low', 'Medium', false]);
    });

    await t.test('the tier history cannot be rewritten, and a decided model cannot be deleted', async () => {
      await assert.rejects(pool.query(`UPDATE mi_tier_decisions SET reason = 'x' WHERE user_id = $1`, [a.id]), /cannot be changed/);
      await assert.rejects(pool.query(`UPDATE mi_events SET kind = 'x' WHERE user_id = $1`, [a.id]), /cannot be changed/);
      assert.equal((await A('DELETE', `/models/${id}`)).status, 409);
      const extra = (await A('POST', '/models', { model_ref: 'OOPS', name: 'Mistake' })).body.model.id;
      assert.equal((await A('DELETE', `/models/${extra}`)).status, 200);
    });

    await t.test('switch-off tests: a pass needs all three answers', async () => {
      const base = { tested_on: '2026-12-01', tested_by: 'Ops', stopped: true, nothing_calls: false, fallback_worked: true };
      assert.equal((await A('POST', `/models/${id}/switch-tests`, { ...base, result: 'Pass' })).status, 400);
      assert.equal((await A('POST', `/models/${id}/switch-tests`, { ...base, tested_on: '2999-01-01', result: 'Fail' })).status, 400);
      r = await A('POST', `/models/${id}/switch-tests`, { ...base, result: 'Partly' });
      assert.ok(['Switch-off never passed', 'Last switch-off test not passed'].every((k) => r.body.model.attention.includes(k)));
      r = await A('POST', `/models/${id}/switch-tests`, { ...base, nothing_calls: true, result: 'Pass', minutes_to_stop: 4 });
      assert.equal(r.body.model.last_switch_test_on, '2026-12-01');
    });

    await t.test('gap tracker', async () => {
      assert.equal((await A('PATCH', '/gaps/nothing', { status: 'Done' })).status, 404);
      assert.equal((await A('PATCH', '/gaps/policy', { status: 'Finished' })).status, 400);
      r = await A('PATCH', '/gaps/policy', { status: 'In progress', owner: 'Board office', due_on: '2026-01-01' });
      assert.equal(r.body.gap.check, 'Overdue');
      assert.equal(r.body.totals.overdue, 1);
      r = await A('GET', '/gaps');
      assert.equal(r.body.gaps.find((g) => g.key === 'policy').owner, 'Board office');
    });

    await t.test('import: preview saves nothing, apply saves what was shown, twice changes nothing', async () => {
      const s = [3, 3, 3, 2, 2, 2, 2, 2, 3, 2, 1];
      const buf = workbook(
        [{ model_ref: 'M-1', name: 'Loan scorecard', version: '4', owner: null }, { model_ref: 'W-1', name: 'Bureau score', status: 'Live', source: 'Vendor', last_validated_on: 46200 }, { name: 'No ID' }],
        [['W-1', 'Bureau score', ...s, null, null, null, 'Sana', 46210, 'High', 'Ravi', 46212, 'Decides most loans']],
        { 'Switch-off tests': [['t'], [], [], ['Date', 'Model ID', 'How it was tested', 'Did it stop?', 'Is nothing still calling it?', 'Did the fallback work?', 'Minutes to stop', 'Tested by', 'Result', 'Notes'], [46215, 'W-1', 'In test', 'Yes', 'Yes', 'Yes', 3, 'Ops', 'Pass', null]] });
      const p = await A('POST', '/import', upload(buf));
      assert.deepEqual(p.body.counts, { new: 1, update: 1, same: 0, skipped: 1 });
      assert.equal((await A('GET', '')).body.models.length, 1, 'a preview saves nothing');
      assert.equal((await A('POST', '/import?apply=1', upload(buf, 'wrong'))).status, 409);
      r = await A('POST', '/import?apply=1', upload(buf, p.body.fingerprint));
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const models = (await A('GET', '')).body.models;
      const w = models.find((m) => m.model_ref === 'W-1'), m1 = models.find((m) => m.model_ref === 'M-1');
      assert.deepEqual([w.tier, w.tier_approved, w.decision.action, w.decision.decided_by, w.last_switch_test_on], ['High', true, 'Imported', 'Ravi', '2026-07-12']);
      assert.deepEqual([m1.version, m1.owner], ['4', 'Asha'], 'a blank cell never erases');
      const again = await A('POST', '/import', upload(buf));
      assert.deepEqual(again.body.counts, { new: 0, update: 0, same: 2, skipped: 1 });
      await A('POST', '/import?apply=1', upload(buf, again.body.fingerprint));
      const n = await pool.query(`SELECT (SELECT count(*) FROM mi_tier_decisions WHERE user_id = $1 AND model_id = $2)::int AS d, (SELECT count(*) FROM mi_switch_tests WHERE user_id = $1 AND model_id = $2)::int AS t`, [a.id, w.id]);
      assert.deepEqual(n.rows[0], { d: 1, t: 1 });
      assert.equal((await A('POST', '/import', upload(Buffer.from('hello'), null, 'x.pdf'))).status, 400);

      // their own list, without IDs: known names keep their ID, new ones get a free number, and a second time changes nothing
      const own = Buffer.from('Name of model,Stage\nLoan scorecard,Active\nNew one,Planned\nAnother,Planned\n');
      const mine = (fingerprint, columns) => { const f = upload(own, fingerprint, 'own.csv'); if (columns) f.append('columns', JSON.stringify(columns)); return f; };
      const { match: [m] } = (await A('POST', '/import', mine())).body, pick = { sheet: m.sheet, row: m.row, map: m.map };
      r = await A('POST', '/import', mine(null, pick));
      assert.deepEqual(r.body.rows.map((x) => [x.model_ref, x.action]), [['M-1', 'same'], ['M-001', 'new'], ['M-002', 'new']]);
      assert.equal((await A('POST', '/import?apply=1', mine(r.body.fingerprint, { ...pick, map: { name: 0 } }))).status, 409, 'other columns than the preview');
      assert.equal((await A('POST', '/import?apply=1', mine(r.body.fingerprint, pick))).body.applied, true);
      assert.deepEqual((await A('POST', '/import', mine(null, pick))).body.counts, { new: 0, update: 0, same: 3, skipped: 0 });
    });

    await t.test('template and Board report download', async () => {
      r = await A('GET', '/template');
      assert.equal(r.buf.subarray(0, 2).toString(), 'PK');
      r = await A('POST', '/report', {});
      assert.deepEqual([r.status, r.type, r.buf.subarray(0, 5).toString()], [200, 'application/pdf', '%PDF-']);
    });

    await t.test('settings change the tiers and are checked', async () => {
      assert.equal((await A('PUT', '/settings', { ...C.DEFAULT_SETTINGS, weights: { Materiality: 1, Complexity: 1, Other: 1 } })).status, 400);
      const s = JSON.parse(JSON.stringify(C.DEFAULT_SETTINGS));
      s.months.High.validate = 6;
      assert.equal((await A('PUT', '/settings', s)).status, 200);
      const w = (await A('GET', '')).body.models.find((m) => m.model_ref === 'W-1');
      assert.equal(w.next_validation_on, '2026-12-27');
    });

    await t.test('another account sees and changes nothing', async () => {
      r = await B('GET', '');
      assert.equal(r.body.models.length, 0);
      assert.equal((await B('GET', '/gaps')).body.gaps.find((g) => g.key === 'policy').owner, null);
      for (const [m, u, body] of [['GET', '', undefined], ['PATCH', '', { owner: 'B' }], ['DELETE', '', undefined], ['PUT', '/scores', { scores: Array(11).fill(1), scored_by: 'B' }], ['POST', '/tier-decision', { action: 'approve', decided_by: 'B', reason: 'Agreed', seen: { score: 0, tier: 'Low' } }], ['POST', '/switch-tests', { tested_on: '2026-12-01', tested_by: 'B', result: 'Fail' }]]) {
        assert.equal((await B(m, `/models/${id}${u}`, body)).status, 404, `${m} ${u}`);
      }
      assert.equal((await B('POST', '/models', { model_ref: 'M-1', name: 'Mine' })).status, 201, 'IDs are unique per account only');
      assert.equal((await A('GET', `/models/${id}`)).body.model.owner, 'Asha');
    });
  } finally {
    await srv.stop();
    await deleteTenant(pool, a.id); await deleteTenant(pool, b.id);
    const left = await pool.query(`SELECT (SELECT count(*) FROM mi_models WHERE user_id = ANY($1))::int + (SELECT count(*) FROM mi_events WHERE user_id = ANY($1))::int AS n`, [[a.id, b.id]]);
    assert.equal(left.rows[0].n, 0, 'deleting an account deletes its inventory');
  }
});

test('model inventory is off by default', async (t) => {
  const ready = await dbReady();
  if (!ready.ok) { t.skip(ready.reason); return; }
  const pool = getPool();
  const a = await createTenant(pool, 'mi-off');
  const srv = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: '' });
  try {
    const A = client(srv.base, a);
    assert.deepEqual((await A('GET', '/status')).body, { enabled: false, ready: false });
    assert.equal((await A('GET', '')).status, 404);
  } finally { await srv.stop(); await deleteTenant(pool, a.id); await pool.end(); }
});

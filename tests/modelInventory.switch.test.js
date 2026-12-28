// FILE: tests/modelInventory.switch.test.js
// Switching a model off (record, confirm, drill), the gateway that enforces
// it, the reviews list and the inventory as of a past date.
//
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.switch.test.js
// Skips (never passes silently) without a database.

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const XLSX = require('xlsx');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');
const { getPool } = require('../lib/db/pg');
const L = require('../lib/domain/modelInventory/logic');
const G = require('../lib/domain/modelInventory/gateway');

const API = '/api/model-inventory';
const client = (base, user) => async (method, url, body) => {
  const r = await fetch(`${base}${API}${url}`, { method, headers: { Authorization: `Bearer ${tokenFor(user)}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const buf = Buffer.from(await r.arrayBuffer());
  let json = null;
  try { json = JSON.parse(buf.toString()); } catch { /* a file */ }
  return { status: r.status, body: json, buf };
};
const listen = (handler) => new Promise((ok) => { const s = http.createServer(handler); s.listen(0, '127.0.0.1', () => ok({ s, origin: `http://127.0.0.1:${s.address().port}` })); });

test('gateway addresses: only listed ones, and no tricks', () => {
  const origins = G.allowedOrigins('Risk@lender.example', { MODEL_GATEWAY_ORIGINS: 'risk@lender.example=https://scores.example.com, RISK@lender.example = http://10.0.0.5:8080, risk@lender.example=file:///etc, other@lender.example=https://other.example.com, https://open.example.com, nonsense' });
  assert.deepEqual([...origins], ['https://scores.example.com', 'http://10.0.0.5:8080']);
  assert.equal(G.gatewayUrl('https://scores.example.com/v1/score?x=1', 'A', origins).value, 'https://scores.example.com/v1/score?x=1');
  for (const bad of ['https://scores.example.com.evil.test/', 'https://scores.example.com@evil.test/', 'https://a:b@scores.example.com/', 'http://scores.example.com/', 'http://10.0.0.5/', 'http://169.254.169.254/latest', 'file:///etc/passwd', '', null, 5]) assert.ok(G.gatewayUrl(bad, 'A', origins).error, String(bad));
  assert.equal(G.allowedOrigins('risk@lender.example', {}).size, 0);
  assert.equal(G.gatewayOn({ MODEL_GATEWAY_ORIGINS: 'https://open.example.com' }), false, 'an address without an account opens to nobody');
  assert.equal(G.allowedOrigins(null, { MODEL_GATEWAY_ORIGINS: '=https://open.example.com' }).size, 0);
});

test('reviews: never done first, then by date, and only what is still open', () => {
  const today = '2026-12-24';
  const m = (o) => ({ id: o.name, model_ref: o.name, kind: 'Model', status: 'Live', tier: 'Low', attention: [], ...o });
  const list = L.reviews([
    m({ name: 'late', next_validation_on: '2026-12-01', validator: 'V' }), m({ name: 'soon', tier: 'High', next_validation_on: '2027-01-10' }), m({ name: 'today', next_validation_on: today }),
    m({ name: 'never', attention: ['Validation missing', 'Switch-off never passed'] }), m({ name: 'rule', kind: 'Rule', next_validation_on: '2026-01-01' }), m({ name: 'gone', status: 'Decommissioned', tier_review_due: '2026-01-01' }),
  ], [{ key: 'a', paragraph: '4', ask: 'x', status: 'In progress', due_on: '2026-12-20', owner: 'O' }, { key: 'b', status: 'Done', check: 'Done', due_on: '2026-01-01' }], today);
  assert.deepEqual(list.map((r) => [r.name.slice(0, 11), r.what, r.state, r.days]), [
    ['never', 'Validation', 'Never done', null], ['never', 'Switch-off test', 'Never done', null], ['late', 'Validation', 'Overdue', -23],
    ['Paragraph 4', 'RBI requirement', 'Overdue', -4], ['today', 'Validation', 'Due', 0], ['soon', 'Validation', 'Due', 17]]);
});

test('switching off, the gateway and the past, over HTTP', async (t) => {
  const ready = await dbReady();
  if (!ready.ok) { t.skip(ready.reason); return; }
  const pool = getPool();
  const a = await createTenant(pool, 'mi-sw-a'), b = await createTenant(pool, 'mi-sw-b'), c = await createTenant(pool, 'mi-sw-c'), lender = await createTenant(pool, 'mi-sw-two');
  const seen = [];
  const model = await listen((req, res) => { let d = ''; req.on('data', (c) => { d += c; }); req.on('end', () => { seen.push({ to: 'model', path: req.url, body: d, auth: req.headers.authorization, key: req.headers['x-halvor-key'] }); if (req.url === '/moved') { res.writeHead(302, { location: 'http://127.0.0.1:1/' }); return res.end(); } res.writeHead(201, { 'content-type': 'application/json' }); res.end('{"score":71}'); }); });
  const spare = await listen((req, res) => { req.resume(); seen.push({ to: 'fallback', auth: req.headers.authorization }); res.setHeader('content-type', 'application/json'); res.end('{"refer":"officer"}'); });
  const srv = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true', MODEL_GATEWAY_ORIGINS: [a, lender].flatMap((u) => [model, spare].map((m) => `${u.email}=${m.origin}`)).join() });
  try {
    const A = client(srv.base, a), B = client(srv.base, b);
    const add = async (ref, extra) => (await A('POST', '/models', { model_ref: ref, name: `Model ${ref}`, status: 'Live', kind: 'Model', model_type: 'Machine learning', ...extra })).body.model.id;
    const id = await add('S-1', { fallback: 'An officer decides', owner: 'Asha' });
    const sw = (body, who = A, m = id) => who('POST', `/models/${m}/switch`, body);
    let r, key;
    const call = (k = key, m = id, body = '{"income": 1}') => fetch(`${srv.base}/api/model-gateway/${m}`, { method: 'POST', headers: { 'X-Halvor-Key': k, 'Content-Type': 'application/json', Authorization: 'Bearer model-secret' }, body });

    await t.test('with the rule on, nobody moves the address of a live model alone', async () => {
      const c = lender, d = await createTenant(pool, 'mi-sw-d'), C = client(srv.base, c), D = client(srv.base, d);
      try {
        await pool.query(`INSERT INTO mi_members (member_id, user_id, access) VALUES ($1, $2, 'Admin')`, [d.id, c.id]);
        const m = (await C('POST', '/models', { model_ref: 'T-1', name: 'Two', status: 'Live', kind: 'Model', fallback: 'An officer' })).body.model.id, to = (url, who = C) => who('PUT', `/models/${m}/gateway`, { url });
        assert.equal((await to(`${model.origin}/v1`)).status, 200); assert.equal((await C('PUT', '/team/two-people', { on: true })).status, 200);
        const second = async (r) => { const x = await r; assert.deepEqual([x.status, x.body.code], [403, 'SECOND_PERSON'], JSON.stringify(x.body).slice(0, 200)); }, off = (who, drill = false) => sw({ action: 'off', decided_by: 'Asha', reason: 'It moves to a new server', drill }, who, m), on = (who) => sw({ action: 'on', decided_by: 'Asha', reason: 'It has moved now' }, who, m);
        const v1 = `${model.origin}/v1`, v2 = `${spare.origin}/v2`, fall = (url, fallback_url, who = C) => who('PUT', `/models/${m}/gateway`, { url, fallback_url });
        await second(to(v2)); assert.equal((await C('GET', `/models/${m}`)).body.gateway.set.url, v1, 'nothing was saved');
        await second(fall(v1, v2)); await second(C('DELETE', `/models/${m}/gateway`));
        assert.equal((await off(C, true)).status, 201); await second(to(v2)); await second(C('DELETE', `/models/${m}/gateway`)); assert.equal((await on(C)).status, 201, 'a drill ends as before');
        // Really off: the one who switched it off does not choose the fallback, and neither starts it alone after moving it.
        assert.equal((await off(C)).status, 201); await second(fall(v1, v2)); assert.equal((await fall(v1, v2, D)).status, 200);
        assert.equal((await fall(`${model.origin}/v3`, v2)).status, 200); await second(on(C)); assert.equal((await on(D)).status, 200 + 1);
        assert.equal((await off(C)).status, 201); assert.equal((await fall(v1, v2, D)).status, 200); await second(on(D)); assert.equal((await on(C)).status, 201, 'someone else moved it, so two people took part');
        // Taking the address out while it is off does not open the way for one person later.
        assert.equal((await off(C)).status, 201); await second(C('DELETE', `/models/${m}/gateway`)); assert.equal((await D('DELETE', `/models/${m}/gateway`)).status, 200); assert.equal((await on(C)).status, 201); await second(to(v2));
      } finally { await deleteTenant(pool, d.id); await deleteTenant(pool, c.id); }
    });

    await t.test('off needs a name and a reason, and is not confirmed until someone checks', async () => {
      assert.equal((await sw({ action: 'off', decided_by: 'CRO' })).status, 400);
      assert.equal((await sw({ action: 'confirmed', decided_by: 'CRO' })).status, 409, 'nothing to confirm yet');
      r = await sw({ action: 'off', decided_by: 'CRO', reason: 'Drift in approvals' });
      assert.equal(r.status, 201);
      assert.deepEqual([r.body.model.switch.by, r.body.model.switch.confirmed], ['CRO', null]);
      assert.ok(r.body.model.attention.includes('Switch-off not confirmed'));
      assert.equal((await sw({ action: 'off', decided_by: 'CRO', reason: 'again' })).status, 409);
      assert.equal((await sw({ action: 'confirmed', decided_by: 'Ops', stopped: true, nothing_calls: false, fallback_worked: true })).status, 400);
      r = await sw({ action: 'confirmed', decided_by: 'Ops', stopped: true, nothing_calls: true, fallback_worked: true });
      assert.equal(r.body.model.switch.confirmed.by, 'Ops');
      assert.equal(r.body.tests.length, 0, 'a real switch-off is not a drill');
      r = await sw({ action: 'on', decided_by: 'CRO', reason: 'Refitted and validated' });
      assert.equal(r.body.model.switch, null);
    });

    await t.test('a confirmed drill becomes a passed switch-off test', async () => {
      await sw({ action: 'off', drill: true, decided_by: 'CRO', reason: 'Half-yearly drill' });
      r = await sw({ action: 'confirmed', decided_by: 'Ops', stopped: true, nothing_calls: true, fallback_worked: true });
      assert.deepEqual([r.body.tests.length, r.body.tests[0].result, r.body.tests[0].tested_by], [1, 'Pass', 'Ops']);
      assert.ok(!r.body.model.attention.includes('Switch-off never passed'));
      await sw({ action: 'on', decided_by: 'CRO', reason: 'Drill over' });
    });

    await t.test('the record of a switch-off cannot be rewritten or deleted with the model', async () => {
      await assert.rejects(pool.query(`UPDATE mi_switch_actions SET reason = 'x' WHERE user_id = $1`, [a.id]), /cannot be changed/);
      await assert.rejects(pool.query(`UPDATE mi_model_versions SET deleted = true WHERE user_id = $1`, [a.id]), /cannot be changed/);
      await assert.rejects(pool.query(`UPDATE mi_switch_tests SET result = 'Fail' WHERE user_id = $1`, [a.id]), /cannot be changed/);
      assert.equal((await A('DELETE', `/models/${id}`)).status, 409);
    });

    await t.test('the gateway passes calls while on, and gives its key once', async () => {
      assert.equal((await A('PUT', `/models/${id}/gateway`, { url: 'http://127.0.0.1:1/' })).status, 400, 'address not on the list');
      assert.equal((await A('PUT', `/models/${id}/gateway`, { url: `${model.origin}/score`, fallback_url: `${model.origin}/score` })).status, 400);
      r = await A('PUT', `/models/${id}/gateway`, { url: `${model.origin}/score` });
      key = r.body.key;
      assert.match(key, /^hmg_/);
      const again = await A('GET', `/models/${id}`);
      assert.ok(!JSON.stringify(again.body).includes(key), 'the key is not shown again or kept in the history');
      assert.ok(!JSON.stringify((await pool.query('SELECT * FROM mi_gateways WHERE model_id = $1', [id])).rows).includes(key));
      const c = await call();
      assert.deepEqual([c.status, c.headers.get('x-halvor-route'), await c.json()], [201, 'model', { score: 71 }]);
      assert.deepEqual(seen.pop(), { to: 'model', path: '/score', body: '{"income": 1}', auth: 'Bearer model-secret', key: undefined });
      for (const bad of [await call('hmg_wrong'), await call(key, b.id), await call(key, 'x')]) assert.equal(bad.status, 401);
      assert.equal(seen.length, 0);
    });

    await t.test('off stops the next call, or sends it to the fallback', async () => {
      await sw({ action: 'off', decided_by: 'CRO', reason: 'Stop' });
      let c = await call();
      assert.deepEqual([c.status, await c.json()], [503, { error: 'This model is switched off.', code: 'MODEL_SWITCHED_OFF', fallback: 'An officer decides' }]);
      assert.equal(seen.length, 0, 'nothing reached the model');
      r = await A('GET', `/models/${id}`);
      assert.deepEqual([r.body.gateway.counts.passed, r.body.gateway.counts.blocked.n], [null, 1]);
      await A('PUT', `/models/${id}/gateway`, { url: `${model.origin}/score`, fallback_url: `${spare.origin}/refer` });
      c = await call();
      assert.deepEqual([c.status, c.headers.get('x-halvor-route'), await c.json()], [200, 'fallback', { refer: 'officer' }]);
      assert.deepEqual(seen.pop(), { to: 'fallback', auth: undefined }, "the model's credential does not go to another address");
      await sw({ action: 'on', decided_by: 'CRO', reason: 'Back' });
      assert.equal((await call()).status, 201);
      seen.length = 0;
    });

    await t.test('a redirect is not followed, a new key retires the old one, and removing the route refuses calls', async () => {
      await A('PUT', `/models/${id}/gateway`, { url: `${model.origin}/moved` });
      assert.equal((await call()).status, 502);
      const old = key;
      key = (await A('PUT', `/models/${id}/gateway`, { url: `${model.origin}/score`, new_key: true })).body.key;
      assert.equal((await call(old)).status, 401);
      assert.equal((await call()).status, 201);
      await A('DELETE', `/models/${id}/gateway`);
      assert.equal((await call()).status, 401);
    });

    await t.test('the inventory as of a date, from what was recorded then', async () => {
      const today = L.todayIST();
      const gone = await add('S-2');
      await A('DELETE', `/models/${gone}`);
      // Move this account's whole record 40 days back, then change one thing today.
      const back = async (table) => { await pool.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`); await pool.query(`UPDATE ${table} SET created_at = created_at - INTERVAL '40 days' WHERE user_id = $1`, [a.id]); await pool.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`); };
      for (const x of ['mi_model_versions', 'mi_switch_actions', 'mi_switch_tests', 'mi_events']) await back(x);
      await A('PATCH', `/models/${id}`, { owner: 'Bina' });
      const s = (await A('GET', '')).body.settings;
      await A('PUT', '/settings', { ...s, cutoffs: { High: 50, Medium: 20 } });
      const minus = (n) => new Date(Date.parse(today) - n * 864e5).toISOString().slice(0, 10);
      r = await A('GET', `/as-of?date=${minus(20)}`);
      assert.deepEqual(r.body.models.map((m) => [m.model_ref, m.owner, m.user_id]), [['S-1', 'Asha', undefined]]);
      assert.equal(r.body.first, minus(40));
      assert.equal((await A('GET', `/as-of?date=${today}`)).body.models[0].owner, 'Bina');
      assert.equal((await A('GET', `/as-of?date=${minus(60)}`)).body.models.length, 0);
      assert.equal((await A('GET', `/as-of?date=${minus(-2)}`)).status, 400);
      assert.equal((await A('GET', '/as-of?date=soon')).status, 400);
      const wb = XLSX.read((await A('GET', `/as-of?date=${minus(20)}&file=xlsx`)).buf);
      assert.deepEqual(wb.SheetNames, ['About', 'Inventory', 'Limits', 'Tier decisions', 'Going live', 'Switch-off tests', 'Validations', 'Findings', 'Changes', 'Performance checks', 'Other tests', 'Incidents', 'Switch-offs', 'Built on, and data', 'What was written per point']);
      const [row] = XLSX.utils.sheet_to_json(wb.Sheets.Inventory);
      assert.deepEqual([row['Model ID'], row.Owner, row['Switched off?']], ['S-1', 'Asha', 'No']);
    });

    await t.test('today and as-of-today agree', async () => {
      const now = (await A('GET', '')).body.models, then = (await A('GET', `/as-of?date=${L.todayIST()}`)).body.models;
      const pick = (m) => [m.id, m.tier, m.missing, m.attention, m.next_validation_on, m.last_switch_test_on, m.switch];
      assert.deepEqual(then.map(pick), now.map(pick));
    });

    await t.test('another account can do none of it', async () => {
      assert.equal((await sw({ action: 'off', decided_by: 'X', reason: 'It drifts' }, B)).status, 404);
      assert.equal((await B('PUT', `/models/${id}/gateway`, { url: `${model.origin}/score` })).status, 400, 'routing is not set up for B');
      assert.equal((await B('DELETE', `/models/${id}/gateway`)).status, 404);
      assert.deepEqual((await B('GET', `/as-of?date=${L.todayIST()}`)).body.models, []);
      assert.deepEqual((await B('GET', '/reviews')).body.reviews, []);
    });

    await t.test('the allowed addresses are for one lender: not another account, not a demo', async () => {
      const own = async (who) => { const m = (await who('POST', '/models', { model_ref: 'OWN', name: 'Own', status: 'Live', kind: 'Model', model_type: 'Machine learning' })).body.model; return who('PUT', `/models/${m.id}/gateway`, { url: `${model.origin}/score` }); };
      assert.equal((await own(B)).status, 400);
      await pool.query(`INSERT INTO mi_members (member_id, user_id, access) VALUES ($1, $2, 'Viewer')`, [c.id, a.id]);
      const C = client(srv.base, c);
      assert.equal((await C('POST', '/demo', {})).status, 201);
      assert.equal((await own(C)).status, 400);
      assert.equal((await C('DELETE', '/demo')).status, 200);
    });

    await t.test('deleting the account deletes its history', async () => {
      await deleteTenant(pool, a.id);
      const n = await pool.query(`SELECT (SELECT count(*) FROM mi_model_versions WHERE user_id = $1)::int + (SELECT count(*) FROM mi_switch_actions WHERE user_id = $1)::int AS n`, [a.id]);
      assert.equal(n.rows[0].n, 0);
    });
  } finally {
    await srv.stop?.(); model.s.close(); spare.s.close();
    await deleteTenant(pool, a.id).catch(() => {}); await deleteTenant(pool, b.id).catch(() => {}); await deleteTenant(pool, c.id).catch(() => {}); await deleteTenant(pool, lender.id).catch(() => {});
    await pool.end().catch(() => {});
  }
});

test('with no allowed addresses the gateway does not exist', async (t) => {
  const { modelGatewayRouter } = require('../lib/routes/modelGateway');
  const express = require('express');
  const run = async (opts, env) => {
    const before = process.env.MODEL_GATEWAY_ORIGINS;
    if (env) process.env.MODEL_GATEWAY_ORIGINS = env; else delete process.env.MODEL_GATEWAY_ORIGINS;
    const app = express(); app.use('/g', modelGatewayRouter(opts));
    const s = await new Promise((ok) => { const x = app.listen(0, () => ok(x)); });
    const r = await fetch(`http://127.0.0.1:${s.address().port}/g/00000000-0000-4000-8000-000000000000`, { method: 'POST', headers: { 'x-halvor-key': 'k' }, body: '{}' });
    s.close();
    if (before === undefined) delete process.env.MODEL_GATEWAY_ORIGINS; else process.env.MODEL_GATEWAY_ORIGINS = before;
    return [r.status, (await r.json()).code];
  };
  const pool = { query: async () => { throw new Error('database down'); } };
  assert.deepEqual(await run({ getPool: () => pool, isEnabled: () => true }, null), [404, undefined]);
  await t.test('and a state that cannot be read lets nothing through', async () => {
    assert.deepEqual(await run({ getPool: () => pool, isEnabled: () => true }, 'a@x.example=https://x.example.com'), [503, 'STATE_UNKNOWN']);
  });
});

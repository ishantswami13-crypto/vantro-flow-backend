// FILE: tests/modelInventory.deepHttp.test.js
// The deep tests over HTTP: who may do what, no row of a file is kept, findings
// are proposed and not made, the history stays whole.
//
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.deepHttp.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');
const { getPool } = require('../lib/db/pg');
const { needed } = require('../lib/domain/modelInventory/access');
const M = require('./helpers/madeUpLender');

test('who may do what', () => {
  const id = '3f0e';
  assert.deepEqual([['POST', `/models/${id}/scorecards`], ['POST', `/models/${id}/deep/replay`], ['POST', `/models/${id}/deep/weak-spots/look`], ['POST', `/models/${id}/deep/replay/affected`], ['POST', `/models/${id}/score-one`], ['GET', `/deep/${id}/pdf`], ['POST', `/models/${id}/deep/other`]].map(([m, p]) => needed(m, p)), ['Approver', 'Editor', 'Editor', 'Editor', 'Viewer', 'Viewer', 'Admin']);
});

const ready = !!process.env.DATABASE_URL && !!process.env.JWT_SECRET;
test('over HTTP: a points table, a replay, its findings, its report, and nothing kept from the file', { skip: ready ? false : 'needs DATABASE_URL and JWT_SECRET' }, async () => {
  assert.equal((await dbReady()).ok, true);
  const pool = getPool(), srv = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true' });
  const a = await createTenant(pool, 'dpa'), b = await createTenant(pool, 'dpb');
  const raw = (u, method, url, body, files) => {
    const headers = { Authorization: `Bearer ${tokenFor(u)}` };
    let sent;
    if (files) { sent = new FormData(); for (const [k, v] of Object.entries(body)) sent.set(k, typeof v === 'object' ? JSON.stringify(v) : v); for (const f of files) sent.append('files', new Blob([f]), 'x.csv'); } else if (body) { headers['Content-Type'] = 'application/json'; sent = JSON.stringify(body); }
    return fetch(`${srv.base}/api/model-inventory${url}`, { method, headers, body: sent });
  };
  const as = (u) => async (...x) => { const r = await raw(u, ...x); return { status: r.status, body: await r.json().catch(() => null) }; };
  const A = as(a), B = as(b), file = M.lender({ n: 4000, blankFrom: '2026-04-01' }).file;
  try {
    const id = (await A('POST', '/models', { model_ref: 'M-1', name: 'Two-wheeler scorecard', status: 'Live', model_type: 'Statistical', source: 'In-house' })).body.model.id;
    const run = { label: 'January to September', data_to: '2026-09-27', run_by: 'Asha', options: M.REPLAY };
    const none = await A('POST', `/models/${id}/deep/replay`, run, [file]);
    assert.deepEqual([none.status, none.body.code], [409, 'NEEDS_SCORECARD']);

    const table = { card: M.CARD, version: '3.2', approved_by: 'Model risk committee', approved_on: '2025-11-03' };
    const seen = await A('POST', `/models/${id}/scorecards?check=1`, table, []);
    assert.deepEqual([seen.status, seen.body.lines.length], [200, 4]);
    assert.equal((await A('GET', `/models/${id}/deep`)).body.scorecards.length, 0, 'checking saves nothing');
    for (const bad of [{ approved_by: '' }, { approved_on: '2999-01-01' }, { card: { base_points: 1 } }]) assert.equal((await A('POST', `/models/${id}/scorecards`, { ...table, ...bad }, [])).status, 400, JSON.stringify(bad));
    assert.equal((await A('POST', `/models/${id}/scorecards`, table, [])).status, 201);
    const one = await A('POST', `/models/${id}/score-one`, { values: { bureau_score: '', foir: '0.35', months_in_job: '40', residence: 'Owned' } });
    assert.deepEqual([one.status, one.body.score, one.body.version], [200, 429, '3.2']);

    const look = await A('POST', `/models/${id}/deep/replay/look`, { options: M.REPLAY }, [file]);
    assert.equal(look.status, 200, JSON.stringify(look.body));
    assert.deepEqual([look.body.dates, look.body.guess.final, look.body.groups], [{ from: '2026-01-01', to: '2026-09-27' }, 'final', ['channel', 'product']], 'what became of a loan is no group');
    for (const bad of [{ label: '' }, { data_to: '2999-01-01' }, { run_by: '' }, { options: '{' }, { options: { ...M.REPLAY, score: 'none' } }]) assert.equal((await A('POST', `/models/${id}/deep/replay`, { ...run, ...bad }, [file])).status, 400, JSON.stringify(bad));
    assert.equal((await A('POST', `/models/${id}/deep/replay`, run, [])).status, 400);
    assert.equal((await A('POST', `/models/${id}/deep/constructor`, run, [file])).status, 404);
    const done = await A('POST', `/models/${id}/deep/replay`, { ...run, options: { ...M.REPLAY, card: { base_points: 0 }, sneaky: 'L100001' } }, [file]);
    assert.equal(done.status, 201, JSON.stringify(done.body));
    const t = done.body.test;
    assert.deepEqual([t.state, t.run_by, t.account_email, t.settings.sneaky, t.settings.card], ['Over', 'Asha', a.email, undefined, undefined]);
    assert.match(t.result.headline, /28 points too low since 01-04-2026/);

    // Proposed for a person to decide on, not made by itself.
    const view = (await A('GET', `/models/${id}/deep`)).body;
    assert.equal(view.suggestions.length >= 1, true);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM mi_findings WHERE user_id = $1', [a.id])).rows[0].n, 0);
    const s = view.suggestions.find((x) => /bureau_score/.test(JSON.stringify(x.payload)));
    assert.equal((await A('POST', `/suggestions/${s.id}`, { accept: true, decided_by: 'Asha' })).status, 200);
    assert.equal((await pool.query('SELECT source FROM mi_findings WHERE user_id = $1', [a.id])).rows[0].source, 'Performance check');

    // Another lender sees none of it.
    for (const [m, u, x, f] of [['GET', `/models/${id}/deep`], ['GET', `/deep/${t.id}`], ['GET', `/deep/${t.id}/pdf`], ['POST', `/models/${id}/deep/replay`, run, [file]], ['POST', `/models/${id}/score-one`, { values: {} }], ['POST', `/models/${id}/scorecards`, table, []]]) assert.equal((await B(m, u, x, f)).status, 404, `${m} ${u}`);

    const pdf = await raw(a, 'GET', `/deep/${t.id}/pdf`);
    assert.deepEqual([pdf.status, pdf.headers.get('content-type')], [200, 'application/pdf']);
    const list = await raw(a, 'POST', `/models/${id}/deep/replay/affected`, { options: M.REPLAY }, [file]);
    assert.equal(list.status, 200);
    assert.match(await list.text(), /L10\d{4}/);

    // No loan number anywhere in what was stored.
    const kept = await pool.query(`SELECT (SELECT string_agg(t::text, ' ') FROM mi_deep_tests t WHERE user_id = $1) || (SELECT string_agg(e::text, ' ') FROM mi_events e WHERE user_id = $1) || (SELECT string_agg(s::text, ' ') FROM mi_suggestions s WHERE user_id = $1) AS all`, [a.id]);
    assert.ok(kept.rows[0].all.length > 1000 && !/L10\d{4}/.test(kept.rows[0].all));

    await assert.rejects(pool.query(`UPDATE mi_deep_tests SET state = 'Within' WHERE id = $1`, [t.id]), 'a result cannot be changed');
    assert.equal((await A('DELETE', `/models/${id}`)).status, 409, 'a model with tests stays');
    const trust = await A('GET', '/trust');
    assert.equal(trust.status, 200);
    assert.deepEqual(trust.body.problems ?? [], []);
    const p = await raw(a, 'POST', '/deep/panel', { columns: [{ name: 'bureau_score', kind: 'number', from: 300, to: 900 }], cases: 100 });
    assert.match(await p.text(), /^case_id,bureau_score/);
  } finally {
    await srv.stop();
    for (const u of [a, b]) await deleteTenant(pool, u.id);
  }
});

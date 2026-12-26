// FILE: tests/modelInventory.people.test.js
// People who leave, people who were taken off a team, the sign-off of who has
// access, and what a Model ID may hold.
//
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.people.test.js
// The HTTP part skips (never passes silently) without a database.

const test = require('node:test');
const assert = require('node:assert/strict');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');
const { getPool } = require('../lib/db/pg');
const A = require('../lib/domain/modelInventory/access');
const P = require('../lib/domain/modelInventory/people');
const V = require('../lib/domain/modelInventory/validate');

const client = (base, user) => async (method, url, body) => {
  const r = await fetch(`${base}/api/model-inventory${url}`, { method, headers: { Authorization: `Bearer ${tokenFor(user)}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
};

test('a Model ID holds letters of any script, digits, spaces and - _ . / only', () => {
  for (const ok of ['CR-01', 'M_1.2/b', 'ऋण स्कोर 1', 'Kredit Ü4', 'x'.repeat(60)]) assert.equal(V.modelRef(` ${ok} `).value, ok);
  for (const bad of ['<img src=x onerror=alert(1)>-6-001', 'a"b', "a'b", 'a;b', '=1+1', '---', 'x'.repeat(61), '']) assert.ok(V.modelRef(bad).error, bad);
  assert.equal(V.modelFields({ model_ref: '<b>', name: 'x' }, { partial: false }).field, 'model_ref');
  assert.equal(V.modelFields({ model_ref: '<b>' }, { partial: true }).value.model_ref, '<b>', 'the route checks a change against what was there');
});

test('what one person holds: one name however typed, nothing from models out of use, nothing decided', () => {
  const life = { findings: [{ id: 'f1', status: 'Open', owner: 'asha  RAO', title: 'Old data' }, { id: 'f2', status: 'Fixed', owner: 'Asha Rao', title: 'Done' }], changes: [{ id: 'c1', status: 'Asked', asked_by: 'Asha Rao', what: 'New cut-off' }, { id: 'c2', status: 'Made', asked_by: 'Asha Rao', what: 'Old' }], incidents: [{ id: 'i1', state: 'Closed', reported_by: 'Asha Rao', title: 'x' }, { id: 'i2', state: 'Open', reported_by: 'Asha Rao', title: 'y' }] };
  const m = { id: 'm1', name: 'Loan score', model_ref: 'CR-1', status: 'Live', owner: 'Asha Rao ', developer: 'Dev', validator: 'Not public', approver: 'Asha Rao and Ravi', switch_off_by: null, life };
  const gone = { ...m, id: 'm2', status: 'Decommissioned' };
  const lines = P.held({ models: [m, gone], drills: [{ id: 'd1', model_id: 'm1', started_by: 'Dev' }], handed: new Map([['i2', 'Ravi']]), gaps: [{ key: 'policy', paragraph: '17', ask: 'A policy', owner: 'ASHA RAO' }] });
  const h = P.holdings(lines, P.idOf('asha rao'));
  assert.deepEqual(h.kinds.map((k) => [k.key, k.items.map((x) => x.id)]), [['owner', ['m1']], ['findings', ['f1']], ['changes', ['c1']], ['gaps', ['policy']]], 'the incident was handed to Ravi before');
  assert.deepEqual(h.beside.map((x) => x.value), ['Asha Rao and Ravi'], 'named together with somebody else: shown, never changed');
  assert.deepEqual(P.holders(lines).map((x) => [x.name, x.count]), [['Asha Rao', 4], ['Asha Rao and Ravi', 1], ['Dev', 2], ['Ravi', 1]]);
  assert.deepEqual(P.clashes([m], new Map([['m1', { validator: 'dev' }]])), ['Loan score (CR-1): dev would be the validator and also the developer.']);
  assert.deepEqual(P.clashes([{ ...m, validator: 'Dev' }], new Map([['m1', { owner: 'Ravi' }]])), [], 'it was so before, so it is not news');
  assert.equal(P.clashes([{ ...m, validator: 'Dev' }], new Map([['m1', { owner: 'Dev' }]])).length, 1, 'a new owner can clash too');
});

test('rights: handover needs an Approver, ending a sign-in with it and the sign-off need an Admin', () => {
  assert.equal(A.needed('POST', '/people/handover', {}), 'Approver');
  assert.equal(A.needed('POST', '/people/handover', { remove: 'x' }), 'Admin');
  assert.equal(A.needed('POST', '/team/access-reviews', {}), 'Admin');
  assert.equal(A.needed('GET', '/people/abc', null), 'Viewer');
});

test('people, over HTTP', async (t) => {
  const ready = await dbReady();
  if (!ready.ok) { t.skip(ready.reason); return; }
  const pool = getPool(), users = await Promise.all(['pown', 'pedit', 'pappr', 'pview'].map((n) => createTenant(pool, n))), [o, e, p, v] = users;
  const srv = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true' });
  try {
    const [O, E, PA, VI] = users.map((u) => client(srv.base, u));
    const invite = async (who, access) => (await O('POST', '/team/invites', { email: who.email, access })).body.code;
    const join = async (C, who, access) => assert.equal((await C('POST', '/team/join', { code: await invite(who, access) })).status, 201);
    await join(E, e, 'Editor'); await join(PA, p, 'Approver'); await join(VI, v, 'Viewer');
    const add = async (body) => (await O('POST', '/models', body)).body.model.id;
    const m1 = await add({ model_ref: 'P-1', name: 'Fraud score', kind: 'Model', status: 'Live', owner: 'Asha Rao', developer: 'Dev Shah', validator: 'Vera', approver: 'asha rao', switch_off_by: 'Asha Rao' });
    const m2 = await add({ model_ref: 'P-2', name: 'Loan score', kind: 'Model', status: 'To confirm', owner: 'Ravi', validator: 'Asha Rao' });

    await t.test('someone who was removed is told so, and nothing they do lands in an empty list', async () => {
      await O('DELETE', `/team/members/${e.id}`);
      const r = await E('POST', '/models', { model_ref: 'LOST-1', name: 'Typed while removed' });
      assert.deepEqual([r.status, r.body.code], [403, 'FORMER_MEMBER']);
      assert.match(r.body.error, /^You were taken off Golden Fixture pown's team on \d{1,2} \w{3} \d{4}\. Ask them for a new code, or start a list of your own\.$/);
      assert.deepEqual(Object.keys(r.body).sort(), ['code', 'error'], 'nothing else about the lender');
      for (const [m, u, b] of [['GET', ''], ['GET', '/team'], ['GET', `/models/${m1}`], ['GET', '/demo'], ['POST', '/demo', {}], ['GET', '/team/join'], ['POST', '/team/invites', { email: 'a@b.invalid', access: 'Admin' }]]) assert.equal((await E(m, u, b)).body.code, 'FORMER_MEMBER', `${m} ${u}`);
      assert.equal((await pool.query(`SELECT 1 FROM mi_models WHERE user_id = $1`, [e.id])).rowCount, 0);
      await join(E, e, 'Editor');
      assert.equal((await E('GET', `/models/${m1}`)).status, 200, 'the same person can come back');
      await O('DELETE', `/team/members/${e.id}`);
      assert.equal((await E('POST', '/team/start-own')).status, 200);
      const own = await E('GET', '');
      assert.deepEqual([own.status, own.body.models.length, own.body.access, own.body.member], [200, 0, 'Admin', false]);
      assert.equal((await VI('POST', '/team/start-own')).status, 409, 'not for someone who is in a team');
      await join(E, e, 'Editor');
    });

    await t.test('a changed Model ID follows the rule, and an older one with other signs stays', async () => {
      assert.equal((await E('POST', '/models', { model_ref: '<img src=x onerror=alert(1)>-6-001', name: 'x' })).body.field, 'model_ref');
      await pool.query(`UPDATE mi_models SET model_ref = 'P&2' WHERE id = $1`, [m2]);
      assert.equal((await E('PATCH', `/models/${m2}`, { model_ref: 'P&2', business_area: 'Loans' })).status, 200);
      assert.equal((await E('PATCH', `/models/${m2}`, { model_ref: 'P&3' })).status, 400);
      assert.equal((await E('PATCH', `/models/${m2}`, { model_ref: 'P-2' })).status, 200);
    });

    let id;
    await t.test('all that one person holds is on one list', async () => {
      const f = await O('POST', `/models/${m1}/findings`, { source: 'Audit', severity: 'High', title: 'Old data', raised_on: '2026-01-05', raised_by: 'Audit', owner: 'Asha Rao' });
      assert.equal(f.status, 201, JSON.stringify(f.body));
      await O('POST', `/models/${m2}/changes`, { size: 'Small', what: 'New cut-off', why: 'Losses', asked_by: 'Asha Rao' });
      const inc = await O('POST', `/models/${m1}/incidents`, { kind: 'Wrong results', severity: 'High', title: 'Wrong scores', happened_on: '2026-01-05', noticed_on: '2026-01-06', reported_by: 'Asha Rao' });
      assert.equal(inc.status, 201, JSON.stringify(inc.body));
      const drill = await O('POST', `/models/${m1}/drills`, { place: 'Test system', target_minutes: '15', started_by: 'Asha Rao' });
      assert.equal(drill.status, 201, JSON.stringify(drill.body));
      await O('PATCH', '/gaps/policy', { status: 'In progress', owner: 'Asha Rao' });
      await O('POST', `/models/${m1}/switch`, { action: 'off', decided_by: 'Asha Rao', reason: 'Drill', drill: true });
      id = (await VI('GET', '/people')).body.people.find((x) => x.name.toLowerCase() === 'asha rao').id;
      const h = (await VI('GET', `/people/${id}`)).body;
      assert.deepEqual(h.kinds.map((k) => k.key), ['owner', 'validator', 'approver', 'switch_off_by', 'findings', 'changes', 'incidents', 'drills', 'gaps']);
      assert.deepEqual(h.decided, [{ what: 'switch-offs and switch-ons', count: 1 }]);
      assert.equal((await E('GET', `/people/${id}`)).status, 200);
      assert.equal((await VI('GET', '/people/nobody')).status, 404);
    });

    await t.test('handing over: who may, what is refused, and the warning about a validator', async () => {
      const go = { from: 'Asha Rao', done_by: 'Pat', reason: 'Asha leaves on Friday', to: { owner: 'Vera' } };
      assert.equal((await E('POST', '/people/handover', go)).body.code, 'NEEDS_ACCESS');
      assert.equal((await PA('POST', '/people/handover', { ...go, remove: v.id })).body.need, 'Admin');
      assert.match((await PA('POST', '/people/handover', { ...go, to: { decisions: 'Vera' } })).body.error, /already made stays/);
      assert.match((await PA('POST', '/people/handover', { ...go, to: { __proto__: null, constructor: 'Vera' } })).body.error, /already made stays/);
      assert.equal((await PA('POST', '/people/handover', { ...go, to: { owner: ' asha rao' } })).status, 400);
      assert.equal((await PA('POST', '/people/handover', { ...go, reason: '' })).body.field, 'reason');
      const w = await PA('POST', '/people/handover', go);
      assert.deepEqual([w.status, w.body.code, w.body.warnings], [409, 'NOT_INDEPENDENT', ['Fraud score (P-1): Vera would be the validator and also the owner.']]);
      assert.equal((await O('GET', `/models/${m1}`)).body.model.owner, 'Asha Rao', 'nothing moved yet');
    });

    await t.test('one step moves everything, with a line on each model, and history stays', async () => {
      const all = Object.fromEntries(['owner', 'validator', 'approver', 'switch_off_by', 'findings', 'changes', 'incidents', 'drills', 'gaps'].map((k) => [k, 'Meena']));
      const r = await O('POST', '/people/handover', { from: 'Asha Rao', done_by: 'Own', reason: 'Asha leaves on Friday', to: { ...all, validator: 'Vera' }, remove: v.id });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.deepEqual([r.body.moved, r.body.models, r.body.removed, r.body.left.kinds], [9, 2, v.email, []]);
      const a = (await O('GET', `/models/${m1}`)).body, b = (await O('GET', `/models/${m2}`)).body;
      assert.deepEqual([a.model.owner, a.model.developer, a.model.approver, a.model.switch_off_by, a.model.life.findings[0].owner, b.model.validator], ['Meena', 'Dev Shah', 'Meena', 'Meena', 'Meena', 'Vera']);
      assert.deepEqual([a.model.life.incidents[0].reported_by, b.model.life.changes[0].asked_by, a.switches[0].decided_by], ['Asha Rao', 'Asha Rao', 'Asha Rao'], 'who did what is not rewritten');
      const line = a.events.find((x) => x.kind === 'handed_over');
      assert.deepEqual([line.detail.from, line.detail.why, line.detail.changes.owner, line.account_email], ['Asha Rao', 'Asha leaves on Friday', ['Asha Rao', 'Meena'], o.email]);
      assert.deepEqual(line.detail.handed.map((x) => x.kind).sort(), ['drills', 'findings', 'incidents']);
      const meena = (await O('GET', '/people')).body.people.find((x) => x.name === 'Meena');
      assert.equal(meena.count, 8, 'she now follows up the incident, the change and the drill too');
      assert.equal((await VI('GET', '')).body.code, 'FORMER_MEMBER');
      assert.equal((await O('GET', '/people/' + id)).status, 404);
      assert.equal((await O('POST', '/people/handover', { from: 'Asha Rao', done_by: 'x', reason: 'y', to: { owner: 'Z' } })).body.code, 'STATE_CHANGED');
      assert.deepEqual((await O('GET', '/trust')).body.problems, []);
    });

    await t.test('the sign-off of who has access', async () => {
      const first = (await PA('GET', '/team/access-reviews')).body;
      assert.deepEqual([first.last_on, first.next_on, first.people, first.reviews], [null, null, null, []], 'only an Admin sees when each one last wrote');
      const now = (await O('GET', '/team/access-reviews')).body, keep = now.people.map((x) => ({ id: x.id, level: x.level, did: 'Keep' }));
      assert.deepEqual(now.people.map((x) => [x.email, x.level, !!x.last_wrote_at]), [[o.email, 'Admin', true], [p.email, 'Approver', true], [e.email, 'Editor', true]]);
      const sign = (people, C = O) => C('POST', '/team/access-reviews', { people, signed_by: 'Own', note: 'First quarter' });
      const but = (who, x) => keep.map((k) => (k.id === who.id ? { ...k, ...x } : k));
      assert.equal((await sign(keep, PA)).status, 403);
      assert.equal((await sign(keep.slice(1))).body.code, 'STATE_CHANGED', 'everyone must be on it');
      assert.equal((await sign(but(e, { level: 'Admin' }))).body.code, 'STATE_CHANGED');
      assert.equal((await sign(but(o, { did: 'Remove' }))).status, 400);
      assert.equal((await sign(but(e, { did: 'Change level', to: 'Editor' }))).status, 400);
      await O('PUT', '/team/two-people', { on: true });
      assert.equal((await sign(but(p, { did: 'Remove' }))).status, 409, 'the last second person stays while the rule is on');
      assert.equal((await O('PATCH', `/team/members/${p.id}`, { access: 'Viewer' })).status, 409, 'and is not lowered either');
      assert.equal((await O('GET', '/team/access-reviews')).body.reviews.length, 0, 'a refused sign-off leaves nothing');
      const done = await sign(keep.map((k) => (k.id === e.id ? { ...k, did: 'Remove' } : k.id === p.id ? { ...k, did: 'Change level', to: 'Admin' } : k)));
      assert.equal(done.status, 201, JSON.stringify(done.body));
      assert.deepEqual(done.body.reviews[0].people.map((x) => [x.email, x.level, x.did, x.level_after]), [[o.email, 'Admin', 'Keep', 'Admin'], [p.email, 'Approver', 'Change level', 'Admin'], [e.email, 'Editor', 'Remove', null]]);
      assert.ok(done.body.next_on > done.body.last_on && !done.body.overdue);
      assert.deepEqual((await O('GET', '/team')).body.members.map((x) => x.access), ['Admin']);
      assert.equal((await E('GET', '')).body.code, 'FORMER_MEMBER');
      await assert.rejects(pool.query(`UPDATE mi_access_reviews SET signed_by = 'x' WHERE user_id = $1`, [o.id]), 'a sign-off cannot be rewritten');
      assert.deepEqual((await O('GET', '/trust')).body.problems, []);
    });
  } finally {
    await srv.stop();
    for (const u of [e, p, v, o]) await deleteTenant(pool, u.id);
  }
});

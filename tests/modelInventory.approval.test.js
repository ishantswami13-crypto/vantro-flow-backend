// FILE: tests/modelInventory.approval.test.js
// An approval to go live stays true: it keeps what the model was, says when the
// model has changed, and is never wider than what was asked or proven.
//
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.approval.test.js
// The HTTP part skips (never passes silently) without a database.

const test = require('node:test');
const assert = require('node:assert/strict');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');
const { getPool } = require('../lib/db/pg');
const P = require('../lib/domain/modelInventory/proof');
const L = require('../lib/domain/modelInventory/logic');
const { empty } = require('../lib/domain/modelInventory/lifecycle');
const { DEFAULT_SETTINGS } = require('../lib/domain/modelInventory/catalog');

test('a live model that is no longer what was approved says so, field by field', () => {
  const m = { name: 'M', kind: 'Model', status: 'Live', version: '1.0', model_type: 'Statistical', intended_use: 'Personal loans' };
  const now = (x, record = L.whatIs(m)) => L.computeModel(x, { goLive: P.goLive([{ step: 'Approved', to_status: 'Live', record }]) });
  assert.deepEqual([now(m).go_live.changed, now(m).attention.includes('Changed since approval')], [[], false]);
  const other = now({ ...m, version: '2.0', intended_use: null, owner: 'New owner' });
  assert.deepEqual(other.go_live.changed, [{ field: 'version', label: 'Version', from: '1.0', to: '2.0' }, { field: 'intended_use', label: 'Intended use, and what it must not be used for', from: 'Personal loans', to: null }]);
  assert.ok(other.attention.includes('Changed since approval'));
  assert.deepEqual(now({ ...m, version: '2.0' }, null).go_live.changed, [], 'an old line claims nothing');
  assert.deepEqual([now({ ...m, version: '2.0', status: 'Suspended' }).go_live.changed, now({ ...m, kind: 'Rule' }).go_live.changed], [[], []]);
  assert.equal(L.computeModel(m).go_live, undefined, 'where approvals were not read, nothing is said');
});

test('less than was asked is allowed, more is not', () => {
  const live = { to_status: 'Live', ends_on: null }, exc = { to_status: 'Live with exception', ends_on: '2027-03-31' };
  const w = (to, ends_on, ask) => P.wider({ to, ends_on }, ask);
  assert.deepEqual([w('Live', null, live), w('Live with exception', '2030-01-01', live), w('Live', null, exc), w('Live with exception', '2027-04-01', exc), w('Live with exception', '2027-03-01', exc), w('Live with exception', '2027-03-31', exc)], [false, false, true, true, false, false]);
});

test('who took part is told only where the record says it', () => {
  const run = (...rows) => P.readLines(rows).at(-1), a = { step: 'Approved', account_email: 'a', record: { accounts: { scored: 'b', tier: 'a' } } };
  assert.deepEqual([run(a).same_person, run(a).same.tier], [false, true]);
  assert.equal(run({ ...a, record: { accounts: { scored: 'a' } } }).same_person, true);
  assert.equal(run({ step: 'Asked', account_email: 'a' }, a).same_person, true);
  assert.equal(run({ ...a, record: null }).same_person, null);
  assert.deepEqual([{ needs_committee: 'x' }, { needs_committee: 'x', committee: 'C' }, { needs_committee: 'x', committee: 'C', committee_on: '2026-12-01' }, {}].map((record) => run({ ...a, record }).committee_missing), [true, true, false, false]);
});

test('what an approval needs first', () => {
  const today = '2026-12-26', v = (x) => ({ id: '1', finished_on: '2026-06-01', outcome: 'Fit for use', ...x });
  const look = (m, validations = []) => P.beforeLive({ tier: 'High', tier_approved: true, go_live: { ask: null }, scores: null, ...m, life: { ...empty(), validations } }, DEFAULT_SETTINGS, today);
  assert.deepEqual([look({ tier: 'Not scored', tier_approved: false }).tier.length, look({ tier_approved: false }).tier.length, look({}).tier.length], [1, 1, 0]);
  assert.deepEqual([look({}).Live, look({}, [v()]).Live], [['No validation is on record.'], []]);
  assert.match(look({ last_validated_on: '2026-06-01' }).Live[0], /not who did it/, 'a typed date is not a validation');
  assert.match(look({}, [v({ outcome: 'Not fit for use' })]).Live[0], /not fit for use/);
  assert.match(look({}, [v({ finished_on: '2025-06-01' })]).Live[0], /was due on 1 Jun 2026/);
  assert.deepEqual(Object.values(look({ model_type: 'Generative AI' }).committee), ['It is a High risk model.', 'It is an exception.']);
});

const ready = !!process.env.DATABASE_URL && !!process.env.JWT_SECRET;
test('over HTTP: an approval that stays true', { skip: ready ? false : 'needs DATABASE_URL and JWT_SECRET' }, async (t) => {
  assert.equal((await dbReady()).ok, true);
  const pool = getPool(), srv = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true' });
  const people = [];
  for (const n of ['apa', 'ape', 'app']) people.push(await createTenant(pool, n));
  const [a, ed, ap] = people;
  const [A, E, AP] = people.map((u) => async (method, url, body) => {
    const res = await fetch(`${srv.base}/api/model-inventory${url}`, { method, headers: { Authorization: `Bearer ${tokenFor(u)}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: res.status, body: /json/.test(res.headers.get('content-type') || '') ? await res.json() : null };
  });
  const today = L.todayIST(), soon = L.addMonths(today, 1), later = L.addMonths(today, 3), EXC = 'Live with exception', controls = 'An officer reads each result';
  const add = async (ref, extra) => (await E('POST', '/models', { model_ref: ref, name: `Model ${ref}`, kind: 'Model', status: 'Proposed', version: '1.0', model_type: 'Statistical', intended_use: 'Personal loans', ...extra })).body.model.id;
  const tier = async (id, by = E) => { await by('PUT', `/models/${id}/scores`, { scores: Array(11).fill(1), scored_by: 'Analyst' }); await A('POST', `/models/${id}/tier-decision`, { action: 'approve', decided_by: 'CRO', reason: 'Agreed', seen: { score: 0, tier: 'Low' } }); };
  const validate = (id, outcome = 'Fit for use') => E('POST', `/models/${id}/validations`, { reason: 'Before going live', finished_on: today, validator: 'V', independent: true, outcome, summary: 'Read' });
  const go = async (who, id, x) => { const d = (await who('GET', `/models/${id}`)).body, to = x?.to || 'Live'; return who('POST', `/models/${id}/go-live`, { step: 'approve', to, done_by: 'Asha', committee_later: true, reason: 'Read it', seen: d.open_if_live[to], seen_record: d.before_live.seen, ...x }); };
  const ask = (id, x) => E('POST', `/models/${id}/go-live`, { step: 'ask', to: 'Live', done_by: 'Ed', reason: 'Ready', ...x });
  try {
    for (const [u, access] of [[ed, 'Editor'], [ap, 'Approver']]) await pool.query(`INSERT INTO mi_members (member_id, user_id, access) VALUES ($1, $2, $3)`, [u.id, a.id, access]);

    await t.test('the tier and the validation come first, and an exception needs controls', async () => {
      const id = await add('N-1');
      assert.equal((await ask(id)).status, 201, 'asking is always possible');
      for (const x of [{}, { to: EXC, ends_on: soon, controls, not_as_asked: true }]) assert.equal((await go(AP, id, x)).body.code, 'NOT_READY');
      await tier(id);
      const no = await go(AP, id);
      assert.deepEqual([no.status, no.body.code], [409, 'NOT_READY']);
      assert.match(no.body.error, /No validation is on record/);
      assert.equal((await go(AP, id, { to: EXC, ends_on: soon, controls })).body.code, 'NOT_AS_ASKED');
      const r = await go(AP, id, { to: EXC, ends_on: soon, controls, not_as_asked: true }), x = r.body.model.go_live.approval;
      assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.deepEqual([x.record.controls, x.record.asked.to, x.record.needs_committee, x.committee_missing, x.same_person], [controls, 'Live', 'It is an exception.', true, false]);
      assert.equal(r.body.model.approver, 'Asha', 'the record gets its approver');
      await validate(id, 'Not fit for use');
      assert.equal((await go(AP, id)).body.code, 'NOT_READY');
      await validate(id);
      assert.equal((await go(AP, id)).status, 201);
    });

    await t.test('a wider approval has to be asked for again', async () => {
      const id = await add('W-1');
      await tier(id); await validate(id);
      await ask(id, { to: EXC, ends_on: soon, controls: 'By hand' });
      assert.equal((await go(AP, id)).body.code, 'WIDER_THAN_ASKED');
      assert.equal((await go(AP, id, { to: EXC, ends_on: later, controls, not_as_asked: true })).body.code, 'WIDER_THAN_ASKED');
      assert.equal((await go(AP, id, { done_by: 'Board Risk Committee', to: EXC, ends_on: soon, controls })).body.field, 'done_by');
      assert.equal((await go(AP, id, { committee_on: today, to: EXC, ends_on: soon, controls })).body.field, 'committee');
      const r = await go(AP, id, { to: EXC, ends_on: soon, controls, committee: 'Model risk committee', committee_on: today, committee_minute: '14' });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.deepEqual([r.body.model.go_live.approval.committee_missing, r.body.model.go_live.approval.record.committee_minute, r.body.model.approver], [false, '14', 'Model risk committee']);
      assert.deepEqual(r.body.model.go_live.history.map((h) => h.step), ['Asked', 'Approved']);
    });

    await t.test('a change between asking, approving and use is told', async () => {
      const id = await add('C-1');
      await tier(id, AP); await validate(id); await ask(id);
      const page = (await AP('GET', `/models/${id}`)).body;
      assert.equal((await E('PATCH', `/models/${id}`, { version: '2.0', intended_use: 'All loans' })).status, 200);
      const stale = await go(AP, id, { seen: page.open_if_live.Live, seen_record: page.before_live.seen });
      assert.deepEqual([stale.status, stale.body.code], [409, 'STATE_CHANGED']);
      assert.deepEqual((await AP('GET', `/models/${id}`)).body.model.go_live.ask.changed.map((c) => [c.field, c.from, c.to]), [['version', '1.0', '2.0'], ['intended_use', 'Personal loans', 'All loans']]);
      let r = await go(AP, id);
      assert.deepEqual([r.status, r.body.model.go_live.changed, r.body.model.go_live.approval.same_person], [201, [], true], 'the approver had scored it');
      assert.equal((await go(AP, id)).status, 409, 'already approved');
      r = await E('PATCH', `/models/${id}`, { model_type: 'Generative AI' });
      assert.ok(r.body.model.attention.includes('Changed since approval'));
      assert.deepEqual(r.body.model.go_live.changed, [{ field: 'model_type', label: 'Type of model', from: 'Statistical', to: 'Generative AI' }]);
      const listed = (await A('GET', '')).body.models.find((m) => m.id === id);
      assert.deepEqual([listed.go_live.changed.length, listed.go_live.history], [1, undefined]);
      assert.deepEqual((await E('PATCH', `/models/${id}`, { model_type: 'Statistical' })).body.model.go_live.changed, [], 'changing it back clears it');
      await E('PATCH', `/models/${id}`, { version: '3.0' });
      r = await go(AP, id);
      assert.deepEqual([r.status, r.body.model.go_live.changed], [201, []], 'and it can be approved again as it is');
      assert.match((await A('GET', '/gaps/go_live/proof')).body.items.find((i) => i.model.id === id).claim, /Approved to go live/);
      assert.deepEqual((await A('GET', '/trust')).body.problems, []);
    });
  } finally {
    for (const u of people) await deleteTenant(pool, u.id);
    await srv.stop?.();
    await pool.end();
  }
});

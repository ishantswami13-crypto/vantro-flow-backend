// FILE: tests/modelInventory.kind.test.js
// "Is this a model?" (paragraph 7(3)): the questions, what they point to, and
// the decision a person signs.
//
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.kind.test.js
// The HTTP part skips (never passes silently) without a database.

const test = require('node:test');
const assert = require('node:assert/strict');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');
const { getPool } = require('../lib/db/pg');
const K = require('../lib/domain/modelInventory/kindCheck');
const P = require('../lib/domain/modelInventory/proof');

const answers = (s) => Object.fromEntries(K.QUESTIONS.map((q, i) => [q.key, { y: 'yes', n: 'no', u: 'unsure' }[s[i]]]));
// Order: estimates, method, past_data, shifts, fixed, decision, harm.
const SCORE = answers('yyyynyy'), LIMIT = answers('nnnnyyy');

test('the answers point one way only when they agree', () => {
  assert.ok(K.QUESTIONS.length >= 6 && K.QUESTIONS.length <= 8);
  const all = (n) => (n ? all(n - 1).flatMap((s) => ['y', 'n', 'u'].map((c) => s + c)) : ['']);
  for (const s of all(7)) {
    const [estimates, method, past, shifts, fixed] = s, r = K.suggest(answers(s)), sign = [estimates, method, past, shifts];
    if (r.suggested === 'Rule') assert.ok(sign.every((x) => x === 'n') && fixed === 'y', s);
    if (r.suggested === 'Model') assert.ok(sign.includes('y') && fixed !== 'y', s);
    assert.equal(r.controls.length > 0, s.slice(5) !== 'nn', s);
    assert.ok(r.reasons.length && r.reasons.every((x) => /^[A-Z].*[.]$/.test(x)), s);
  }
  const say = (s) => K.suggest(answers(s));
  assert.deepEqual([say('yyyynyy').suggested, say('ynnnnnn').suggested, say('nnnnyyy').suggested, say('nnnnynn').suggested, say('nyynyyy').suggested, say('nnnunnn').suggested, say('nnynnnn').suggested], ['Model', 'Model', 'Rule', 'Rule', 'Unsure', 'Unsure', 'Unsure']);
  assert.match(say('nyynyyy').reasons[0], /do not fit together/);
  assert.ok(say('nnnnyyn').controls.length >= 3);
  assert.deepEqual(say('nnnnynn').controls, [], 'a rule that does not matter needs none');
});

test('what a person signs', () => {
  const b = { answers: LIMIT, chosen: 'Rule', reason: 'It is a fixed age limit.', decided_by: 'Asha' }, field = (x) => K.kindCheck({ ...b, ...x }).field;
  assert.equal(K.kindCheck(b).value.suggested, 'Rule');
  assert.deepEqual([field({ reason: ' ' }), field({ decided_by: '' }), field({ chosen: 'constructor' }), field({ answers: null }), field({ answers: { ...LIMIT, harm: 'maybe' } })], ['reason', 'decided_by', 'chosen', 'estimates', 'harm']);
  // Choosing something else needs a reason of its own, not the one written for the suggestion.
  assert.equal(field({ chosen: 'Model', reason: K.suggest(LIMIT).reasons.join(' ') }), 'reason');
  assert.equal(K.kindCheck({ ...b, chosen: 'Model', reason: 'The limit is refitted each year.' }).value.chosen, 'Model');
});

test('an old answer never stands in for the present record', () => {
  const m = { id: '1', name: 'Age limit', model_ref: 'A', kind: 'Rule', kind_reason: 'Fixed.', kind_check: { answers: LIMIT, suggested: 'Rule', chosen: 'Rule', reason: 'Fixed.', decided_by: 'Asha' } };
  const claim = (x) => P.behind('model_or_rule', [x])[0].claim;
  assert.match(claim(m), /^A fixed rule: Fixed\. The answers: .*Is it only a fixed limit.*\? Yes\./);
  assert.doesNotMatch(claim(m), /changed after/);
  assert.match(claim({ ...m, kind: 'Model' }), /The record was changed after this\.$/);
  assert.match(claim({ ...m, kind_check: null }), /The questions were not answered in Halvor/);
  assert.deepEqual(P.behind('model_or_rule', [{ ...m, kind_reason: null, kind_check: null }]), []);
});

const ready = !!process.env.DATABASE_URL && !!process.env.JWT_SECRET;
test('over HTTP: from the answers to the record', { skip: ready ? false : 'needs DATABASE_URL and JWT_SECRET' }, async (t) => {
  assert.equal((await dbReady()).ok, true);
  const pool = getPool(), srv = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true' });
  const people = [];
  for (const n of ['kda', 'kdb', 'kde', 'kdv']) people.push(await createTenant(pool, n));
  const [a, b, ed, vi] = people;
  const [A, B, E, VI] = people.map((u) => async (method, url, body) => {
    const res = await fetch(`${srv.base}/api/model-inventory${url}`, { method, headers: { Authorization: `Bearer ${tokenFor(u)}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: res.status, body: await res.json().catch(() => null) };
  });
  const rule = { answers: LIMIT, chosen: 'Rule', reason: 'A fixed age limit.', decided_by: 'Asha' };
  try {
    for (const [u, access] of [[ed, 'Editor'], [vi, 'Viewer']]) await pool.query(`INSERT INTO mi_members (member_id, user_id, access) VALUES ($1, $2, $3)`, [u.id, a.id, access]);

    await t.test('the suggestion saves nothing and is open to all', async () => {
      const r = await VI('POST', '/kind-suggestion', { answers: SCORE });
      assert.deepEqual([r.status, r.body.suggested], [200, 'Model']);
      assert.equal((await VI('POST', '/kind-suggestion', { answers: {} })).status, 400);
      assert.equal((await pool.query(`SELECT 1 FROM mi_kind_checks WHERE user_id = $1`, [a.id])).rowCount, 0);
    });

    await t.test('answers on the add form are saved with the entry', async () => {
      const bad = await E('POST', '/models', { model_ref: 'K-0', name: 'Half', kind_check: { ...rule, reason: '' } });
      assert.deepEqual([bad.status, bad.body.field], [400, 'reason']);
      assert.equal((await A('GET', '/')).body.models.length, 0, 'nothing is added when the answers are not complete');
      // The two fields come from what was signed, not from what else the form sent.
      const r = await E('POST', '/models', { model_ref: 'K-1', name: 'Age limit', kind: 'Model', status: 'Live', kind_check: rule }), m = r.body.model;
      assert.deepEqual([r.status, m.kind, m.kind_reason, m.status, m.kind_check.chosen, m.kind_check.account_email], [201, 'Rule', 'A fixed age limit.', 'Live', 'Rule', ed.email]);
      const list = (await A('GET', '/')).body;
      assert.equal('kind_check' in list.models[0], false);
      assert.equal((await A('GET', `/models/${m.id}`)).body.lists.kindQuestions.length, K.QUESTIONS.length);
      assert.equal((await A('DELETE', `/models/${m.id}`)).status, 409, 'a signed decision is not deleted');
    });

    await t.test('on the model page: record, history, proof and who may', async () => {
      const id = (await E('POST', '/models', { model_ref: 'K-2', name: 'Loan score', kind: 'Unsure' })).body.model.id, url = `/models/${id}/kind-checks`;
      const model = { answers: SCORE, chosen: 'Model', reason: 'It estimates default.', decided_by: 'Asha' };
      assert.equal((await VI('POST', url, model)).status, 403);
      assert.equal((await B('POST', url, model)).status, 404);
      const r = await E('POST', url, model);
      assert.deepEqual([r.status, r.body.model.kind, r.body.model.kind_reason], [201, 'Model', 'It estimates default.']);
      const e = r.body.events.find((x) => x.kind === 'kind_check');
      assert.deepEqual([e.detail.by, e.detail.suggested, e.detail.changes.kind], ['Asha', 'Model', ['Unsure', 'Model']]);

      let p = (await VI('GET', `/models/${id}/points/model_or_rule/proof`)).body.items;
      assert.equal(p.length, 1);
      assert.deepEqual([p[0].by, p[0].account], ['Asha', ed.email]);
      assert.match(p[0].claim, /^A model: It estimates default\. The answers:/);
      await E('PATCH', `/models/${id}`, { kind_reason: 'Written again.' });
      p = (await VI('GET', `/models/${id}/points/model_or_rule/proof`)).body.items;
      assert.equal(p.length, 2);
      assert.match(p[0].claim, /The record was changed after this/);
      assert.match(p[1].claim, /Written again/);

      const gap = (await VI('GET', '/gaps/model_or_rule/proof')).body.items;
      assert.deepEqual(gap.map((x) => x.model.model_ref).sort(), ['K-1', 'K-2'], 'fixed rules are part of this one');
      assert.deepEqual((await VI('GET', '/gaps/validate/proof')).body.items, []);
    });

    await t.test('the rules about live models still hold, and a refusal leaves no line', async () => {
      const id = (await A('POST', '/models', { model_ref: 'K-3', name: 'Live score', kind: 'Model', status: 'Live' })).body.model.id;
      await pool.query(`INSERT INTO mi_go_live (user_id, model_id, step, to_status, reason, done_by) VALUES ($1, $2, 'Approved', 'Live', 'Read it', 'Head')`, [a.id, id]);
      const r = await E('POST', `/models/${id}/kind-checks`, rule);
      assert.deepEqual([r.status, r.body.code], [409, 'NEEDS_APPROVAL']);
      assert.equal((await A('GET', `/models/${id}`)).body.model.kind_check, null);
      await assert.rejects(pool.query(`UPDATE mi_kind_checks SET chosen = 'Model' WHERE user_id = $1`, [a.id]), /cannot be changed/);
      assert.deepEqual((await A('GET', '/trust')).body.problems, []);
    });
  } finally {
    for (const p of people) await deleteTenant(pool, p.id);
    await srv.stop?.();
    await pool.end();
  }
});

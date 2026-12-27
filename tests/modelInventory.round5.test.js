// FILE: tests/modelInventory.round5.test.js
// What the fifth round of testers got past, or were told wrongly: a replay that
// named causes that were not there, a file in another unit, an exception that
// could not be approved with thirty others, a live model called a fixed rule,
// and a committee that never decided.
//
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.round5.test.js
// The HTTP part skips (never passes silently) without a database.

const test = require('node:test');
const assert = require('node:assert/strict');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');
const { getPool } = require('../lib/db/pg');
const M = require('./helpers/madeUpLender');
const L = require('../lib/domain/modelInventory/logic');
const LC = require('../lib/domain/modelInventory/lifecycle');
const { facts } = require('../lib/domain/modelInventory/standing');
const { steps } = require('../lib/domain/modelInventory/nextSteps');
const { openCases } = require('../lib/domain/modelInventory/deep/caseFile');
const { checkCard } = require('../lib/domain/modelInventory/deep/card');
const replay = require('../lib/domain/modelInventory/deep/replay');
const { documentText } = require('../lib/domain/modelInventory/documentText');

const today = L.todayIST(), day = (n) => new Date(Date.parse(today) + n * 864e5).toISOString().slice(0, 10);
const card = checkCard({ ...M.CARD, characteristics: M.CARD.characteristics.map((c) => (c.column !== 'residence' ? c : { column: 'residence', bins: [{ missing: true, points: 6 }, { in: ['Owned'], points: 26 }, { in: ['Family', 'Rented'], points: 10 }, { points: 0 }] })) }).value;
/** A clean file of the made-up lender for this card, then `change` puts something in. */
function file(change = () => {}, o = {}) {
  const l = M.lender({ n: 3000, ...o });
  l.rows.forEach((r, i) => { r.score += { Family: -8, Rented: 6 }[r.residence] || 0; change(r, i); });
  return M.toCsv(l.rows, l.cols);
}
const run = (live, o = {}) => { const r = replay.run({ live }, { ...M.REPLAY, card, ...o }); assert.equal(r.error, undefined, r.error); return r; };
const rules = (r) => r.result.data.rules.map((x) => x.where);

test('replay: chance never becomes a cause', () => {
  assert.equal(run(file()).state, 'Within');
  for (let seed = 1; seed <= 24; seed++) {
    const R = M.dice(seed + 500), share = [0.05, 0.3, 0.5, 0.8][seed % 4], r = run(file((x) => { if (R() < share) x.score += 10; }, { seed, n: 1500 }));
    assert.deepEqual(rules(r), [], `seed ${seed}`);
    assert.match(r.result.headline, /No simple rule explains it/);
    assert.equal(replay.findings(r, {}).length, 1, 'one finding: the differences themselves');
  }
});

test('replay: one value of a list, alone or in one channel, and two faults on the same loans', () => {
  assert.deepEqual(rules(run(file((r) => { if (r.residence === 'Rented') r.score += 20; }))), ['residence is Rented']);
  assert.deepEqual(rules(run(file((r) => { if (r.residence === 'Rented' && r.channel === 'Dealer') r.score += 20; }))), ['residence is Rented and channel is Dealer']);
  const two = run(file((r) => { if (r.applied_on >= '2026-06-01') r.score += 10; }, { blankFrom: '2026-04-01' }));
  assert.deepEqual(rules(two).sort(), ['bureau_score is blank', 'every loan']);
  assert.deepEqual([two.result.data.unexplained, two.result.data.rules.every((x) => x.second.agrees !== false)], [0, true]);
  const r = M.dice(3), half = run(file((x) => { if (r() < 0.5) x.score += 9; if (x.residence === 'Owned' && x.applied_on > '2026-08-20') x.score -= 40; }));
  assert.ok(!/When residence/.test(half.result.headline), 'a rule for a few loans does not lead the page');
});

test('replay: each code that may mean blank, and each odd unit, is asked and printed', () => {
  const coded = file((r) => { if (r.bureau_score === '') r.bureau_score = '-1'; });
  const ask = (o) => replay.run({ live: coded }, { ...M.REPLAY, card, ...o });
  assert.deepEqual(ask({}).ask.column, 'bureau_score');
  assert.ok(ask({ blanks: { bureau_score: [] } }).ask, 'no tick is not an answer');
  const yes = ask({ blanks: { bureau_score: ['-1'] } }), no = ask({ not_blank: { bureau_score: ['-1'] } });
  assert.deepEqual([yes.state, no.state], ['Within', 'Over']);
  assert.match(yes.result.points.join(' '), /Answered before the run: -1 in "bureau_score" means blank \(\d+ rows\)/);
  assert.match(no.result.points.join(' '), /-1 in "bureau_score" is a real value/);

  const whole = file((r) => { if (r.foir !== '') r.foir = Math.round(r.foir * 100000) / 1000; }), [u] = replay.look({ live: whole }, { card }).units;
  assert.deepEqual([u.column, u.factor], ['foir', 0.01]);
  assert.match(replay.run({ live: whole }, { ...M.REPLAY, card }).error, /"foir" is around/);
  const right = run(whole, { units: { foir: 0.01 } });
  assert.equal(right.state, 'Within', right.result.headline);
  assert.match(right.result.points.join(' '), /"foir" was divided by 100/);
  assert.equal(run(whole, { units: { foir: 'same' } }).state, 'Over');
  assert.deepEqual(replay.look({ live: file() }, { card }).units, []);
});

test('replay: a rule that a person has in mind is confirmed or turned down', () => {
  const live = file((r) => { if (r.residence === 'Rented' && r.applied_on >= '2026-05-01') r.score += 20; }), say = (rule) => replay.run({ live }, { ...M.REPLAY, card, rule });
  const q = say({ column: 'residence', row: '2', value: 'rented', since: '2026-05-01' }).result;
  assert.match(q.points[0], /The rule you asked about: residence is Rented since 01-05-2026\. .*The rule fits.*20 points too high.*Of the other [\d,]+, 0 differ.*second check agrees/);
  assert.equal(say({ column: 'residence', row: 1 }).result.data.asked.fits, false);
  assert.match(say({ column: 'residence', row: 1 }).result.points[0], /right for all of them/);
  assert.equal(say({ column: 'residence', row: 2 }).result.data.asked.fits, false, 'the row as a whole is not the cause');
  for (const bad of [{ column: 'residence' }, { column: 'none', row: 1 }, { column: 'residence', row: 2, value: 'Tent' }, { column: 'residence', row: 1, since: 'May' }]) assert.match(say(bad).error, /^The rule to check/, JSON.stringify(bad));
});

test('a title above the headings is left out and said; a heading is never taken for one', () => {
  const t = openCases(Buffer.from('Live scores, January to March\r\n\r\nid,score,city,x\r\n1,5,"Pune, MH",2\r\n'));
  assert.deepEqual([t.error, t.headings, t.count, t.skipped], [undefined, ['id', 'score', 'city', 'x'], 1, 2]);
  const plain = openCases(Buffer.from('id,city\n1,"Pune, MH, India, Asia, Earth"\n2,Agra\n'));
  assert.deepEqual([plain.headings, plain.count, plain.skipped], [['id', 'city'], 2, 0]);
});

const model = (id, over = {}) => { const m = { id, name: `Score ${id}`, model_ref: id, kind: 'Model', status: 'Live', scores: Array(11).fill(1), ...over }, life = LC.empty(); return { ...m, life, go_live: {}, proofs: [], claims: {}, ...L.computeModel(m, { life, today }) }; };
test('the page for the managing director: exceptions, limits, who and by when', () => {
  const models = [model('A', { name: 'Scorecard', business_area: 'Personal loan', status: 'Live with exception', exception_ends_on: day(-2) }), model('B', { name: 'Scorecard', business_area: 'Two wheeler', status: 'Live with exception', exception_ends_on: day(12) })];
  const said = facts({ models, summary: L.summarise(models), gaps: [], policy: null, today }).map(([t]) => t).join('\n');
  assert.match(said, /2 models run under an exception. For 1 the end date has passed. The next one ends on/);
  assert.match(said, /Over our own limits: .*validation missing or overdue, 100% against/);
  const list = steps({ models, gaps: [{ key: 'policy', owner: 'Meera', due_on: day(30) }] }), policy = list.find((s) => s.key === 'policy'), ended = list.find((s) => s.key === 'ended');
  assert.deepEqual([policy.who, policy.due, ended.due], ['Meera', day(30), day(-2)]);
  assert.deepEqual(ended.models.map((m) => m.name), ['Scorecard (A, Personal loan)'], 'two models with one name are told apart');
});

const ready = dbReady() && !!process.env.JWT_SECRET;
test('over HTTP', { skip: ready ? false : 'needs DATABASE_URL and JWT_SECRET' }, async (t) => {
  const pool = getPool(), srv = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true' });
  const [owner, ed, app] = await Promise.all(['r5-own', 'r5-ed', 'r5-app'].map((n) => createTenant(pool, n)));
  const as = (u) => async (method, url, body, file2) => {
    const headers = { Authorization: `Bearer ${tokenFor(u)}` };
    let sent;
    if (file2) { sent = new FormData(); for (const [k, v] of Object.entries(body)) sent.set(k, typeof v === 'object' ? JSON.stringify(v) : v); sent.append('files', new Blob([file2]), 'x.csv'); } else { headers['Content-Type'] = 'application/json'; sent = body && JSON.stringify(body); }
    const res = await fetch(`${srv.base}/api/model-inventory${url}`, { method, headers, body: sent }), buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, buf, body: /json/.test(res.headers.get('content-type') || '') ? JSON.parse(buf) : null };
  };
  const [O, E, A] = [owner, ed, app].map(as), get = async (id) => (await O('GET', `/models/${id}`)).body.model;
  const add = async (ref, over = {}) => { const r = await O('POST', '/models', { model_ref: ref, name: `${ref} score`, status: 'Live', kind: 'Model', kind_reason: 'It is estimated from data.', commissioned_on: day(-700), ...over }); assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body.model.id; };
  const tier = async (id, level) => { await E('PUT', `/models/${id}/scores`, { scores: Array(11).fill(level), scored_by: 'Ed' }); const c = (await get(id)).calc; const r = await A('POST', `/models/${id}/tier-decision`, { action: 'approve', decided_by: 'Ravi', reason: 'Agreed on the score', seen: { score: c.score, tier: c.tier } }); assert.ok(r.status < 300, JSON.stringify(r.body)); };
  let r;
  try {
    for (const [u, access] of [[ed, 'Editor'], [app, 'Approver']]) await pool.query(`INSERT INTO mi_members (member_id, user_id, access) VALUES ($1, $2, $3)`, [u.id, owner.id, access]);
    const one = await add('C-1'), two = await add('C-2'), three = await add('C-3', { kind: 'Unsure', kind_reason: null }), idle = await add('C-4', { status: 'In validation' });
    for (const id of [one, two]) await tier(id, 3);

    await t.test('an Editor alone cannot turn a live or scored model into a fixed rule', async () => {
      const rule = { kind: 'Rule', kind_reason: 'It is only a limit of the policy' };
      r = await E('PATCH', `/models/${one}`, rule);
      assert.deepEqual([r.status, r.body.field, (await get(one)).kind], [409, 'kind', 'Model']);
      await tier(idle, 3);
      assert.equal((await E('PATCH', `/models/${idle}`, rule)).status, 409, 'not live yet, and scored High');
      assert.equal((await A('PATCH', `/models/${idle}`, rule)).status, 200, 'an Approver may');
      assert.equal((await E('PATCH', `/models/${three}`, rule)).status, 200, 'an entry nobody had decided on is a correction');
      assert.equal((await A('PATCH', `/models/${three}`, { kind: 'Unsure' })).status, 200);
    });

    await t.test('many are marked as models at once, and nobody becomes the validator of their own model', async () => {
      r = await A('POST', '/bulk/fields', { ids: [three], set: { kind: 'Model', kind_reason: 'It estimates a chance from data' } });
      assert.deepEqual([r.status, (await get(three)).kind], [200, 'Model'], JSON.stringify(r.body));
      await E('PATCH', `/models/${one}`, { owner: 'Asha Rao' });
      r = await E('POST', '/bulk/fields', { ids: [one, two], set: { validator: 'asha rao', approver: 'Ravi' } });
      assert.deepEqual([r.body.changed, r.body.own], [2, 1], JSON.stringify(r.body));
      const a = await get(one), b = await get(two);
      assert.deepEqual([a.validator || null, a.approver, b.validator], [null, 'Ravi', 'asha rao']);
      r = await E('POST', '/bulk/fields', { ids: [two], set: { owner: 'Asha Rao', developer: 'Asha Rao' } });
      assert.deepEqual([r.body.changed, r.body.own, (await get(two)).owner || null], [0, 1, null], 'the other way round too');
    });

    await t.test('exceptions are approved together, each until the day that was asked for', async () => {
      const to = 'Live with exception', ends = { [one]: day(80), [two]: day(150) }, ids = [one, two], why = { reason: 'They ran before Halvor came', controls: 'A person checks each refusal' };
      for (const id of ids) assert.equal((await E('POST', `/models/${id}/go-live`, { step: 'ask', to, ends_on: ends[id], done_by: 'Ed', ...why })).status, 201);
      const look = async (b) => (await A('POST', '/bulk/look', { what: 'approve', to, ids, ...b })).body.rows;
      assert.ok((await look({})).every((x) => x.ok && x.asked.ends_on === ends[x.id]), 'no date chosen yet is no reason to refuse');
      assert.deepEqual((await look({ ends_on: day(100) })).map((x) => x.code), ['WIDER_THAN_ASKED', 'NOT_AS_ASKED']);
      assert.deepEqual((await look({ ends_on: day(60), not_as_asked: true })).map((x) => x.ok), [true, true]);
      const rows = (await look({ as_asked: true })).map(({ id, seen, seen_record }) => ({ id, seen, seen_record })), send = (b) => A('POST', '/bulk/decide', { what: 'approve', to, as_asked: true, rows, done_by: 'Ravi', ...why, ...b });
      r = await send({ committee: 'Risk committee', committee_on: today });
      assert.deepEqual([r.status, r.body.code, r.body.field], [409, 'NEEDS_COMMITTEE', 'committee_minute']);
      assert.equal((await get(one)).go_live.approval, null, 'nothing was saved');
      r = await send({ committee_later: true });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      for (const id of ids) { const m = await get(id); assert.deepEqual([m.exception_ends_on, m.go_live.approval.committee_missing, m.go_live.approval.record.committee_later], [ends[id], true, true]); }
      const board = await O('POST', '/report', { prepared_by: 'Asha' }), found = await documentText(board.buf, 'x.pdf'), said = (found.text || found).replace(/\s+/g, ' ');
      assert.match(said, /2 live models need a committee decision that is not on record/);
    });

    await t.test('a deep test belongs to a validation and its report, and a newer run replaces what the older one suggested', async () => {
      assert.equal((await A('POST', `/models/${one}/scorecards`, { card, version: '3.2', approved_by: 'Risk committee', approved_on: '2025-11-03' }, 'x')).status, 400, 'a file that is no table');
      const fd = as(app); r = await fd('POST', `/models/${one}/scorecards`, { card, version: '3.2', approved_by: 'Risk committee', approved_on: '2025-11-03' });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      const bad = file((x) => { if (x.residence === 'Rented') x.score += 20; }), go = (label, live) => E('POST', `/models/${one}/deep/replay`, { label, data_to: '2026-09-27', run_by: 'Ed', options: M.REPLAY }, live);
      assert.equal((await go('First try', bad)).status, 201);
      r = await go('The same again', bad);
      assert.deepEqual([r.status, r.body.code], [409, 'SAME_RUN'], 'the same file with the same settings is no second test');
      const newer = file((x) => { if (x.residence === 'Rented') x.score += 20; }, { n: 2990 });
      const last = (await go('January to September', newer)).body.test, d = (await O('GET', `/models/${one}`)).body, mine = d.suggestions.filter((s) => s.source.deep_test_id);
      assert.deepEqual([...new Set(mine.map((s) => s.source.label))], ['January to September']);
      assert.deepEqual(d.deep_tests.map((x) => [x.title, x.label]), [['Score replay', 'January to September'], ['Score replay', 'First try']]);
      r = await E('POST', `/models/${one}/validations`, { outcome: 'Fit for use', reason: 'Before going live', finished_on: today, validator: 'Audit team', independent: true, summary: 'Every score was added up again', runs: [{ kind: 'deep', id: last.id }], runs_why: 'The points table on record is older than the live one' });
      assert.ok(r.status < 300, JSON.stringify(r.body));
      const v = r.body.model.life.validations[0].id, rep = (await O('GET', `/validations/${v}`)).body;
      assert.deepEqual([rep.runs[0].title, rep.runs[0].state, rep.lacks.some((x) => /test run/.test(x))], ['Score replay, January to September', 'Something was found', false]);
      assert.match(rep.runs[0].notes.join(' '), /When residence is Rented, the live score is 20 points too high/);
    });
    assert.deepEqual((await O('GET', '/trust')).body.problems ?? [], []);
  } finally {
    await srv.stop();
    for (const u of [ed, app, owner]) await deleteTenant(pool, u.id);
  }
});

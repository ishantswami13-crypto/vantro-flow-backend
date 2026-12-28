'use strict';
// FILE: tests/modelInventory.inspector.test.js
// What an inspector will ask about, and that the RBI check, "Each model" and
// both reports say the same and never more than the record holds.
//
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.inspector.test.js
// The HTTP part skips (never passes silently) without a database.

const test = require('node:test');
const assert = require('node:assert/strict');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');
const { getPool } = require('../lib/db/pg');
const C = require('../lib/domain/modelInventory/catalog');
const L = require('../lib/domain/modelInventory/logic');
const LC = require('../lib/domain/modelInventory/lifecycle');
const P = require('../lib/domain/modelInventory/proof');
const V = require('../lib/domain/modelInventory/validate');
const { evidence, trackedGaps } = require('../lib/domain/modelInventory/evidence');
const { pointsOf, pointsList } = require('../lib/domain/modelInventory/points');
const { inspector, tierApproval, ruleOff, sayOff } = require('../lib/domain/modelInventory/inspector');

const today = '2026-12-26';
const model = (ref, over = {}, life = {}, extra = {}) => {
  const m = { id: ref, model_ref: ref, name: ref, kind: 'Model', kind_reason: 'It scores people', status: 'Live', model_type: 'Statistical', source: 'In-house', proofs: [], claims: {}, ...over }, l = { ...LC.empty(), ...life };
  return { ...m, life: l, ...L.computeModel(m, { life: l, today, lastPass: m.last_switch_test_on || null, ...extra }) };
};
const look = (models, gapRows = [], more = {}) => {
  const summary = L.summarise(models), gaps = trackedGaps(gapRows, models, summary, today, more), e = evidence({ gaps, models, summary, today, ...more });
  return { gaps, e, row: (k) => e.rows.find((r) => r.key === k), totals: L.gapTotals(gaps, today) };
};
const at = (d, t = '06:00:00') => `${d}T${t}Z`;
const file = (about, ref_id = null) => ({ about, ref_id, file_name: 'a.pdf', taken_back: null });

test('nothing to ask about is an empty list', () => {
  assert.deepEqual(inspector({ models: [] }).items, []);
  assert.deepEqual(inspector({ models: [model('A')], events: [{ kind: 'team', detail: { did: 'second person rule on' }, created_at: at('2026-10-01') }], twoPeople: true }).items, [], 'the rule was on before anything was approved');
});

test('one sign-in or two is decided from the sign-ins, whatever the setting is now', () => {
  const scored = (who, on) => ({ kind: 'scored', model_id: 'A', account_email: who, created_at: at(on), detail: {} }), d = { model_id: 'A', action: 'Approved', tier_after: 'Low', decided_by: 'Asha', account_email: 'own@x.in', decided_on: '2026-12-10', created_at: at('2026-12-10') };
  assert.equal(tierApproval(d, [scored('own@x.in', '2026-12-09')]), 'same');
  assert.equal(tierApproval(d, [scored('own@x.in', '2026-12-08'), scored('two@x.in', '2026-12-09')]), 'two');
  assert.equal(tierApproval(d, [scored('own@x.in', '2026-12-11')]), 'unknown', 'a score given later says nothing about this approval');
  assert.equal(tierApproval({ ...d, action: 'Imported' }, []), 'file');

  const team = (did, on, t) => ({ kind: 'team', detail: { did: `second person rule ${did}` }, account_email: 'own@x.in', created_at: at(on, t) });
  const events = [team('on', '2026-12-01'), scored('own@x.in', '2026-12-09'), team('off', '2026-12-10', '05:00:00'), team('on', '2026-12-10', '07:30:00')];
  assert.deepEqual(ruleOff(events, true).map(sayOff), ['Off from the start until 1 Dec 2026.', 'Off on 10 Dec 2026, from 10:30 to 13:00.']);
  const m = model('A', { scores: Array(11).fill(1), scored_on: '2026-12-09', scored_by: 'Asha' }, {}, { decision: { ...d, scores: Array(11).fill(1), calc_tier: 'Low' } });
  const found = inspector({ models: [m], events, decisions: [d], twoPeople: true });
  assert.deepEqual(found.items.map((g) => [g.key, g.rows.length]), [['one_person', 1], ['rule_off', 1]]);
  const lines = look([m], [], { inspector: found }).row('tiering').lines.join(' ');
  assert.match(lines, /1 of 1 tiers approved by a named person\. 1 tier was approved by the same sign-in that gave the scores: A\./);
  assert.match(lines, /Off on 10 Dec 2026, from 10:30 to 13:00/);
  assert.doesNotMatch(lines, /cannot be the one/);
});

test('every kind of question is found once, with who and when', () => {
  const m = model('A', { claims: {} }, {
    validations: [{ id: 'v', finished_on: '2026-06-01', created_at: at('2026-12-20'), account_email: 'e@x.in', outcome: 'Fit for use' }],
    findings: [{ id: 'f1', title: 'Data gap', severity: 'High', status: 'Risk accepted', raised_on: '2026-12-20', created_at: at('2026-12-20'), closed_on: '2026-12-20', closed_by: 'Ravi', closing_note: 'Small book', closed_account: 'r@x.in' }, { id: 'f2', title: 'Typo', severity: 'Low', status: 'Fixed', raised_on: '2026-12-01', created_at: at('2026-12-01'), closed_on: '2026-12-20', closed_by: 'Ravi', closing_note: 'Done' }],
    changes: [{ id: 'c', status: 'Approved', size: 'Big', what: 'New data', account_email: 'e@x.in', decided_account: 'e@x.in', decided_by: 'E', decided_on: '2026-12-21' }],
  });
  m.go_live = { approval: { to_status: 'Live', created_at: at('2026-12-15'), account_email: 'a@x.in' }, changed: [{ field: 'vendor', label: 'Vendor', from: 'X', to: 'Y' }] };
  const line = (step, who, on, o = {}) => ({ model_id: 'A', step, to_status: 'Live', done_by: who, account_email: who, created_at: at(on), still_open: null, ...o });
  const found = inspector({
    models: [m], approvals: [line('Asked', 'a@x.in', '2026-12-14'), line('Approved', 'a@x.in', '2026-12-15', { still_open: ['No fallback'] })],
    withdrawals: [{ model_id: 'A', file_name: 'old.pdf', taken_by: 'Asha', reason: 'Wrong file', account_email: 'a@x.in', created_at: at('2026-12-22') }], twoPeople: false,
  });
  const by = Object.fromEntries(found.items.map((g) => [g.key, g.rows.map((r) => r.text)]));
  assert.deepEqual(Object.keys(by), ['one_person', 'rule_off', 'old_dates', 'taken_back', 'changed', 'open_points', 'same_day', 'accepted']);
  assert.deepEqual(by.one_person, ['Approved to go live by a@x.in, from a sign-in that asked for it.', 'Change approved by E, from the sign-in that asked for it: New data']);
  assert.deepEqual(by.rule_off, ['The rule was never on.']);
  assert.match(by.old_dates[0], /finished on 1 Jun 2026, but typed in on 20 Dec 2026, 202 days later/);
  assert.match(by.taken_back[0], /old\.pdf, taken back by Asha: Wrong file/);
  assert.equal(by.changed[0], 'Vendor: X became Y, after the approval of 15 Dec 2026.');
  assert.match(by.open_points[0], /while this was open: No fallback/);
  assert.equal(by.same_day.length, 1);
  assert.deepEqual([by.accepted.length, found.live], [1, ['A']]);
});

test('junk does not count as proof', () => {
  assert.match(P.fileType('a.txt', Buffer.from('  \n\t ')).error, /nothing to read/);
  assert.equal(P.fileType('a.txt', Buffer.from('ok')).type, 'text/plain');
  const say = (v, o) => V.text(v, 'The clause on audit rights', 300, o).error;
  assert.ok(say('x', { clause: true }) && say('.', { explain: true }) && say('- - -', { explain: true }));
  for (const [v, o] of [['7', { clause: true }], ['Annexure B', { clause: true }], ['', { clause: true }], ['Wrong file', { explain: true }], ['ठीक है जी', { explain: true }]]) assert.equal(say(v, o), undefined, v);
});

test('what people typed is written, and a file or a passed test makes it shown', () => {
  const claims = { contract: { detail: { contract: 'Agreement', documents: '1', audit: '2', continuity: '4', exit: '3' } }, notice: { detail: { words: 'w' } }, fallback: { detail: { what: 'Staff', run_by: 'A', tried_on: today } } };
  const base = { source: 'Vendor', vendor_contract: 'Yes', model_type: 'Generative AI', customer_facing: 'Yes', customers_told: 'Yes', fallback: 'Staff', switch_off_by: 'Head', validator: 'V', last_validated_on: '2026-12-01', claims };
  const vals = { validations: [{ id: 'v', finished_on: '2026-12-01', independent: true, outcome: 'Fit for use', reported_on: '2026-12-05' }] }, keys = ['contracts', 'tell_customers', 'validate', 'independent'];
  const words = look([model('A', base, vals)]);
  assert.deepEqual(keys.map((k) => words.row(k).state), Array(4).fill('Written'));
  assert.deepEqual([words.row('fallbacks').state, words.row('switch_off').state], ['Written', 'Written'], 'a typed name switches nothing off');
  assert.deepEqual(pointsOf(model('A', base, vals)).filter((p) => p.written).map((p) => p.key), ['validated', 'fallback', 'contract', 'told', 'switch_off']);
  const full = look([model('A', { ...base, last_switch_test_on: '2026-12-01', proofs: [file('contract'), file('notice'), file('validation', 'v')] }, vals)]);
  assert.deepEqual([...keys, 'fallbacks', 'switch_off'].map((k) => full.row(k).state), Array(6).fill('Shown'));
  const back = look([model('A', { ...base, proofs: [{ ...file('contract'), taken_back: { by: 'A' } }] }, vals)]);
  assert.equal(back.row('contracts').state, 'Written', 'a file that was taken back proves nothing');
});

test('"not applicable" needs a reason, and cannot hide what the record shows', () => {
  const na = (key, missing) => [{ gap_key: key, status: 'Not applicable', missing }], why = 'We use no model for this today';
  assert.deepEqual(['.', 'No', '...............', why].map(L.saysWhy), [false, false, false, true]);
  assert.equal(look([model('A')], na('agents', '.')).row('agents').state, 'Open');
  assert.equal(look([model('A')], na('agents', why)).row('agents').state, 'Not applicable');
  const r = look([model('A', { model_type: 'Machine learning' })], na('bias', why));
  assert.deepEqual([r.row('bias').state, r.gaps.find((g) => g.key === 'bias').check, r.totals.clashes, r.totals.notApplicable], ['Open', 'Points still open', 1, 0]);
  assert.match(r.row('bias').lines.join(' '), /The reason given: We use no model/);
  assert.equal(look([model('A', { model_type: 'Agentic AI', status: 'Proposed' })], na('agents', why)).row('agents').state, 'Open', 'an agent is planned');
});

test('entries that nobody confirmed are named, and keep a line from being shown', () => {
  const claims = { contract: { detail: { documents: '1', audit: '2', continuity: '4', exit: '3' } } }, good = model('A', { source: 'Vendor', vendor_contract: 'Yes', claims, proofs: [file('contract')] });
  assert.equal(look([good]).row('contracts').state, 'Shown');
  const r = look([good, ...['B', 'D', 'E'].map((x) => model(x, { status: 'To confirm', source: 'Vendor' })), model('F', { status: 'To confirm' })]);
  assert.notEqual(r.row('contracts').state, 'Shown');
  assert.match(r.row('contracts').lines.join(' '), /3 entries are not confirmed as live or not, and are not counted as live here: B, D, E\./);
  assert.deepEqual([r.row('contracts').unconfirmed, r.row('monitor').unconfirmed, r.e.unconfirmed], [3, 4, 4]);
  assert.equal(r.gaps.find((g) => g.key === 'contracts').unconfirmed, 3);
});

test('what is on record for a model that is not live is said', () => {
  const claims = { contract: { detail: { documents: '1', audit: '2', continuity: '4', exit: '3' } }, notice: { detail: {} } };
  const r = look([model('A', { status: 'In validation', source: 'Vendor', model_type: 'Generative AI', claims, last_switch_test_on: '2026-12-01' })]);
  for (const [k, what] of [['contracts', 'Contract clauses'], ['tell_customers', 'What customers are told'], ['stress', 'A stress test or a passed switch-off test']]) assert.ok(r.row(k).lines.includes(`${what}: on record for 1 model not marked live: A.`), `${k}: ${r.row(k).lines}`);
});

test('the report and "Each model" name the same points', () => {
  const models = [model('A', { model_type: 'Machine learning' }), model('B', { scores: [2, 1, 3, 1, 1, 1, 1, 1, 1, 1, 1] }), model('R', { kind: 'Rule' }), model('Old', { status: 'Decommissioned' })];
  const mine = Object.fromEntries(pointsList(models).filter((m) => m.missing).map((m) => [m.id, m.points.flatMap((p) => p.missing.map((x) => `${p.paragraph} ${x.text}`))]));
  const r = look(models);
  assert.deepEqual(Object.fromEntries(r.e.byModel.map((m) => [m.id, m.points.map((p) => `${p.paragraph} ${p.text}`)])), mine);
  // 49(3): AI, and a statistical score that can refuse credit. In both places.
  assert.ok(mine.B.some((t) => t.startsWith('49(3)')));
  assert.deepEqual(r.row('bias').open[0].models.map((m) => m.id), ['A', 'B']);
  // Every point that the company view holds against a model is in the list of that model.
  assert.deepEqual(r.e.rows.filter((x) => x.key !== 'fields').flatMap((x) => x.open.flatMap((o) => o.models.map((m) => m.id))).filter((id) => !mine[id]), []);
  assert.match(r.row('fields').lines[0], /^0 of 4 entries, fixed rules and retired models included, have every field\.$/);
});

test('one is one', () => {
  for (const g of C.GAPS) if (g.live) { assert.ok(!/^((live|AI|vendor) )*(models|entries|reviews|validators|agents)\b/.test(g.live.one), g.live.one); assert.ok(!/ are\b/.test(g.live.one), g.live.one); }
  const m = [model('A')], gaps = L.computeGaps([], m, L.summarise(m), today);
  assert.equal(gaps.find((g) => g.key === 'fallbacks').live.text, 'live model with no fallback');
});

test('over HTTP: the rule was off, the owner approved alone, and it was turned on again', async (t) => {
  const ready = await dbReady();
  if (!ready.ok) { t.skip(ready.reason); return; }
  const pool = getPool(), srv = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true' });
  const [own, ap, ed] = await Promise.all(['insp-a', 'insp-b', 'insp-c'].map((n) => createTenant(pool, n)));
  const as = (u) => async (method, url, body) => {
    const r = await fetch(`${srv.base}/api/model-inventory${url}`, { method, headers: { Authorization: `Bearer ${tokenFor(u)}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }), buf = Buffer.from(await r.arrayBuffer());
    return { status: r.status, buf, body: /json/.test(r.headers.get('content-type') || '') ? JSON.parse(buf) : null };
  };
  const [O, A, E] = [own, ap, ed].map(as);
  try {
    for (const [u, access] of [[ap, 'Approver'], [ed, 'Editor']]) await pool.query(`INSERT INTO mi_members (member_id, user_id, access) VALUES ($1, $2, $3)`, [u.id, own.id, access]);
    await O('PUT', '/team/two-people', { on: true });
    const id = (await O('POST', '/models', { model_ref: 'S-1', name: 'Score', kind: 'Model', status: 'Proposed', model_type: 'Machine learning' })).body.model.id;
    const scored = await O('PUT', `/models/${id}/scores`, { scores: Array(11).fill(1), scored_by: 'Owner' }), { score, tier } = scored.body.model.calc;
    const decide = (who, reason = 'The score is right') => who('POST', `/models/${id}/tier-decision`, { action: 'approve', decided_by: 'Owner', reason, seen: { score, tier } });
    assert.equal((await decide(O)).body.code, 'SECOND_PERSON');
    await O('PUT', '/team/two-people', { on: false, why: 'Only one approver is left this week.' });
    assert.equal((await decide(O, '.')).status, 400);
    assert.equal((await decide(O)).status, 201);
    const point = await O('POST', `/models/${id}/findings`, { title: 'Two fields are empty', detail: 'City and PIN', severity: 'Low', source: 'Near miss', raised_on: L.todayIST(), raised_by: 'Owner', owner: 'Ravi', due_on: '2027-03-01', severity_reason: 'Not used in the score' });
    assert.equal(point.status, 201, point.body?.error);
    const f = point.body.model.life.findings.find((x) => x.title === 'Two fields are empty');
    const shut = await O('PATCH', `/findings/${f.id}`, { status: 'Fixed', closed_by: 'Owner', closing_note: 'Both are filled in now' }); assert.equal(shut.status, 200, shut.body?.error);
    await O('PUT', '/team/two-people', { on: true });

    const g = (await E('GET', '/gaps')).body, tiering = g.gaps.find((x) => x.key === 'tiering');
    assert.match(tiering.lines.join(' '), /1 tier was approved by the same sign-in that gave the scores: Score\./);
    assert.deepEqual(g.inspector.map((x) => x.key), ['one_person', 'rule_off', 'same_day']);
    assert.equal(g.inspector[0].rows[0].who, own.email);
    assert.match(JSON.stringify(g.inspector[0].rows), /Finding fixed by the sign-in that wrote it down: Two fields are empty/);
    assert.equal(g.access, 'Editor');

    // Not applicable is a decision with a reason.
    const na = { status: 'Not applicable', missing: 'We have no model of this kind' };
    assert.equal((await E('PATCH', '/gaps/bias', na)).status, 403);
    assert.equal((await A('PATCH', '/gaps/bias', { ...na, missing: '.' })).body.field, 'missing');
    const hidden = await A('PATCH', '/gaps/bias', na);
    assert.deepEqual([hidden.status, hidden.body.gap.state, hidden.body.gap.clash], [200, 'Open', true]);
    assert.equal((await A('PATCH', '/gaps/self_changing', na)).body.gap.state, 'Not applicable');
    assert.equal((await E('PATCH', '/gaps/self_changing', { missing: 'Another reason that is long enough' })).status, 403);
    assert.equal((await E('PATCH', '/gaps/self_changing', { owner: 'Head of risk' })).status, 200);

    // The same points on every screen.
    const points = (await E('GET', '/points')).body.models[0], one = (await E('GET', `/models/${id}`)).body;
    assert.equal(one.rbi_open, points.missing);
    for (const u of ['/evidence', '/report', '/partner-summary']) { const r = await O('POST', u, {}); assert.equal(r.buf.subarray(0, 5).toString(), '%PDF-', `${u} ${r.buf.toString().slice(0, 200)}`); }
  } finally {
    await srv.stop();
    for (const u of [ap, ed, own]) await deleteTenant(pool, u.id);
    await pool.end();
  }
});

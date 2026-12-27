// FILE: tests/modelInventory.vendors.test.js
// Tests for unequal treatment, vendors, the starting list and the summary for
// investors and lending partners.
//
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.vendors.test.js
// The HTTP part skips (never passes silently) without a database.

const test = require('node:test');
const assert = require('node:assert/strict');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');
const { getPool } = require('../lib/db/pg');
const F = require('../lib/domain/modelInventory/fairness');
const VN = require('../lib/domain/modelInventory/vendors');
const C = require('../lib/domain/modelInventory/catalog');
const V = require('../lib/domain/modelInventory/validate');
const { LIST } = require('../lib/domain/modelInventory/starter');
const { measures } = require('../lib/domain/modelInventory/partnerSummary');
const { todayIST } = require('../lib/domain/modelInventory/logic');

/** [group, applications, approved, bad among approved] */
const csv = (rows, head = 'ok,grp,bad') => Buffer.from([head, ...rows.flatMap(([g, n, a, b = 0]) => Array.from({ length: n }, (_, i) => `${i < a ? 1 : 0},${g},${i < a ? Number(i < b) : ''}`))].join('\n'));
const COLS = { decision: 'ok', group: 'grp', outcome: 'bad' };
const run = (rows, least) => F.compare(F.readGroups(csv(rows), COLS), least);

test('fairness: rates, ratios and the three results, on numbers worked out by hand', () => {
  const even = run([['A', 200, 100], ['B', 200, 90]]);
  assert.equal(even.state, 'Within');
  assert.deepEqual(even.result.groups.map((g) => [g.name, g.rate, g.ratio, g.low]), [['A', 0.5, 1, false], ['B', 0.45, 0.9, false]]);
  assert.equal(run([['A', 1000, 500], ['B', 1000, 400]]).state, 'Within', 'exactly 80% is not below 80%');

  const gap = run([['A', 1000, 600, 30], ['B', 1000, 300, 9], ['Tiny', 20, 0]]);
  assert.equal(gap.state, 'Over');
  assert.deepEqual(gap.result.groups.map((g) => [g.name, g.ratio, g.bad_rate, g.few]), [['A', 1, 0.05, false], ['B', 0.5, 0.03, false], ['Tiny', null, null, true]]);
  assert.equal(gap.result.reasons.length, 2);
  assert.match(gap.result.reasons[1], /^Tiny: 0 of 20 approved/, 'nobody of 20 approved, where 60% are, is not chance, so a tiny group is said too');
  assert.match(gap.result.reasons[0], /^B: 30% approved, against 60% for A\. That is 50% of the highest rate, and your limit is 80%\. Of those approved, 3% went bad, against 5%\.$/);

  // 20 of 100 against 28 of 100: ratio 0.71, z = 1.33, so chance is a fair explanation.
  const weak = run([['A', 100, 28], ['B', 100, 20]]);
  assert.equal(weak.state, 'Watch');
  assert.match(weak.result.reasons[0], /could be chance/);
  assert.ok(Math.abs(F.gapZ({ approved: 28, n: 100 }, { approved: 20, n: 100 }) - 1.3245) < 1e-3);
  assert.equal(run([['A', 1000, 600], ['B', 1000, 300], ['C', 100, 45]]).state, 'Over', 'a weaker gap does not soften a strong one');
});

test('fairness: a file that cannot give an honest answer is refused, and no cell is repeated', () => {
  const err = (rows, cols = COLS) => F.readGroups(csv(rows), cols).error;
  assert.match(err([['A', 200, 100], ['B', 20, 10]]), /At least two groups/);
  assert.match(err([['A', 200, 0], ['B', 200, 0]]), /Nobody was approved/);
  assert.match(err(Array.from({ length: 13 }, (_, i) => [`person${i}@example.invalid`, 1, 1])), /more than 12 different values/);
  assert.match(err([['A', 1, 1]], { decision: 'x', group: 'grp' }), /Choose the column/);
  assert.match(err([['A', 1, 1]], { decision: 'ok', group: 'ok' }), /different columns/);
  const odd = F.readGroups(Buffer.from('ok,grp\nRavi Kumar,A\n'), { decision: 'ok', group: 'grp' }).error;
  assert.match(odd, /Line 2/);
  assert.ok(!odd.includes('Ravi'));
  assert.equal(F.readGroups(Buffer.from(`ok,grp\n${'approved,Women\n'.repeat(120)}${'refused,WOMEN\n'.repeat(80)}${'1,Men\n'.repeat(100)},\n`), { decision: 'ok', group: 'grp' }).groups.length, 2, 'capital letters do not split a group');
  for (const x of ['0', '120', 'abc', '49']) assert.ok(F.ratioLimit(x).error, x);
  assert.equal(F.ratioLimit('85').value, 0.85);
});

const m = (over) => ({ id: over.model_ref, name: over.model_ref, status: 'Live', kind: 'Model', tier: 'High', vendor_contract: 'Yes', ...over });
test('vendors: spellings join under one company, and the next step follows from what was sent', () => {
  const models = [m({ model_ref: 'A', vendor: 'Acme Scores' }), m({ model_ref: 'B', vendor: 'ACME scores Ltd', vendor_contract: 'No' }), m({ model_ref: 'C', vendor: 'Other' }), m({ model_ref: 'D', vendor: null }), m({ model_ref: 'E', vendor: 'Not public' })];
  const rec = { id: '1', name: 'Acme', role: 'Vendor', covers: ['acme scores', 'acme scores ltd'], contact: null, note: null, items: { validation: { status: 'Refused', on: '2026-12-01' }, docs: { status: 'Asked', on: '2026-10-01' }, exit: { status: 'Asked', on: '2026-12-20' }, audit: { status: 'Received', on: '2026-12-01' } } };
  const list = VN.vendorList([rec], models, C.DEFAULT_SETTINGS, '2026-12-25');
  assert.deepEqual(list.map((v) => [v.name, v.id, v.live, v.received]), [['Acme', '1', 2, 1], ['Other', null, 1, 0]]);
  const say = list[0].points.join('\n');
  assert.match(say, /will not send: latest independent validation\. Test the model yourself/);
  assert.match(say, /No answer for over 30 days: how the model works\./);
  assert.match(say, /1 live model has a contract gap/);
  assert.match(say, /40% of your live models rely on it\. Your limit is 30%/);
  assert.equal(VN.aliases([rec]).get('acme scores ltd'), 'Acme');
});

test('the starting list fits the inventory, and each entry is still for the lender to confirm', () => {
  assert.equal(new Set(LIST.map((s) => s.key)).size, LIST.length);
  for (const s of LIST) assert.equal(V.modelFields({ model_ref: 'x', name: s.name, model_type: s.type, source: s.source, customer_facing: s.facing, business_area: s.area, intended_use: s.use }, { partial: false }).error, undefined, s.name);
});

test('the summary for partners counts only what applies', () => {
  assert.deepEqual(measures([]), []);
  const live = { ...m({ model_ref: 'A' }), owner: 'O', tier_approved: true, model_type: 'Statistical', source: 'In-house', attention: ['No fallback'], signals: { check: null, fairness: [] } };
  const by = Object.fromEntries(measures([live, { ...live, kind: 'Rule' }]).map((r) => [r.measure, `${r.now}/${r.of}`]));
  assert.equal(by['Models on the list with a named owner'], '1/1');
  assert.equal(by['Live models with a plan for when they are switched off'], '0/1');
  assert.equal(by['Live AI models that tell customers they are AI'], undefined);
});

test('fairness, vendors, starting list and summary, over HTTP', async (t) => {
  const ready = await dbReady();
  if (!ready.ok) { t.skip(ready.reason); return; }
  const pool = getPool();
  const [a, b] = await Promise.all(['mi-ven-a', 'mi-ven-b'].map((n) => createTenant(pool, n)));
  const srv = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true' });
  const as = (u) => async (method, url, body) => {
    const form = body instanceof FormData;
    const r = await fetch(`${srv.base}/api/model-inventory${url}`, { method, headers: { Authorization: `Bearer ${tokenFor(u)}`, ...(form ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : form ? body : JSON.stringify(body) });
    const buf = Buffer.from(await r.arrayBuffer());
    let json = null;
    try { json = JSON.parse(buf.toString()); } catch { /* a file */ }
    return { status: r.status, body: json, buf };
  };
  const today = todayIST();
  try {
    const [A, B] = [as(a), as(b)];
    // The starting list.
    assert.ok((await A('GET', '/starter')).body.list.every((s) => !s.have));
    await A('POST', '/models', { model_ref: 'm-002', name: 'Mine' });
    const start = await A('POST', '/starter', { picks: [{ key: 'bureau', source: 'Vendor', vendor: 'Acme Scores' }, { key: 'application', source: 'In-house', owner: 'Head of credit' }, { key: 'fraud', source: 'Vendor', vendor: 'acme scores ltd' }] });
    assert.deepEqual([start.status, start.body], [201, { added: 3, already: 0 }]);
    assert.deepEqual((await A('POST', '/starter', { picks: [{ key: 'bureau' }] })).body, { added: 0, already: 1 }, 'the same model is not added twice');
    for (const picks of [[], [{ key: 'nope' }], [{ key: 'ecl' }, { key: 'ecl' }], [{ key: 'ecl', source: 'Moon' }]]) assert.equal((await A('POST', '/starter', { picks })).status, 400);
    const models = (await A('GET', '/')).body.models;
    assert.deepEqual(models.map((x) => [x.model_ref, x.status]), [['M-001', 'To confirm'], ['m-002', 'To confirm'], ['M-003', 'To confirm'], ['M-004', 'To confirm']]);
    const id = models.find((x) => x.name === 'Loan application score').id;
    for (const x of models) {
      await A('PUT', `/models/${x.id}/scores`, { scores: Array(11).fill(1), scored_by: 'Analyst' });
      await A('POST', `/models/${x.id}/tier-decision`, { action: 'approve', decided_by: 'Head of risk', reason: 'Agreed', seen: { score: 0, tier: 'Low' } });
      const now = (await A('POST', `/models/${x.id}/validations`, { reason: 'Before going live', finished_on: today, validator: 'V', independent: true, outcome: 'Fit for use', summary: 'Good' })).body;
      const r = await A('POST', `/models/${x.id}/go-live`, { step: 'approve', to: 'Live', done_by: 'Head of risk', reason: 'In use already', seen: now.open_if_live.Live, seen_record: now.before_live.seen });
      assert.equal(r.status, 201, JSON.stringify(r.body));
    }

    // Fairness.
    const send = (who, rows, extra = {}, q = '') => { const f = new FormData(); f.append('file', new Blob([csv(rows)]), 'groups.csv'); for (const [k, v] of Object.entries({ ...COLS, attribute: 'Gender', label: 'Q3', data_to: today, run_by: 'Analyst', ...extra })) f.append(k, v); return who('POST', `/models/${id}/fairness${q}`, f); };
    assert.deepEqual((await send(A, [['A', 1, 1]], {}, '?columns=1')).body.headings, ['ok', 'grp', 'bad']);
    assert.equal((await send(A, [['A', 5, 1]])).status, 400);
    assert.equal((await send(B, [['A', 500, 300], ['B', 500, 100]])).status, 404, "another lender's model");
    const over = await send(A, [['Women', 500, 100], ['Men', 500, 300]]);
    assert.equal(over.status, 201, JSON.stringify(over.body));
    assert.ok(over.body.model.attention.includes('One group approved much less often'));
    assert.equal(over.body.suggestions.length, 1);
    assert.match(over.body.suggestions[0].payload.title, /Gender, Q3/);
    const gap = async () => (await A('GET', '/gaps')).body.gaps.find((g) => g.key === 'bias').live.count;
    assert.equal(await gap(), 1);
    assert.ok((await A('GET', `/as-of?date=${today}`)).body.models.find((x) => x.id === id).attention.includes('One group approved much less often'), 'a past date shows it too');
    await send(A, [['Low', 500, 200], ['High', 500, 210]], { attribute: 'Income band' });
    assert.equal(await gap(), 1, 'a good test of one kind of group does not hide a bad one of another');
    await send(A, [['Women', 500, 290], ['Men', 500, 300]], { attribute: 'gender', label: 'Q4' });
    assert.equal(await gap(), 0, 'the newest test of the same groups counts');
    const kept = JSON.stringify((await pool.query('SELECT * FROM mi_fairness WHERE user_id = $1', [a.id])).rows);
    assert.ok(!kept.includes('ok,grp'), 'the rows are not kept');
    await assert.rejects(pool.query(`UPDATE mi_fairness SET state = 'Within' WHERE user_id = $1`, [a.id]));

    // Vendors.
    let v = (await A('GET', '/vendors')).body;
    assert.deepEqual(v.vendors.map((x) => [x.name, x.id]), [['Acme Scores', null], ['acme scores ltd', null]]);
    const made = await A('POST', '/vendors', { name: 'Acme', covers: ['Acme Scores', 'acme scores ltd'] });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.deepEqual(made.body.vendors.map((x) => [x.name, x.live, x.models.length]), [['Acme', 2, 2]]);
    const limit = (await A('GET', '/')).body.summary.limits.find((l) => l.key === 'oneVendor');
    assert.deepEqual([limit.vendor, limit.count], ['Acme', 2], 'the limit on one vendor counts both spellings');
    const vid = made.body.id;
    assert.equal((await A('POST', '/vendors', { name: 'acme' })).status, 409);
    assert.equal((await A('POST', '/vendors', { name: 'New', covers: ['ACME SCORES'] })).status, 409);
    await A('PATCH', `/vendors/${vid}`, { items: { docs: { status: 'Received', on: today, note: 'Folder 4' } } });
    v = (await A('PATCH', `/vendors/${vid}`, { items: { validation: { status: 'Refused', on: today } }, contact: 'Desk' })).body.vendors[0];
    assert.deepEqual([v.received, v.items.docs.note, v.items.validation.status, v.contact, v.role], [1, 'Folder 4', 'Refused', 'Desk', 'Vendor'], 'one item does not wipe another');
    for (const items of [{ nope: { status: 'Asked', on: today } }, { docs: { status: 'Asked' } }, { docs: { status: 'Asked', on: '2999-01-01' } }, { docs: { status: 'Lost', on: today } }]) assert.equal((await A('PATCH', `/vendors/${vid}`, { items })).status, 400);
    const letter = await A('GET', `/vendors/${vid}/questions`);
    assert.equal(letter.buf.subarray(0, 2).toString(), 'PK');
    assert.ok(letter.buf.includes('Which clause of our contract') && !letter.buf.includes('what are its known limits'), 'what was received is not asked again');
    for (const [method, url] of [['PATCH', `/vendors/${vid}`], ['DELETE', `/vendors/${vid}`], ['GET', `/vendors/${vid}/questions`]]) assert.equal((await B(method, url, method === 'PATCH' ? { note: 'x' } : undefined)).status, 404, method);
    assert.deepEqual((await B('GET', '/vendors')).body.vendors, []);

    // The summary names nobody.
    const pdf = await A('POST', '/partner-summary');
    assert.equal(pdf.buf.subarray(0, 5).toString(), '%PDF-');
    assert.equal((await A('DELETE', `/vendors/${vid}`)).body.vendors.length, 2, 'the models stay');
    assert.deepEqual((await A('GET', '/trust')).body.problems, []);

    // A viewer may look and not change.
    const code = (await A('POST', '/team/invites', { email: b.email, access: 'Viewer' })).body.code;
    if (code) {
      await B('POST', '/team/join', { code });
      assert.equal((await B('GET', '/vendors')).status, 200);
      assert.equal((await B('POST', '/starter', { picks: [{ key: 'ecl' }] })).status, 403);
      assert.equal((await B('POST', '/vendors', { name: 'Z' })).status, 403);
      assert.equal((await send(B, [['A', 500, 300], ['B', 500, 100]])).status, 403);
    } else assert.fail('no invitation code');
  } finally {
    await srv.stop();
    for (const u of [b, a]) await deleteTenant(pool, u.id);
  }
});

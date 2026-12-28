// FILE: tests/modelInventory.policy.test.js
// The model risk policy the Board approved, against the settings of today.
//
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.policy.test.js
// The HTTP part skips (never passes silently) without a database.

const test = require('node:test');
const assert = require('node:assert/strict');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');
const { getPool } = require('../lib/db/pg');
const P = require('../lib/domain/modelInventory/policy');
const { DEFAULT_SETTINGS } = require('../lib/domain/modelInventory/catalog');
const { summarise } = require('../lib/domain/modelInventory/logic');
const { trackedGaps } = require('../lib/domain/modelInventory/evidence');
const { todayIST, addMonths } = require('../lib/domain/modelInventory/logic');

const set = (f) => { const s = structuredClone(DEFAULT_SETTINGS); f(s); return s; };
const PDF = Buffer.from('%PDF-1.4\npolicy\nstartxref\n0\n%%EOF');

test('it says exactly what differs, for every setting', () => {
  assert.deepEqual(P.differences(DEFAULT_SETTINGS, DEFAULT_SETTINGS), []);
  assert.deepEqual(P.differences(DEFAULT_SETTINGS, set((s) => { s.cutoffs.High = 55; })), ['Your policy says High from 60. Halvor is set to 55.']);
  const all = P.differences(DEFAULT_SETTINGS, set((s) => {
    s.cutoffs = { High: 1, Medium: 0 }; s.weights = { Materiality: 0.4, Complexity: 0.35, Other: 0.25 }; s.alwaysHigh = { decidesAndHarms: false, bigMoneyRegulated: false };
    for (const t of ['High', 'Medium', 'Low']) s.months[t] = { validate: 1, switchOff: 1, check: 1 };
    s.limits = { overdueValidation: 0.1, exceptions: 0.1, oneVendor: 0.1, outside: 0.2, incidents: 0.1 };
  }));
  assert.equal(all.length, 2 + 3 + 2 + 9 + 5, 'no setting is left out');
  assert.ok(all.includes('Your policy weighs materiality at 50%. Halvor is set to 40%.') && all.includes('Your policy lets 5% of live models run with an exception. Halvor is set to 10%.'));
});

test('the requirement is shown only with a policy, its file, in date and the same numbers', () => {
  const row = { id: 'p', version: '2', approved_on: '2026-01-05', approved_by: 'The Board', minute_no: '14', review_on: '2027-01-05', settings: DEFAULT_SETTINGS, files: [{ taken_back: null }] };
  const now = (over = {}, settings = DEFAULT_SETTINGS, today = '2026-06-10') => P.inForce([{ ...row, ...over }, { ...row, version: '1', review_on: '2020-01-01' }], settings, today);
  const state = (policy, more = {}) => { const g = trackedGaps([{ gap_key: 'policy', policy, ...more }], [], summarise([]), '2026-06-10').find((x) => x.key === 'policy'); return [g.state, g.clash]; };
  assert.deepEqual(state(now()), ['Shown', false]);
  assert.deepEqual(state(null), ['Open', false]);
  assert.deepEqual(state(null, { status: 'Done', evidence: 'In the safe' }), ['Open', true], 'a word that it is done is not a policy on record');
  assert.deepEqual(state(now({ files: [] })), ['Open', false]);
  assert.deepEqual(state(now({ files: [{ taken_back: { by: 'x' } }] })), ['Open', false]);
  assert.deepEqual(state(now({ review_on: '2026-06-10' })), ['Open', false], 'due for review today');
  assert.deepEqual(state(now({}, set((s) => { s.cutoffs.High = 55; }))), ['Open', false]);
  assert.match(P.policyEvidence(now()).lines[0], /^Policy version 2, approved on 5 Jan 2026 by The Board\. Minute: 14\.$/);
});

const ready = !!process.env.DATABASE_URL && !!process.env.JWT_SECRET;
test('over HTTP: record, attach, compare, replace', { skip: ready ? false : 'needs DATABASE_URL and JWT_SECRET' }, async () => {
  assert.equal((await dbReady()).ok, true);
  const pool = getPool(), srv = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true' }), people = [];
  for (const x of ['poa', 'pob', 'poe', 'pop', 'pov']) people.push(await createTenant(pool, x));
  const [a, b, ed, ap, vi] = people;
  const [A, B, E, AP, VI] = people.map((u) => async (method, url, body) => {
    const form = body instanceof FormData, res = await fetch(`${srv.base}/api/model-inventory${url}`, { method, headers: { Authorization: `Bearer ${tokenFor(u)}`, ...(form ? {} : { 'Content-Type': 'application/json' }) }, body: form ? body : body && JSON.stringify(body) }), buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, buf, body: /json/.test(res.headers.get('content-type') || '') ? JSON.parse(buf) : null };
  });
  const file = (bytes, name, fields) => { const f = new FormData(); for (const [k, v] of Object.entries(fields)) f.append(k, v); f.append('file', new Blob([bytes]), name); return f; };
  const gap = async () => (await VI('GET', '/gaps')).body.gaps.find((g) => g.key === 'policy');
  try {
    for (const [u, access] of [[ed, 'Editor'], [ap, 'Approver'], [vi, 'Viewer']]) await pool.query(`INSERT INTO mi_members (member_id, user_id, access) VALUES ($1, $2, $3)`, [u.id, a.id, access]);
    let r = await VI('GET', '/policy');
    assert.deepEqual([r.status, r.body.now, r.body.policies], [200, null, []]);
    assert.equal((await gap()).state, 'Open');
    const good = { version: '2.0', approved_on: todayIST(), approved_by: 'Board of Directors', minute_no: '14/2026', review_on: addMonths(todayIST(), 12), added_by: 'Asha', seen: r.body.settings };
    assert.equal((await E('POST', '/policy', good)).status, 403);
    for (const [bad, field] of [[{ version: '' }, 'version'], [{ minute_no: '' }, 'minute_no'], [{ approved_on: addMonths(todayIST(), 1) }, 'approved_on'], [{ review_on: todayIST() }, 'review_on'], [{ review_on: 'soon' }, 'review_on'], [{ seen: null }, 'seen']]) { const x = await AP('POST', '/policy', { ...good, ...bad }); assert.deepEqual([x.status, x.body.field], [400, field]); }
    assert.equal((await AP('POST', '/policy', { ...good, seen: set((s) => { s.cutoffs.High = 70; }) })).body.code, 'STATE_CHANGED', 'the numbers must be the ones that were read');
    r = await AP('POST', '/policy', good);
    assert.equal(r.status, 201, r.buf.toString());
    assert.deepEqual([r.body.now.version, r.body.now.files, r.body.now.differs, r.body.policies[0].account_email], ['2.0', 0, [], ap.email]);
    const id = r.body.now.id;
    assert.equal((await gap()).state, 'Open', 'no file yet');

    const signed = () => file(PDF, 'policy.pdf', { added_by: 'Asha', note: 'Signed' });
    assert.equal((await VI('POST', `/policy/${id}/proofs`, signed())).status, 403);
    assert.equal((await B('POST', `/policy/${id}/proofs`, signed())).status, 404, 'another lender');
    assert.equal((await E('POST', `/policy/${id}/proofs`, file(Buffer.from('<html>'), 'policy.pdf', { added_by: 'A' }))).status, 400);
    r = await E('POST', `/policy/${id}/proofs`, signed());
    assert.equal(r.status, 201, r.buf.toString());
    assert.equal((await E('POST', `/policy/${id}/proofs`, signed())).status, 409, 'the same file twice');
    const proof = r.body.policies[0].files[0];
    assert.ok((await VI('GET', `/proofs/${proof.id}/file`)).buf.equals(PDF));
    assert.equal((await B('GET', `/proofs/${proof.id}/file`)).status, 404);
    assert.equal((await gap()).state, 'Shown');
    assert.equal((await VI('GET', '/gaps/policy/proof')).body.files[0].file_name, 'policy.pdf');
    assert.equal((await VI('POST', '/evidence', {})).status, 200);

    // The settings move away from the policy. Both stay as they are, and every screen says so.
    await A('PUT', '/settings', set((s) => { s.cutoffs.High = 55; }));
    r = await VI('GET', '/policy');
    assert.deepEqual(r.body.now.differs, ['Your policy says High from 60. Halvor is set to 55.']);
    assert.deepEqual([r.body.settings.cutoffs.High, r.body.policies[0].settings.cutoffs.High], [55, 60]);
    const g = await gap();
    assert.deepEqual([g.state, g.policy.differs.length], ['Open', 1]);
    const waits = (await A('GET', '/waiting')).body.yours.filter((x) => x.kind === 'policy');
    assert.deepEqual(waits.map((x) => x.why), ['Your policy says High from 60. Halvor is set to 55.']);
    assert.equal((await AP('GET', '/waiting')).body.yours.some((x) => x.kind === 'policy'), false);

    // A new version takes over. The old one stays, and cannot be changed.
    r = await AP('POST', '/policy', { ...good, version: '3.0', review_on: null, seen: r.body.settings });
    assert.deepEqual([r.body.now.version, r.body.now.differs, r.body.policies.map((p) => p.version)], ['3.0', [], ['3.0', '2.0']]);
    await assert.rejects(pool.query(`UPDATE mi_policies SET version = 'x' WHERE id = $1`, [id]));
    r = await AP('POST', `/proofs/${proof.id}/take-back`, { reason: 'This was the wrong file', taken_by: 'Ap' });
    assert.deepEqual([r.status, r.body.files[0].taken_back.reason], [200, 'This was the wrong file']);
    assert.deepEqual((await A('GET', '/trust')).body.problems, []);
  } finally {
    await srv.stop();
    for (const u of [...people].reverse()) await deleteTenant(pool, u.id);
    await pool.end();
  }
});

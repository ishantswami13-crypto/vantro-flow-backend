// FILE: tests/modelInventory.waiting.test.js
// What waits for the person signed in, and the paper for the next meeting.
//
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.waiting.test.js
// The HTTP part skips (never passes silently) without a database.

const test = require('node:test');
const assert = require('node:assert/strict');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');
const { getPool } = require('../lib/db/pg');
const { waiting, namesOf } = require('../lib/domain/modelInventory/waiting');
const { documentText } = require('../lib/domain/modelInventory/documentText');
const { meeting, meetingPaper } = require('../lib/domain/modelInventory/waitingPaper');
const { computeModel, todayIST, addMonths } = require('../lib/domain/modelInventory/logic');
const LC = require('../lib/domain/modelInventory/lifecycle');
const { DEFAULT_SETTINGS } = require('../lib/domain/modelInventory/catalog');

const TODAY = '2026-06-10';
let n = 0;
const model = (over = {}, { life = {}, go = {}, decision = null } = {}) => {
  const id = `m${++n}`, m = { id, model_ref: `R-${n}`, name: `Model ${n}`, kind: 'Model', kind_reason: 'x', status: 'Proposed', owner: 'Asha Rao', approver: 'Ravi', validator: 'Vera', scores: null, created_at: '2026-04-01T05:00:00Z', ...over };
  const l = { ...LC.empty(), ...life }, goLive = { approval: null, ask: null, refused: null, any: false, ...go };
  return { ...m, life: l, go_live: goLive, ...computeModel(m, { life: l, goLive, decision, today: TODAY }) };
};
const facts = (models, more = {}) => ({ models, gaps: [], today: TODAY, settings: DEFAULT_SETTINGS, ...more });
const ask = { to_status: 'Live', ends_on: null, done_by: 'Asha', reason: 'Validated', account_email: 'asha@x.in', created_at: '2026-06-03T05:00:00Z' };
const kinds = (rows) => rows.map((r) => r.kind);
const ten = (v) => Array(11).fill(v);

test('each level sees what it may decide or do, and the rest by level', () => {
  const f = facts([
    model({}, { go: { ask } }), model({ scores: ten(3), scored_by: 'Sam', scored_on: '2026-06-02' }),
    model({}, { life: { changes: [{ id: 'c', status: 'Asked', size: 'Big', what: 'New data', why: 'Better', asked_by: 'Dev', asked_on: '2026-06-04', account_email: 'dev@x.in' }] } }),
    model({}, { life: { incidents: [{ id: 'i', state: 'Stopped', title: 'Wrong scores', reported_by: 'Dev', noticed_on: '2026-06-01', stopped_on: '2026-06-02' }, { id: 'i2', state: 'Open', title: 'Again', reported_by: 'Dev', noticed_on: '2026-06-09' }] } }),
    model({ status: 'Live', last_validated_on: '2026-06-01' }), model({ status: 'To confirm' }),
    model({}, { go: { refused: { ...ask, step: 'Refused', done_by: 'Ravi' } } }),
  ]);
  const ap = waiting(f, { access: 'Approver', email: 'r@x.in' });
  assert.deepEqual([...new Set(kinds(ap.yours))].sort(), ['change', 'confirm', 'go_live', 'incident', 'live', 'tier']);
  assert.ok(ap.others.every((r) => r.need === 'Editor'));
  const ed = waiting(f, { access: 'Editor', email: 'e@x.in' });
  assert.ok(ed.yours.every((r) => r.need === 'Editor' && r.kind !== 'missing'), 'an Editor gets no decision, and no missing fields of models of others');
  assert.ok(kinds(ed.yours).includes('refused') && ed.yours.some((r) => /Again/.test(r.what)));
  const vi = waiting(f, { access: 'Viewer', email: 'v@x.in', names: ['Asha Rao'] });
  assert.deepEqual([vi.yours.length, vi.others.length], [0, ap.yours.length + ap.others.length]);
  const one = waiting(f, { access: 'Admin', email: 'a@x.in', alone: true });
  assert.equal(one.others.length, 0, 'one person alone has all of it');
  const go = ap.yours.find((r) => r.kind === 'go_live');
  assert.deepEqual([go.asked_by, go.since, go.days, go.href, go.why], ['Asha', '2026-06-03', 7, `/models/${go.model.id}#mi-live-h`, 'Validated']);
});

test('the two-person rule hides what this sign-in may not decide, and says so', () => {
  const m = model({ scores: ten(2), scored_by: 'Sam', scored_on: '2026-06-02' }, { go: { ask }, life: { changes: [{ id: 'c', status: 'Asked', size: 'Small', what: 'Refit', why: 'x', asked_by: 'Dev', asked_on: '2026-06-04', account_email: null }] } });
  const f = facts([m, model({ status: 'Live' })], { twoPeople: true, scorers: new Map([[m.id, ['sam@x.in']]]) });
  const asha = waiting(f, { access: 'Approver', email: 'asha@x.in' }), sam = waiting(f, { access: 'Approver', email: 'sam@x.in' });
  assert.deepEqual(kinds(asha.yours).filter((k) => k !== 'missing').sort(), ['change', 'live', 'tier']);
  assert.match(asha.held, /^One decision is left out under your two-person rule: Model \d+ \(R-\d+\), asked for by Asha\. Someone else has to decide\.$/);
  assert.ok(kinds(sam.yours).includes('go_live') && !kinds(sam.yours).includes('tier'));
  assert.match(sam.held, /scored by Sam/);
  assert.match(sam.yours.find((r) => r.kind === 'live').what, /Ask for approval/, 'nobody can approve before someone asked');
  assert.equal(waiting({ ...f, twoPeople: false }, { access: 'Approver', email: 'asha@x.in' }).held, null);
});

test('mine first, then late, then the date, then High', () => {
  const val = (on, tier) => ({ status: 'Live', scores: ten(tier), scored_by: 'S', scored_on: '2026-06-01', last_validated_on: on });
  const w = waiting(facts([model(val('2024-01-01', 1)), model(val('2024-01-01', 3)), model({ ...val('2026-06-01', 3), owner: 'Asha Rao, Head of credit' })]), { access: 'Editor', email: 'asha.rao@x.in' });
  assert.equal(w.yours[0].mine, true);
  const late = waiting(facts([model({ ...val('2024-01-01', 1), owner: 'B' }), model({ ...val('2024-01-01', 3), owner: 'B' })]), { access: 'Editor', email: 'e@x.in' }).yours.filter((r) => r.kind === 'review' && r.due_on);
  assert.deepEqual(late.map((r) => r.model.tier), ['High', 'Low'], 'the High model was due earlier');
  assert.deepEqual([...namesOf({ email: 'asha.rao2@x.in', names: ['Asha  RAO (Credit)'] })].sort(), ['asha rao', 'asha.rao2@x.in']);
  assert.ok(!namesOf({ email: 'admin@x.in' }).has('admin'), 'one word before the @ is not a name');
});

test('the policy waits for an Admin only', () => {
  const policy = { version: '1', approved_on: '2025-06-01', review_on: '2026-06-10', review_due: true, differs: ['Your policy says High from 60. Halvor is set to 55.'] };
  assert.deepEqual(kinds(waiting(facts([], { policy }), { access: 'Admin' }).yours), ['policy', 'policy']);
  assert.deepEqual(waiting(facts([], { policy }), { access: 'Approver' }).yours, []);
});

const pages = (pdf) => (pdf.toString('latin1').match(/\/Type \/Page\b/g) || []).length;
test('the paper lists every request, and keeps the rest to two pages', async () => {
  const long = 'word '.repeat(120), many = [];
  for (let i = 0; i < 14; i++) many.push(model({ name: `${long}`, owner: long, approver: long }, { go: { ask: { ...ask, reason: long, done_by: long } } }));
  for (let i = 0; i < 9; i++) many.push(model({ status: 'Live with exception', exception_ends_on: '2026-06-20', owner: long, name: long, model_type: 'Generative AI' }, { go: { approval: { ...ask, to_status: 'Live with exception', reason: long, done_by: long } } }));
  const f = facts(many), m = meeting(f);
  assert.deepEqual([m.decide.length, m.exceptions.length], [14, 9]);
  assert.ok(m.late.length > 7 && m.late.every((r) => r.holds === 'It is live with this open'));
  assert.ok(m.decide[0].open.includes('Validation missing') && !m.decide[0].open.includes('Waiting for approval to go live'));
  // Fourteen people asked for something, so all fourteen are on it. Without requests it is two pages at most, with the full list behind them.
  const rest = facts(many.slice(14));
  for (const x of [f, rest, facts([])]) {
    const pdf = await meetingPaper({ ...x, organisation: 'Example', preparedBy: 'a@example.invalid' });
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
    if (process.env.KEEP_PAPERS) require('fs').writeFileSync(`${process.env.KEEP_PAPERS}/meeting-${x.models.length}.pdf`, pdf);
    assert.ok(pages(pdf) >= 1 && pages(pdf) <= (x === f ? 9 : x === rest ? 4 : 1), `${pages(pdf)} pages`);
    // What does not fit on the two pages for signing is on the list behind them, every line of it.
    const read = await documentText(pdf, 'x.pdf'), said = (read.text || read).replace(/\s+/g, ' '), l = meeting(x).late;
    assert.equal((said.split('Full list: who is late')[1] || '').split('Never done').length - 1, l.length > 7 ? l.filter((r) => !r.due_on).length : 0);
  }
});

const ready = !!process.env.DATABASE_URL && !!process.env.JWT_SECRET;
test('over HTTP: the list, who sees what, and the paper', { skip: ready ? false : 'needs DATABASE_URL and JWT_SECRET' }, async () => {
  assert.equal((await dbReady()).ok, true);
  const pool = getPool(), srv = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true' }), people = [];
  for (const x of ['waa', 'wab', 'wae', 'wap', 'wav']) people.push(await createTenant(pool, x));
  const [a, b, ed, ap, vi] = people;
  const [A, B, E, AP, VI] = people.map((u) => async (method, url, body) => {
    const res = await fetch(`${srv.base}/api/model-inventory${url}`, { method, headers: { Authorization: `Bearer ${tokenFor(u)}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }), buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, buf, body: /json/.test(res.headers.get('content-type') || '') ? JSON.parse(buf) : null };
  });
  try {
    assert.deepEqual((await A('GET', '/waiting')).body.yours, []);
    for (const [u, access] of [[ed, 'Editor'], [ap, 'Approver'], [vi, 'Viewer']]) await pool.query(`INSERT INTO mi_members (member_id, user_id, access) VALUES ($1, $2, $3)`, [u.id, a.id, access]);
    const id = (await E('POST', '/models', { model_ref: 'W-1', name: 'Bureau score', kind: 'Model', status: 'Live', owner: 'Meera Shah' })).body.model.id;
    await AP('PUT', `/models/${id}/scores`, { scores: ten(3), scored_by: 'Ap' });
    await E('POST', `/models/${id}/changes`, { size: 'Big', what: 'New source', why: 'Better', asked_by: 'Ed' });
    let w = (await AP('GET', '/waiting')).body;
    assert.deepEqual(kinds(w.yours).sort(), ['change', 'go_live', 'tier']);
    assert.equal(w.held, null);
    await A('PUT', '/team/two-people', { on: true });
    w = (await AP('GET', '/waiting')).body;
    assert.deepEqual(kinds(w.yours).sort(), ['change', 'go_live']);
    assert.match(w.held, /Bureau score \(W-1\), scored by Ap/);
    // The list agrees with the server's own refusal.
    assert.equal((await AP('POST', `/models/${id}/tier-decision`, { action: 'approve', decided_by: 'Ap', reason: 'The scores match how we use it', seen: { score: 100, tier: 'High' } })).body.code, 'SECOND_PERSON');
    assert.ok(kinds((await A('GET', '/waiting')).body.yours).includes('tier'));
    w = (await E('GET', '/waiting')).body;
    assert.ok(!kinds(w.yours).includes('missing') && w.others.some((r) => r.kind === 'missing'));
    w = (await E('GET', '/waiting?name=meera%20shah')).body;
    assert.ok(w.yours.some((r) => r.kind === 'missing' && r.mine));
    assert.equal((await E('GET', '/waiting/count?name=meera%20shah')).body.count, w.yours.length);
    w = (await VI('GET', '/waiting?name=meera%20shah')).body;
    assert.deepEqual([w.access, w.yours.length], ['Viewer', 0]);
    assert.ok(w.others.length >= 4);
    await AP('POST', `/models/${id}/go-live`, { step: 'refuse', done_by: 'Ap', reason: 'Wait for the validation' });
    assert.equal((await E('GET', '/waiting')).body.yours.find((r) => r.kind === 'refused').why, 'Wait for the validation');
    assert.deepEqual((await B('GET', '/waiting')).body.others, [], 'another lender');
    const pdf = await VI('POST', '/waiting/paper', {});
    assert.deepEqual([pdf.status, pdf.buf.subarray(0, 5).toString()], [200, '%PDF-']);
    await A('POST', '/demo');
    const demo = await A('GET', '/waiting');
    assert.ok(demo.body.yours.length > 5);
    const paper = await A('POST', '/waiting/paper', {});
    assert.ok(pages(paper.buf) <= 3, `${pages(paper.buf)} pages`);
    if (process.env.KEEP_PAPERS) { require('fs').writeFileSync(`${process.env.KEEP_PAPERS}/meeting-demo.pdf`, paper.buf); require('fs').writeFileSync(`${process.env.KEEP_PAPERS}/waiting-demo.json`, JSON.stringify(demo.body, null, 1)); }
  } finally {
    await A('DELETE', '/demo');
    await srv.stop();
    for (const u of [...people].reverse()) await deleteTenant(pool, u.id);
    await pool.end();
  }
});

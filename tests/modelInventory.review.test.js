// FILE: tests/modelInventory.review.test.js
// The full readiness review: what counts as proof, the second person, and a
// final report that cannot change.
//
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.review.test.js
// The HTTP part skips (never passes silently) without a database.

const test = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');
const { getPool } = require('../lib/db/pg');
const C = require('../lib/domain/modelInventory/catalog');
const A = require('../lib/domain/modelInventory/access');
const R = require('../lib/domain/modelInventory/review');

test('ten working days skip the weekends', () => {
  assert.equal(R.workingDays('2026-12-25', 10), '2027-01-08');
  assert.equal(R.workingDays('2026-12-26', 1), '2026-12-28');
});

test('every requested document speaks to a real requirement, and none is left out', () => {
  const keys = new Set(C.GAPS.map((g) => g.key)), covered = new Set(R.DOCS.flatMap((d) => d.gaps));
  for (const k of covered) assert.ok(keys.has(k), k);
  assert.deepEqual([...keys].filter((k) => !covered.has(k)), []);
});

const ctx = (over = {}) => ({ documents: new Map([['policy', { status: 'Received' }], ['roles', { status: 'Asked' }]]), shown: new Set(['fallbacks']), sampled: false, ...over });
const judge = (key, body, c = ctx()) => R.item('requirement', key, body, c);

test('what people say is never enough for "Met"', () => {
  assert.equal(judge('policy', { rating: 'Met', seen: 'x', basis: ['Interview'] }).field, 'basis');
  assert.equal(judge('policy', { rating: 'Met', seen: 'x', basis: ['Interview', "Halvor's record"] }).field, 'basis', 'the record does not show this one');
  assert.ok(judge('fallbacks', { rating: 'Met', seen: 'x', basis: ["Halvor's record"] }).value);
  assert.equal(judge('policy', { rating: 'Met', seen: 'x', basis: ['Document'], docs: ['roles'] }).field, 'docs', 'asked for is not received');
  assert.equal(judge('policy', { rating: 'Met', seen: 'x', basis: ['Document'], docs: ['made-up'] }).field, 'docs');
  assert.equal(judge('policy', { rating: 'Met', seen: 'x', basis: ['Sampled model'] }).field, 'basis', 'nothing was tested');
  assert.deepEqual(judge('policy', { rating: 'Met', seen: 'Minute 14', basis: ['Document'], docs: ['policy'], gap: 'left over', action: 'left over' }).value, { rating: 'Met', seen: 'Minute 14', basis: ['Document'], docs: ['policy'] });
});

test('a gap needs what is missing, what to do and how soon; "not applicable" needs a reason', () => {
  const b = { rating: 'Not met', seen: 'x', basis: ['Interview'] };
  assert.equal(judge('policy', b).field, 'gap');
  assert.equal(judge('policy', { ...b, gap: 'g' }).field, 'action');
  assert.equal(judge('policy', { ...b, gap: 'g', action: 'a' }).field, 'when');
  assert.ok(judge('policy', { ...b, gap: 'g', action: 'a', when: 'First' }).value);
  assert.equal(judge('policy', { rating: 'Not applicable' }).field, 'gap');
  assert.equal(judge('policy', { rating: 'Great' }).field, 'rating');
});

test('the suggested sample always has a bought model and one that uses AI', () => {
  const m = (id, tier, over = {}) => ({ id, model_ref: id, tier, status: 'Live', kind: 'Model', source: 'In-house', model_type: 'Statistical', attention: [], ...over });
  const s = R.suggestSample([m('a', 'High'), m('b', 'High'), m('c', 'High'), m('d', 'Low', { source: 'Vendor', model_type: 'Machine learning' }), m('e', 'High', { status: 'Decommissioned' }), m('f', 'High', { kind: 'Rule' })], 3);
  assert.deepEqual(s, ['a', 'b', 'd']);
});

test('only an Approver closes a review', () => {
  const at = '/full-reviews/3f2b8c1e-0000-4000-8000-000000000000';
  assert.deepEqual([A.needed('POST', `${at}/step`, { to: 'send' }), A.needed('POST', `${at}/step`, { to: 'final' }), A.needed('POST', `${at}/step`, {}), A.needed('PUT', `${at}/items/person/new`), A.needed('GET', `${at}/report`), A.needed('DELETE', at)], ['Editor', 'Approver', 'Approver', 'Editor', 'Viewer', 'Approver']);
});

test('a review from start to a final report', async (t) => {
  const ready = await dbReady();
  if (!ready.ok) { t.skip(ready.reason); return; }
  const pool = getPool();
  const [a, b, c] = await Promise.all(['rev-a', 'rev-b', 'rev-c'].map((n) => createTenant(pool, n)));
  const srv = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true' });
  const as = (u) => async (method, url, body) => {
    const form = body instanceof FormData;
    const r = await fetch(`${srv.base}/api/model-inventory${url}`, { method, headers: { Authorization: `Bearer ${tokenFor(u)}`, ...(form ? {} : { 'Content-Type': 'application/json' }) }, body: form ? body : body && JSON.stringify(body) });
    const buf = Buffer.from(await r.arrayBuffer());
    let json = null;
    try { json = JSON.parse(buf.toString()); } catch { /* a file */ }
    return { status: r.status, body: json, buf };
  };
  try {
    const [LEAD, SECOND, OTHER] = [as(a), as(b), as(c)];
    await pool.query(`INSERT INTO mi_members (member_id, user_id, access) VALUES ($1, $2, 'Approver')`, [b.id, a.id]);
    const ids = [];
    for (const n of [1, 2, 3]) ids.push((await LEAD('POST', '/models', { model_ref: `M-${n}`, name: `Model ${n}`, kind: 'Model', status: 'Live', owner: 'O' })).body.model.id);
    const rule = (await LEAD('POST', '/models', { model_ref: 'R-1', name: 'Rule', kind: 'Rule', status: 'Live' })).body.model.id;

    assert.equal((await LEAD('POST', '/full-reviews', { company: 'X', lead: '' })).status, 400);
    assert.equal((await LEAD('POST', '/full-reviews', { company: 'X', lead: 'L', started_on: '2026-12-25', due_on: '2026-12-01' })).status, 400);
    const made = await LEAD('POST', '/full-reviews', { company: 'Test Lender', lead: 'Lee', started_on: '2026-12-25' });
    assert.deepEqual([made.status, made.body.review.due_on, made.body.review.stage], [201, '2027-01-08', 'Open']);
    const at = `/full-reviews/${made.body.review.id}`, put = (kind, key, body) => LEAD('PUT', `${at}/items/${kind}/${key}`, body);
    assert.deepEqual([...new Set(made.body.left.map((l) => l.part))], ['documents', 'people', 'sample', 'requirements', 'report']);
    for (const [m, u] of [['GET', at], ['PATCH', at], ['DELETE', at], ['GET', `${at}/report`], ['POST', `${at}/apply`], ['PUT', `${at}/items/person/new`]]) assert.equal((await OTHER(m, u, m === 'GET' ? undefined : {})).status, 404, `${m} ${u}`);
    assert.equal((await LEAD('POST', `${at}/step`, { to: 'send' })).status, 400, 'nothing is done yet');

    // documents: the file is hashed and not kept
    const form = new FormData();
    form.append('file', new Blob(['policy text']), 'नीति policy.pdf');
    const doc = (await LEAD('POST', `${at}/documents/policy/file`, form)).body.snapshot.documents.find((d) => d.key === 'policy');
    assert.deepEqual([doc.status, doc.file.name, doc.file.sha256], ['Received', 'नीति policy.pdf', require('node:crypto').createHash('sha256').update('policy text').digest('hex')]);
    const kept = (await put('document', 'policy', { status: 'Received', on: '2026-12-25', note: 'read' })).body.snapshot.documents.find((d) => d.key === 'policy');
    assert.equal(kept.file.sha256, doc.file.sha256, 'saving a note keeps the fingerprint');
    for (const d of R.DOCS.slice(1)) assert.equal((await put('document', d.key, { status: 'Does not exist' })).status, 200);
    assert.equal((await put('document', 'nonsense', { status: 'Asked' })).status, 404);
    assert.equal((await put('person', 'new', { name: 'P', job: 'CRO', on: '2026-12-25' })).status, 400);
    const person1 = await put('person', 'new', { name: 'P', job: 'CRO', on: '2026-12-25', said: 'Hello' });
    assert.equal(person1.body.snapshot?.people.length, 1, JSON.stringify(person1.body));

    // sample
    const pass = Object.fromEntries(R.TESTS.map((x) => [x.key, 'Pass']));
    assert.equal((await put('sample', rule, { results: pass })).status, 400);
    assert.equal((await put('sample', c.id, { results: pass })).status, 404);
    assert.equal((await put('sample', ids[0], { results: { ...pass, owner: 'Fail' } })).body.field, 'note');
    for (const id of ids) assert.equal((await put('sample', id, { results: pass })).status, 200);

    // judgements
    const met = { rating: 'Met', seen: 'Seen', basis: ['Document'], docs: ['policy'] };
    for (const g of C.GAPS) assert.equal((await put('requirement', g.key, met)).status, 200, g.key);
    await put('requirement', 'policy', { rating: 'Not met', seen: 'No policy', basis: ['Document'], docs: ['policy'], gap: 'No policy', action: 'Write one', when: 'First', owner: 'CRO', due_on: '2027-01-20' });
    await LEAD('PATCH', at, { conclusion: 'Fine but for the policy.' });
    assert.deepEqual((await LEAD('GET', at)).body.left, []);
    // taking the proof away reopens every judgement that rested on it
    const lost = (await put('document', 'policy', { status: 'Does not exist' })).body.left;
    assert.equal(lost.filter((l) => l.part === 'requirements').length, C.GAPS.length);
    await put('document', 'policy', { status: 'Received', on: '2026-12-25' });

    // the second person
    assert.equal((await SECOND('POST', `${at}/step`, { to: 'final', checked_by: 'Sam' })).status, 409, 'not sent yet');
    assert.equal((await LEAD('POST', `${at}/step`, { to: 'send' })).body.review.stage, 'Checking');
    assert.equal((await put('requirement', 'policy', met)).body.code, 'REVIEW_LOCKED');
    assert.equal((await SECOND('POST', `${at}/step`, { to: 'back' })).status, 400, 'say what to change');
    assert.equal((await SECOND('POST', `${at}/step`, { to: 'back', note: 'Look again at 24' })).body.review.sent_back, 'Look again at 24');
    await LEAD('POST', `${at}/step`, { to: 'send' });
    assert.equal((await SECOND('POST', `${at}/step`, { to: 'final', checked_by: 'lee' })).status, 400, 'the lead cannot be the checker');
    const [x, y] = await Promise.all([1, 2].map(() => SECOND('POST', `${at}/step`, { to: 'final', checked_by: 'Sam' })));
    assert.deepEqual([x.status, y.status].sort(), [200, 409]);
    const final = (await SECOND('GET', at)).body;
    assert.deepEqual([final.final.second, final.final.checkedBy, final.snapshot.counts.Met, final.snapshot.plan], [true, 'Sam', 34, ['policy']]);

    // final means final
    await LEAD('PATCH', `/models/${ids[0]}`, { name: 'Renamed later' });
    assert.deepEqual((await LEAD('GET', at)).body.snapshot, final.snapshot);
    for (const r of [await LEAD('DELETE', at), await LEAD('PATCH', at, { conclusion: 'x' }), await put('person', 'new', {}), await LEAD('POST', `${at}/step`, { to: 'back', note: 'x' })]) assert.equal(r.status, 409);
    await assert.rejects(pool.query(`UPDATE mi_review_finals SET checked_by = 'x' WHERE user_id = $1`, [a.id]));
    assert.deepEqual((await LEAD('GET', '/trust')).body.problems, []);
    assert.equal((await LEAD('POST', '/trust/check', { entries: final.final.seal.line, hash: final.final.seal.hash })).body.match, true);
    await pool.query('ALTER TABLE mi_review_finals DISABLE TRIGGER trg_mi_review_finals_no_rewrite');
    try { await pool.query(`UPDATE mi_review_finals SET snapshot = jsonb_set(snapshot, '{conclusion}', '"All good"') WHERE user_id = $1`, [a.id]); } finally { await pool.query('ALTER TABLE mi_review_finals ENABLE TRIGGER trg_mi_review_finals_no_rewrite'); }
    assert.deepEqual((await LEAD('GET', '/trust')).body.problems.map((p) => [p.problem, p.line_table]), [['changed', 'mi_review_finals']]);

    // files
    assert.equal((await LEAD('GET', `${at}/report`)).buf.subarray(0, 5).toString(), '%PDF-');
    for (const [what, words] of [['policy', 'Test Lender'], ['request', 'What we need from you']]) {
      const zip = XLSX.CFB.read((await LEAD('GET', `${at}/${what}`)).buf, { type: 'buffer' });
      assert.ok(Buffer.from(zip.FileIndex[zip.FullPaths.findIndex((f) => f.endsWith('word/document.xml'))].content).toString('utf8').includes(words), what);
    }

    // the gap tracker: fills what is empty, leaves people's own words
    await LEAD('PATCH', '/gaps/policy', { status: 'In progress', owner: 'Company secretary' });
    await LEAD('POST', `${at}/apply`);
    const gaps = Object.fromEntries((await LEAD('GET', '/gaps')).body.gaps.map((g) => [g.key, g]));
    assert.deepEqual([gaps.policy.status, gaps.policy.owner, gaps.policy.due_on, gaps.explain.status, gaps.explain.evidence], ['In progress', 'Company secretary', '2027-01-20', 'Done', 'Seen']);
    assert.equal((await LEAD('POST', `${at}/apply`)).body.changed, 0, 'a second copy changes nothing');

    // the next review remembers this one
    const again = (await LEAD('POST', '/full-reviews', { company: 'Test Lender', lead: 'Lee' })).body;
    assert.equal(again.snapshot.requirements.find((r) => r.key === 'policy').before, 'Not met');
    assert.equal((await LEAD('DELETE', `/full-reviews/${again.review.id}`)).status, 200);
  } finally {
    await srv.stop();
    for (const u of [b, a, c]) await deleteTenant(pool, u.id);
  }
});

test('the demo review follows the same rules, and its report opens', async (t) => {
  const ready = await dbReady();
  if (!ready.ok) { t.skip(ready.reason); return; }
  const pool = getPool(), a = await createTenant(pool, 'rev-demo'), srv = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true' });
  const call = async (method, url) => { const r = await fetch(`${srv.base}/api/model-inventory${url}`, { method, headers: { Authorization: `Bearer ${tokenFor(a)}` } }); return { status: r.status, buf: Buffer.from(await r.arrayBuffer()) }; };
  const json = async (...x) => JSON.parse((await call(...x)).buf);
  try {
    assert.equal((await call('POST', '/demo')).status, 201);
    const { reviews: [r] } = await json('GET', '/full-reviews');
    assert.deepEqual([r.stage, r.judged, r.counts['Not judged']], ['Final', C.GAPS.length, 0]);
    const d = await json('GET', `/full-reviews/${r.id}`);
    assert.deepEqual([d.final.second, d.snapshot.sample.length, d.snapshot.people.length], [true, 5, 6]);
    assert.equal((await call('GET', `/full-reviews/${r.id}/report`)).buf.subarray(0, 5).toString(), '%PDF-');
    assert.deepEqual((await json('GET', '/trust')).problems, []);
  } finally {
    await call('DELETE', '/demo');
    await srv.stop();
    await deleteTenant(pool, a.id);
  }
});

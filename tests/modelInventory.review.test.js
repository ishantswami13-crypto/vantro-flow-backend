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
const Guide = require('../lib/domain/modelInventory/guide');
const { progressNote } = require('../lib/domain/modelInventory/reviewWord');

test('ten working days skip the weekends', () => {
  assert.equal(R.workingDays('2026-12-25', 10), '2027-01-08');
  assert.equal(R.workingDays('2026-12-26', 1), '2026-12-28');
});

test('national holidays and typed days off are not working days, and the report date moves with them', () => {
  assert.equal(R.workingDays('2027-01-25', 1), '2027-01-27');
  assert.equal(R.workingDays('2027-01-04', 5, ['2027-01-06']), '2027-01-12');
  assert.equal(R.daysBetween('2027-01-04', '2027-01-12', ['2027-01-06']), 5);
  const r = { started_on: '2027-01-04', due_on: '2027-01-18', days_off: [] };
  assert.equal(R.movedDue(r, ['2027-01-14', '2027-01-15']), '2027-01-20');
  assert.equal(R.movedDue(r, ['2027-03-01', '2027-01-09']), '2027-01-18', 'a day outside the review, or on a weekend, moves nothing');
  assert.equal(R.movedDue({ ...r, due_on: '2027-01-20', days_off: ['2027-01-14', '2027-01-15'] }, []), '2027-01-18', 'and back again');
  assert.deepEqual(R.daysOff(['2027-01-15', '2027-01-14', '2027-01-15']).value, ['2027-01-14', '2027-01-15']);
  for (const x of ['2027-01-14', ['soon'], [null], Array(31).fill('2027-01-14')]) assert.equal(R.daysOff(x).field, 'days_off');
});

test('the progress note asks only for what is missing, moves the date by what is late, and gives no results', () => {
  const review = { company: 'Test Lender', lead: 'Lee', started_on: '2027-01-04', due_on: '2027-01-18', days_off: [], stage: 'Open' };
  const note = (items, today, r = review) => {
    const left = R.left({ review: r, items, models: [], shown: new Set() }), snapshot = R.compose({ review: r, items, models: [], evidence: { rows: [] }, today });
    return wordText({ buf: progressNote({ review: r, snapshot, left, today, progress: Guide.plan({ review: r, left, today }) }) });
  };
  const docs = R.DOCS.map((d) => ({ kind: 'document', item_key: d.key, body: { name: d.name, status: 'Does not exist' } })), person = (job) => ({ kind: 'person', item_key: job, body: { name: 'P', job, on: '2027-01-05', said: 'SECRET' } });
  const early = note([], '2027-01-05');
  for (const x of ['19 documents to send by 7 Jan 2027', 'At least 3 more people', 'Working day 1 of 10']) assert.ok(early.includes(x), x);
  assert.ok(!early.includes('late.'));
  const late = note([...docs.slice(2), person('Chief risk officer')], '2027-01-11');
  for (const x of ['2 documents were due by 7 Jan 2027', '2 working days late', 'report by 20 Jan 2027 instead of 18 Jan 2027', 'At least 2 more people to meet by 11 Jan 2027']) assert.ok(late.includes(x), x);
  assert.ok(note(docs, '2027-01-12').includes('At least 3 more people to meet as soon as you can'));
  assert.ok(!late.includes('SECRET') && !late.includes('Chief risk officer') && late.includes('Head of credit'));
  const judged = R.PEOPLE.slice(0, 3).map(person).concat(docs, C.GAPS.map((g) => ({ kind: 'requirement', item_key: g.key, body: { rating: 'Not met', seen: 'SECRET', basis: ['Interview'], docs: [], gap: 'SECRET', action: 'SECRET', when: 'First', response: g.key === 'policy' ? 'Yes' : null } })));
  const end = note(judged, '2027-01-14');
  assert.ok(end.includes('A reply to 34 points.') && !end.includes('SECRET') && !end.includes('Not met'));
  assert.ok(note(judged.filter((i) => i.kind !== 'requirement'), '2027-01-14').includes('Nothing right now.'));
});

test('every requested document speaks to a real requirement, and none is left out', () => {
  const keys = new Set(C.GAPS.map((g) => g.key)), covered = new Set(R.DOCS.flatMap((d) => d.gaps));
  for (const k of covered) assert.ok(keys.has(k), k);
  assert.deepEqual([...keys].filter((k) => !covered.has(k)), []);
});

test('the guide covers every requirement, and its wording is accepted as a fix', () => {
  const asked = new Set(Guide.QUESTIONS.flatMap((q) => q.questions.flatMap((x) => x.about)));
  for (const g of C.GAPS) {
    const x = Guide.GUIDE[g.key];
    assert.ok(x.look.length && x.met, g.key);
    assert.ok(R.item('requirement', g.key, { rating: 'Not met', seen: 's', basis: ['Interview'], gap: x.gap, action: x.action, when: x.when }, { documents: new Map(), shown: new Set(), sampled: false }).value, g.key);
    assert.ok(asked.has(g.key), `nobody is asked about ${g.key}`);
  }
  assert.ok([...asked].every((k) => Guide.GUIDE[k]));
  assert.deepEqual(Guide.QUESTIONS.map((q) => q.role), R.PEOPLE);
});

test('the plan says what is late, and keeps its shares when the dates are longer or shorter', () => {
  const review = { started_on: '2026-12-25', due_on: '2027-01-08', stage: 'Open' }, all = ['documents', 'people', 'sample', 'requirements', 'report'].map((part) => ({ part }));
  const p = Guide.plan({ review, left: all.slice(1), today: '2027-01-04' });
  assert.deepEqual([p.day, p.days, p.steps.map((s) => s.due_on)], [6, 10, ['2026-12-30', '2027-01-01', '2027-01-04', '2027-01-06', '2027-01-07', '2027-01-08']]);
  assert.deepEqual(p.steps.map((s) => s.state), ['Done', 'Late', 'To do', 'To do', 'To do', 'To do'], 'due today is not late');
  assert.deepEqual(Guide.plan({ review: { ...review, stage: 'Checking' }, left: [], today: '2027-01-11' }).steps.map((s) => s.state), ['Done', 'Done', 'Done', 'Done', 'Done', 'Late']);
  for (const due_on of ['2026-12-25', '2026-12-26', '2026-12-28', '2027-02-26']) {
    const { steps } = Guide.plan({ review: { ...review, due_on }, left: all, today: '2026-12-25' });
    assert.ok(steps.every((s, i) => s.due_on <= due_on && (!i || s.due_on >= steps[i - 1].due_on)), due_on);
  }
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

const wordText = ({ buf }) => { const zip = XLSX.CFB.read(buf, { type: 'buffer' }); return Buffer.from(zip.FileIndex[zip.FullPaths.findIndex((f) => f.endsWith('word/document.xml'))].content).toString('utf8'); };

test('a review from start to a final report', async (t) => {
  const ready = await dbReady();
  if (!ready.ok) { t.skip(ready.reason); return; }
  const pool = getPool();
  const [a, b, c] = await Promise.all(['rev-a', 'rev-b', 'rev-c'].map((n) => createTenant(pool, n)));
  const srv = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true', FEATURE_REVIEW_PROPOSAL_ENABLED: 'true' });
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
    for (const [m, u] of [['GET', at], ['PATCH', at], ['DELETE', at], ['GET', `${at}/report`], ['POST', `${at}/apply`], ['PUT', `${at}/items/person/new`], ['GET', `${at}/points`], ['GET', `${at}/slides`], ['GET', `${at}/progress`], ['POST', `${at}/delivery`]]) assert.equal((await OTHER(m, u, m === 'GET' ? undefined : {})).status, 404, `${m} ${u}`);
    assert.equal((await LEAD('POST', `${at}/step`, { to: 'send' })).status, 400, 'nothing is done yet');
    // days off: the report date keeps its number of working days, unless a date is given
    const dates = async (body) => { const x = await LEAD('PATCH', at, body); return [x.body.review?.due_on, x.body.review?.days_off, x.body.field]; };
    assert.deepEqual(await dates({ days_off: ['2027-01-01'] }), ['2027-01-11', ['2027-01-01'], undefined]);
    assert.deepEqual(await dates({ lead: 'Lee' }), ['2027-01-11', ['2027-01-01'], undefined], 'nothing else moves it');
    assert.deepEqual(await dates({ days_off: [], due_on: '2027-01-15' }), ['2027-01-15', [], undefined]);
    assert.deepEqual(await dates({ due_on: '2027-01-08' }), ['2027-01-08', [], undefined]);
    assert.equal((await dates({ days_off: ['tomorrow'] }))[2], 'days_off');
    assert.ok(wordText(await LEAD('GET', `${at}/progress`)).includes('19 documents'));
    assert.equal((await LEAD('POST', `${at}/delivery`, { seller: 'S', from: 'F' })).status, 409, 'nothing to deliver yet');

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

    for (const name of ['Q', 'R']) {
      assert.ok((await LEAD('GET', at)).body.left.some((l) => l.part === 'people'), 'three people at least');
      await put('person', 'new', { name, job: 'Head of credit', on: '2026-12-25', said: 'Hello' });
    }
    assert.equal((await LEAD('GET', at)).body.progress.steps.find((s) => s.key === 'people').state, 'Done');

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

    // the lender's reply, by Excel: only owner, date and reply come back, and only into this review
    const points = XLSX.read((await LEAD('GET', `${at}/points`)).buf), sheet = points.Sheets.Points;
    assert.deepEqual([sheet.G5.v, sheet.L5.v, sheet.A6], ['Write one', 'policy', undefined]);
    const reply = async (cells, query = '', fingerprint = '') => {
      for (const [c, v] of Object.entries(cells)) sheet[c] = { t: 's', v };
      const f = new FormData();
      f.append('fingerprint', fingerprint);
      f.append('file', new Blob([XLSX.write(points, { type: 'buffer', bookType: 'xlsx' })]), 'points.xlsx');
      return LEAD('POST', `${at}/replies${query}`, f);
    };
    const told = await reply({ F5: 'Nothing is missing', G5: 'Do nothing', J5: '01/02/2027', K5: '=Agreed & <b>' });
    assert.deepEqual(told.body.changes.map((c) => [c.key, c.set]), [['policy', { due_on: '2027-02-01', response: '=Agreed & <b>' }]]);
    assert.equal((await reply({}, '?apply=1', 'wrong')).status, 409);
    const policyNow = async () => (await LEAD('GET', at)).body.snapshot.requirements.find((q) => q.key === 'policy');
    assert.equal((await policyNow()).response, null, 'a preview saves nothing');
    assert.equal((await reply({}, '?apply=1', told.body.fingerprint)).status, 200);
    assert.deepEqual((({ gap, action, owner, due_on, response }) => [gap, action, owner, due_on, response])(await policyNow()), ['No policy', 'Write one', 'CRO', '2027-02-01', '=Agreed & <b>']);
    assert.deepEqual((await reply({ K5: '', J5: 'soon' })).body.changes, [], 'a blank cell erases nothing');
    assert.match((await reply({ A3: 'Review 1' })).body.error, /another review/);
    await put('requirement', 'policy', { rating: 'Not met', seen: 'No policy', basis: ['Document'], docs: ['policy'], gap: 'No policy', action: 'Write one', when: 'First', owner: 'CRO', due_on: '2027-01-20' });
    assert.deepEqual((await LEAD('GET', at)).body.left, []);
    // taking the proof away reopens every judgement that rested on it
    const lost = (await put('document', 'policy', { status: 'Does not exist' })).body.left;
    assert.equal(lost.filter((l) => l.part === 'requirements').length, C.GAPS.length);
    await put('document', 'policy', { status: 'Received', on: '2026-12-25' });

    // the second person
    assert.equal((await SECOND('POST', `${at}/step`, { to: 'final', checked_by: 'Sam' })).status, 409, 'not sent yet');
    assert.equal((await LEAD('POST', `${at}/step`, { to: 'send' })).body.review.stage, 'Checking');
    assert.equal((await put('requirement', 'policy', met)).body.code, 'REVIEW_LOCKED');
    assert.equal((await reply({})).body.code, 'REVIEW_LOCKED');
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
    for (const [what, words] of [['policy', 'Test Lender'], ['request', 'What we need from you'], ['interviews', 'Chief risk officer']]) assert.ok(wordText(await LEAD('GET', `${at}/${what}`)).includes(words), what);

    const handed = wordText(await LEAD('POST', `${at}/delivery`, { seller: 'Seller & Co', from: 'Me' }));
    for (const x of ['Seller &amp; Co', '34 met, 0 partly met, 1 not met', 'Checked by Sam, who did not prepare it', '3 models, 8 checks', 'Write one', final.final.seal.hash]) assert.ok(handed.includes(x), x);
    assert.equal((await LEAD('POST', `${at}/delivery`, { seller: 'S' })).body.field, 'from');
    assert.equal((await LEAD('GET', `${at}/progress`)).status, 409);

    const deck = XLSX.CFB.read((await LEAD('GET', `${at}/slides`)).buf, { type: 'buffer' });
    assert.equal(deck.FullPaths.filter((f) => /slides\/slide\d+\.xml$/.test(f)).length, 6);

    // the proposal: only where it is switched on, the halves add up, and nothing breaks out of the text
    assert.equal((await LEAD('GET', '/full-reviews')).body.proposal, true);
    const offer = { company: 'A & B <Finance>', seller: 'Seller', from: 'Me', fee: '₹1,50,001', start: '2026-12-28' }, sent = wordText(await LEAD('POST', '/full-reviews/proposal', offer));
    for (const x of ['A &amp; B &lt;Finance&gt;', '₹1,50,001', '₹75,001 on signing, ₹75,000 when']) assert.ok(sent.includes(x), x);
    assert.ok(wordText(await LEAD('POST', '/full-reviews/proposal', { ...offer, days_off: ['2027-01-01'] })).includes('28 Dec 2026 to 12 Jan 2027'));
    for (const fee of ['', '0', '-5', '1.5', 'free', '9999999999']) assert.equal((await LEAD('POST', '/full-reviews/proposal', { ...offer, fee })).body.field, 'fee', fee);
    assert.equal((await LEAD('POST', '/full-reviews/proposal', { ...offer, company: ' ' })).status, 400);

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
    assert.equal((await json('GET', '/full-reviews')).proposal, false);
    assert.equal((await call('POST', '/full-reviews/proposal')).status, 404, 'off unless it is switched on');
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

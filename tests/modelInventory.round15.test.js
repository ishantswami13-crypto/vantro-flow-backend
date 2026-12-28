// FILE: tests/modelInventory.round15.test.js
// What auditors among the 99 experts asked for: each file under a number, the
// history of all models in one file, the position 12 months ago, and a way to
// check the copy without Halvor.
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.round15.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const XLSX = require('xlsx');
const { exhibits, label } = require('../lib/domain/modelInventory/evidencePack');
const { inWords } = require('../lib/domain/modelInventory/historyBook');
const { todayIST, summarise } = require('../lib/domain/modelInventory/logic');
const { newestClaims } = require('../lib/domain/modelInventory/proof');
const { settle } = require('../lib/domain/modelInventory/incidents');
const { planFor: plan } = require('../lib/domain/modelInventory/validationPlan');
const { getPool } = require('../lib/db/pg');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');

const unzip = (buf) => { const z = XLSX.CFB.read(buf, { type: 'buffer' }); return new Map(z.FullPaths.map((p, i) => [p.replace(/^Root Entry\//, ''), z.FileIndex[i]]).filter(([, f]) => f.type === 2).map(([p, f]) => [p, Buffer.from(f.content || [])])); };
const sheet = (buf, name) => XLSX.utils.sheet_to_json(XLSX.read(buf).Sheets[name], { header: 1, raw: false });

test('one file behind two answers has one number, and what is not applicable has none', () => {
  const f = { id: 'x', file_name: 'a.pdf' }, g = { id: 'y', file_name: 'b.pdf' }, proof = (files, items = []) => ({ files, items });
  const list = exhibits([{ paragraph: '16', state: 'Shown', proof: proof([f]) }, { paragraph: '17', state: 'Not applicable', proof: proof([{ id: 'z' }]) }, { paragraph: '18', state: 'Open', proof: proof([], [{ claim: 'Contract', model: { name: 'M' }, files: [g, f] }]) }]);
  assert.deepEqual(list.map((x) => [label(x.no), x.file.id, x.for.length]), [['Exhibit 001', 'x', 2], ['Exhibit 002', 'y', 1]]);
});

test('a model counts for the company whose service it runs on, and our own servers for nobody', () => {
  const m = (id, vendor, service) => ({ id, name: id, model_ref: id, kind: 'Model', status: 'Live', vendor, tier: 'Low', missing: [], attention: [], claims: service ? { built_on: { detail: { service } } } : {} });
  const top = (list) => summarise(list).limits.find((l) => l.key === 'oneVendor');
  const x = top([m('a', 'Acme AI'), m('b', null, 'Acme AI, Mumbai region'), m('c', 'Other', 'ACME AI'), m('d', null, 'Our own servers')]);
  assert.equal(x.vendor, 'Acme AI'); assert.equal(x.count, 3); assert.match(x.note, /2 of them run on its service/);
  assert.equal(top([m('d', null, 'Our own servers')]).count, 0);
});

test('a voice bot and a call listener get steps of their own', () => {
  const said = (m) => JSON.stringify(plan({ kind: 'Model', status: 'Live', tier: 'High', attention: [], missing: [], claims: {}, ...m }));
  assert.match(said({ name: 'Voice bot for reminders', model_type: 'Generative AI', intended_use: 'Calls customers about a payment' }), /heard an amount/);
  assert.doesNotMatch(said({ name: 'Chatbot', model_type: 'Generative AI', intended_use: 'Answers questions' }), /heard an amount/);
  const calls = said({ name: 'Call analytics', model_type: 'Machine learning', intended_use: 'Marks recorded calls of collectors' });
  assert.match(calls, /what was really said/); assert.doesNotMatch(calls, /approved scorecard/);
});

test('an older training stays in view, and news from the Ombudsman does not take back the date', () => {
  const at = (id, claim, detail) => ({ model_id: 'm', claim, detail, created_at: `2026-0${id}-01T06:00:00Z` });
  const c = newestClaims([at(1, 'training', { trained_on: '2025-01-01', who: 'Pune' }), at(2, 'training', { trained_on: '2026-01-01', who: 'Delhi' }), at(3, 'built_on', { base: 'A' }), at(4, 'built_on', { base: 'A', revision: '1' }), at(5, 'built_on', { base: 'A', revision: '2' })]).get('m');
  assert.deepEqual(c.training.earlier.map((e) => e.who), ['Pune']); assert.equal(c.built_on.changed_on, '2026-05-01', 'the first revision is no change, the second is');
  const back = newestClaims([at(1, 'built_on', { base: 'A', revision: '1' }), at(2, 'built_on', { base: 'A', revision: '' }), at(3, 'built_on', { base: 'A', revision: '2' })]).get('m');
  assert.equal(back.built_on.changed_on, '2026-03-01', 'a revision left empty in between hides nothing');
  const step = (o) => ({ kind: 'Ombudsman', step_on: '2026-12-01', ...o }), i = (steps) => settle({ severity: 'Low', customers: null, steps }).ombudsman;
  const news = i([step({ outcome: 'Still waiting', reference: 'N-1', due_on: '2027-01-05' }), step({ outcome: 'Still waiting' })]);
  assert.equal(news.due_on, '2027-01-05'); assert.equal(news.reference, 'N-1');
  assert.equal(i([step({ outcome: 'Still waiting', due_on: '2027-01-05' }), step({ outcome: 'We answered them' }), step({ outcome: 'Still waiting' })]).due_on, null);
});

test('a line of history reads as words', () => {
  assert.equal(inWords({ by: 'Asha', changes: { owner: [null, 'Ravi'] }, finding_id: 'secret-id', two: true, signature: 'x' }, new Map([['owner', 'Business owner']])), 'By: Asha. Business owner: nothing became Ravi. Two: yes');
});

test('files under numbers, history for an auditor, 12 months ago, and a check without Halvor', async (t) => {
  const ready = await dbReady();
  if (!ready.ok) { t.skip(ready.reason); return; }
  const pool = getPool(), [a, b] = await Promise.all(['r15-a', 'r15-b'].map((n) => createTenant(pool, n)));
  const server = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true' });
  const as = (u) => async (method, url, body) => {
    const r = await fetch(`${server.base}/api/model-inventory${url}`, { method, headers: { Authorization: `Bearer ${tokenFor(u)}`, ...(!(body instanceof FormData) && { 'Content-Type': 'application/json' }) }, body: body instanceof FormData ? body : body && JSON.stringify(body) });
    const buf = Buffer.from(await r.arrayBuffer()); let json = null;
    try { json = JSON.parse(buf.toString()); } catch { /* a file */ }
    return { status: r.status, body: json, buf };
  };
  const [A, B] = [as(a), as(b)];
  try {
    const id = (await A('POST', '/models', { model_ref: 'M-1', name: 'Loan score', kind: 'Model', status: 'Live', owner: 'Asha', source: 'Vendor', vendor: 'V' })).body.model.id;
    await B('POST', '/models', { model_ref: 'M-9', name: 'Not yours', kind: 'Model' });
    const gone = (await A('POST', '/models', { model_ref: 'M-2', name: 'Old score', kind: 'Model' })).body.model.id;
    const removed = await A('DELETE', `/models/${gone}`, { reason: 'Added by mistake' }); assert.ok(removed.status < 300, JSON.stringify(removed.body));
    const PDF = Buffer.from('%PDF-1.7\nthe contract\nstartxref\n0\n%%EOF');
    const put = await A('POST', `/models/${id}/claims`, { claim: 'contract', contract: 'Main agreement of 2 Jan 2026', documents: 'Clause 4', audit: 'Clause 7', continuity: 'Clause 9', mitigants: 'None needed', said_by: 'Asha' });
    const form = new FormData(); for (const [k, v] of Object.entries({ about: 'contract', ref_id: '', added_by: 'Asha' })) form.append(k, v); form.append('file', new Blob([PDF]), 'Vendor contract.pdf');
    const up = await A('POST', `/models/${id}/proofs`, form);
    assert.ok(up.status < 300, JSON.stringify([put.body, up.body]).slice(0, 400));

    const pack = await A('POST', '/evidence/pack'); assert.equal(pack.status, 200, pack.body?.error);
    const files = unzip(pack.buf), rows = sheet(files.get('Index of exhibits.xlsx'), 'Exhibits');
    assert.ok(rows.length > 1, 'the contract is an exhibit');
    for (const r of rows.slice(1)) { assert.equal(crypto.createHash('sha256').update(files.get(r[5])).digest('hex'), r[8]); assert.ok(r[5].startsWith(`Exhibits/${r[0]} `)); }
    assert.ok(files.get('RBI evidence report.pdf').length > 5000);
    assert.equal(sheet(unzip((await B('POST', '/evidence/pack')).buf).get('Index of exhibits.xlsx'), 'Exhibits').length, 1, 'another lender has none of them');

    const today = todayIST();
    const book = await A('GET', `/history?from=${today}&to=${today}`); assert.equal(book.status, 200, book.body?.error);
    const lines = sheet(book.buf, 'History'), text = JSON.stringify(lines);
    assert.match(text, /Loan score/); assert.match(text, /Old score/, 'a deleted model keeps its name'); assert.doesNotMatch(text, /Not yours|M-9/);
    assert.equal(lines[1][6], a.email); assert.match(lines[1][8], /^[0-9a-f]{64}$/);
    assert.equal((await A('GET', '/history?from=2026-02-02&to=2026-01-01')).status, 400);
    assert.equal(sheet((await A('GET', '/history?from=2020-01-01&to=2020-02-01')).buf, 'History').length, 1);

    const then = await A('GET', `/as-of?date=${today}&file=xlsx`), about = JSON.stringify(sheet(then.buf, 'About'));
    assert.match(about, /Seal of the record when exported/); assert.ok(about.includes(a.email)); assert.ok(sheet(then.buf, 'Limits').length > 2);
    assert.equal((await A('POST', '/partner-summary', {})).status, 200, 'an account younger than a month has nothing to compare with');

    // Two months later: the summary shows how it stood when the record began.
    const c = await pool.connect();
    try { await c.query('BEGIN'); await c.query("SET LOCAL session_replication_role = 'replica'"); await c.query(`UPDATE mi_model_versions SET created_at = created_at - interval '2 months' WHERE user_id = $1`, [b.id]); await c.query('COMMIT'); } finally { c.release(); }
    const sum = await B('POST', '/partner-summary', {}); assert.equal(sum.status, 200, sum.body?.error); if (process.env.SHOW) fs.writeFileSync(process.env.SHOW, sum.buf);

    // The script printed in the guide finds the chain whole, and a changed link in it.
    const copy = await A('POST', '/handover/copy'); assert.equal(copy.status, 200, copy.body?.error);
    const all = unzip(copy.buf), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hv-copy-')), guide = all.get('How to check this copy.txt').toString();
    fs.mkdirSync(path.join(dir, 'Records'));
    const chain = path.join(dir, 'Records', 'Tamper check lines.json'), script = guide.split(/\r?\n/).filter((l) => /^ {3}(import|before|for|print| {4})/.test(l) && !/sha256sum|shasum/.test(l)).map((l) => l.slice(3)).join('\n');
    fs.writeFileSync(chain, all.get('Records/Tamper check lines.json')); fs.writeFileSync(path.join(dir, 'check.py'), script);
    const run = () => execFileSync('python3', ['check.py'], { cwd: dir, stdio: 'pipe' }).toString();
    assert.match(run(), /The chain holds/);
    const bad = JSON.parse(fs.readFileSync(chain)); bad[1].line_hash = 'f'.repeat(64); fs.writeFileSync(chain, JSON.stringify(bad));
    assert.throws(run, /AssertionError/); fs.rmSync(dir, { recursive: true });
  } finally { await server.stop?.(); await server.close?.(); for (const u of [a, b]) await deleteTenant(pool, u.id); }
});

test('somebody with read-only access reports a problem, and an Editor answers it once', async (t) => {
  const ready = await dbReady();
  if (!ready.ok) { t.skip(ready.reason); return; }
  const pool = getPool(), [a, v, o] = await Promise.all(['r15-e', 'r15-v', 'r15-o'].map((n) => createTenant(pool, n)));
  await pool.query(`INSERT INTO mi_members (member_id, user_id, access) VALUES ($1, $2, 'Viewer')`, [v.id, a.id]);
  const server = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true' });
  const as = (u) => async (method, url, body) => {
    const r = await fetch(`${server.base}/api/model-inventory${url}`, { method, headers: { Authorization: `Bearer ${tokenFor(u)}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    const buf = Buffer.from(await r.arrayBuffer()); let json = null;
    try { json = JSON.parse(buf.toString()); } catch { /* a file */ }
    return { status: r.status, body: json, buf };
  };
  const [A, V, O] = [as(a), as(v), as(o)], today = todayIST();
  try {
    const id = (await A('POST', '/models', { model_ref: 'M-1', name: 'Loan score', kind: 'Model', status: 'Live', owner: 'Asha', fallback: 'A credit officer decides' })).body.model.id;
    const said = { what: 'The same score for every customer since the morning', seen_on: today, example: 'Case 118', reported_by: 'Meena' };
    let r = await V('POST', `/models/${id}/problems`, said); assert.equal(r.status, 201, r.body?.error);
    const p = r.body.problems[0]; assert.equal(p.account_email, v.email);
    assert.equal((await V('POST', `/models/${id}/problems`, said)).status, 409, 'not twice'); assert.equal((await V('POST', `/models/${id}/problems`, { ...said, what: '' })).body.field, 'what');
    assert.equal((await O('POST', `/models/${id}/problems`, said)).status, 404, 'another lender'); assert.equal((await O('POST', `/problems/${p.id}/answer`, { outcome: 'No incident', answer: 'It is by design', answered_by: 'X' })).status, 404);
    assert.equal((await V('POST', `/problems/${p.id}/answer`, { outcome: 'No incident', answer: 'It is by design', answered_by: 'X' })).status, 403);
    assert.match(JSON.stringify((await A('GET', '/waiting')).body), /Answer a problem that a user reported/);
    assert.equal((await A('POST', `/problems/${p.id}/answer`, { outcome: 'Incident', answer: 'The bureau feed is down', answered_by: 'Asha' })).body.field, 'kind');
    r = await A('POST', `/problems/${p.id}/answer`, { outcome: 'Incident', answer: 'The bureau feed is down', answered_by: 'Asha', kind: 'Wrong results', severity: 'High' });
    assert.equal(r.status, 200, r.body?.error); assert.equal(r.body.model.life.incidents[0].title, said.what); assert.equal(r.body.problems[0].outcome, 'Incident');
    assert.equal((await A('POST', `/problems/${p.id}/answer`, { outcome: 'No incident', answer: 'Something else now', answered_by: 'Asha' })).status, 409, 'answered once');
    await assert.rejects(pool.query('UPDATE mi_problems SET what = $1 WHERE id = $2', ['x', p.id]), /cannot be changed/);
    assert.doesNotMatch(JSON.stringify((await A('GET', '/waiting')).body), /Answer a problem/);
    const page = await V('POST', `/models/${id}/staff-page`); assert.equal(page.status, 200, page.body?.error); assert.equal(page.buf.subarray(0, 4).toString(), '%PDF');
    if (process.env.SHOW) fs.writeFileSync(`${process.env.SHOW}.staff.pdf`, page.buf);
    // A second look by the experts: what was under the model changed, data that leaves India, a retraining, an address that one person moves.
    const claim = (b) => A('POST', `/models/${id}/claims`, { said_by: 'Asha', ...b }), base = (x) => claim({ claim: 'built_on', base: x, service: "Zylo's own servers" });
    assert.equal((await base('Llama 3')).status, 201);
    const val = await A('POST', `/models/${id}/validations`, { reason: 'Periodic', finished_on: new Date(Date.parse(today) - 864e5).toISOString().slice(0, 10), validator: 'Vik', independent: true, outcome: 'Fit for use', summary: 'Good' }); assert.equal(val.status, 201, val.body?.error);
    assert.equal(val.body.model.attention.includes('This version was not validated'), false);
    assert.equal((await base('llama 3 ')).body.model.claims.built_on.changed_on, null, 'the same words typed again are no change');
    r = await base('Qwen 3'); assert.equal(r.body.model.claims.built_on.changed_on, today); assert.ok(r.body.model.attention.includes('This version was not validated'));
    const data = (countries, abroad, more = {}) => claim({ claim: 'data_place', service: 'Zylo', sent: 'Names and amounts', countries, abroad, kept: '30 days', ...more });
    for (const place of ['India. Disaster copy: USA', 'India (backup in Singapore)', 'Outside India', 'India us-east-1', 'Delhi and US', 'India (westeurope)', 'India with backup in Hong Kong', 'India, eastus2']) assert.equal((await data(place, 'No')).body.field, 'countries', place);
    for (const place of ['Mumbai, Maharashtra', 'AWS ap-south-1', 'Indian data centres', 'Goa', 'With us in Chennai']) assert.equal((await data(place, 'No')).status, 201, place);
    assert.equal((await data('United States (us-east-1)', 'No')).body.field, 'countries'); assert.equal((await data('Mumbai, Hyderabad', 'No')).status, 201); assert.equal((await data('India and Singapore', 'Yes', { allowed: 'The Board' })).status, 201);
    const pack = await V('POST', `/models/${id}/staff-page`); assert.equal(pack.status, 200);
    assert.equal((await A('POST', `/models/${id}/switch`, { action: 'off', decided_by: 'Asha', reason: 'It gave the same score to everyone' })).status, 201);
    const book = (await A('GET', `/as-of?date=${today}&file=xlsx`)).buf;
    assert.equal(sheet(book, 'Switch-offs')[1][2], 'Switched off'); assert.match(JSON.stringify(sheet(book, 'Built on, and data')), /Qwen 3.*India and Singapore/); assert.equal(sheet(book, 'What was written per point').length, 36);
    // Dates that people set on the Proof tab reach the list of reviews.
    const due = new Date(Date.parse(today) + 20 * 864e5).toISOString().slice(0, 10);
    assert.equal((await A('POST', `/models/${id}/claims`, { claim: 'training', who: 'Forty officers in Pune', what: 'What the score means', trained_on: today, by: 'Ravi', next_due: due, said_by: 'Asha' })).status, 201);
    assert.equal((await A('POST', `/models/${id}/claims`, { claim: 'training', who: 'Ten more', what: 'The same', trained_on: '2026-01-05', by: 'Ravi', next_due: '2026-01-01', said_by: 'Asha' })).body.field, 'next_due');
    assert.ok((await A('GET', '/reviews')).body.reviews.some((x) => x.what === 'Training' && x.due_on === due));
  } finally { await server.stop?.(); await server.close?.(); for (const u of [v, a, o]) await deleteTenant(pool, u.id); }
});

test.after(async () => { await getPool()?.end?.(); });

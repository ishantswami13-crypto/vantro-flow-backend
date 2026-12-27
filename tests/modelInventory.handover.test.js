// FILE: tests/modelInventory.handover.test.js
// The end of an engagement: a full copy, then a deletion that leaves nothing
// but its own record, and never touches another lender.
//
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.handover.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const XLSX = require('xlsx');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');
const { getPool } = require('../lib/db/pg');
const A = require('../lib/domain/modelInventory/access');
const H = require('../lib/domain/modelInventory/handover');

const unzip = (buf) => { const z = XLSX.CFB.read(buf, { type: 'buffer' }); return new Map(z.FullPaths.map((p, i) => [p.replace(/^Root Entry\//, ''), z.FileIndex[i]]).filter(([, f]) => f.type === 2).map(([p, f]) => [p, Buffer.from(f.content || [])])); };

test('only an Admin takes the copy or deletes, and the answers file follows the proposal', () => {
  assert.deepEqual([['POST', '/handover/copy'], ['POST', '/handover/erase'], ['POST', '/Handover/Copy/'], ['GET', '/handover'], ['POST', '/full-reviews/assurance']].map(([m, p]) => A.needed(m, p)), ['Admin', 'Admin', 'Admin', 'Viewer', 'Editor']);
});

test('names in the file cannot leave its folder or hide each other', async () => {
  const all = new Map(H.TABLES.map(([t]) => [t, []]));
  const names = [...unzip(await H.handoverZip({ sign: async () => ({}), company: 'X', today: '2026-12-25', all, files: [['Reviews', '../../etc/passwd', 'pdf', Buffer.from('a')], ['Reviews', 'नीति: A/B', 'pdf', Buffer.from('b')], ['Reviews', 'नीति: a/b', 'pdf', Buffer.from('c')]], pdfs: { shown: 0, total: 0 } })).keys()];
  const mine = names.filter((n) => n.startsWith('Reviews/'));
  assert.equal(new Set(mine.map((n) => n.toLowerCase())).size, 3);
  assert.ok(mine.every((n) => !n.includes('..') && n.split('/').length === 2), mine.join());
});

test('copy everything, then delete it', async (t) => {
  const ready = await dbReady();
  if (!ready.ok) { t.skip(ready.reason); return; }
  const pool = getPool();
  const [a, b, c] = await Promise.all(['ho-a', 'ho-b', 'ho-c'].map((n) => createTenant(pool, n)));
  const srv = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true', FEATURE_REVIEW_PROPOSAL_ENABLED: 'true' });
  const as = (u) => async (method, url, body) => {
    const r = await fetch(`${srv.base}/api/model-inventory${url}`, { method, headers: { Authorization: `Bearer ${tokenFor(u)}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    const buf = Buffer.from(await r.arrayBuffer());
    let json = null;
    try { json = JSON.parse(buf.toString()); } catch { /* a file */ }
    return { status: r.status, body: json, buf };
  };
  const rows = async (id) => { let n = 0; for (const [x] of H.TABLES) n += (await pool.query(`SELECT count(*)::int AS n FROM ${x} WHERE user_id = $1`, [id])).rows[0].n; return n; };
  try {
    // A table that holds a lender's data and is not on the list would survive the deletion.
    const real = (await pool.query(`SELECT table_name AS t FROM information_schema.columns WHERE table_schema = current_schema() AND column_name = 'user_id' AND table_name LIKE 'mi\\_%'`)).rows.map((r) => r.t);
    assert.deepEqual(H.TABLES.map(([x]) => x).sort(), real.filter((x) => x !== 'mi_erasures').sort());

    const [ONE, TWO, OTHER] = [as(a), as(b), as(c)];
    const company = (await ONE('GET', '/handover')).body.company;
    assert.ok(company);
    const id = (await ONE('POST', '/models', { model_ref: 'M-1', name: 'Loan score', kind: 'Model', status: 'Live', owner: 'O' })).body.model.id;
    await OTHER('POST', '/models', { model_ref: 'M-1', name: 'Not yours', kind: 'Model', status: 'Live' });
    assert.equal((await ONE('PUT', `/models/${id}/scores`, { scores: Array(11).fill(2), scored_by: 'S' })).status, 200);
    assert.equal((await ONE('POST', `/models/${id}/validations`, { reason: 'Periodic', finished_on: '2026-01-10', validator: 'V', independent: true, outcome: 'Fit with conditions', summary: 'Fine', findings: [{ title: 'Check drift', severity: 'Low', owner: 'O', due_on: '2026-03-10' }] })).status, 201);
    const review = (await ONE('POST', '/full-reviews', { company, lead: 'Lee' })).body.review.id;
    await pool.query(`INSERT INTO mi_members (member_id, user_id, access) VALUES ($1, $2, 'Admin')`, [b.id, a.id]);
    await pool.query(`INSERT INTO mi_gateways (model_id, user_id, url, key_hash, key_hint) VALUES ($1, $2, 'https://x.invalid/', 'secret-hash', 'hint')`, [id, a.id]);

    const erase = (who, over = {}) => who('POST', '/handover/erase', { confirm: company, erased_by: 'Owner', elsewhere: 'Laptop wiped.', ...over });
    assert.equal((await erase(ONE)).body.code, 'COPY_FIRST');
    const copy = await ONE('POST', '/handover/copy');
    assert.equal(copy.status, 200, copy.body?.error);
    const files = unzip(copy.buf), json = (n) => JSON.parse(files.get(`Records/${n}.json`));
    assert.deepEqual([json('Models')[0].name, json('Findings')[0].title, json('Reviews')[0].lead, json('Call routing')[0].key_hash], ['Loan score', 'Check drift', 'Lee', undefined]);
    assert.ok(!copy.buf.includes('secret-hash') && !copy.buf.includes('Not yours'));
    assert.ok(files.has('Validation reports/M-1 2026-01-10.pdf') && [...files.keys()].some((n) => /^Reviews\/.* draft report\.pdf$/.test(n)), [...files.keys()].join());
    for (const line of files.get('SHA256SUMS.txt').toString().trim().split('\n')) assert.equal(crypto.createHash('sha256').update(files.get(line.slice(66))).digest('hex'), line.slice(0, 64), line);
    assert.equal((await ONE('GET', '/handover')).body.copy.current, true);

    // An edit that writes no line of history still makes the copy old.
    await ONE('PATCH', `/full-reviews/${review}`, { conclusion: 'New words' });
    assert.equal((await ONE('GET', '/handover')).body.copy.current, false);
    assert.equal((await erase(ONE)).body.code, 'COPY_FIRST');
    await ONE('POST', '/handover/copy');
    assert.equal((await erase(ONE, { confirm: 'wrong' })).body.field, 'confirm');
    assert.equal((await erase(ONE, { erased_by: '' })).body.field, 'erased_by');
    assert.equal((await erase(ONE)).body.code, 'ROUTED');
    await ONE('DELETE', `/models/${id}/gateway`);
    assert.equal((await ONE('PUT', '/team/two-people', { on: true })).status, 200);
    await ONE('POST', '/handover/copy');
    assert.equal((await erase(ONE)).body.code, 'SECOND_PERSON');

    const others = await rows(c.id), had = await rows(a.id);
    const gone = await erase(TWO);
    assert.deepEqual([gone.status, gone.buf.subarray(0, 4).toString()], [200, '%PDF']);
    assert.deepEqual([await rows(a.id), await rows(c.id)], [0, others]);
    const proof = (await pool.query(`SELECT * FROM mi_erasures WHERE user_id = $1`, [a.id])).rows;
    assert.equal(proof.length, 1);
    assert.equal(Object.values(proof[0].counts).reduce((x, y) => x + y, 0), had);
    await assert.rejects(pool.query(`UPDATE mi_erasures SET erased_by = 'x' WHERE user_id = $1`, [a.id]));

    // The account still works, starts empty, and can print its proof again. Nobody else can.
    const after = (await ONE('GET', '/handover')).body;
    assert.deepEqual([after.copy, after.erasures.length, (await ONE('GET', '/')).body.models.length], [null, 1, 0]);
    const at = `/handover/erasures/${after.erasures[0].id}/pdf`;
    assert.deepEqual([(await ONE('GET', at)).status, (await OTHER('GET', at)).status, (await TWO('GET', at)).status], [200, 404, 404]);
    assert.equal((await ONE('POST', '/models', { model_ref: 'M-1', name: 'New start', kind: 'Model', status: 'Live' })).status, 201);
    assert.deepEqual((await ONE('GET', '/trust')).body.problems, []);

    // The made-up lender: a copy works, a deletion is not needed.
    await OTHER('POST', '/demo');
    const demo = await OTHER('POST', '/handover/copy');
    assert.ok(demo.status === 200 && [...unzip(demo.buf).keys()].some((n) => /slides\.pptx$/.test(n)));
    assert.equal((await erase(OTHER)).body.code, 'DEMO');
    await OTHER('DELETE', '/demo');

    const words = await OTHER('POST', '/full-reviews/assurance', { company: 'A & B <Ltd>', seller: 'S', from: 'F' });
    const doc = unzip(words.buf).get('word/document.xml').toString();
    assert.ok(doc.includes('A &amp; B &lt;Ltd&gt;') && doc.includes('There is no single sign-on') && doc.includes('authenticator app'));
    assert.equal((await OTHER('POST', '/full-reviews/assurance', { company: 'A' })).status, 400);
  } finally {
    await srv.stop?.();
    for (const x of [a, b, c]) await deleteTenant(pool, x.id);
  }
});

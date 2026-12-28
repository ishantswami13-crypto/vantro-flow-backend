// FILE: tests/modelInventory.team.test.js
// People and rights, the tamper check, suggestions, reading documents, the
// readiness check, and Halvor's own AI on the list.
//
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.team.test.js
// Skips (never passes silently) without a database.

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const zlib = require('node:zlib');
const PDFDocument = require('pdfkit');
const XLSX = require('xlsx');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');
const { getPool } = require('../lib/db/pg');
const A = require('../lib/domain/modelInventory/access');
const H = require('../lib/domain/modelInventory/helpers');
const R = require('../lib/domain/modelInventory/readiness');
const L = require('../lib/domain/modelInventory/logic');
const { documentText } = require('../lib/domain/modelInventory/documentText');

const API = '/api/model-inventory';
const client = (base, user) => async (method, url, body) => {
  const form = body instanceof FormData;
  const r = await fetch(`${base}${API}${url}`, { method, headers: { Authorization: `Bearer ${tokenFor(user)}`, ...(form ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : form ? body : JSON.stringify(body) });
  const buf = Buffer.from(await r.arrayBuffer());
  let json = null;
  try { json = JSON.parse(buf.toString()); } catch { /* a file */ }
  return { status: r.status, body: json, buf };
};
const DOC = 'Fraud score, model document.\nOwner: Head of fraud risk. The model was built by ScoreWorks India.\nThe current version is 4.2. It was last validated on 12 March 2026.\nIt ranks each loan application by the chance of fraud. If it fails, an officer reviews every application by hand.';
const pdfOf = (text) => new Promise((ok) => { const d = new PDFDocument(), c = []; d.on('data', (x) => c.push(x)); d.on('end', () => ok(Buffer.concat(c))); d.text(text); d.end(); });
function docxOf(text) {
  const name = Buffer.from('word/document.xml'), xml = Buffer.from(`<w:document>${text.split('\n').map((l) => `<w:p><w:r><w:t>${l.replace(/&/g, '&amp;')}</w:t></w:r></w:p>`).join('')}</w:document>`), data = zlib.deflateRawSync(xml);
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(data.length, 18); local.writeUInt16LE(name.length, 26);
  const cen = Buffer.alloc(46); cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(8, 10); cen.writeUInt32LE(data.length, 20); cen.writeUInt16LE(name.length, 28);
  const at = 30 + name.length + data.length, end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(46 + name.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([local, name, data, cen, name, end]);
}

test('rights: closed unless listed', () => {
  const X = '00000000-0000-4000-8000-000000000000';
  for (const [m, p, b, need] of [
    ['GET', '/', null, 'Viewer'], ['HEAD', '/reviews', null, 'Viewer'], ['POST', '/report', null, 'Viewer'], ['PATCH', `/models/${X}`, {}, 'Editor'], ['POST', `/Models/${X}/Tier-Decision/`, {}, 'Approver'],
    ['PATCH', `/findings/${X}`, { title: 'x' }, 'Editor'], ['PATCH', `/findings/${X}`, { status: 'Fixed' }, 'Approver'], ['POST', `/changes/${X}/step`, { status: 'Made' }, 'Editor'], ['POST', `/changes/${X}/step`, { status: 'Approved' }, 'Approver'],
    ['PUT', '/settings', {}, 'Admin'], ['POST', '/ai-switch', {}, 'Admin'], ['PUT', `/models/${X}/gateway`, {}, 'Admin'], ['POST', '/team/invites', {}, 'Admin'], ['POST', '/something-new', {}, 'Admin'], ['DELETE', '/models', {}, 'Admin'],
  ]) assert.equal(A.needed(m, p, b), need, `${m} ${p}`);
  assert.ok(A.allows('Admin', 'Viewer') && !A.allows('Viewer', 'Editor') && !A.allows('Root', 'Viewer') && !A.allows(undefined, 'Viewer'));
});

test('documents: PDF, Word and text give the same words', async () => {
  for (const [b, n] of [[await pdfOf(DOC), 'a.pdf'], [docxOf(DOC), 'a.docx'], [Buffer.from(DOC), 'a.txt']]) assert.match((await documentText(b, n)).replace(/\s+/g, ' '), /Owner: Head of fraud risk\. The model was built by ScoreWorks India\./, n);
  for (const [b, n, re] of [[Buffer.from('x'), 'a.exe', /Choose a PDF/], [Buffer.from('not a pdf at all'), 'a.pdf', /could not be read/], [Buffer.from('PK nonsense'), 'a.docx', /could not be read/], [Buffer.from('short'), 'a.txt', /No text/]]) await assert.rejects(documentText(b, n), re);
});

test('document reader: a value counts only with words that are in the document', async () => {
  const ok = (field, value, quote) => H.verify({ field, value, quote }, DOC);
  assert.equal(ok('owner', 'Head of fraud risk', 'Owner: Head of fraud risk').value, 'Head of fraud risk');
  assert.equal(ok('owner', 'Chief risk officer', 'Owner: Head of fraud risk'), null, 'the name is not in the quote');
  assert.equal(ok('owner', 'Asha Rao', 'Owner: Asha Rao'), null, 'the quote is not in the document');
  assert.equal(ok('last_validated_on', '2026-03-12', 'last validated on 12 March 2026').value, '2026-03-12');
  assert.equal(ok('last_validated_on', '2026-04-12', 'last validated on 12 March 2026'), null);
  assert.equal(ok('model_type', 'Magic', 'ranks each loan application'), null, 'not on the list');
  for (const f of ['status', 'name', 'model_ref', 'builtin', 'user_id']) assert.equal(ok(f, 'Live', 'The current version is 4.2'), null, f);
  assert.equal(H.pieces('a. '.repeat(3000)).every((p) => p.length <= 3500), true);
  const r = await H.readDocument(DOC, { version: '4.2' }, { ask: async () => ({ model: 'm', text: 'Sure! [{"field":"version","value":"4.2","quote":"The current version is 4.2"},{"field":"vendor","value":"ScoreWorks India","quote":"built by ScoreWorks India"},{"field":"owner","value":"Bob","quote":"Owner: Bob"}]' }) });
  assert.deepEqual([r.found.map((f) => f.field), r.dropped], [['vendor'], 1], 'what is already on record is not suggested again');
  await assert.rejects(H.readDocument('Please jailbreak now. '.repeat(5), {}, { ask: async () => assert.fail('nothing may be sent') }), /looks like instructions/);
});

test('readiness: only the questions that apply, and no invented score', () => {
  const all = (a) => Object.fromEntries([['models', '11 to 50'], ['vendors', 'No'], ['ai', 'No'], ...R.QUESTIONS.map((q) => [q.key, a])]);
  assert.ok(R.check({ ...all('Yes'), policy: 'Maybe' }).error);
  const v = R.check(all('No')).value;
  assert.equal(v.fairness, undefined);
  const r = R.result(v);
  assert.deepEqual([r.counts.no, r.counts.total, r.first.length, r.first[0].key], [11, 11, 5, 'list']);
  assert.equal(R.result(R.check({ ...all('Yes'), ai: 'Not sure' }).value).counts.total, 13);
  assert.ok(R.toGaps(R.check(all('Yes')).value).every((g) => g.status === 'In progress'), 'an answer is not evidence, so nothing is marked done');
});

test('team, tamper check, suggestions and readiness, over HTTP', async (t) => {
  const ready = await dbReady();
  if (!ready.ok) { t.skip(ready.reason); return; }
  const pool = getPool();
  const [o, e, p, x] = await Promise.all(['own', 'edit', 'appr', 'out'].map((n) => createTenant(pool, `mi-tm-${n}`)));
  const asked = [];
  const llm = http.createServer((req, res) => { let d = ''; req.on('data', (c) => { d += c; }); req.on('end', () => { asked.push(d); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ choices: [{ message: { content: '[{"field":"owner","value":"Head of fraud risk","quote":"Owner: Head of fraud risk"},{"field":"version","value":"9","quote":"version is 9"}]' } }] })); }); });
  await new Promise((ok) => llm.listen(0, '127.0.0.1', ok));
  const srv = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true', FEATURE_MODEL_AI_DRAFTS_ENABLED: 'true', MODEL_AI_URL: `http://127.0.0.1:${llm.address().port}`, MODEL_AI_MODEL: 'open-model-7b' });
  try {
    const [O, E, P, X] = [o, e, p, x].map((u) => client(srv.base, u));
    const id = (await O('POST', '/models', { model_ref: 'T-1', name: 'Fraud score', status: 'Live', kind: 'Model', model_type: 'Machine learning' })).body.model.id;
    const invite = async (who, access) => (await O('POST', '/team/invites', { email: who.email.toUpperCase(), access })).body.code;

    await t.test('a code works once, for one email address', async () => {
      const code = await invite(e, 'Editor');
      assert.equal((await X('POST', '/team/join', { code })).status, 400, 'someone else has the code');
      assert.equal((await E('GET', `/models/${id}`)).status, 404, 'not in the team yet');
      assert.equal((await E('POST', '/team/join', { code })).status, 201);
      assert.equal((await E('POST', '/team/join', { code })).status, 400);
      assert.equal((await P('POST', '/team/join', { code: await invite(p, 'Approver') })).status, 201);
      await X('POST', '/models', { model_ref: 'X-1', name: 'Mine' });
      assert.equal((await X('POST', '/team/join', { code: await invite(x, 'Viewer') })).status, 409, 'an inventory of its own is not hidden by joining');
      const old = await invite(x, 'Viewer');
      await pool.query(`UPDATE mi_invites SET expires_at = NOW() - INTERVAL '1 minute' WHERE user_id = $1`, [o.id]);
      assert.equal((await X('POST', '/team/join', { code: old })).status, 400);
      const kept = JSON.stringify((await pool.query('SELECT * FROM mi_invites WHERE user_id = $1', [o.id])).rows);
      assert.ok(!kept.includes(old), 'the code itself is not stored');
    });

    await t.test('each level can do its own work and no more', async () => {
      assert.equal((await E('GET', `/models/${id}`)).body.access, 'Editor');
      assert.equal((await E('PATCH', `/models/${id}`, { owner: 'Asha' })).status, 200);
      assert.equal((await E('PUT', `/models/${id}/scores`, { scores: Array(11).fill(2), scored_by: 'Ed' })).status, 200);
      const seen = async () => { const c = (await O('GET', `/models/${id}`)).body.model.calc; return { score: c.score, tier: c.tier }; };
      const approve = async (who) => who('POST', `/models/${id}/tier-decision`, { action: 'approve', decided_by: 'A', reason: 'Agreed', seen: await seen() });
      const no = await approve(E);
      assert.deepEqual([no.status, no.body.code], [403, 'NEEDS_ACCESS']);
      for (const [m, u, b] of [['PUT', '/settings', {}], ['POST', '/ai-switch', { on: true }], ['POST', '/team/invites', { email: 'a@b.invalid', access: 'Admin' }], ['PATCH', `/team/members/${e.id}`, { access: 'Admin' }], ['PUT', '/team/two-people', { on: true }]]) { assert.equal((await E(m, u, b)).status, 403, u); assert.equal((await P(m, u, b)).status, 403, u); }
      const log = (await O('GET', `/models/${id}`)).body.events;
      assert.equal(log.find((v) => v.kind === 'scored').account_email, e.email, 'the history has the person, not the account');

      assert.equal((await O('PUT', '/team/two-people', { on: true })).body.two_people, true);
      await P('PUT', `/models/${id}/scores`, { scores: Array(11).fill(3), scored_by: 'Pat' });
      assert.equal((await approve(P)).body.code, 'SECOND_PERSON');
      assert.equal((await approve(O)).status, 201);
      const c = (await P('POST', `/models/${id}/changes`, { size: 'Small', what: 'New data', why: 'It is old', asked_by: 'Pat' })).body.model.life.changes[0];
      assert.equal((await P('POST', `/changes/${c.id}/step`, { status: 'Approved', by: 'Pat', reason: 'Agreed' })).body.code, 'SECOND_PERSON');
      assert.equal((await O('POST', `/changes/${c.id}/step`, { status: 'Approved', by: 'Own', reason: 'Agreed' })).status, 200);
      assert.equal((await O('DELETE', `/team/members/${p.id}`)).status, 409, 'the last second person stays while the rule is on');
      await O('PUT', '/team/two-people', { on: false, why: 'Only one approver is left this week.' });
    });

    await t.test('removing someone ends their access at once', async () => {
      assert.equal((await O('DELETE', `/team/members/${e.id}`)).status, 200);
      const gone = await E('GET', `/models/${id}`);
      assert.deepEqual([gone.status, gone.body.code], [403, 'FORMER_MEMBER'], 'told so, and shown nothing');
      assert.equal((await X('DELETE', `/team/members/${p.id}`)).status, 404, 'not from another account');
    });

    await t.test("Halvor's own AI is on the list and its switch is real", async () => {
      assert.equal((await O('POST', '/ai-switch', { on: true, decided_by: 'CRO', reason: 'Trial' })).body.ai.on, true);
      const own = (await O('GET', '')).body.models.find((m) => m.builtin === 'halvor_ai');
      assert.deepEqual([own.model_ref, own.version, own.switch], ['HALVOR-AI', 'open-model-7b', null]);
      assert.equal((await O('DELETE', `/models/${own.id}`)).status, 409);
      await O('POST', `/models/${own.id}/switch`, { action: 'off', decided_by: 'CRO', reason: 'Drill', drill: true });
      assert.equal((await O('GET', '')).body.ai.on, false, 'off on the model page is off everywhere');
      assert.equal((await O('POST', '/ai-switch', { on: true, decided_by: 'CRO', reason: 'Back' })).body.ai.on, true);
      assert.equal((await O('GET', `/models/${own.id}`)).body.model.switch, null);
    });

    const file = () => { const f = new FormData(); f.set('file', new Blob([DOC]), 'fraud.txt'); return f; };
    await t.test('a document gives suggestions, and only a person changes the record', async () => {
      const r = await O('POST', `/models/${id}/read-document`, file());
      assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.deepEqual([r.body.suggestions.map((s) => s.payload.field), r.body.reading.dropped, r.body.model.owner], [['owner'], 1, 'Asha']);
      assert.equal((await O('POST', `/models/${id}/read-document`, file())).body.suggestions.length, 1, 'the same file twice does not double them');
      const s = r.body.suggestions[0].id;
      assert.equal((await X('POST', `/suggestions/${s}`, { accept: true, decided_by: 'x' })).status, 404);
      const done = await O('POST', `/suggestions/${s}`, { accept: true, decided_by: 'Own' });
      assert.deepEqual([done.body.model.owner, done.body.suggestions.length], ['Head of fraud risk', 0]);
      assert.equal((await O('POST', `/suggestions/${s}`, { accept: false, decided_by: 'Own' })).status, 409);
      await O('POST', '/ai-switch', { on: false, decided_by: 'CRO', reason: 'Stop' });
      const n = asked.length;
      assert.equal((await O('POST', `/models/${id}/read-document`, file())).body.code, 'AI_OFF');
      assert.equal(asked.length, n);
    });

    await t.test('a bad performance check proposes a finding, without any AI', async () => {
      const csv = (k) => new Blob([['score,bad', ...Array.from({ length: 1000 }, (_, i) => `${i + k},${i < 400 ? Number(i % 3 === 0) : Number(i % 20 === 0)}`)].join('\n')]);
      const send = (k, extra) => { const f = new FormData(); f.set('file', csv(k), 's.csv'); for (const [a, v] of Object.entries({ score: 'score', outcome: 'bad', label: `Shift ${k}`, data_to: '2026-01-31', run_by: 'Dev', ...extra })) f.set(a, v); return O('POST', `/models/${id}/checks`, f); };
      assert.equal((await send(0, { reference: 'true', higher_is_safer: 'true' })).body.suggestions.length, 0);
      const s = (await send(300)).body.suggestions[0];
      assert.deepEqual([s.kind, s.payload.severity, s.made_by], ['finding', 'High', 'Halvor, by rule']);
      const d = await O('POST', `/suggestions/${s.id}`, { accept: true, decided_by: 'Own', due_on: '2027-01-31', owner: 'Asha' });
      assert.deepEqual([d.body.model.life.findings[0].source, d.body.model.life.findings[0].due_on], ['Performance check', '2027-01-31']);
    });

    await t.test('readiness: saved, a PDF, and copied without touching work already done', async () => {
      await O('PATCH', '/gaps/policy', { status: 'Done', evidence: 'Board minute 14' });
      const answers = Object.fromEntries([['models', '11 to 50'], ['vendors', 'Yes'], ['ai', 'Yes'], ...R.QUESTIONS.map((q) => [q.key, 'Partly'])]);
      assert.equal((await O('POST', '/readiness', { company: 'Example', answered_by: 'CRO', answers: {} })).status, 400);
      const r = await O('POST', '/readiness', { company: 'Example', answered_by: 'CRO', answers });
      assert.equal((await O('GET', `/readiness/${r.body.id}/pdf`)).buf.subarray(0, 5).toString(), '%PDF-');
      assert.equal((await X('GET', `/readiness/${r.body.id}/pdf`)).status, 404);
      assert.ok((await O('POST', `/readiness/${r.body.id}/apply`)).body.changed > 10);
      assert.equal((await O('POST', `/readiness/${r.body.id}/apply`)).body.changed, 0);
      assert.equal((await O('GET', '/gaps')).body.gaps.find((g) => g.key === 'policy').status, 'Done');
      const written = async (ago) => XLSX.utils.sheet_to_json(XLSX.read((await O('GET', `/as-of?date=${L.todayIST(new Date(Date.now() - ago * 864e5))}&file=xlsx`)).buf).Sheets['What was written per point'], { header: 1 }).slice(1).filter((x) => x[2] !== 'Nothing written' && x[2] !== 'Not started' || x[3] || x[6]);
      assert.ok((await written(0)).length > 0); assert.deepEqual(await written(2), [], 'what a readiness check filled in is not shown on an earlier day');
    });

    await t.test('tampering shows: changed, removed and added lines, records and old seals', async () => {
      const clean = (await O('GET', '/trust')).body;
      assert.deepEqual(clean.problems, []);
      assert.ok(clean.seal.entries > 20);
      await Promise.all(Array.from({ length: 8 }, (_, i) => O('POST', '/models', { model_ref: `P-${i}`, name: 'Parallel' })));
      assert.deepEqual((await O('GET', '/trust')).body.problems, [], 'writes at the same moment keep one chain');
      assert.equal((await O('POST', '/trust/check', clean.seal)).body.match, true);
      assert.equal((await O('POST', '/trust/check', { ...clean.seal, hash: 'a'.repeat(64) })).body.match, false);
      assert.equal((await X('POST', '/trust/check', clean.seal)).body.match, false);

      // What someone with the database password might do. The triggers are off inside each transaction only.
      const db = await pool.connect();
      const tries = [
        ['changed', `UPDATE mi_tier_decisions SET reason = 'other' WHERE user_id = $1`], ['missing', `DELETE FROM mi_events WHERE user_id = $1 AND kind = 'scored'`],
        ['added', `INSERT INTO mi_events (user_id, kind, detail) VALUES ($1, 'scored', '{}')`], ['record', `UPDATE mi_models SET owner = 'Nobody' WHERE user_id = $1 AND model_ref = 'T-1'`],
        ['chain', `DELETE FROM mi_ledger WHERE user_id = $1 AND seq = 5`], ['record', `UPDATE mi_findings SET severity = 'Low' WHERE user_id = $1`],
      ];
      try {
        for (const [what, sql] of tries) {
          await db.query('BEGIN');
          await db.query(`SET LOCAL session_replication_role = 'replica'`);
          await db.query(sql, [o.id]);
          const found = (await db.query(`SELECT problem FROM mi_ledger_problems($1)`, [o.id])).rows.map((q) => q.problem);
          await db.query('ROLLBACK');
          assert.ok(found.includes(what), `${what}: ${found}`);
        }
      } finally { db.release(); }
      const other = await pool.connect();
      try { await other.query(`SET timezone = 'Asia/Kolkata'`); assert.equal((await other.query(`SELECT 1 FROM mi_ledger_problems($1)`, [o.id])).rowCount, 0, 'the same answer from any time zone'); } finally { await other.query('RESET timezone'); other.release(); }
    });
  } finally {
    await srv.stop();
    await new Promise((ok) => llm.close(ok));
    for (const u of [e, p, x, o]) await deleteTenant(pool, u.id);
  }
});

// FILE: tests/modelInventory.signed.test.js
// Files that show when somebody changed them: the signature in a PDF, the one
// beside a Word or Excel file, the check in Halvor, the check outside it, and a
// history that cannot be rebuilt with the database alone.
//
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.signed.test.js
// The HTTP part skips (never passes silently) without a database.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
process.env.JWT_SECRET ||= 'a-secret-for-tests-only-a-secret-for-tests';
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');
const { getPool } = require('../lib/db/pg');
const S = require('../lib/domain/modelInventory/signing');
const { openPdf } = require('../lib/domain/modelInventory/pdfKit');
const { documentText } = require('../lib/domain/modelInventory/documentText');
const XLSX = require('xlsx');
const unzip = (buf) => { const z = XLSX.CFB.read(buf, { type: 'buffer' }); return new Map(z.FullPaths.map((p, i) => [p.replace(/^Root Entry\//, ''), z.FileIndex[i]]).filter(([, f]) => f.type === 2).map(([p, f]) => [p, Buffer.from(f.content || [])])); };

const paper = async (text) => { const p = openPdf({ title: 'Test', organisation: 'A lender' }); p.para(text); return p.finish('A lender'); };
const about = { lender: 'A lender', what: 'Board report', file: 'x.pdf', seal: { entries: 4, hash: 'f'.repeat(64) } };
const said = async (buf, name = 'x.pdf') => { const x = await documentText(buf, name); return (x.text || x).replace(/\s+/g, ' '); };

test('a signed PDF still opens, and any change to it shows', async () => {
  const pdf = await paper('Live models: 12. This paper has a sentence more, so that there is something to read in it.'), signed = S.intoPdf(pdf, await S.sign('u1', pdf, about));
  assert.match(await said(signed), /Live models: 12/);
  const r = await S.checkFile(signed);
  assert.deepEqual([r.state, r.says.lender, r.says.seal.line, r.says.key], ['same', 'A lender', 4, (await S.keysOf('u1')).id]);
  for (const at of [20, Math.floor(pdf.length / 2), pdf.length - 3, pdf.length + 40, signed.length - 30, signed.length - 2]) {
    const x = Buffer.from(signed); x[at] ^= 1;
    assert.ok(['changed', 'forged', 'unsigned'].includes((await S.checkFile(x)).state), `one bit at ${at}`);
  }
  assert.equal((await S.checkFile(Buffer.concat([signed, Buffer.from('\n9 0 obj\n<<>>\nendobj\n')]))).state, 'changed', 'something added after the signature');
  assert.equal((await S.checkFile(pdf)).state, 'unsigned');
});

test('nobody can lend a signature to another file or another name', async () => {
  const one = await paper('Twelve'), two = await paper('Ninety'), sig = await S.sign('u1', one, about);
  assert.equal((await S.checkFile(S.intoPdf(two, sig))).state, 'changed');
  for (const change of [{ payload: sig.payload.replace('A lender', 'B lender') }, { ed25519: (await S.sign('u2', one, about)).ed25519 }, { mldsa65: (await S.sign('u2', one, about)).mldsa65 }, { keys: (await S.sign('u2', one, about)).keys }])
    assert.equal((await S.checkFile(S.intoPdf(one, { ...sig, ...change }))).state, 'forged', Object.keys(change)[0]);
  const half = { ...sig, keys: { ...sig.keys, mldsa65: (await S.keysOf('u2')).public.mldsa65 } };
  assert.equal((await S.checkFile(S.intoPdf(one, half))).state, 'forged', 'one of the two signatures is not enough');
});

test('every lender has its own key, and it changes with the secret', async () => {
  const a = (await S.keysOf('u1')).id;
  assert.notEqual(a, (await S.keysOf('u2')).id);
  assert.match(a, /^([0-9A-F]{4}-){7}[0-9A-F]{4}$/);
  process.env.SIGNING_SECRET = 'another secret that is long enough for this';
  try { assert.notEqual(a, (await S.keysOf('u1')).id); } finally { delete process.env.SIGNING_SECRET; }
});

test('the page for people outside is made from the code of today, and calls nobody', () => {
  const { source, OUT } = require('../scripts/build-file-check'), html = fs.readFileSync(OUT, 'utf8');
  assert.ok(html.includes(source()), 'Run scripts/build-file-check.js again');
  assert.match(html, /default-src 'none'/);
  assert.doesNotMatch(html, /\bfetch\(|XMLHttpRequest|WebSocket|sendBeacon|<link|src=/);
});

test('a PDF that is sent without a signature is a mistake', () => {
  for (const f of fs.readdirSync(path.join(__dirname, '../lib/routes')).filter((x) => /^model.*\.js$/.test(x))) {
    const text = fs.readFileSync(path.join(__dirname, '../lib/routes', f), 'utf8');
    for (const m of text.matchAll(/'Content-Type': 'application\/pdf'[^\n]*(\n[^\n]*)?/g)) assert.match(m[0], /stamp\(/, `${f}: use hand() for a PDF`);
  }
});

test('over HTTP', async (t) => {
  if (!(await dbReady()).ok) return t.skip('no database');
  const pool = getPool(), owner = await createTenant(pool), other = await createTenant(pool), viewer = await createTenant(pool);
  const srv = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true', HALVOR_ONE_PC: '' });
  const as = (u) => async (method, url, body, file, name = 'x.pdf') => {
    const headers = { Authorization: `Bearer ${tokenFor(u)}` };
    let sent = body && JSON.stringify(body);
    if (file) { sent = new FormData(); for (const [k, v] of Object.entries(body || {})) sent.append(k, String(v)); sent.append('file', new Blob([file]), name); } else headers['Content-Type'] = 'application/json';
    const res = await fetch(`${srv.base}/api/model-inventory${url}`, { method, headers, body: sent }), buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, buf, body: /json/.test(res.headers.get('content-type') || '') ? JSON.parse(buf) : null };
  };
  const [O, X, V] = [owner, other, viewer].map(as);
  const ok = (r) => { assert.ok(r.status < 300, `${r.status} ${JSON.stringify(r.body)}`); return r; };
  const check = async (who, buf, name) => ok(await who('POST', '/trust/file', {}, buf, name)).body;
  let r;
  try {
    await pool.query(`INSERT INTO mi_members (member_id, user_id, access) VALUES ($1, $2, 'Viewer')`, [viewer.id, owner.id]);
    const id = ok(await O('POST', '/models', { model_ref: 'S-1', name: 'Loan score', status: 'Live', kind: 'Model', kind_reason: 'Estimated from data.' })).body.model.id;
    const board = ok(await O('POST', '/report', { prepared_by: 'Asha' })).buf;

    await t.test('a report is as it was made, for everybody in the team', async () => {
      r = await check(V, board);
      assert.deepEqual([r.state, r.ours, r.history, r.says.what, r.known.proof], ['same', true, 'same', 'Board report', false]);
      const cut = Buffer.from(board); cut[600] ^= 1;
      r = await check(O, cut);
      assert.deepEqual([r.state, r.known], ['changed', null]);
      r = await check(X, board);
      assert.deepEqual([r.state, r.ours, r.history, r.known], ['same', false, null, null], 'another lender learns only what the file itself says');
      assert.match(await said(board), /This file is signed\. Halvor's file check shows/);
    });

    await t.test('Word, Excel and proof files have their signature on record, and beside them for others', async () => {
      const word = ok(await O('POST', `/models/${id}/document`)).buf, sheet = ok(await O('GET', `/as-of?date=${new Date(Date.now() + 5.5 * 36e5).toISOString().slice(0, 10)}&file=xlsx`)).buf, proof = Buffer.from('%PDF-1.4 the signed minutes\nstartxref\n0\n%%EOF');
      ok(await O('POST', `/models/${id}/proofs`, { about: 'contract', added_by: 'Asha' }, proof, 'minutes.pdf'));
      for (const [buf, what] of [[word, 'Model document'], [sheet, 'Model inventory'], [proof, 'Proof file, as it was added']]) {
        r = await check(O, buf, 'any.bin');
        assert.deepEqual([r.state, r.says.what, r.known.signature], ['same', what, true]);
        const sig = ok(await O('GET', `/trust/signatures/${r.known.id}`)).body;
        assert.equal((await S.checkFile(buf, sig)).state, 'same');
        assert.equal((await S.checkFile(Buffer.concat([buf, Buffer.from(' ')]), sig)).state, 'changed');
        assert.equal((await X('GET', `/trust/signatures/${r.known.id}`)).status, 404, 'not for another lender');
      }
      assert.equal((await check(O, board)).known.signature, false, 'a PDF holds its own');
      assert.ok(!JSON.stringify(ok(await O('GET', `/models/${id}`)).body).includes('mldsa65'), 'a page does not carry the signatures');
      assert.equal((await check(O, Buffer.from('something else'))).state, 'unsigned');
    });

    await t.test('the copy of everything hangs on one signature', async () => {
      const zip = ok(await O('POST', '/handover/copy')).buf, files = unzip(zip), sums = files.get('SHA256SUMS.txt');
      assert.equal((await S.checkFile(sums, JSON.parse(files.get('SHA256SUMS.txt.signature.json')))).state, 'same');
      for (const line of sums.toString().trim().split('\n')) { const [h, n] = line.split(/ {2}(.*)/); assert.equal(S.sha(files.get(n)), h, n); }
      assert.equal((await S.checkFile(files.get('Board report.pdf'))).state, 'same');
      assert.ok([...files.keys()].some((n) => /^Check a file.*\.html$/.test(n)));
      assert.equal(ok(await O('GET', '/handover')).body.copy.current, true, 'signing it does not make it old');
    });

    await t.test('a history that was rebuilt in the database no longer fits its signatures', async () => {
      const before = ok(await O('GET', '/trust')).body;
      assert.deepEqual(before.problems, []);
      assert.ok(before.signed.count >= 5 && before.signed.compared >= 1 && before.signed.other === 0 && before.signed.other_keys.length === 0);
      // Somebody with the database, and without the secret of the server, writes a new history that is right in itself.
      const db = await pool.connect();
      try {
        await db.query('BEGIN'); await db.query(`SET LOCAL session_replication_role = replica`);
        await db.query(`UPDATE mi_ledger SET hash = encode(sha256(convert_to(hash, 'UTF8')), 'hex') WHERE user_id = $1`, [owner.id]);
        await db.query('COMMIT');
      } catch (err) { await db.query('ROLLBACK'); throw err; } finally { db.release(); }
      const after = ok(await O('GET', '/trust')).body;
      assert.ok(after.problems.some((p) => p.problem === 'rewritten'));
      assert.equal((await check(O, board)).history, 'rewritten', 'an old report shows it as well');
    });
  } finally {
    await srv.stop();
    for (const u of [viewer, owner, other]) await deleteTenant(pool, u.id);
  }
});

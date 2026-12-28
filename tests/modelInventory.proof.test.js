// FILE: tests/modelInventory.proof.test.js
// Proof files, the detail behind each yes, and approval before a model is live.
//
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.proof.test.js
// The HTTP part skips (never passes silently) without a database.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');
const { getPool } = require('../lib/db/pg');
const P = require('../lib/domain/modelInventory/proof');
const { computeModel, todayIST, addMonths } = require('../lib/domain/modelInventory/logic');
const { evidence } = require('../lib/domain/modelInventory/evidence');
const { pointsOf } = require('../lib/domain/modelInventory/points');

const PDF = Buffer.from('%PDF-1.4\nsigned\nstartxref\n0\n%%EOF'), XLSX = require('../lib/domain/modelInventory/docx').zip([['xl/workbook.xml', Buffer.from('<workbook/>')]]);

test('a file must be what its name says', () => {
  assert.equal(P.fileType('a.pdf', PDF).type, 'application/pdf');
  assert.equal(P.fileType('A.XLSX', XLSX).type.includes('spreadsheet'), true);
  assert.equal(P.fileType('mail.eml', Buffer.from('From: a')).type, 'message/rfc822');
  for (const [name, bytes] of [['a.pdf', Buffer.from('<html>')], ['a.html', PDF], ['a.svg', PDF], ['a.exe', PDF], ['a.docm', XLSX], ['pdf', PDF], ['a.constructor', PDF], ['a.pdf', Buffer.alloc(0)], ['a.csv', Buffer.from([65, 0, 66])]]) assert.ok(P.fileType(name, bytes).error, name);
});

test('an approval holds until the model leaves live use', () => {
  const a = { step: 'Approved', to_status: 'Live' }, ask = { step: 'Asked', to_status: 'Live' };
  assert.deepEqual(P.goLive([ask, a]), { approval: a, ask: null, refused: null, any: true, history: [ask, a] });
  assert.equal(P.goLive([a, { step: 'Ended' }]).approval, null);
  assert.equal(P.goLive([a, ask, { step: 'Refused' }]).approval, a, 'a refusal of a new request leaves the old approval');
  const live = { name: 'M', kind: 'Model', status: 'Live' }, has = (m, goLive) => computeModel(m, { goLive }).attention.includes('Live without approval');
  assert.deepEqual([has(live, P.goLive([])), has(live, P.goLive([a])), has({ ...live, status: 'Live with exception' }, P.goLive([a])), has({ ...live, status: 'Proposed' }, P.goLive([])), has({ ...live, kind: 'Rule' }, P.goLive([]))], [true, false, true, false, false]);
});

test('a yes with nothing behind it is not shown as proof', () => {
  const today = todayIST(), gap = (key) => ({ key, status: 'Not started' });
  const m = { id: '1', name: 'Bought', model_ref: 'B', kind: 'Model', status: 'Live', source: 'Vendor', vendor_contract: 'Yes', model_type: 'Generative AI', customer_facing: 'Yes', customers_told: 'Yes', fallback: 'Staff', proofs: [], claims: {}, last_switch_test_on: null };
  const run = (x) => evidence({ gaps: ['contracts', 'tell_customers', 'fallbacks'].map(gap), models: [{ ...x, ...computeModel(x, { lastPass: x.last_switch_test_on }) }], summary: { facts: {}, byTier: {}, limits: [] }, today }).rows.map((r) => r.state);
  assert.deepEqual(run(m), ['Open', 'Open', 'Open']);
  const lacking = () => pointsOf({ ...m, ...computeModel(m) }).filter((p) => p.missing.some((x) => x.at === 'proof')).map((p) => p.key);
  assert.deepEqual(lacking(), ['fallback', 'contract', 'built_on', 'stressed', 'explained', 'told']);
  const claims = { contract: { detail: { documents: '1', audit: '2', continuity: '4', exit: '3' } }, notice: { detail: { words: 'w' } }, fallback: { detail: { run_by: 'A', tried_on: today } } };
  assert.deepEqual(run({ ...m, claims }), ['Written', 'Written', 'Written'], 'typed in, with no file and no passed test');
  const proofs = ['contract', 'notice'].map((about) => ({ about }));
  assert.deepEqual(run({ ...m, claims, proofs, last_switch_test_on: today }), ['Shown', 'Shown', 'Shown']);
  assert.deepEqual(run({ ...m, claims: { ...claims, contract: { detail: { documents: '1' } }, fallback: { detail: { run_by: 'A' } } } }), ['Open', 'Written', 'Open']);
});

const ready = !!process.env.DATABASE_URL && !!process.env.JWT_SECRET;
test('over HTTP: files, claims and going live', { skip: ready ? false : 'needs DATABASE_URL and JWT_SECRET' }, async (t) => {
  assert.equal((await dbReady()).ok, true);
  const pool = getPool(), srv = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true' });
  const names = ['pra', 'prb', 'pre', 'prp', 'prv'], people = [];
  for (const n of names) people.push(await createTenant(pool, n));
  const [a, b, ed, ap, vi] = people;
  const as = (u) => async (method, url, body) => {
    const form = body instanceof FormData, res = await fetch(`${srv.base}/api/model-inventory${url}`, { method, headers: { Authorization: `Bearer ${tokenFor(u)}`, ...(form ? {} : { 'Content-Type': 'application/json' }) }, body: form ? body : body && JSON.stringify(body) });
    const buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, headers: res.headers, buf, body: /json/.test(res.headers.get('content-type') || '') ? JSON.parse(buf) : null };
  };
  const [A, B, E, AP, VI] = people.map(as);
  const file = (bytes, name, fields) => { const f = new FormData(); for (const [k, v] of Object.entries(fields)) f.append(k, v); f.append('file', new Blob([bytes]), name); return f; };
  const live = (as_, id, extra = {}) => as_('GET', `/models/${id}`).then((r) => as_('POST', `/models/${id}/go-live`, { step: 'approve', to: 'Live', done_by: 'Head of risk', committee_later: true, reason: 'Read the validation', seen: r.body.open_if_live[extra.to || 'Live'], seen_record: r.body.before_live.seen, ...extra }));
  /** Scored, tier approved and validated: what an approval needs first. */
  const readied = async (id) => { await E('PUT', `/models/${id}/scores`, { scores: Array(11).fill(1), scored_by: 'Analyst' }); await A('POST', `/models/${id}/tier-decision`, { action: 'approve', decided_by: 'CRO', reason: 'Agreed', seen: { score: 0, tier: 'Low' } }); return A('POST', `/models/${id}/validations`, { reason: 'Before going live', finished_on: todayIST(), validator: 'V', independent: true, outcome: 'Fit for use', summary: 'Good' }); };
  try {
    for (const [u, access] of [[ed, 'Editor'], [ap, 'Approver'], [vi, 'Viewer']]) await pool.query(`INSERT INTO mi_members (member_id, user_id, access) VALUES ($1, $2, $3)`, [u.id, a.id, access]);

    await t.test('an Editor can never make a model live', async () => {
      const made = await E('POST', '/models', { model_ref: 'E-1', name: 'New score', kind: 'Model', status: 'Proposed' }), id = made.body.model.id;
      for (const status of ['Live', 'Live with exception']) { const r = await E('PATCH', `/models/${id}`, { status }); assert.deepEqual([r.status, r.body.code], [409, 'NEEDS_APPROVAL']); }
      assert.equal((await A('PATCH', `/models/${id}`, { status: 'Live' })).status, 409, 'not even an Admin, without saying why');
      assert.equal((await live(E, id)).status, 403);
      // The other doors.
      const listed = await E('POST', '/models', { model_ref: 'E-2', name: 'Running score', kind: 'Model', status: 'Live' });
      assert.deepEqual([listed.status, listed.body.model.status, listed.body.model.go_live.ask.to_status], [201, 'To confirm', 'Live']);
      const quick = await E('POST', '/points/models', { name: 'Quick one', live: true });
      assert.equal(quick.body.models.find((m) => m.id === quick.body.id).status, 'To confirm');
      const rule = await E('POST', '/models', { model_ref: 'E-3', name: 'Age rule', kind: 'Rule', status: 'Live' });
      assert.equal(rule.body.model.status, 'Live', 'a fixed rule is not a model');
      await pool.query(`INSERT INTO mi_suggestions (user_id, model_id, kind, payload, made_by, source) VALUES ($1, $2, 'field', '{"field":"status","value":"Live"}', 'x', '{"file":"f"}')`, [a.id, id]);
      const s = (await pool.query(`SELECT id FROM mi_suggestions WHERE model_id = $1`, [id])).rows[0].id;
      assert.equal((await E('POST', `/suggestions/${s}`, { accept: true, decided_by: 'E' })).status, 409);
      const csv = file(Buffer.from('Model ID,Model name,Status\nE-1,New score,Live\n'), 'list.csv', {}), look = await AP('POST', '/import', csv);
      assert.equal(look.status, 200, look.buf.toString());
      assert.match((look.body.notes || []).join(' '), /not approved to go live/);
      assert.equal(look.body.counts.update, 0);
      assert.equal((await A('GET', `/models/${id}`)).body.model.status, 'Proposed');
    });

    await t.test('ask, refuse, approve, and what the approval keeps', async () => {
      const id = (await E('POST', '/models', { model_ref: 'G-1', name: 'Limit model', kind: 'Model', status: 'In validation' })).body.model.id;
      const ask = { step: 'ask', to: 'Live', done_by: 'Editor', reason: 'Validation is done' };
      assert.equal((await VI('POST', `/models/${id}/go-live`, ask)).status, 403);
      assert.equal((await B('POST', `/models/${id}/go-live`, ask)).status, 404);
      assert.equal((await AP('POST', `/models/${id}/go-live`, { ...ask, step: 'refuse' })).status, 409, 'nothing to refuse');
      let r = await E('POST', `/models/${id}/go-live`, ask);
      assert.ok(r.body.model.attention.includes('Waiting for approval to go live'));
      assert.equal(r.body.model.status, 'In validation');
      r = await AP('POST', `/models/${id}/go-live`, { ...ask, step: 'refuse', done_by: 'Approver', reason: 'Not yet' });
      assert.equal(r.body.model.go_live.refused.reason, 'Not yet');
      await A('PUT', '/team/two-people', { on: true });
      assert.equal((await live(AP, id)).body.code, 'SECOND_PERSON');
      await AP('POST', `/models/${id}/go-live`, ask);
      assert.equal((await live(AP, id)).body.code, 'SECOND_PERSON', 'nobody approves their own request');
      assert.equal((await live(A, id)).body.code, 'NOT_READY', 'nothing goes live without a tier that a person approved');
      await readied(id);
      assert.equal((await live(A, id, { seen: [] })).status, 409, 'the open points must have been shown');
      r = await live(A, id);
      assert.equal(r.status, 201, r.buf.toString());
      assert.deepEqual([r.body.model.status, r.body.model.go_live.approval.done_by, r.body.model.go_live.approval.account_email], ['Live', 'Head of risk', a.email]);
      assert.ok(r.body.model.go_live.approval.still_open.includes('No fallback'));
      assert.ok(!r.body.model.attention.includes('Live without approval'));
      await A('PUT', '/team/two-people', { on: false, why: 'Only one approver is left this week.' });

      const soon = addMonths(todayIST(), 1), later = addMonths(todayIST(), 3);
      for (const ends_on of [undefined, todayIST(), 'soon']) assert.equal((await live(AP, id, { to: 'Live with exception', ends_on })).status, 400, String(ends_on));
      assert.equal((await live(AP, id, { to: 'Live with exception', ends_on: soon })).body.field, 'controls', 'an exception needs controls');
      const controls = 'An officer reads each result';
      r = await live(AP, id, { to: 'Live with exception', ends_on: soon, controls });
      assert.deepEqual([r.body.model.status, r.body.model.exception_ends_on, r.body.model.go_live.approval.ends_on], ['Live with exception', soon, soon]);
      assert.equal((await E('PATCH', `/models/${id}`, { exception_ends_on: later })).status, 409, 'an Editor cannot make an exception longer');
      assert.equal((await live(AP, id, { to: 'Live with exception', ends_on: later, controls })).status, 201);
      for (const x of [{ status: 'Suspended' }, { status: 'Decommissioned' }, { kind: 'Rule' }]) assert.deepEqual(Object.values(await E('PATCH', `/models/${id}`, x).then((y) => ({ s: y.status, c: y.body.code }))), [409, 'NEEDS_APPROVAL'], 'an Editor cannot take it out of live use');
      assert.equal((await AP('PATCH', `/models/${id}`, { status: 'Suspended' })).status, 200);
      assert.equal((await pool.query(`SELECT account_email FROM mi_go_live WHERE model_id = $1 AND step = 'Ended'`, [id])).rows[0].account_email, ap.email);
      const back = await E('PATCH', `/models/${id}`, { status: 'Live with exception' });
      assert.equal(back.status, 409, 'and the old approval does not bring it back');
      assert.equal((await A('GET', `/models/${id}`)).body.model.go_live.approval, null);
      assert.equal((await A('DELETE', `/models/${id}`)).status, 409);
    });

    await t.test('files: kept whole, told apart, and closed to others', async () => {
      const id = (await A('POST', '/models', { model_ref: 'F-1', name: 'Bureau score', kind: 'Model', status: 'Live', source: 'Vendor' })).body.model.id;
      const v = await A('POST', `/models/${id}/validations`, { reason: 'Periodic', finished_on: todayIST(), validator: 'V', independent: true, outcome: 'Fit for use', summary: 'Good' }), vid = v.body.model.life.validations[0].id;
      const at = { about: 'validation', ref_id: vid, added_by: 'Asha', note: 'Signed copy' };
      assert.equal((await VI('POST', `/models/${id}/proofs`, file(PDF, 'v.pdf', at))).status, 403);
      assert.equal((await B('POST', `/models/${id}/proofs`, file(PDF, 'v.pdf', at))).status, 404);
      for (const [f, why] of [[file(Buffer.from('<script>'), 'v.pdf', at), 'not a pdf'], [file(PDF, 'v.html', at), 'type'], [file(PDF, 'v.pdf', { ...at, about: 'gap' }), 'about'], [file(PDF, 'v.pdf', { ...at, ref_id: '' }), 'ref'], [file(PDF, 'v.pdf', { ...at, added_by: '' }), 'name']]) assert.equal((await E('POST', `/models/${id}/proofs`, f)).status, 400, why);
      assert.equal((await E('POST', `/models/${id}/proofs`, file(PDF, 'v.pdf', { ...at, ref_id: crypto.randomUUID() }))).status, 404);
      let r = await E('POST', `/models/${id}/proofs`, file(PDF, 'रिपोर्ट "signed".pdf', at));
      assert.equal(r.status, 201, r.buf.toString());
      const [p] = r.body.model.proofs;
      assert.deepEqual([p.sha256, p.added_by, p.account_email, p.size], [crypto.createHash('sha256').update(PDF).digest('hex'), 'Asha', ed.email, PDF.length]);
      assert.equal((await E('POST', `/models/${id}/proofs`, file(PDF, 'again.pdf', at))).status, 409, 'the same file twice');
      const got = await VI('GET', `/proofs/${p.id}/file`);
      assert.ok(got.buf.equals(PDF));
      assert.match(got.headers.get('content-disposition'), /^attachment; filename="[\x20-\x7e]+"; filename\*=UTF-8''/);
      assert.deepEqual([got.headers.get('x-content-type-options'), got.headers.get('content-type')], ['nosniff', 'application/pdf']);
      assert.equal((await B('GET', `/proofs/${p.id}/file`)).status, 404, 'another lender');

      // The click from an RBI point.
      const g = await VI('GET', '/gaps/validate/proof');
      assert.deepEqual([g.body.items[0].files[0].id, g.body.items[0].by, g.body.items[0].on, g.body.items[0].model.name], [p.id, 'V', todayIST(), 'Bureau score']);
      assert.equal((await VI('GET', `/models/${id}/points/validated/proof`)).body.items[0].files.length, 1);
      assert.equal((await VI('GET', `/models/${id}/points/listed/proof`)).body.items[0].account, a.email);
      for (const bad of ['/gaps/nope/proof', `/models/${id}/points/nope/proof`, `/models/${id}/points/constructor/proof`]) assert.equal((await VI('GET', bad)).status, 404, bad);
      assert.equal((await B('GET', `/models/${id}/points/validated/proof`)).status, 404);
      assert.deepEqual((await B('GET', '/gaps/validate/proof')).body.items, []);
      const policy = await E('POST', '/gaps/policy/proofs', file(PDF, 'policy.pdf', { added_by: 'Asha' }));
      assert.equal(policy.body.files[0].file_name, 'policy.pdf');

      // A yes with what stands behind it.
      const c = { claim: 'contract', contract: 'Agreement of May', documents: '7', audit: '11', said_by: 'Asha' };
      r = await E('POST', `/models/${id}/claims`, c);
      assert.deepEqual([r.status, r.body.model.vendor_contract], [201, 'No'], 'one clause is missing, so the answer is no');
      r = await E('POST', `/models/${id}/claims`, { ...c, continuity: '15', exit: '18' });
      assert.deepEqual([r.body.model.vendor_contract, r.body.model.claims.contract.detail.exit], ['Yes', '18']);
      r = await E('POST', `/models/${id}/claims`, { claim: 'fallback', what: 'Manual check', run_by: 'Ops', tried_on: todayIST(), said_by: 'Asha' });
      assert.equal(r.body.model.fallback, 'Manual check');
      for (const bad of [{ claim: 'x' }, { claim: 'constructor' }, { claim: 'notice', words: 'Hi', said_by: 'A' }, { claim: 'fallback', what: 'x', run_by: 'y', tried_on: '2099-01-01', said_by: 'A' }]) assert.equal((await E('POST', `/models/${id}/claims`, bad)).status, 400, JSON.stringify(bad));
      const contracts = await VI('GET', '/gaps/contracts/proof');
      assert.match(contracts.body.items[0].claim, /Documents: 7\. Audit: 11\. Keeping it running: 15\. Exit: 18/);
      const report = await A('POST', '/evidence');
      assert.equal(report.buf.subarray(0, 4).toString(), '%PDF');

      // The record check sees a file that was swapped or lost behind Halvor's back.
      assert.deepEqual((await A('GET', '/trust')).body.problems, []);
      await pool.query(`ALTER TABLE mi_proof_files DISABLE TRIGGER trg_mi_proof_files_no_rewrite`);
      await pool.query(`UPDATE mi_proof_files SET bytes = 'other' WHERE proof_id = $1`, [p.id]);
      await pool.query(`ALTER TABLE mi_proof_files ENABLE TRIGGER trg_mi_proof_files_no_rewrite`);
      assert.deepEqual((await A('GET', '/trust')).body.problems.map((x) => x.problem), ['file']);
      assert.equal((await A('GET', `/proofs/${p.id}/file`)).body.code, 'FILE_CHANGED');
      await assert.rejects(pool.query(`UPDATE mi_proofs SET sha256 = repeat('a', 64) WHERE id = $1`, [p.id]), /cannot be changed/);

      const back = { reason: 'Wrong file', taken_by: 'Approver' };
      assert.equal((await E('POST', `/proofs/${p.id}/take-back`, back)).status, 403);
      assert.equal((await B('POST', `/proofs/${p.id}/take-back`, back)).status, 404);
      r = await AP('POST', `/proofs/${p.id}/take-back`, back);
      assert.equal(r.body.model.proofs.find((x) => x.id === p.id).taken_back.reason, 'Wrong file');
      assert.equal((await A('GET', `/proofs/${p.id}/file`)).status, 410);
      assert.equal((await pool.query(`SELECT 1 FROM mi_proof_files WHERE proof_id = $1`, [p.id])).rowCount, 0);
      assert.equal((await VI('GET', '/gaps/validate/proof')).body.items[0].files.length, 0);
      assert.deepEqual((await A('GET', '/trust')).body.problems, []);
      assert.equal((await A('DELETE', `/models/${id}`)).status, 409);

      const zip = await A('POST', '/handover/copy');
      assert.equal(zip.status, 200, zip.buf.toString().slice(0, 300));
      assert.ok(zip.buf.includes(Buffer.from('Proof files/Company policy policy.pdf')) && zip.buf.includes(PDF));
      assert.equal((await A('GET', '/handover')).body.copy.current, true);
    });
  } finally {
    for (const p of people) await deleteTenant(pool, p.id);
    await srv.stop?.();
    await pool.end();
  }
});

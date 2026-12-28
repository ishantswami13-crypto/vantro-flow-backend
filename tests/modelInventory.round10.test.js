// FILE: tests/modelInventory.round10.test.js
// What experts 11 to 20 of the ninth round ran into: "None" that counted as a
// contract clause, a committee that decided after the approval, incidents that
// got worse, a fairness limit that an Editor could lower, scores piled up at
// the top, and backups that reached back one week only.
//
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.round10.test.js
// The HTTP part skips (never passes silently) without a database.

const test = require('node:test');
const assert = require('node:assert/strict');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');
const { getPool } = require('../lib/db/pg');
const L = require('../lib/domain/modelInventory/logic');
const P = require('../lib/domain/modelInventory/performance');
const F = require('../lib/domain/modelInventory/fairness');
const PR = require('../lib/domain/modelInventory/proof');
const INC = require('../lib/domain/modelInventory/incidents');
const { text } = require('../lib/domain/modelInventory/validate');
const { documentText } = require('../lib/domain/modelInventory/documentText');
const { staying } = require('../deploy/offline/bin/halvor');

const today = L.todayIST(), day = (n) => new Date(Date.parse(today) + n * 864e5).toISOString().slice(0, 10);

test('"None" in the box for a clause is no clause', () => {
  const read = (v) => text(v, 'The clause', 300, { clause: true }).value;
  for (const v of ['None', 'n/a', 'No such clause', 'Not in the contract', 'The contract is silent', 'not given']) assert.equal(read(v), null, v);
  for (const v of ['Clause 14.2', 'Schedule 3, notice of 90 days', 'Annexure B', 'No. 12']) assert.equal(read(v), v, v);
  assert.equal(PR.clausesOf({ documents: 'Clause 9', audit: 'None', exit: 'Clause 14' }).length, 2, 'also in a record from before');
  assert.deepEqual([PR.contractEnded({ ends_on: '2026-01-01' }, '2026-01-02'), PR.contractEnded({ ends_on: '2026-01-02' }, '2026-01-02'), PR.contractEnded({})], [true, false, false]);
});

test('scores piled up at the top are a group of their own', () => {
  // 30% of the customers have the top score of 900. Later 60% do.
  const pile = (share) => ({ scores: Array.from({ length: 1000 }, (_, i) => (i < share * 1000 ? 900 : 300 + ((i * 7919) % 500))), bad: null, blank: 0 });
  const ref = P.runCheck(pile(0.3), { higherIsSafer: true }).result, later = P.runCheck(pile(0.6), { higherIsSafer: true, reference: ref });
  assert.equal(later.state, 'Over');
  assert.deepEqual(P.runCheck({ scores: Array(500).fill(700), bad: null, blank: 0 }, { higherIsSafer: true }).result.edges, []);
});

test('how serious an incident is may change, and both answers stay', () => {
  const i = INC.settle({ severity: 'Low', customers: 4, steps: [{ kind: 'Update', severity: 'High', customers: 900 }, { kind: 'Escalated', told: 'Chief Risk Officer', step_on: '2026-02-03', step_at: '14:30' }] });
  assert.deepEqual([i.severity, i.severity_first, i.escalated.length, i.state], ['High', 'Low', 1, 'Open']);
  assert.match(INC.inWords(i), /First written down as Low, now High\. Chief Risk Officer was told on 3 Feb 2026 at 14:30\./);
});

test('the words for a fairness test hold every rate, the limit and the groups nobody can judge', () => {
  const r = F.compare({ groups: [{ name: 'Women', n: 400, approved: 240, bad: 0, known: 0 }, { name: 'Men', n: 600, approved: 390, bad: 0, known: 0 }, { name: 'Other', n: 6, approved: 1, bad: 0, known: 0 }], rows: 1006, blank: 0 }, 0.7);
  const say = F.inWords({ state: r.state, least_ratio: '0.7', result: r.result });
  assert.match(say, /Men 65%, Women 60%/); assert.match(say, /the limit is 70%/); assert.match(say, /fewer than \d+ applications: Other \(6\)/); assert.match(say, /looser than the 80% that Halvor starts from/);
});

test('backups reach back a year without filling the disk', () => {
  const names = Array.from({ length: 500 }, (_, i) => `halvor-${new Date(Date.UTC(2027, 5, 30) - i * 864e5).toISOString().slice(0, 10)}-020000.dump`);
  const kept = staying([...names, 'status.json', 'before-restore-2027-01-01-020000.dump']);
  assert.deepEqual(kept.slice(0, 7), names.slice(0, 7));
  assert.ok(kept.length <= 7 + 5 + 12 && kept.length >= 7 + 11, String(kept.length));
  assert.deepEqual(kept.filter((f) => f.endsWith('-31-020000.dump') || /-(30|28)-/.test(f)).map((f) => f.slice(7, 14)).filter((x, i, l) => l.indexOf(x) === i).length, 12, 'the last day of each of 12 months');
  // Day after day, what one run keeps is enough for the next.
  let disk = []; for (const f of [...names].reverse()) disk = staying([...disk, f]);
  assert.deepEqual(disk, kept);
});

test('over HTTP', { timeout: 180000 }, async (t) => {
  if (!(await dbReady())) { t.skip('no database'); return; }
  const pool = getPool(), owner = await createTenant(pool), ed = await createTenant(pool), app = await createTenant(pool);
  const srv = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true' });
  const as = (u) => async (method, url, body, file) => {
    const headers = { Authorization: `Bearer ${tokenFor(u)}` };
    let sent = body && JSON.stringify(body);
    if (file) { sent = new FormData(); for (const [k, v] of Object.entries(body)) sent.append(k, String(v)); sent.append(file.field || 'file', new Blob([file.data]), 'answers.csv'); } else headers['Content-Type'] = 'application/json';
    const res = await fetch(`${srv.base}/api/model-inventory${url}`, { method, headers, body: sent }), buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, buf, body: /json/.test(res.headers.get('content-type') || '') ? JSON.parse(buf) : null };
  };
  const [O, E, A] = [owner, ed, app].map(as);
  const ok = (r) => { assert.ok(r.status < 300, `${r.status} ${JSON.stringify(r.body)}`); return r; };
  const papers = async (url) => { const d = await documentText(ok(await O('POST', url, {})).buf, 'x.pdf'); if (process.env.KEEP_PAPERS) require('fs').writeFileSync(`${process.env.KEEP_PAPERS}/r10.txt`, String(d.text || d)); return String(d.text || d).replace(/\s+/g, ' '); };
  const model = async (id) => (await O('GET', `/models/${id}`)).body.model;
  try {
    for (const [u, access] of [[ed, 'Editor'], [app, 'Approver']]) await pool.query(`INSERT INTO mi_members (member_id, user_id, access) VALUES ($1, $2, $3)`, [u.id, owner.id, access]);
    const id = ok(await O('POST', '/models', { model_ref: 'R10', name: 'Bought score', status: 'Live', kind: 'Model', kind_reason: 'It is estimated from data.', source: 'Vendor', vendor: 'Example Analytics', owner: 'Asha Rao' })).body.model.id;

    await t.test('a contract without a clause, or one that has ended, does not count', async () => {
      const c = { claim: 'contract', contract: 'Master agreement of 4 April 2024', documents: 'Clause 9', audit: 'None', continuity: 'Clause 12', exit: 'Clause 14', said_by: 'Ravi' };
      ok(await E('POST', `/models/${id}/claims`, c));
      let m = await model(id);
      assert.deepEqual([m.vendor_contract, m.claims.contract.detail.audit], ['No', null]);
      ok(await E('POST', `/models/${id}/claims`, { ...c, audit: 'Clause 11', ends_on: day(-3) }));
      m = await model(id);
      assert.equal(m.vendor_contract, 'Yes'); assert.ok(m.attention.includes('Vendor contract gap'), 'it has ended');
      assert.match(await papers('/evidence'), /Vendor contract has ended/);
      assert.equal((JSON.stringify((await O('GET', '/reviews')).body.people).match(/"what":"[^"]*vendor contract/g) || []).length, 1, 'one line for it, not two');
      ok(await E('POST', `/models/${id}/claims`, { ...c, mitigants: 'We test the output every quarter and keep a second vendor ready.', ends_on: day(200), exit: 'No such clause' }));
      const say = await papers('/evidence');
      assert.doesNotMatch(say, /Vendor contract has ended/); assert.match(say, /what is done about it, as paragraph 45 asks/);
    });

    await t.test('the decision of a committee that met later is added, once, and the approval stays as it was', async () => {
      const x = (step) => ({ step, to: 'Live with exception', ends_on: day(60), controls: 'An officer reads each result', done_by: 'Asha', reason: 'Read it', committee_later: true });
      const n = ok(await E('POST', '/models', { model_ref: 'C10', name: 'New score', status: 'Proposed', kind: 'Model', kind_reason: 'It is estimated from data.', owner: 'Dev Shah', version: '1' })).body.model.id;
      const later = { step: 'committee', done_by: 'Meera Iyer', reason: 'Agreed as it stands', outcome: 'Agreed', committee: 'Model risk committee', committee_on: today, committee_minute: '14/2026' };
      assert.equal((await A('POST', `/models/${n}/go-live`, later)).status, 409, 'nothing waits yet');
      await E('PUT', `/models/${n}/scores`, { scores: Array(11).fill(1), scored_by: 'Analyst' });
      const tier = (await O('GET', `/models/${n}`)).body.model;
      ok(await A('POST', `/models/${n}/tier-decision`, { action: 'approve', decided_by: 'Asha', reason: 'Agreed', seen: { score: tier.score ?? 0, tier: tier.tier } }));
      const d = (await A('GET', `/models/${n}`)).body, to = 'Live with exception';
      const r = ok(await A('POST', `/models/${n}/go-live`, { ...x('approve'), seen: d.open_if_live[to], seen_record: d.before_live.seen }));
      assert.equal(r.body.model.go_live.approval.committee_missing, true);
      assert.equal((await E('POST', `/models/${n}/go-live`, later)).status, 403);
      assert.equal((await A('POST', `/models/${n}/go-live`, { ...later, committee_minute: '' })).body.field, 'committee_minute');
      assert.equal((await A('POST', `/models/${n}/go-live`, { ...later, done_by: 'Model risk committee' })).body.field, 'done_by');
      const a = ok(await A('POST', `/models/${n}/go-live`, later)).body.model.go_live.approval;
      assert.deepEqual([a.committee_missing, a.done_by, a.record.committee_minute, a.committee_added.by, a.created_at], [false, 'Asha', '14/2026', 'Meera Iyer', r.body.model.go_live.approval.created_at]);
      assert.equal((await A('POST', `/models/${n}/go-live`, later)).status, 409, 'only once');
      assert.equal((await model(n)).status, to, 'the model stays where it was');
    });

    await t.test('an incident gets worse, somebody higher is told, and only an Approver plays it down', async () => {
      const i = ok(await E('POST', `/models/${id}/incidents`, { kind: 'Wrong results', severity: 'Low', title: 'Wrong field', happened_on: day(-3), noticed_on: day(-2), reported_by: 'Asha' })).body.model.life.incidents[0];
      const step = (who, b) => who('POST', `/incidents/${i.id}/steps`, { done_by: 'Ravi', ...b }), now = (r) => ok(r).body.model.life.incidents.find((x) => x.id === i.id);
      assert.equal(now(await step(E, { kind: 'Update', note: 'It touched every loan', severity: 'High', customers: '900' })).severity, 'High');
      assert.match(JSON.stringify((await O('GET', '/waiting')).body), /Nobody higher is written down as told/);
      assert.equal((await step(E, { kind: 'Escalated', note: 'What we know', step_on: today })).body.field, 'told');
      assert.equal((await step(E, { kind: 'Escalated', told: 'Chief Risk Officer', note: 'What we know', step_on: today, step_at: '25:00' })).body.field, 'step_at');
      for (const who of ['Chief Risk Officer', 'Managing Director']) now(await step(E, { kind: 'Escalated', told: who, note: 'What we know', step_on: today, step_at: '09:05' }));
      assert.doesNotMatch(JSON.stringify((await O('GET', '/waiting')).body), /Nobody higher is written down as told/);
      const no = await step(E, { kind: 'Update', note: 'Not so bad', severity: 'Low' });
      assert.deepEqual([no.status, no.body.code], [403, 'NEEDS_ACCESS']);
      now(await step(E, { kind: 'Stopped', note: 'The old rules took over', step_on: today }));
      assert.equal((await step(E, { kind: 'Stopped', note: 'again', step_on: today })).status, 409);
      const end = ok(await step(A, { kind: 'Closed', cause: 'A field was renamed.', put_right: 'Scored again.', finding: 'Check field names every night', owner: 'Data team' })).body.model;
      assert.equal(end.life.findings.find((f) => /field names/.test(f.title)).severity, 'High', 'as serious as it became');
      assert.deepEqual((await O('GET', '/trust')).body.problems, []);
    });

    await t.test('an Editor does not lower the limit of a fairness test', async () => {
      const csv = { data: `who,result\n${Array.from({ length: 1000 }, (_, i) => `${i % 2 ? 'Women' : 'Men'},${i % 2 ? (i % 20 < 11 ? 'yes' : 'no') : (i % 20 < 14 ? 'yes' : 'no')}`).join('\n')}` };
      const b = { label: 'Q3', data_to: day(-10), run_by: 'Ravi', attribute: 'Gender', group: 'who', decision: 'result', approved: 'yes', sure: 'true' };
      const no = await E('POST', `/models/${id}/fairness`, { ...b, least: 60 }, csv);
      assert.deepEqual([no.status, no.body.field], [403, 'least'], JSON.stringify(no.body));
      ok(await E('POST', `/models/${id}/fairness`, b, csv));
      ok(await A('POST', `/models/${id}/fairness`, { ...b, least: 60, least_why: 'Few loans in this group so far, checked by hand' }, csv));
      ok(await E('POST', `/models/${id}/fairness`, { ...b, least: 60 }, csv));
    });

    await t.test('marked answers are kept, and a chat tool with bad ones shows', async () => {
      const chat = ok(await O('POST', '/models', { model_ref: 'B10', name: 'Chat tool', status: 'Live', model_type: 'Generative AI', kind: 'Model', kind_reason: 'It writes answers.', owner: 'Asha Rao' })).body.model.id;
      const file = { field: 'files', data: `no,mark\n${Array.from({ length: 100 }, (_, i) => `${i},${i < 20 ? 'made up' : 'right'}`).join('\n')}` };
      const r = ok(await E('POST', `/models/${chat}/deep/answers`, { label: 'December', data_to: today, run_by: 'Ravi', options: JSON.stringify({ id: 'no', mark: 'mark' }) }, file));
      assert.equal((r.body.tests || [r.body.test]).find((x) => x.kind === 'answers').state, 'Over');
      assert.match(await papers('/evidence'), /Too many wrong or made- ?up answers/);
    });
  } finally { await srv.stop(); for (const u of [owner, ed, app]) await deleteTenant(pool, u.id); }
});

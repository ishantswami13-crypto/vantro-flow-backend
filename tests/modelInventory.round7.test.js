// FILE: tests/modelInventory.round7.test.js
// What the seventh round of testers got past, or were told wrongly: alarms by
// pure chance, a group that nobody approved and that passed, a failed test that
// was run again until it was clean, a live model that was deleted, a switch-off
// test that failed and showed nowhere, and doubles when a list came back.
//
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.round7.test.js
// The HTTP part skips (never passes silently) without a database.

const test = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');
const { getPool } = require('../lib/db/pg');
const L = require('../lib/domain/modelInventory/logic');
const C = require('../lib/domain/modelInventory/chance');
const F = require('../lib/domain/modelInventory/fairness');
const P = require('../lib/domain/modelInventory/performance');
const { alike, lookLike } = require('../lib/domain/modelInventory/nearName');
const { sayOpen } = require('../lib/domain/modelInventory/incidents');
const { suggest } = require('../lib/domain/modelInventory/importGuess');
const { cellDate } = require('../lib/domain/modelInventory/importWorkbook');
const { documentText } = require('../lib/domain/modelInventory/documentText');

const today = L.todayIST(), day = (n) => new Date(Date.parse(today) + n * 864e5).toISOString().slice(0, 10);
const sheet = (rows) => { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'Models'); return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }); };
/** Always the same numbers, so that a test never fails by chance itself. */
const dice = (a) => () => { a = (a + 0x6D2B79F5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const bell = (R) => Math.sqrt(-2 * Math.log(R() || 1e-9)) * Math.cos(2 * Math.PI * R());

test('what luck can do agrees with tables', () => {
  assert.ok(Math.abs(C.zFor(0.025) - 1.96) < 0.001);
  assert.ok(Math.abs(C.zShared(66) - C.zFor(0.025 / 66)) < 1e-12 && C.zShared(66) > 3.3);
  // The 99% point of chi-square with 9 degrees of freedom is 21.67.
  assert.ok(Math.abs(C.psiByLuck(1000, 1000, 10) - (2 / 1000) * 21.67) < 0.0002);
  // Lady tasting tea: 1 or fewer of 4 right, where 4 of 8 are: 17 in 70.
  assert.ok(Math.abs(C.soFew(1, 4, 3, 4) - 17 / 70) < 1e-9);
  assert.ok(C.soFew(0, 20, 600, 1000) < 1e-6);
});

test('customers that did not change raise no red alarm, and a real shift still does', () => {
  const limits = { psiWatch: 0.1, psiOver: 0.25, giniDrop: 0.05 }, R = dice(7), many = (n, move = 0) => Array.from({ length: n }, () => 600 + move + 50 * bell(R));
  let red = 0, seen = 0;
  for (let i = 0; i < 100; i++) {
    const o = { higherIsSafer: true, limits }, ref = P.runCheck({ scores: many(100), bad: null, blank: 0 }, o), now = P.runCheck({ scores: many(100), bad: null, blank: 0 }, { ...o, reference: ref.result });
    if (now.state === 'Over') red++;
    if (P.runCheck({ scores: many(100, 60), bad: null, blank: 0 }, { ...o, reference: ref.result }).state === 'Over') seen++;
  }
  assert.ok(red <= 8, `${red} of 100 false alarms`);
  assert.ok(seen >= 95, `${seen} of 100 real shifts seen`);
});

test('equal groups are not accused, and nobody approved never passes', () => {
  const R = dice(11), names = 'ABCDEFGHIJKL'.split('');
  let red = 0;
  for (let i = 0; i < 200; i++) {
    const groups = names.map((name) => { let approved = 0; for (let k = 0; k < 150; k++) if (R() < 0.4) approved++; return { name, n: 150, approved, known: 0, bad: 0 }; });
    if (F.compare({ groups, rows: 1800, blank: 0 }, 0.8).state === 'Over') red++;
  }
  assert.ok(red <= 12, `${red} of 200 false alarms with 12 equal groups`);
  const g = (name, n, approved) => ({ name, n, approved, known: 0, bad: 0 }), none = F.compare({ groups: [g('Men', 500, 300), g('Women', 500, 280), g('Other', 40, 0)], rows: 1040, blank: 0 }, 0.8);
  assert.equal(none.state, 'Watch');
  assert.match(none.result.reasons.join(' '), /Other: 0 of 40 approved/);
});

test('a list that comes back is held against the names that are here', () => {
  const hit = (a, b) => alike(a, b)?.score || 0;
  assert.ok(hit('Personal Loan Scorecard', 'personal loan score-card') >= 2);
  assert.ok(hit('PL Application Scorecard v2', 'Application scorecard PL') >= 3);
  assert.ok(hit('Bureau Score Vendor Model', 'Bureau Scroe Vendor') >= 2);
  for (const [a, b] of [['Collections bucket 1', 'Collections bucket 2'], ['Retail PD model', 'Retail LGD model'], ['Unsecured retail PD', 'Unsecured retail LGD'], ['Fraud model', 'Pricing model'], ['Two wheeler scorecard', 'Tractor scorecard'], ['Stage A model', 'Stage B model']]) assert.equal(hit(a, b), 0, `${a} is not ${b}`);
  const r = lookLike({ name: 'Fraud checks', values: { business_area: 'Cards' } }, [{ id: '1', model_ref: 'M-1', name: 'Fraud check', business_area: 'Loans' }, { id: '2', model_ref: 'M-2', name: 'Fraud check', business_area: 'Cards' }]);
  assert.deepEqual(r.map((x) => x.id), ['2', '1'], 'the same business area comes first');
});

test('words and dates of a list', () => {
  assert.equal(cellDate('2023/11/20'), '2023-11-20');
  assert.equal(cellDate('2023-11-20T00:00:00'), '2023-11-20');
  assert.equal(suggest({ name: 'FinBox scorecard' }, ['model_type', 'source']).model_type, undefined, 'a vendor calls anything a scorecard');
  assert.equal(suggest({ name: 'Shop loan scorecard' }, ['model_type']).model_type.value, 'Statistical');
  assert.equal(suggest({ name: 'Shop loan scorecard', developer: 'In house' }, ['source']).source.value, 'In-house');
  assert.equal(suggest({ name: 'Negative pincode list' }, ['kind']).kind.value, 'Rule');
});

test('an open incident in a few words', () => {
  assert.equal(sayOpen({ name: 'Fraud score' }, { severity: 'High', kind: 'Wrong results', customers_now: 1200, noticed_on: day(-9) }, today), 'Fraud score, High, wrong results, 1,200 customers affected, open for 9 days');
});

test('over HTTP: nothing that went wrong disappears', async (t) => {
  if (!(await dbReady()).ok) return t.skip('no database');
  const pool = getPool(), owner = await createTenant(pool), ed = await createTenant(pool), app = await createTenant(pool);
  const srv = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true', HALVOR_ONE_PC: '' });
  const as = (u) => async (method, url, body, file, more = {}, name = 'list.xlsx') => {
    const headers = { Authorization: `Bearer ${tokenFor(u)}` };
    let sent = body && JSON.stringify(body);
    if (file) { sent = new FormData(); for (const [k, v] of Object.entries(more)) sent.append(k, typeof v === 'string' ? v : JSON.stringify(v)); sent.append('file', new Blob([file]), name); } else headers['Content-Type'] = 'application/json';
    const res = await fetch(`${srv.base}/api/model-inventory${url}`, { method, headers, body: sent }), buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, buf, body: /json/.test(res.headers.get('content-type') || '') ? JSON.parse(buf) : null };
  };
  const [O, E, A] = [owner, ed, app].map(as);
  const ok = (r) => { assert.ok(r.status < 300, `${r.status} ${JSON.stringify(r.body)}`); return r; };
  const add = async (ref, over = {}) => ok(await O('POST', '/models', { model_ref: ref, name: `${ref} score`, status: 'Live', kind: 'Model', kind_reason: 'It is estimated from data.', commissioned_on: day(-700), ...over })).body.model.id;
  const pdf = async (r) => { const t = await documentText(ok(r).buf, 'x.pdf'); return (t.text || t).replace(/\s+/g, ' '); };
  const asked = async (key) => (await O('GET', '/gaps')).body.inspector.find((g) => g.key === key)?.rows || [];
  let r;
  try {
    for (const [u, access] of [[ed, 'Editor'], [app, 'Approver']]) await pool.query(`INSERT INTO mi_members (member_id, user_id, access) VALUES ($1, $2, $3)`, [u.id, owner.id, access]);

    await t.test('a switch-off test that failed after one that passed', async () => {
      const id = await add('S-1', { model_type: 'Generative AI' }), run = (on, result, yes) => E('POST', `/models/${id}/switch-tests`, { tested_on: on, how: 'In the test system', stopped: yes, nothing_calls: yes, fallback_worked: yes, result, tested_by: 'Ed' });
      ok(await run(day(-40), 'Pass', true));
      r = ok(await run(day(-3), 'Fail', false));
      assert.ok(r.body.model.attention.includes('Last switch-off test not passed'));
      assert.ok(!r.body.model.attention.includes('Switch-off never passed'));
      assert.match(await pdf(await O('POST', '/report', { prepared_by: 'Asha' })), /The last switch-off test was not passed: S-1 score/);
      r = ok(await run(day(-1), 'Pass', true));
      assert.ok(!r.body.model.attention.includes('Last switch-off test not passed'));
      assert.match((await asked('failed_runs')).map((x) => x.text).join(' '), /Switch-off test on .*: not passed, it did not stop.*\. A test on .* passed/, 'the failed one is still told');
    });

    await t.test('a live or scored entry is deleted by an Approver only, and the Board report tells it', async () => {
      const id = await add('X-1');
      r = await E('DELETE', `/models/${id}`);
      assert.deepEqual([r.status, r.body.code], [403, 'NEEDS_ACCESS']);
      ok(await A('DELETE', `/models/${id}`));
      const rows = await asked('removed');
      assert.match(rows[0].text, /X-1 score was deleted\. It was live, and not scored/);
      assert.equal(rows[0].model, null);
      assert.match(await pdf(await O('POST', '/report', { prepared_by: 'Asha' })), /X-1 score was deleted/);
      const slip = ok(await E('POST', '/models', { model_ref: 'X-2', name: 'A slip', status: 'To confirm' })).body.model.id;
      ok(await E('DELETE', `/models/${slip}`));
      assert.equal((await asked('removed')).length, 1, 'an entry made by mistake is no matter for the Board');
    });

    await t.test('scores given again that lower the risk are told', async () => {
      const id = await add('L-1'), score = (n) => E('PUT', `/models/${id}/scores`, { scores: Array(11).fill(n), scored_by: 'Ed' });
      ok(await score(3)); ok(await score(1));
      const [x] = (await asked('removed')).filter((q) => q.model?.id === id);
      assert.match(x.text, /The answers gave High\. New answers by Ed gave Low, with 11 of 11 changed/);
    });

    await t.test('a check outside its limits, and the friendlier sample after it', async () => {
      const id = await add('C-1'), R = dice(3), csv = (n, mid) => Buffer.from(['score', ...Array.from({ length: n }, () => Math.round(mid + 50 * bell(R)))].join('\n'));
      const up = (who, file, more) => who('POST', `/models/${id}/checks`, {}, file, { score: 'score', run_by: 'Ed', higher_is_safer: 'true', real_scores: 'true', ...more }, 's.csv'), moved = csv(800, 680);
      ok(await up(E, csv(800, 600), { label: 'Build sample', data_to: day(-90), reference: 'true' }));
      r = await up(E, moved, { label: 'Old one', data_to: day(-200) });
      assert.deepEqual([r.status, r.body.code, r.body.field], [400, 'OLDER', 'data_to']);
      r = ok(await up(E, moved, { label: 'October', data_to: day(-10) }));
      assert.equal(r.body.model.life.checks.find((c) => c.label === 'October').state, 'Over');
      r = await up(E, moved, { label: 'New base', data_to: day(-10), reference: 'true' });
      assert.deepEqual([r.status, r.body.code], [403, 'NEEDS_ACCESS']);
      r = await up(A, moved, { label: 'New base', data_to: day(-10), reference: 'true' });
      assert.deepEqual([r.status, r.body.code], [400, 'WHY_REPLACE']);
      r = ok(await up(A, moved, { label: 'New base', data_to: day(-10), reference: 'true', why: 'The model was built again on newer loans' }));
      assert.deepEqual(r.body.model.life.checks.find((c) => c.label === 'New base').result.replaces, { label: 'Build sample', data_to: day(-90), state: 'Over', why: 'The model was built again on newer loans' });
      const said = (await asked('failed_runs')).filter((x) => x.model?.id === id).map((x) => x.text).join(' ');
      assert.match(said, /Performance check, October: outside its limits/);
      assert.match(said, /New base, took the place of Build sample .* It is the same file as the one that failed/);
      const v = ok(await E('POST', `/models/${id}/validations`, { outcome: 'Fit for use', reason: 'Before going live', finished_on: today, validator: 'Audit team', independent: true, summary: 'All was checked' })).body.model.life.validations[0];
      assert.match(await pdf(await O('GET', `/validations/${v.id}/pdf`)), /One test found something and is not part of this validation: Performance check, October/);
    });

    await t.test('a corrected list updates what is here, once a person has said which is which', async () => {
      const one = await add('M-900', { name: 'Gold loan scorecard' });
      await add('M-901', { name: 'Bucket 1 collections score' });
      const buf = sheet([['Model name', 'Model ID', 'Intended use'], ['Gold Loan Score-card', 'GL-01', 'Approve gold loans'], ['Bucket 2 collections score', 'CB-02', 'Call order'], ['Shop fraud model', 'SF-01', 'Stop fraud']]);
      const send = async (more, apply) => { let x = await O('POST', `/import${apply ? '?apply=1' : ''}`, {}, buf, more); const m = x.body.match?.[0]; if (m) x = await O('POST', `/import${apply ? '?apply=1' : ''}`, {}, buf, { ...more, columns: { sheet: m.sheet, row: m.row, map: m.map } }); return x; };
      r = ok(await send({}));
      assert.deepEqual(r.body.looks.map((l) => [l.name, l.like[0].model_ref, l.said]), [['Gold Loan Score-card', 'M-900', null]]);
      const at = r.body.looks[0].at;
      r = await send({ fingerprint: r.body.fingerprint }, true);
      assert.deepEqual([r.status, r.body.code], [409, 'SAY_SAME']);
      assert.equal((await send({ same: { [at]: 'somebody else' } })).status, 400);
      r = ok(await send({ same: { [at]: one } }));
      assert.deepEqual([r.body.counts.new, r.body.counts.update], [2, 1]);
      r = ok(await send({ same: { [at]: one }, fingerprint: r.body.fingerprint }, true));
      const now = (await O('GET', `/models/${one}`)).body.model;
      assert.deepEqual([now.model_ref, now.name], ['GL-01', 'Gold Loan Score-card'], 'the ID and the name of the lender take the place of ours');
      assert.match((await O('GET', `/imports/${r.body.import_id}?file=csv`)).buf.toString(), /Same as an entry here,,"Yes: M-900, Gold loan scorecard"/);
      r = ok(await send({}));
      assert.deepEqual([r.body.looks, r.body.counts.new, r.body.counts.update], [[], 0, 0], 'the third time there is nothing to ask');
    });

    assert.deepEqual((await O('GET', '/trust')).body.problems ?? [], []);
  } finally {
    await srv.stop();
    for (const u of [ed, app, owner]) await deleteTenant(pool, u.id);
  }
});

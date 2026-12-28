// FILE: tests/modelInventory.round8.test.js
// What the eighth round of testers ran into: new IDs of a corrected list that
// were lost, a limit of the Board that somebody loosened in Settings, a failed
// switch-off test that did not say what failed, a requirement that looked proved
// and was not, and nothing that told a Board what happened since it last met.
//
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.round8.test.js
// The HTTP part skips (never passes silently) without a database.

const test = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');
const { getPool } = require('../lib/db/pg');
const L = require('../lib/domain/modelInventory/logic');
const { DEFAULT_SETTINGS } = require('../lib/domain/modelInventory/catalog');
const { judgedBy } = require('../lib/domain/modelInventory/policy');
const { compare } = require('../lib/domain/modelInventory/compare');
const { since, meetings } = require('../lib/domain/modelInventory/sinceLast');
const { planFor } = require('../lib/domain/modelInventory/validationPlan');
const { steps } = require('../lib/domain/modelInventory/nextSteps');
const { LIST } = require('../lib/domain/modelInventory/starter');
const LC = require('../lib/domain/modelInventory/lifecycle');
const { documentText } = require('../lib/domain/modelInventory/documentText');

const today = L.todayIST(), day = (n) => new Date(Date.parse(today) + n * 864e5).toISOString().slice(0, 10);
const sheet = (rows) => { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'Models'); return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }); };
const model = (over = {}, more = {}) => { const m = { id: 'a', model_ref: 'M-1', name: 'Loan score', kind: 'Model', status: 'Live', ...over }, life = { ...LC.empty(), ...more.life }; return { ...m, life, ...L.computeModel(m, { goLive: { approval: null, ask: null }, ...more, life, today }) }; };

test('the stricter of the policy and Settings counts, and a stricter Settings stays', () => {
  const loose = { ...DEFAULT_SETTINGS, limits: { overdueValidation: 0.5, exceptions: 0.02, oneVendor: 0.3 } }, policy = { limits: { overdueValidation: 0.1, exceptions: 0.05, oneVendor: 0.3 } };
  const j = judgedBy(loose, policy);
  assert.deepEqual(j.limits, { overdueValidation: 0.1, exceptions: 0.02, oneVendor: 0.3 });
  assert.equal(loose.limits.overdueValidation, 0.5, 'Settings itself is not touched');
  assert.equal(judgedBy(loose, null), loose);
  const models = [model({ id: 'a' }), ...['b', 'c', 'd', 'e'].map((id) => model({ id, last_validated_on: day(-10) }))];
  const [l] = L.summarise(models, j).limits;
  assert.deepEqual([l.over, l.limit, l.in_settings], [true, 0.1, 0.5]);
  assert.equal(L.summarise(models, loose).limits[0].over, false, 'Settings alone would have said Within');
});

test('a failed switch-off test says what failed, everywhere', () => {
  assert.equal(L.whatFailed({ result: 'Fail', stopped: false, nothing_calls: true, fallback_worked: true }), 'it did not stop');
  assert.equal(L.whatFailed({ result: 'Fail', stopped: false, nothing_calls: false, fallback_worked: false }), 'it did not stop, something still called it and the fallback did not work');
  assert.equal(L.whatFailed({ result: 'Partly' }), 'only part of it worked');
  const lastTest = { result: 'Fail', stopped: true, nothing_calls: true, fallback_worked: false, on: day(-3) }, was = model({ model_type: 'Generative AI' }, { lastPass: '2024-01-01' }), now = model({ model_type: 'Generative AI' }, { lastPass: '2024-01-01', lastTest });
  const [r] = L.reviews([now], [], today).filter((x) => x.what === 'Switch-off test');
  assert.equal(r.not_passed, 'the fallback did not work');
  const lines = compare([was], [now]).models[0].lines;
  assert.ok(lines.some((l) => l.tone === 'bad' && /Did not pass a switch-off test on .*: the fallback did not work/.test(l.text)));
  assert.ok(!lines.some((l) => l.tone === 'good'), 'a failed test is no good news');
  const s = steps({ models: [now], gaps: [], policy: null });
  assert.equal(s[0].key, 'unsafe', 'it comes before the paperwork');
  assert.ok(!s.some((x) => x.key === 'stop' && /can be switched off/.test(x.what) && x.why === ''), 'and is not asked for twice');
});

test('since the last meeting: four lists, and only what falls between the two days', () => {
  const before = model({ last_validated_on: '2020-01-01' }), after = model({ last_validated_on: '2020-01-01' }, { life: { incidents: [{ id: 'i', title: 'Wrong scores', severity: 'High', kind: 'Wrong results', state: 'Open', noticed_on: day(-5), customers: 40, customers_now: 40, steps: [], reported_by: 'Asha' }], findings: [{ id: 'f', title: 'Drift', severity: 'High', status: 'Open', raised_on: day(-4), raised_by: 'V', due_on: null }] } });
  const items = [{ key: 'settings', rows: [{ model: null, text: 'Limit for late validations: 0% became 50%.', who: 'a@x.in', on: day(-2) }, { model: null, text: 'Old.', who: null, on: day(-90) }] }, { key: 'one_person', rows: [{ text: 'Not here.', on: day(-1) }] }];
  const r = since({ from: day(-30), to: today, before: [before], after: [after], items, approvals: [{ model_id: 'a', step: 'Approved', to_status: 'Live', done_by: 'Ravi', reason: 'Tested', created_at: new Date() }, { model_id: 'a', step: 'Asked', created_at: new Date() }], policies: [], decisions: [] });
  assert.deepEqual(r.wrong.map((x) => x.what), ['High finding', 'High incident']);
  assert.match(r.wrong[1].text, /40 customers affected\. Still going on/);
  assert.deepEqual(r.looser.map((x) => x.text), ['Limit for late validations: 0% became 50%.']);
  assert.deepEqual(r.decided.map((x) => x.what), ['Approved to go live']);
  assert.ok(r.undone.some((x) => x.what === 'Validation overdue' && /Loan score \(M-1\)/.test(x.text)));
  assert.deepEqual(meetings({ approvals: [{ committee: 'Risk committee', committee_on: day(-9) }, { committee_on: today }], reports: [new Date(Date.now() - 20 * 864e5)] }, today).map((x) => x.on), [day(-9), day(-20)], 'today is not the last meeting');
});

test('a plan for each kind of model, and nobody marks their own work', () => {
  const text = (m) => JSON.stringify(planFor({ name: 'X', tier: 'High', ...m }));
  assert.match(text({ model_type: 'Statistical', source: 'In-house', developer: 'Dev team' }), /leaves out Dev team.*Score replay/);
  assert.match(text({ model_type: 'Statistical', source: 'Vendor' }), /The company that sold the model cannot be the validator.*vendor will not say.*Same cases, sent again/);
  assert.match(text({ model_type: 'Generative AI' }), /another customer's data/);
  assert.match(text({ model_type: 'Statistical', name: 'Expected credit loss model' }), /Defaults against provisions/);
  assert.match(text({}), /Not internal audit/);
});

test('the starting list does not guess how a model works', () => {
  assert.deepEqual(LIST.filter((s) => s.type === 'Machine learning').map((s) => s.key), []);
  assert.equal(LIST.find((s) => s.key === 'facematch').type, 'Vision or biometric');
});

test('over HTTP', async (t) => {
  if (!(await dbReady()).ok) return t.skip('no database');
  const pool = getPool(), owner = await createTenant(pool), ed = await createTenant(pool), app = await createTenant(pool), other = await createTenant(pool);
  const srv = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true', HALVOR_ONE_PC: '' });
  const as = (u) => async (method, url, body, file, more = {}, name = 'list.xlsx') => {
    const headers = { Authorization: `Bearer ${tokenFor(u)}` };
    let sent = body && JSON.stringify(body);
    if (file) { sent = new FormData(); for (const [k, v] of Object.entries(more)) sent.append(k, typeof v === 'string' ? v : JSON.stringify(v)); sent.append('file', new Blob([file]), name); } else headers['Content-Type'] = 'application/json';
    const res = await fetch(`${srv.base}/api/model-inventory${url}`, { method, headers, body: sent }), buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, buf, body: /json/.test(res.headers.get('content-type') || '') ? JSON.parse(buf) : null };
  };
  const [O, E, A, X] = [owner, ed, app, other].map(as);
  const ok = (r) => { assert.ok(r.status < 300, `${r.status} ${JSON.stringify(r.body)}`); return r; };
  const add = async (ref, over = {}) => ok(await O('POST', '/models', { model_ref: ref, name: `${ref} score`, status: 'Live', kind: 'Model', kind_reason: 'It is estimated from data.', commissioned_on: day(-700), ...over })).body.model.id;
  const read = async (r, name = 'x.pdf') => { const x = await documentText(ok(r).buf, name); if (process.env.KEEP_PAPERS) require('fs').writeFileSync(`${process.env.KEEP_PAPERS}/r8-${read.n = (read.n || 0) + 1}-${name}`, r.buf); return (x.text || x).replace(/\s+/g, ' '); };
  const bring = (who) => async (buf, more = {}, apply = false) => { const url = `/import${apply ? '?apply=1' : ''}`; let x = await who('POST', url, {}, buf, more); const m = x.body.match?.[0]; if (m) x = await who('POST', url, {}, buf, { ...more, columns: { sheet: m.sheet, row: m.row, map: m.map } }); return x; };
  const now = async (id) => (await O('GET', `/models/${id}`)).body.model;
  let r;
  try {
    for (const [u, access] of [[ed, 'Editor'], [app, 'Approver']]) await pool.query(`INSERT INTO mi_members (member_id, user_id, access) VALUES ($1, $2, $3)`, [u.id, owner.id, access]);

    await t.test('IDs that a corrected list gives, swaps or uses again', async () => {
      const one = await add('T-1', { name: 'Gold loan scorecard' }), two = await add('T-2', { name: 'Shop loan scorecard' }), three = await add('T-3', { name: 'Tractor fraud alerts' });
      // The two IDs changed places in the lender's list, and T-3 is now quite another model.
      const buf = sheet([['Model name', 'Model ID', 'Intended use'], ['Gold loan scorecard', 'T-2', 'Gold'], ['Shop loan scorecard', 'T-1', 'Shops'], ['Salary estimate', 'T-3', 'Income']]);
      r = ok(await bring(O)(buf));
      assert.equal(r.body.looks.length, 3, 'nothing is taken over without a question');
      const at = Object.fromEntries(r.body.looks.map((l) => [l.name, l]));
      assert.equal(at['Gold loan scorecard'].like[0].id, one, 'the same name comes before the same ID');
      const same = { [at['Gold loan scorecard'].at]: one, [at['Shop loan scorecard'].at]: two, [at['Salary estimate'].at]: three };
      r = ok(await bring(O)(buf, { same }));
      ok(await bring(O)(buf, { same, fingerprint: r.body.fingerprint }, true));
      assert.deepEqual([(await now(one)).model_ref, (await now(two)).model_ref, (await now(three)).name], ['T-2', 'T-1', 'Salary estimate']);
      r = ok(await bring(O)(buf));
      assert.deepEqual([r.body.looks, r.body.counts.update, r.body.counts.new], [[], 0, 0], 'the same list again changes nothing');
    });

    await t.test('a new ID stays, also where the list does not say what the row is', async () => {
      const id = await add('OLD-7', { name: 'Two wheeler risk grade' }), buf = sheet([['Model name', 'Model ID'], ['Two wheeler risk grading', 'NEW-7']]);
      r = ok(await bring(O)(buf));
      const same = { [r.body.looks[0].at]: id };
      r = ok(await bring(O)(buf, { same }));
      ok(await bring(O)(buf, { same, fingerprint: r.body.fingerprint }, true));
      assert.equal((await now(id)).model_ref, 'NEW-7');
    });

    await t.test('what an Editor may not change reaches an Approver', async () => {
      const id = await add('H-1', { name: 'Old hold score' }), buf = sheet([['Model name', 'Model ID', 'Status'], ['Old hold score', 'H-1', 'Decommissioned']]);
      r = ok(await bring(E)(buf));
      ok(await bring(E)(buf, { fingerprint: r.body.fingerprint }, true));
      assert.equal((await now(id)).status, 'Live');
      const w = (await A('GET', '/waiting')).body.yours.filter((x) => x.kind === 'list');
      assert.equal(w.length, 1);
      assert.match(w[0].what, /Decide on what a newer list says: Status Decommissioned/);
      assert.equal((await E('GET', '/waiting')).body.yours.filter((x) => x.kind === 'list').length, 0);
      const s = (await A('GET', `/models/${id}`)).body.suggestions.find((x) => x.source.list);
      ok(await A('POST', `/suggestions/${s.id}`, { accept: true, decided_by: 'Ravi' }));
      assert.equal((await now(id)).status, 'Decommissioned');
      assert.equal((await A('GET', '/waiting')).body.yours.filter((x) => x.kind === 'list').length, 0);
    });

    await t.test('a limit that was loosened after the Board approved it', async () => {
      const seen = (await O('GET', '/policy')).body.settings, strict = { ...seen, limits: { ...seen.limits, overdueValidation: 0.1 } };
      const refused = await O('PUT', '/settings', strict);
      assert.deepEqual([refused.status, refused.body.code], [400, 'NEEDS_REASON'], 'nobody loosens a limit without a word');
      ok(await O('PUT', '/settings', { ...strict, reason: 'Our policy allows 10%' }));
      ok(await O('POST', '/policy', { version: '1', approved_on: day(-1), approved_by: 'The Board', minute_no: '7', added_by: 'Asha', seen: strict }));
      ok(await O('PUT', '/settings', { ...strict, limits: { ...strict.limits, overdueValidation: 1 }, reason: 'Validators left in May' }));
      const l = (await O('GET', '/')).body.summary.limits.find((x) => x.key === 'overdueValidation');
      assert.deepEqual([l.limit, l.in_settings, l.over], [0.1, 1, true]);
      const text = await read(await O('POST', '/report', { prepared_by: 'Asha' }), 'board.pdf');
      assert.match(text, /Over the limit in your policy: live models with validation missing or overdue.*Settings says 100%, and the stricter of the two counts here/);
      assert.match(text, /10% became 100%\. Reason: Validators left in May\./);
      assert.match(text, /What Settings says is not what the Board approved: Your policy lets 10% of live models/);
      assert.match(text, /Settings changed/);
      assert.match(await read(await O('POST', '/where-we-stand', {}), 'ceo.pdf'), /Over the limits of our policy/);
    });

    await t.test('a failed switch-off test, on every page and with its sign-in', async () => {
      const id = await add('S-1', { model_type: 'Generative AI', switch_off_by: 'Ed' });
      ok(await E('POST', `/models/${id}/switch-tests`, { tested_on: day(-2), how: 'On the test system', stopped: false, nothing_calls: true, fallback_worked: true, result: 'Fail', tested_by: 'Ed' }));
      const row = (await E('GET', '/waiting')).body.yours.find((x) => x.model?.id === id && /switched off/.test(x.what));
      assert.match(row.what, /after putting right what failed\. The test on .* was not passed: it did not stop/);
      assert.equal(row.late, true);
      const told = (await O('GET', '/gaps')).body.inspector.find((g) => g.key === 'failed_runs').rows.find((x) => x.model?.id === id);
      assert.match(told.text, /not passed, it did not stop/);
      assert.equal(told.who, ed.email);
      assert.equal((await O('GET', '/next-steps')).body.steps.some((s) => s.key === 'unsafe'), true);
    });

    await t.test('the yearly review of tiers is not proved by dates alone', async () => {
      const g = (await O('GET', '/gaps')).body.gaps.find((x) => x.key === 'tier_review');
      assert.notEqual(g.state, 'Shown');
      assert.match(g.lines.join(' '), /cannot see whether the results went to the committee/);
    });

    await t.test('how serious a finding is follows the tier of the day it is raised, and the report says it all', async () => {
      const id = await add('V-1'), csv = (mid) => Buffer.from(['score,bad', ...Array.from({ length: 900 }, (_, i) => `${Math.round(mid + (i % 97) * 2)},${(i % 97) < 30 && i % 3 === 0 ? 1 : 0},${i}`)].join('\n').replace('score,bad', 'score,bad,row'));
      const up = (file, more) => E('POST', `/models/${id}/checks`, {}, file, { score: 'score', outcome: 'bad', run_by: 'Ed', higher_is_safer: 'true', real_scores: 'true', ...more }, 'scores.csv');
      ok(await up(csv(500), { label: 'Build sample', data_to: day(-200), reference: 'true' }));
      r = ok(await up(csv(640), { label: 'October', data_to: day(-20) }));
      const s = r.body.suggestions.find((x) => x.kind === 'finding');
      assert.equal(s.payload.severity, 'Medium', 'the model has no tier yet');
      r = ok(await E('PUT', `/models/${id}/scores`, { scores: Array(11).fill(3), scored_by: 'Ed' }));
      assert.equal(r.body.suggestions.find((x) => x.id === s.id).payload.severity, 'High');
      const long = `${'Every score above 700 has to be looked at by a person until the new cut-off is in place. '.repeat(8)}THE LAST WORDS.`;
      const run = (await now(id)).life.checks.find((c) => !c.is_reference);
      r = ok(await E('POST', `/models/${id}/validations`, { outcome: 'Fit with conditions', reason: 'Periodic', finished_on: today, validator: 'Audit team', independent: true, summary: 'All was checked', runs: [{ kind: 'check', id: run.id }], findings: [{ title: 'Scores moved', severity: 'High', owner: 'Ravi', due_on: day(30), detail: long }] }));
      const v = r.body.model.life.validations[0], f = r.body.model.life.findings[0];
      if (!f.detail) await pool.query('UPDATE mi_findings SET detail = $1 WHERE id = $2', [long, f.id]);
      const text = await read(await O('GET', `/validations/${v.id}/pdf`), 'validation.pdf');
      for (const want of ['The tests at a glance', 'The reference sample', 'Build sample', 'THE LAST WORDS', 'The same sign-in scored the risk of this model', 'What counts as a bad loan was not written down', 'Fingerprint of that file']) assert.ok(text.includes(want), want);
      assert.ok(text.indexOf('The tests at a glance') < text.indexOf('Summary by the validator'));
      assert.match(await read(await O('POST', '/report', { prepared_by: 'Asha' }), 'board.pdf'), /Gini then/);
    });

    await t.test('since the last meeting, and the plan and the draft policy in Word', async () => {
      assert.equal((await O('GET', `/since?from=${today}`)).status, 400);
      r = ok(await O('GET', `/since?from=${day(-1)}`)).body;
      assert.ok(r.looser.some((x) => /late validations/.test(x.text)) && r.wrong.some((x) => x.what === 'Switch-off test not passed') && r.decided.some((x) => x.what === 'Policy'));
      const pdf = ok(await O('GET', `/since?from=${day(-1)}&file=pdf`));
      assert.match(await read(pdf, 'since.pdf'), /What went wrong.*What was made easier.*Still open since the last meeting.*What was decided/);
      assert.ok((pdf.buf.toString('latin1').match(/\/Type \/Page\b/g) || []).length <= 2);
      assert.deepEqual(ok(await X('GET', `/since?from=${day(-1)}`)).body.wrong, [], 'another lender sees nothing of it');
      assert.equal((await O('GET', '/meetings')).body.meetings[0].on, day(-1), 'the day the policy was approved');
      const id = (await O('GET', '/')).body.models.find((m) => m.model_ref === 'V-1').id;
      assert.match(await read(await O('POST', `/models/${id}/validation-plan`), 'plan.docx'), /Validation plan.*Who may do it.*Does it work/);
      assert.equal((await X('POST', `/models/${id}/validation-plan`)).status, 404);
      assert.match(await read(await O('GET', '/policy/draft'), 'policy.docx'), /Model risk policy.*Not approved by the Board/);
      assert.equal((await O('GET', '/policy')).body.policies.length, 1, 'a draft is not a policy on record');
    });

    assert.deepEqual((await O('GET', '/trust')).body.problems ?? [], []);
  } finally {
    await srv.stop();
    for (const u of [ed, app, owner, other]) await deleteTenant(pool, u.id);
  }
});

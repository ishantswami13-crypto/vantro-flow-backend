// FILE: tests/modelInventory.round2.test.js
// What testers who used Halvor as buyers got past, or were told wrongly: one
// person behind both halves of an approval, a rule turned into a live model,
// dots as evidence, papers that left out the question, and codes read as scores.
//
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.round2.test.js
// The HTTP part skips (never passes silently) without a database.

const test = require('node:test');
const assert = require('node:assert/strict');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');
const { getPool } = require('../lib/db/pg');
const L = require('../lib/domain/modelInventory/logic');
const C = require('../lib/domain/modelInventory/catalog');
const P = require('../lib/domain/modelInventory/performance');
const NS = require('../lib/domain/modelInventory/noScore');
const S = require('../lib/domain/modelInventory/scorers');
const V = require('../lib/domain/modelInventory/validate');
const { coversVersion, goLive, readLines } = require('../lib/domain/modelInventory/proof');
const { steps } = require('../lib/domain/modelInventory/nextSteps');
const { placements } = require('../lib/domain/modelInventory/challenger');
const { documentText } = require('../lib/domain/modelInventory/documentText');

const text = async (buf, name = 'x.pdf') => { const r = await documentText(buf, name); assert.ok(!r.error, r.error); return (r.text || r).replace(/\s+/g, ' '); };
const NAMES = C.FACTORS.map((f) => f.name);

test('who stands behind the scores: saving the same points makes nobody the scorer', () => {
  const by = (account_email, points) => ({ kind: 'scored', account_email, detail: { points } }), all = NAMES.map((x) => [x, null, 2]);
  assert.deepEqual(S.scorersOf([by('a@x.in', all)]), ['a@x.in']);
  assert.deepEqual(S.scorersOf([by('a@x.in', all), by('e@x.in', [])]), ['a@x.in']);
  assert.deepEqual(S.scorersOf([by('a@x.in', all), by('e@x.in', [[NAMES[0], 2, 3]])]), ['e@x.in', 'a@x.in']);
  assert.deepEqual(S.scorersOf([by('a@x.in', all), by('e@x.in', all)]), ['e@x.in']);
  assert.deepEqual(S.scorersOf([{ kind: 'imported', account_email: 'i@x.in', detail: {} }, { kind: 'imported', account_email: 'z@x.in', detail: { changes: { owner: ['a', 'b'] } } }]), ['i@x.in']);
  assert.deepEqual([S.among(['a@x.in', 'E@x.in'], 'e@x.in'), S.among(['a@x.in'], 'e@x.in'), S.among(['a@x.in', null], 'e@x.in'), S.among([], 'e@x.in')], [true, false, null, null]);
});

test('asking again does not take the first name off a request', () => {
  const row = (step, account_email, record) => ({ step, account_email, to_status: 'Live', record, created_at: '2026-06-01' });
  assert.deepEqual(goLive([row('Asked', 'a@x.in'), row('Asked', 'e@x.in')]).ask.askers, ['a@x.in', 'e@x.in']);
  assert.deepEqual(goLive([row('Asked', 'a@x.in'), row('Refused', 'b@x.in'), row('Asked', 'e@x.in')]).ask.askers, ['e@x.in']);
  const seen = (rows) => readLines(rows).at(-1).same_person;
  assert.equal(seen([row('Asked', 'a@x.in'), row('Asked', 'e@x.in'), row('Approved', 'a@x.in', { accounts: { scored: 'e@x.in' } })]), true);
  assert.equal(seen([row('Asked', 'e@x.in'), row('Approved', 'a@x.in', { accounts: { scored: ['e@x.in', 'a@x.in'] } })]), true);
  assert.equal(seen([row('Asked', 'e@x.in'), row('Approved', 'a@x.in', { accounts: { scored: ['e@x.in'] } })]), false);
});

test('a dot or one key held down is not an answer', () => {
  assert.deepEqual(V.text(' . ', 'Owner', 300), { value: null });
  assert.match(V.text('-', 'Your name', 300, { required: true }).error, /is needed/);
  for (const v of ['.', 'aaaa', 'ab']) assert.match(V.text(v, 'A reason', 300, { explain: true }).error, /write a few words/, v);
  for (const v of ['2222', 'NPA', 'ठीक है']) assert.equal(V.text(v, 'A reason', 300, { explain: true }).error, undefined, v);
});

test('a validation covers the version it was made on, and small approved changes after it', () => {
  const m = (version, changes) => ({ version, life: { changes } }), v = { version: '3.0' }, made = (a, b, size, made_on) => ({ status: 'Made', size, version_before: a, version_after: b, made_on, created_at: made_on });
  assert.equal(coversVersion(m('3.0', []), v), true);
  assert.equal(coversVersion(m('3.1', []), v), false);
  assert.equal(coversVersion(m('3.2', [made('3.0', '3.1', 'Small', '2026-01-01'), made('3.1', '3.2', 'Small', '2026-02-01')]), v), true);
  assert.equal(coversVersion(m('3.2', [made('3.0', '3.1', 'Big', '2026-01-01'), made('3.1', '3.2', 'Small', '2026-02-01')]), v), false);
  assert.equal(coversVersion(m('3.1', []), { version: null }), true, 'nothing is claimed when the version was not written down');
});

const spread = (n, seed = 7) => { let x = seed; return Array.from({ length: n }, () => { x = (x * 1103515245 + 12345) % 2147483648; return x / 2147483648; }); };
test('codes that mean no score are asked about, and only those', () => {
  const real = spread(900).map((u) => Math.round(550 + 300 * u));
  assert.deepEqual(NS.oddScores(real), []);
  assert.deepEqual(NS.oddScores([...real, ...Array(80).fill(-1)]), [{ value: -1, n: 80 }]);
  assert.deepEqual(NS.oddScores([...real, ...Array(9).fill(0), ...Array(9).fill(-1), ...Array(9).fill(9999)]).map((x) => x.value), [-1, 0, 9999]);
  assert.deepEqual(NS.oddScores([...real, -1]), [], 'one strange value is an outlier');
  assert.deepEqual(NS.oddScores(spread(900).map((u) => (u < 0.2 ? 0 : u))), [], 'chances of default that start at 0');
  assert.match(NS.askAbout([...real, ...Array(80).fill(-1)], [], false).error, /80 rows have the score -1/);
  assert.equal(NS.askAbout([...real, ...Array(80).fill(-1)], [-1], false), null);
  assert.equal(NS.askAbout([...real, ...Array(80).fill(-1)], [], true), null);
  assert.deepEqual(NS.readCodes('-1, 0;999'), { value: [-1, 0, 999] });
  assert.ok(NS.readCodes('none').error);
});

test('the groups behind PSI add up, and the range of Gini is the known formula', () => {
  const scores = spread(2000).map((u) => Math.round(300 + 600 * u)), bad = scores.map((s, i) => spread(1, i + 11)[0] < (900 - s) / 1200);
  const ref = P.runCheck({ scores, bad, blank: 0 }, { higherIsSafer: true }), later = P.runCheck({ scores: scores.map((s) => s - 40), bad, blank: 0 }, { higherIsSafer: true, reference: ref.result }).result;
  assert.equal(later.bands.reduce((a, b) => a + b.n, 0), 2000);
  assert.equal(later.bands.reduce((a, b) => a + b.bad, 0), later.bads);
  assert.ok(Math.abs(later.spread.reduce((a, s, i) => a + P.psiPart(ref.result.spread[i], s), 0) - later.psi) < 1e-3);
  const { auc, v10, v01 } = placements(scores.map((s) => -s), bad), v = (l) => l.reduce((a, x) => a + (x - auc) ** 2, 0) / (l.length - 1) / l.length, se = Math.sqrt(v(v10) + v(v01));
  assert.ok(Math.abs(ref.result.giniRange[0] - (2 * auc - 1 - 3.92 * se)) < 2e-4 && ref.result.giniRange[1] > ref.result.gini);
});

test('the first five steps: harm first, then what the rest stands on', () => {
  const m = (o) => { const x = { id: o.model_ref, name: o.model_ref, kind: 'Model', status: 'To confirm', scores: null, ...o }; return { ...x, ...L.computeModel(x, { goLive: { approval: null, ask: null, refused: null, any: false } }) }; };
  assert.deepEqual(steps({ models: [], gaps: [] }).map((s) => s.key), ['list']);
  const models = [m({ model_ref: 'A' }), m({ model_ref: 'B', claimed_tier: 'High' }), m({ model_ref: 'C', status: 'Live with exception', exception_ends_on: '2020-01-01', owner: 'Asha' })];
  const s = steps({ models, gaps: [{ key: 'bias', state: 'Open', owner: null }], policy: null });
  assert.deepEqual(s.slice(0, 5).map((x) => x.key), ['ended', 'policy', 'confirm', 'score', 'owner']);
  assert.equal(s[0].who, 'Asha');
  assert.deepEqual([s[3].models[0].name, /1 of them is High in your own list/.test(s[3].why)], ['B', true]);
});

const ready = dbReady() && !!process.env.JWT_SECRET;
test('over HTTP', { skip: ready ? false : 'needs DATABASE_URL and JWT_SECRET' }, async (t) => {
  const pool = getPool(), srv = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true' }), people = [];
  for (const x of ['r2o', 'r2e', 'r2a', 'r2z']) people.push(await createTenant(pool, x));
  const [o, e, a] = people, [O, E, A, Z] = people.map((u) => async (method, url, body) => {
    const form = body instanceof FormData, res = await fetch(`${srv.base}/api/model-inventory${url}`, { method, headers: { Authorization: `Bearer ${tokenFor(u)}`, ...(form ? {} : { 'Content-Type': 'application/json' }) }, body: form ? body : body && JSON.stringify(body) }), buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, buf, type: res.headers.get('content-type') || '', body: /json/.test(res.headers.get('content-type') || '') ? JSON.parse(buf) : null };
  });
  const today = L.todayIST(), ago = (n) => new Date(Date.parse(today) - n * 864e5).toISOString().slice(0, 10), at = (r) => r.body.model;
  const form = (name, bytes, fields) => { const f = new FormData(); f.append('file', new Blob([bytes]), name); for (const [k, v] of Object.entries(fields)) f.append(k, v); return f; };
  const score = (n, by) => ({ scores: Array(11).fill(n), scored_by: by }), why = 'The points match how we use it';
  try {
    for (const [u, access] of [[e, 'Editor'], [a, 'Approver']]) await pool.query(`INSERT INTO mi_members (member_id, user_id, access) VALUES ($1, $2, $3)`, [u.id, o.id, access]);
    await O('PUT', '/team/two-people', { on: true });
    const id = (await E('POST', '/models', { model_ref: 'M-1', name: 'Loan score', kind: 'Model', status: 'Proposed', version: '1.0', commissioned_on: ago(30), owner: 'Asha' })).body.model.id, url = `/models/${id}`;
    let r;

    await t.test('one person cannot stand behind both halves of an approval', async () => {
      await A('PUT', `${url}/scores`, score(3, 'Ravi'));
      const tier = (who) => who('POST', `${url}/tier-decision`, { action: 'approve', decided_by: 'Someone', reason: why, seen: { score: 100, tier: 'High' } });
      assert.equal((await tier(A)).body.code, 'SECOND_PERSON');
      await E('PUT', `${url}/scores`, score(3, 'Ed'));
      assert.equal((await tier(A)).body.code, 'SECOND_PERSON', 'the same points saved by someone else change nothing');
      const waits = async (who) => (await who('GET', '/waiting')).body.yours.some((x) => x.kind === 'tier');
      assert.deepEqual([await waits(A), await waits(O)], [false, true]);
      assert.equal((await tier(O)).status, 201);
      const exc = { to: 'Live with exception', ends_on: new Date(Date.parse(today) + 60 * 864e5).toISOString().slice(0, 10), controls: 'A person checks every refusal' };
      await A('POST', `${url}/go-live`, { step: 'ask', done_by: 'Ravi', reason: why, ...exc });
      r = await E('POST', `${url}/go-live`, { step: 'ask', done_by: 'Ed', reason: why, ...exc });
      const yes = (who, more = {}) => who('POST', `${url}/go-live`, { step: 'approve', done_by: 'Someone', committee_later: true, reason: why, seen: r.body.open_if_live[exc.to], seen_record: r.body.before_live.seen, ...exc, ...more });
      assert.equal((await yes(A)).body.code, 'SECOND_PERSON');

      const paper = await text((await A('POST', `${url}/paper`, {})).buf);
      assert.match(paper, /Approve or refuse that it goes live with an exception until .* Ed asked for it on .*Controls until then: A person checks every refusal\./);
      const meeting = await text((await A('POST', '/waiting/paper', {})).buf);
      assert.match(meeting, /Decide if it can go live with exception.*Controls: A person checks every refusal\./);

      assert.match((await yes(O, { committee: 'Risk committee', committee_on: '1999-01-01' })).body.error, /before 2015/);
      assert.match((await yes(O, { ends_on: '2099-12-31' })).body.error, /up to 12 months/);
      assert.equal((await yes(O)).status, 201);
    });

    await t.test('plain Live needs a validation of the version in use, and names open High findings', async () => {
      const find = { title: 'Weak for new branches', severity: 'High', owner: 'Asha', due_on: today };
      const val = (o) => O('POST', `${url}/validations`, { reason: 'Before going live', version: '1.0', finished_on: today, validator: 'V. Shah', independent: true, outcome: 'Fit with conditions', summary: 'Checked data and results.', ...o });
      assert.match((await val({ findings: [{ ...find, owner: '' }] })).body.error, /give it an owner and a date/);
      r = await val({ findings: [find] });
      assert.equal(r.status, 201);
      assert.ok(r.body.open_if_live.Live.includes('Open High finding: Weak for new branches'));
      assert.deepEqual(r.body.before_live.Live, []);
      r = await O('PATCH', url, { version: '2.0' });
      assert.match(r.body.before_live.Live[0], /was of version 1\.0\. Version 2\.0 is not validated yet/);
      assert.match(await text((await O('POST', '/report', {})).buf), /1 High finding open: Weak for new branches \(Loan score\)/);
    });

    await t.test('a live rule that an Editor calls a model waits for an Approver', async () => {
      const add = (ref) => E('POST', '/models', { model_ref: ref, name: `Entry ${ref}`, kind: 'Rule', kind_reason: 'A fixed cut-off', status: 'Live' });
      const one = at(await add('R-1')), two = at(await add('R-2'));
      assert.equal(one.status, 'Live');
      r = await E('PATCH', `/models/${one.id}`, { kind: 'Model' });
      assert.deepEqual([r.status, at(r).status, at(r).kind, at(r).kind_reason, at(r).go_live.ask.to_status], [200, 'To confirm', 'Model', null, 'Live']);
      r = await A('PATCH', `/models/${two.id}`, { kind: 'Model', kind_reason: 'It learns from data' });
      assert.deepEqual([at(r).status, at(r).kind_reason, at(r).attention.includes('Live without approval')], ['Live', 'It learns from data', true]);
    });

    await t.test('a check keeps enough to be run again, and the report has it as PDF and Word', async () => {
      const rows = spread(1200).map((u, i) => `${Math.round(300 + 600 * u)},${spread(1, i + 3)[0] > u + 0.3 ? 1 : 0}`), coded = Array(60).fill('-1,0');
      const send = (list, more) => E('POST', `${url}/checks`, form('jan.csv', ['points,bad90', ...list].join('\n'), { score: 'points', outcome: 'bad90', label: 'January', data_to: ago(3), run_by: 'Ed', bad_means: '90 days late within a year', ...more }));
      r = await send([...rows, ...coded], { reference: 'true', higher_is_safer: 'true' });
      assert.deepEqual([r.status, r.body.code, r.body.field], [400, 'ODD_SCORES', 'no_score']);
      assert.equal((await send([...rows, ...coded], { reference: 'true', higher_is_safer: 'true', no_score: '-1' })).status, 201);
      // Newer loans: the same ones again would be refused.
      r = await send(rows.map((x) => x.replace(/^\d+/, (n) => String(Number(n) + 7))), { label: 'June' });
      const check = at(r).life.checks.find((x) => x.label === 'June');
      assert.equal(check.result.source.file, 'jan.csv');
      r = await O('POST', `${url}/validations`, { reason: 'Periodic', finished_on: today, validator: 'V. Shah', independent: true, outcome: 'Fit for use', summary: 'Checked data and results.', runs: [{ kind: 'check', id: check.id }] });
      const vid = at(r).life.validations[0].id, pdf = await text((await O('GET', `/validations/${vid}/pdf`)).buf), w = await O('GET', `/validations/${vid}/word`);
      assert.match(w.type, /wordprocessingml/);
      for (const got of [pdf, await text(w.buf, 'x.docx')]) for (const re of [/What this report does not hold yet/, /By score, riskiest first/, /Part of PSI/, /Bad rate/, /Columns: score "points", outcome "bad90"/, /90 days late within a year/, /Only loans that were given have an outcome/]) assert.match(got, re);
      for (const x of ['pdf', 'word']) assert.equal((await Z('GET', `/validations/${vid}/${x}`)).status, 404, 'another lender');
    });

    await t.test('the first steps, and one page for the managing director', async () => {
      r = await E('GET', '/next-steps');
      assert.ok(r.body.steps.length <= 5 && r.body.steps.some((x) => x.key === 'policy'));
      const page = await E('POST', '/where-we-stand', {});
      const words = await text(page.buf);
      assert.match(words, /No Board-approved model risk policy is on record/);
      assert.equal((page.buf.toString('latin1').match(/\/Type \/Page\b/g) || []).length, 1);
      assert.deepEqual((await Z('GET', '/next-steps')).body.steps.map((x) => x.key), ['list']);
      assert.doesNotMatch(await text((await Z('POST', '/where-we-stand', {})).buf), /Loan score/);
    });
  } finally {
    await srv.stop?.();
    for (const u of people) await deleteTenant(pool, u.id);
    await pool.end();
  }
});

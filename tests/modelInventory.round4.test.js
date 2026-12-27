// FILE: tests/modelInventory.round4.test.js
// What the fourth round of testers got past, or were told wrongly: a validation
// that was only typed in, two models with one name, papers that count the same
// thing differently, and thirty approvals that had to be typed one by one.
//
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.round4.test.js
// The HTTP part skips (never passes silently) without a database.

const test = require('node:test');
const assert = require('node:assert/strict');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');
const { getPool } = require('../lib/db/pg');
const L = require('../lib/domain/modelInventory/logic');
const LC = require('../lib/domain/modelInventory/lifecycle');
const own = require('../lib/domain/modelInventory/ownList');
const { settingsDiff, inspector } = require('../lib/domain/modelInventory/inspector');
const { facts } = require('../lib/domain/modelInventory/standing');
const { compare } = require('../lib/domain/modelInventory/compare');
const { openPdf } = require('../lib/domain/modelInventory/pdfKit');
const { DEFAULT_SETTINGS } = require('../lib/domain/modelInventory/catalog');
const { readWorkbook } = require('../lib/domain/modelInventory/importWorkbook');
const { documentText } = require('../lib/domain/modelInventory/documentText');

const today = L.todayIST(), day = (n) => new Date(Date.parse(today) + n * 864e5).toISOString().slice(0, 10);
const csv = (rows) => Buffer.from(rows.map((r) => r.join(',')).join('\n'));
const text = async (buf) => { const r = await documentText(buf, 'x.pdf'); assert.ok(!r.error, r.error); return (r.text || r).replace(/\s+/g, ' '); };
const model = (id, over = {}, vals = []) => {
  const m = { id, name: `Score ${id}`, model_ref: id, kind: 'Model', status: 'Live', scores: Array(11).fill(1), ...over }, life = { ...LC.empty(), validations: vals };
  return { ...m, life, go_live: {}, proofs: [], claims: {}, ...L.computeModel(m, { life, today }) };
};

test('a heading that starts with "name of" is the name, and a remark is not a finding', () => {
  assert.deepEqual(own.guess(['Name of Scorecard / Model / Rule', 'Remarks']), { name: 0 });
  assert.equal(own.guess(['Name of model owner']).name, undefined);
  for (const v of ['Fixed rule', 'policy rules', 'Rule engine', 'rule-based']) assert.ok(own.callsItRule(v), v);
  for (const v of ['Policy', 'Not a fixed rule, it is a score', 'Rules team']) assert.ok(!own.callsItRule(v), v);
});

test('two models with one name both come in once a person ticks the second', async () => {
  const list = csv([['Model Name', 'Product', 'Status', 'Remarks'], ['Application Scorecard', 'Personal loan', 'Live', 'bureau'], ['Application Scorecard', 'Two wheeler', 'Live', ''], ['Age limit', 'All', 'Live', 'policy rule']]);
  const { match: [m] } = await readWorkbook(list, 'l.csv', { today }), columns = JSON.stringify({ sheet: m.sheet, row: m.row, map: m.map });
  const first = await readWorkbook(list, 'l.csv', { today, columns });
  assert.deepEqual([first.models.length, first.skipped.length, first.skipped[0].may], [2, 1, true], JSON.stringify(first.skipped));
  const s = first.skipped[0], both = await readWorkbook(list, 'l.csv', { today, columns, rows: [`${s.sheet || ''}:${s.line}`] });
  assert.deepEqual(both.models.map((x) => [x.name, x.values.business_area, x.values.kind]), [['Application Scorecard', 'Personal loan', undefined], ['Application Scorecard', 'Two wheeler', undefined], ['Age limit', 'All', 'Rule']]);
  assert.match(both.models[1].warnings.join(' '), /same name/);
  assert.ok(both.notes.some((n) => /"policy rule" in Remarks was read as a fixed rule/.test(n)), both.notes.join(' '));
});

test('the page for the managing director counts each model once', () => {
  const old = L.addMonths(today, -40), models = [model('A'), model('B', { last_validated_on: old }), model('C', { last_validated_on: day(-10) }), model('D', { last_validated_on: day(-10) }, [{ id: 'v', finished_on: day(-10), outcome: 'Fit for use' }])];
  const line = facts({ models, summary: L.summarise(models), gaps: [], policy: null, today }).map(([t]) => t).find((t) => t.startsWith('Of the 4'));
  assert.match(line, /1 never validated, 1 overdue, 1 more with a date that is in time, but no validation in Halvor behind it/);
  assert.deepEqual(models.map(L.dateOnly), [false, true, true, false]);
  const rule = model('R', { kind: 'Rule', status: 'Decommissioned' }), t = compare([], [...models, rule]).totals.find((x) => x.measure === 'Entries with missing fields');
  assert.equal(t.now, L.summarise([...models, rule]).withMissing, 'the same count as the Board report');
});

test('what an inspector will ask about names typed dates, bare reports, changed settings and quick drills', () => {
  const m = model('A', { last_validated_on: day(-3), validator: 'Big Four LLP' }), v = { id: 'v1', finished_on: day(-9), validator: 'Deloitte', independent: true, outcome: 'Fit for use', created_at: `${day(-9)}T06:00:00Z`, account_email: 'ed@x.in' };
  const b = model('B', { last_validated_on: day(-9) }, [v]), at = `${today}T06:00:00Z`;
  const after = { ...DEFAULT_SETTINGS, cutoffs: { High: 99, Medium: 98 }, months: { ...DEFAULT_SETTINGS.months, High: { validate: 36, switchOff: 6 } } };
  const drill = (o) => ({ id: 'd', model_id: 'B', place: 'Live system', started_account: 'a@x.in', checked_account: 'b@x.in', done_by: 'Asha', result: 'Pass', created_at: at, stopped_at: `${today}T06:20:00Z`, ...o });
  const said = (o) => Object.fromEntries(inspector({ models: [m, b], twoPeople: true, ...o }).items.map((g) => [g.key, g.rows.map((r) => r.text).join(' ')]));
  const all = said({ events: [{ kind: 'settings', detail: { before: DEFAULT_SETTINGS, after }, created_at: at, account_email: 'admin@x.in' }], drills: [drill({ checked_account: 'a@x.in', place: 'Test system', stopped_at: `${today}T06:00:20Z` })] });
  assert.match(all.date_only, /Big Four LLP as the validator. Somebody typed that in/);
  assert.match(all.no_report, /by Deloitte: fit for use/);
  assert.match(all.settings, /High starts at: 60 became 99; Medium starts at: 30 became 98/);
  assert.match(all.settings, /High, months until the next validation: 12 became 36/);
  assert.match(all.drills, /less than a minute, the sign-in that started it also checked it, it ran on the test system and no file is attached/);
  assert.equal(said({ drills: [drill()] }).drills, undefined, 'a drill with two people that only lacks a file is normal');
  assert.deepEqual(settingsDiff(DEFAULT_SETTINGS, DEFAULT_SETTINGS), []);
  const many = (n) => Array.from({ length: n }, (_, i) => ({ model_id: i % 2 ? 'A' : 'B', step: 'Approved', to_status: 'Live', done_by: 'Ravi', account_email: 'b@x.in', created_at: at }));
  assert.match(said({ approvals: many(5) }).together, /Going live: 5 models approved by Ravi in one step/);
  assert.equal(said({ approvals: many(4) }).together, undefined);
});

test('a heading never stands alone at the foot of a page', async () => {
  const { doc, at, h2, table, para, finish } = openPdf({ title: 'x', organisation: 'x' });
  at.y = 690;
  h2('Findings', 'One line that explains it.');
  assert.equal(doc.bufferedPageRange().count, 1, 'it waits for what comes under it');
  table([{ h: 'A', w: 1, get: () => 'a long cell '.repeat(60) }, { h: 'B', w: 1, get: () => 'b' }], [{}], '');
  assert.equal(doc.bufferedPageRange().count, 2);
  h2('The end'); para('Last words.');
  assert.match(await text(await finish('footer')), /Page 1 of 2 .*Findings.*The end Last words/);
});

const ready = dbReady() && !!process.env.JWT_SECRET;
test('over HTTP', { skip: ready ? false : 'needs DATABASE_URL and JWT_SECRET' }, async (t) => {
  const pool = getPool(), srv = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true' });
  const [owner, ed, app, other] = await Promise.all(['r4-own', 'r4-ed', 'r4-app', 'r4-other'].map((n) => createTenant(pool, n)));
  const as = (u) => async (method, url, body) => {
    const res = await fetch(`${srv.base}/api/model-inventory${url}`, { method, headers: { Authorization: `Bearer ${tokenFor(u)}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }), buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, buf, body: /json/.test(res.headers.get('content-type') || '') ? JSON.parse(buf) : null };
  };
  const [O, E, A, X] = [owner, ed, app, other].map(as);
  let r;
  try {
    for (const [u, access] of [[ed, 'Editor'], [app, 'Approver']]) await pool.query(`INSERT INTO mi_members (member_id, user_id, access) VALUES ($1, $2, $3)`, [u.id, owner.id, access]);
    const ids = [];
    for (const [n, over] of [['One', {}], ['Two', { owner: 'Meera' }], ['Three', {}]]) { r = await O('POST', '/models', { model_ref: `B-${n}`, name: `${n} score`, status: 'Live', kind: 'Model', kind_reason: 'It is estimated from data.', commissioned_on: day(-700), last_validated_on: day(-500), ...over }); assert.equal(r.status, 201, JSON.stringify(r.body)); ids.push(r.body.model.id); }
    const [one, two, three] = ids, get = async (id) => (await O('GET', `/models/${id}`)).body.model;

    await t.test('names are filled in for many, and one that is there stays unless told otherwise', async () => {
      r = await E('POST', '/bulk/fields', { ids, set: { owner: 'Asha Rao', validator: 'Audit team' } });
      assert.deepEqual([r.status, r.body.changed, r.body.kept], [200, 3, 1], JSON.stringify(r.body));
      assert.deepEqual([(await get(one)).owner, (await get(two)).owner, (await get(two)).validator], ['Asha Rao', 'Meera', 'Audit team']);
      r = await E('POST', '/bulk/fields', { ids: [two], set: { owner: 'Asha Rao' }, replace: true });
      assert.equal((await get(two)).owner, 'Asha Rao');
      assert.equal((await E('POST', '/bulk/fields', { ids: [two], set: { status: 'Live' } })).status, 400, 'nothing but names and "fixed rule"');
      r = await E('POST', '/bulk/fields', { ids: [one, two], set: { kind: 'Rule', kind_reason: 'They are only limits of the policy' } });
      assert.deepEqual([r.status, (await get(one)).kind], [409, 'Model'], 'an Editor cannot take live models out this way');
      assert.equal((await X('POST', '/bulk/fields', { ids: [one], set: { owner: 'Someone' } })).status, 404, 'another lender');
      assert.equal((await X('POST', '/bulk/look', { what: 'tier', ids: [one] })).status, 404);
      assert.equal((await get(one)).owner, 'Asha Rao');
    });

    await t.test('an Editor cannot type a later validation date into a live model', async () => {
      r = await E('PATCH', `/models/${one}`, { last_validated_on: today });
      assert.deepEqual([r.status, r.body.field], [409, 'last_validated_on']);
      assert.equal((await A('PATCH', `/models/${three}`, { last_validated_on: day(-20) })).status, 200, 'an Approver may, and it is listed');
      const groups = (await O('GET', '/gaps')).body.inspector;
      assert.ok(groups.find((g) => g.key === 'date_only').rows.some((x) => x.model.id === three));
    });

    await t.test('tiers and exceptions are decided for many with one reason, all or none', async () => {
      for (const id of ids) assert.equal((await E('PUT', `/models/${id}/scores`, { scores: Array(11).fill(2), scored_by: 'Ed' })).status, 200);
      await O('PUT', '/team/two-people', { on: true });
      assert.equal((await E('POST', '/bulk/decide', { what: 'tier', rows: ids.map((id) => ({ id })), done_by: 'Ed', reason: 'Seen in the committee' })).status, 403);
      const look = async (who, b) => { const x = await who('POST', '/bulk/look', { ids, ...b }); assert.equal(x.status, 200, JSON.stringify(x.body)); return x.body.rows; };
      const before = (await O('GET', '/trust')).body.seal?.entries;
      let rows = await look(A, { what: 'tier' });
      assert.ok(rows.every((x) => x.ok), JSON.stringify(rows));
      assert.equal((await O('GET', '/trust')).body.seal?.entries, before, 'looking writes nothing');
      const send = (rows2, more) => ({ rows: rows2.map(({ id, seen, seen_record }) => ({ id, seen, seen_record })), ...more });
      const stale = rows.map((x, i) => (i === 2 ? { ...x, seen: { score: 1, tier: 'Low' } } : x));
      r = await A('POST', '/bulk/decide', send(stale, { what: 'tier', done_by: 'Ravi', reason: 'Seen in the committee' }));
      assert.deepEqual([r.status, r.body.model_id, (await get(one)).tier_approved], [409, three, false], 'one refusal saves nothing');
      r = await A('POST', '/bulk/decide', send(rows, { what: 'tier', done_by: 'Ravi', reason: 'Seen in the committee' }));
      assert.deepEqual([r.status, r.body.done], [201, 3], JSON.stringify(r.body));

      rows = await look(A, { what: 'approve', to: 'Live with exception' });
      assert.ok(rows.every((x) => !x.ok && /second person/i.test(x.why)), 'nobody asked yet');
      const terms = { to: 'Live with exception', ends_on: day(60), controls: 'A person checks each refusal', reason: 'They ran before Halvor came' };
      rows = await look(E, { what: 'ask', to: terms.to });
      r = await E('POST', '/bulk/decide', send(rows, { what: 'ask', done_by: 'Ed', ...terms }));
      assert.equal(r.status, 201, JSON.stringify(r.body));
      r = await A('POST', '/bulk/look', { ids, what: 'approve', to: terms.to, ends_on: terms.ends_on });
      assert.ok(r.body.rows.every((x) => x.ok && x.committee), JSON.stringify(r.body));
      r = await A('POST', '/bulk/decide', send(r.body.rows, { what: 'approve', done_by: 'Ravi', ...terms, committee: 'Risk committee', committee_on: today, committee_minute: '14/3' }));
      assert.equal(r.status, 201, JSON.stringify(r.body));
      for (const id of ids) { const m = await get(id); assert.deepEqual([m.status, m.exception_ends_on, m.go_live.approval.record.committee_minute, m.go_live.approval.same_person], ['Live with exception', day(60), '14/3', false]); }
      assert.ok((await O('GET', '/trust')).body.seal.entries > before);
    });

    await t.test('a note in the gap tracker is printed with its day and sign-in', async () => {
      await E('PATCH', '/gaps/validate', { missing: 'Four live models have no validation in date' });
      const said = await text((await O('POST', '/evidence')).buf);
      assert.match(said.replace(/\s/g, ''), new RegExp(`Yournoteof${Number(today.slice(8))}[A-Z][a-z]{2}${today.slice(0, 4)},from.*:Fourlivemodels`));
    });

    await t.test('the raiser cannot make their own finding softer', async () => {
      r = await A('POST', `/models/${one}/findings`, { title: 'Old data', severity: 'High', source: 'Audit', raised_on: today, raised_by: 'Ravi', due_on: day(10) });
      const f = r.body.model.life.findings[0], signed = { done_by: 'Ravi', why: 'It touches very few loans' };
      assert.equal((await A('PATCH', `/findings/${f.id}`, { severity: 'Low', ...signed })).body.code, 'SECOND_PERSON');
      assert.equal((await O('PATCH', `/findings/${f.id}`, { severity: 'Low', ...signed })).status, 200);
    });
  } finally {
    for (const u of [owner, ed, app, other]) await deleteTenant(pool, u.id);
    await srv.stop?.(); await srv.close?.(); await pool.end();
  }
});

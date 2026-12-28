'use strict';
// tests/modelInventory.round18.test.js — a committee that says no, vendors
// that refuse, files with stray quotation marks, and names that belong together.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const V = require('../lib/domain/modelInventory/validate');
const PL = require('../lib/domain/modelInventory/validationPlan');
const P = require('../lib/domain/modelInventory/performance');
const T = require('../lib/domain/modelInventory/pdfText');
const VN = require('../lib/domain/modelInventory/vendors');
const ANSWERS = require('../lib/domain/modelInventory/deep/answers');
const { fileType } = require('../lib/domain/modelInventory/proof');
const { readWorkbook } = require('../lib/domain/modelInventory/importWorkbook');
const { summarise, todayIST } = require('../lib/domain/modelInventory/logic');
const { DEFAULT_SETTINGS } = require('../lib/domain/modelInventory/catalog');
const { getPool } = require('../lib/db/pg');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');

const ago = (n) => new Date(Date.parse(todayIST()) - n * 864e5).toISOString().slice(0, 10);

test('a number behind the word clause is a clause, and an hour or an amount is not', () => {
  for (const t of ['Clause 12.1.10', 'cl 3.4.26', 'Section 5.30']) assert.equal(V.isClause(t), true, t);
  for (const t of ['Told on the phone at 5.30 pm', 'For 2.5 lakh extra', 'Only for Rs 50,000 more']) assert.equal(V.isClause(t), false, t);
});

test('a forecast of cash is a forecast, also when it speaks of loans', () => {
  const m = (intended_use, name = 'Treasury model') => ({ name, intended_use });
  for (const u of ['Forecasts cash outflows for loans to be disbursed', 'Expected inflows and outflows from collections by week']) assert.equal(PL.isForecast(m(u)), true, u);
  assert.equal(PL.isForecast(m('Approves loans from the cash inflows of the shop', 'Shop score')), false);
});

test('a range of numbers between Urdu words is read in their direction', () => {
  assert.equal(T.pieces('عمر 18 - 21 سال').length, 1);
  assert.equal(T.pieces('عمر 18 - 21').filter((p) => p.includes('18')).length, 1);
  assert.equal(T.pieces('Loan 18 - 21 days').join(''), 'Loan 18 - 21 days');
});

test('a company counts once, however its name is written, and both services of a model count', () => {
  const m = (id, vendor, built, data) => ({ id, name: id, model_ref: id, kind: 'Model', status: 'Live', vendor, tier: 'Low', missing: [], attention: [], claims: { ...(built && { built_on: { detail: { service: built } } }), ...(data && { data_place: { detail: { service: data } } }) } });
  const top = (list) => summarise(list).limits.find((l) => l.key === 'oneVendor');
  let x = top([m('a', 'Zylo Analytics Pvt Ltd'), m('b', null, 'Zylo Analytics cloud'), m('c', 'Other')]);
  assert.deepEqual([x.vendor, x.count], ['Zylo Analytics Pvt Ltd', 2]);
  x = top([m('a', 'Zylo Analytics Pvt Ltd'), m('b', null, 'Rento Hosting', 'Zylo Analytics'), m('c', null, 'Rento Hosting')]);
  assert.equal(x.count, 2, 'where the data goes counts next to what it is built on');
  x = top([m('a', 'North Star Data'), m('b', 'North Star Credit'), m('c', null, 'Northwind')]);
  assert.equal(x.count, 1, 'other companies stay apart');
});

test('two stray quotation marks do not hide the rows between them', async () => {
  const rows = (f) => ['id,score,bad', ...Array.from({ length: 300 }, (_, i) => f(i))].join('\n');
  const read = (text) => P.readScores(Buffer.from(text), { score: 'score', outcome: 'bad' });
  const clean = (i) => `L${i},${400 + i},${i % 9 ? 0 : 1}`;
  assert.throws(() => read(rows((i) => (i === 20 ? `"${clean(i)}` : i === 24 ? `L${i}",${400 + i},0` : clean(i)))), /Line 22 of this file has a quotation mark/);
  assert.throws(() => read(rows((i) => (i === 20 ? `"L20" x,420,0` : clean(i)))), /quotation mark/);
  assert.equal(read(rows((i) => (i === 20 ? `"L20, main ""new"" branch\nsecond line",420,0` : clean(i)))).rows ?? 300, 300, 'a real text with a line break stays');
  const list = (cell) => Buffer.from(`Name,Status,Owner,Purpose\nScore A,Live,Asha,${cell}\nScore B,Live,Ravi,Two\nScore C,Live,Ravi,Three" more\nScore D,Live,Ravi,Four\n`);
  assert.match((await readWorkbook(list('"One'), 'x.csv', { today: todayIST() })).error, /Line 2 has a quotation mark/);
});

test('yes and no under "made up" do not say that an answer was right', () => {
  const file = (head, mark) => ({ live: Buffer.from(`no,${head}\n${Array.from({ length: 100 }, (_, i) => `q${i},${mark(i)}`).join('\n')}\n`) });
  const how = (head) => ({ id: 'no', mark: head });
  const wrong = ANSWERS.run(file('made_up', () => 'no'), how('made_up'));
  assert.match(wrong.error || '', /holds only yes and no/);
  for (const h of ['correct', 'is_right']) assert.equal(ANSWERS.run(file(h, () => 'yes'), how(h)).error, undefined, h);
  assert.match(ANSWERS.run(file('incorrect', () => 'yes'), how('incorrect')).error || '', /holds only yes and no/);
});

test('a PDF that was cut off is refused', () => {
  assert.ok(fileType('a.pdf', Buffer.from('%PDF-1.4\nstartxref\n0\n%%EOF\n')).error === undefined);
  assert.ok(fileType('a.pdf', Buffer.from('%PDF-1.4\nstartxref\n0\n')).error);
});

test('an answer of a vendor is asked again after a year, and a refusal of a right is said', () => {
  const ITEM = Object.fromEntries(VN.ITEMS.map((i) => [i.key, { status: 'Received', on: ago(20) }]));
  const rec = { id: 'v', name: 'Zylo', role: VN.ROLES[0], covers: ['zylo'], items: { ...ITEM, audit: { status: 'Refused', on: ago(20) }, results: { status: 'Received', on: ago(400) } } };
  const m = { id: 'm', model_ref: 'M', name: 'Score', kind: 'Model', status: 'Live', vendor: 'Zylo', vendor_contract: 'Yes', tier: 'High', attention: [], missing: [], claims: {} };
  const [v] = VN.vendorList([rec], [m], DEFAULT_SETTINGS, todayIST());
  assert.match(v.points.join(' '), /It refused: .*audit.*Paragraph 45/i);
  assert.match(v.points.join(' '), /Answered more than a year ago/);
  assert.equal(VN.refusals([rec]).get('zylo').length, 1);
  assert.equal(VN.refusals([{ ...rec, items: ITEM }]).size, 0);
});

test('over HTTP: a committee that says no, a big change and a vendor that refuses', async (t) => {
  const ready = await dbReady();
  if (!ready.ok) { t.skip(ready.reason); return; }
  const pool = getPool(), a = await createTenant(pool, 'r18-a'), server = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true' }), today = todayIST();
  const A = async (method, url, body) => {
    const r = await fetch(`${server.base}/api/model-inventory${url}`, { method, headers: { Authorization: `Bearer ${tokenFor(a)}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  const ok = (r) => { if (r.status >= 300) assert.fail(JSON.stringify([r.status, r.body])); return r; };
  const EXC = 'Live with exception', soon = ago(-60);
  /** A High model that is live with an approval whose committee meets later. */
  const live = async (ref) => {
    const id = ok(await A('POST', '/models', { model_ref: ref, name: `Score ${ref}`, kind: 'Model', kind_reason: 'It is estimated from data.', status: 'Proposed', version: '1.0', owner: 'Dev', source: 'Vendor', vendor: 'Zylo Pvt Ltd', vendor_contract: 'Yes', intended_use: 'Approves or refuses loans' })).body.model.id;
    ok(await A('PUT', `/models/${id}/scores`, { scores: Array(11).fill(3), scored_by: 'Analyst' }));
    const m = (await A('GET', `/models/${id}`)).body.model;
    ok(await A('POST', `/models/${id}/tier-decision`, { action: 'approve', decided_by: 'Asha', reason: 'Agreed', seen: { score: m.score ?? m.calc?.score, tier: m.tier } }));
    const d = (await A('GET', `/models/${id}`)).body;
    ok(await A('POST', `/models/${id}/go-live`, { step: 'approve', to: EXC, ends_on: soon, controls: 'An officer reads each result', done_by: 'Asha', reason: 'Read it', committee_later: true, seen: d.open_if_live[EXC], seen_record: d.before_live.seen }));
    ok(await A('PATCH', `/models/${id}`, { status: EXC, updated_at: (await A('GET', `/models/${id}`)).body.model.updated_at }));
    return id;
  };
  const says = { step: 'committee', done_by: 'Meera Iyer', reason: 'Too little data', committee: 'Model risk committee', committee_on: today, committee_minute: '14' };
  try {
    const id = await live('C-1');
    assert.equal((await A('POST', `/models/${id}/go-live`, says)).body.field, 'outcome');
    assert.equal((await A('POST', `/models/${id}/go-live`, { ...says, outcome: 'Not agreed', committee_on: ago(1) })).body.field, 'committee_on', 'it had not decided when the approval was given');
    const m = ok(await A('POST', `/models/${id}/go-live`, { ...says, outcome: 'Not agreed' })).body.model;
    assert.equal(m.go_live.approval, null); assert.match(m.go_live.refused.reason, /Model risk committee did not agree on .*minute 14: Too little data\. Asha had approved it/);
    assert.ok(m.attention.includes('Live without approval'));
    const w = (await A('GET', '/waiting')).body;
    assert.match(JSON.stringify(w), /The committee did not agree to it being live\. It is still live, so take it out of use/);

    const two = await live('C-2');
    assert.equal(ok(await A('POST', `/models/${two}/go-live`, { ...says, outcome: 'Agreed' })).body.model.go_live.approval.committee_missing, false);
    const change = ok(await A('POST', `/models/${two}/changes`, { size: 'Big', what: 'New bureau data', why: 'Better reach', asked_by: 'Dev' })).body.model.life.changes[0];
    const decide = (x = {}) => A('POST', `/changes/${change.id}/step`, { status: 'Approved', by: 'Asha', reason: 'Tested', ...x });
    const no = await decide();
    assert.deepEqual([no.status, no.body.code, no.body.field], [409, 'NEEDS_COMMITTEE', 'committee']);
    assert.equal((await decide({ committee: 'Model risk committee' })).body.field, 'committee_on');
    assert.match(ok(await decide({ committee: 'Model risk committee', committee_on: today, minute: '15' })).body.model.life.changes[0].decision_reason, /Decided by Model risk committee on .*, minute 15/);

    const v = ok(await A('POST', '/vendors', { name: 'Zylo Pvt Ltd', items: { audit: { status: 'Refused', on: today } } })).body;
    assert.match(v.vendors.find((x) => x.id === v.id).points.join(' '), /It refused: .*The record says that the contract of 2 live models gives them/);
    assert.ok((await A('GET', `/models/${two}`)).body.model.attention.includes('Vendor contract gap'));
    ok(await A('PATCH', `/vendors/${v.id}`, { items: { audit: { status: 'Received', on: today } } }));
    assert.deepEqual((await A('GET', `/models/${two}`)).body.model.vendor_refused, []);

    ok(await A('POST', `/models/${two}/claims`, { claim: 'training', who: 'Ten officers', what: 'When to overrule it', trained_on: ago(200), by: 'Asha', next_due: ago(10), said_by: 'Asha' }));
    assert.match(JSON.stringify((await A('GET', '/waiting')).body), /Train the people who use it again/);

    const reasons = { claim: 'reasons', said_by: 'Asha', method: 'The three factors that lowered the score the most', codes: 'R01: Your income is too low for this loan\nR02: You missed payments on other loans\nR03: You asked for many loans in a short time', checked_on: ago(5) };
    ok(await A('POST', `/models/${two}/claims`, reasons));
    ok(await A('PATCH', `/models/${two}`, { version: '2.0', updated_at: (await A('GET', `/models/${two}`)).body.model.updated_at }));
    assert.equal((await A('POST', `/models/${two}/claims`, reasons)).body.field, 'checked_on');
    ok(await A('POST', `/models/${two}/claims`, { ...reasons, checked_on: today }));

    const i = ok(await A('POST', `/models/${two}/incidents`, { kind: 'Wrong results', severity: 'High', title: 'Wrong field', happened_on: ago(3), noticed_on: ago(2), reported_by: 'Asha' })).body.model.life.incidents[0];
    assert.equal((await A('POST', `/incidents/${i.id}/steps`, { done_by: 'Ravi', kind: 'Escalated', told: 'Managing Director', note: 'What we know', step_on: ago(3) })).body.field, 'step_on');
  } finally { await server.stop(); await deleteTenant(pool, a.id); }
});

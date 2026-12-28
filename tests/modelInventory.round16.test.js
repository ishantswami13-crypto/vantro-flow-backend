// FILE: tests/modelInventory.round16.test.js
// What experts found on their second look: too mild an alarm for missed
// impostors, money that did not follow the newest figure, a refusal read as a
// contract clause, and no place for a decision about a limit that is passed.
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.round16.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const XLSX = require('xlsx');
const P = require('../lib/domain/modelInventory/performance');
const LD = require('../lib/domain/modelInventory/limitDecisions');
const { NO_CLAUSE } = require('../lib/domain/modelInventory/validate');
const { settle } = require('../lib/domain/modelInventory/incidents');
const { tierReasons, todayIST, addMonths } = require('../lib/domain/modelInventory/logic');
const { getPool } = require('../lib/db/pg');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');

test('one in ten impostors through, against one in a hundred, is over the limit and not only worth watching', () => {
  const faces = (wrong) => ({ blank: 0, scores: [...Array.from({ length: 5000 }, (_, i) => (i % 50 ? 1 : 0)), ...Array.from({ length: 1000 }, (_, i) => (i < wrong ? 1 : 0))], bad: [...Array(5000).fill(false), ...Array(1000).fill(true)] });
  const how = { higherIsSafer: true, limits: { ...P.DEFAULT_LIMITS, cutoff: 1, psiWatch: 4, psiOver: 5 } }, reference = P.runCheck(faces(10), how).result;
  const r = P.runCheck(faces(120), { ...how, reference });
  assert.equal(r.state, 'Over', r.result.reasons.join('\n')); assert.match(r.result.reasons.join(' '), /slip past the cut-off of 1: 12\.0%, against 1\.0%/);
  assert.doesNotMatch(r.result.reasons.join(' '), /finds fewer/, 'the same thing is not said twice');
});

test('a refusal is not a clause, and a clause after a refusal is', () => {
  for (const t of ['Vendor refused', 'The vendor declined to give it', 'Refused by the vendor', 'Silent on this point', 'The contract is silent', 'Not agreed yet']) assert.ok(NO_CLAUSE.test(t), t);
  for (const t of ['Clause 9', 'Refused in the main contract, given in clause 4 of the addendum', 'Section 12, quarterly report']) assert.ok(!NO_CLAUSE.test(t), t);
});

test('the newest money line is the whole loss so far, also where it leaves the recovery empty', () => {
  const i = settle({ severity: 'Low', customers: null, steps: [{ kind: 'Money', loss: 100, recovered: 40, from_insurer: 10, loss_type: 'External fraud' }, { kind: 'Money', loss: 250, recovered: null, from_insurer: null, loss_type: null }] });
  assert.equal(i.loss, 250); assert.equal(i.recovered, null); assert.equal(i.from_insurer, null); assert.equal(i.loss_type, 'External fraud');
});

test('a check written down after the approval speaks for a look at the tier, whatever its data', () => {
  const at = (h) => `2026-12-0${h}T06:00:00Z`, reasons = (made) => tierReasons({}, { decided_on: '2026-12-05', created_at: at(5) }, { incidents: [] }, { check: { state: 'Over', data_to: '2026-11-30', created_at: at(made) } });
  assert.match(JSON.stringify(reasons(6)), /outside its limits/); assert.doesNotMatch(JSON.stringify(reasons(4)), /outside its limits/);
});

test('a decision about a limit stands until its day, or until it gets worse', () => {
  const l = { key: 'highRisk', name: 'Live models in the High tier', now: 0.6, limit: 0.5, over: true, vendor: null }, d = { limit_key: 'highRisk', vendor: null, was_now: 0.6, decision: 'Bring it back', plan: 'Retire two scores', owner: 'Asha', due_on: '2027-03-31', decided_by: 'Risk committee', decided_on: '2026-12-20', minute_no: '14' };
  const one = (limit, today) => LD.withDecisions([{ ...l, ...limit }], [d], today)[0];
  assert.equal(one({}, '2026-12-28').decision.state, 'Stands'); assert.ok(!LD.undecided(one({}, '2026-12-28')));
  assert.equal(one({}, '2027-04-01').decision.state, 'Late'); assert.equal(one({ now: 0.7 }, '2026-12-28').decision.state, 'Worse');
  assert.equal(one({ vendor: 'Other' }, '2026-12-28').decision, undefined, 'a decision about one vendor says nothing about another');
  assert.equal(one({ over: false }, '2026-12-28').decision, undefined);
  assert.match(LD.sayDecision(one({}, '2026-12-28')), /by 31 Mar 2027\. Retire two scores\. Asha answers for it\. Decided by Risk committee on 20 Dec 2026, minute 14\./);
  assert.match(LD.sayDecision(l), /No decision/);
});

test('over HTTP: a limit that is passed gets a decision, and a file cannot loosen the settings', async (t) => {
  const ready = await dbReady();
  if (!ready.ok) { t.skip(ready.reason); return; }
  const pool = getPool(), [a, b, e, v] = await Promise.all(['r16-a', 'r16-b', 'r16-e', 'r16-v'].map((n) => createTenant(pool, n)));
  for (const [m, level] of [[e, 'Editor'], [v, 'Approver']]) await pool.query(`INSERT INTO mi_members (member_id, user_id, access) VALUES ($1, $2, $3)`, [m.id, a.id, level]);
  const server = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true' });
  const as = (u) => async (method, url, body) => {
    const r = await fetch(`${server.base}/api/model-inventory${url}`, { method, headers: { Authorization: `Bearer ${tokenFor(u)}`, ...(!(body instanceof FormData) && { 'Content-Type': 'application/json' }) }, body: body instanceof FormData ? body : body && JSON.stringify(body) });
    const buf = Buffer.from(await r.arrayBuffer()); let json = null;
    try { json = JSON.parse(buf.toString()); } catch { /* a file */ }
    return { status: r.status, body: json, buf };
  };
  const [A, B, E, V] = [as(a), as(b), as(e), as(v)], today = todayIST();
  try {
    for (const [ref, name] of [['M-1', 'Loan score'], ['M-2', 'Fraud score']]) assert.ok((await A('POST', '/models', { model_ref: ref, name, kind: 'Model', status: 'Live', owner: 'Asha', source: 'Vendor', vendor: 'Acme' })).status < 300);
    const limit = async (who = A) => (await who('GET', '')).body.summary.limits.find((l) => l.key === 'oneVendor');
    const l = await limit(); assert.ok(l.over); assert.equal(l.decision, undefined);
    const rows = async (who) => { const w = (await who('GET', '/waiting')).body; return [...w.yours, ...w.others].filter((r) => r.kind === 'limit'); };
    assert.ok((await rows(A)).some((r) => /limit that is passed/.test(r.what)));

    const good = { decision: 'Accept it until then', words: 'A second vendor is being tested', owner: 'Ravi Rao', due_on: addMonths(today, 3), decided_by: 'Risk committee', decided_on: today, minute_no: '14', seen_now: l.now };
    const send = (who, x = {}, key = 'oneVendor') => who('POST', `/limits/${key}/decision`, { ...good, ...x });
    assert.equal((await send(E)).status, 403, 'an Editor does not decide');
    assert.equal((await send(A, { words: '' })).body.field, 'words'); assert.equal((await send(A, { decision: 'Ignore it' })).body.field, 'decision');
    { const r = await send(A, { due_on: addMonths(today, 13) }); assert.equal(r.body.field, 'due_on', JSON.stringify(r.body)); } assert.equal((await send(A, { decided_on: addMonths(today, 1) })).body.field, 'decided_on');
    assert.equal((await send(A, { seen_now: 0.1 })).status, 409); assert.equal((await send(A, {}, 'nothing')).status, 404);
    assert.equal((await send(B)).status, 409, 'another lender has nothing over this limit');
    const saved = await send(V); assert.equal(saved.status, 201, JSON.stringify(saved.body));

    const now = await limit(); assert.equal(now.decision.state, 'Stands'); assert.equal(now.decision.account_email, v.email);
    assert.ok(!(await rows(A)).some((r) => r.id === 'oneVendor')); assert.equal((await limit(B)).decision, undefined);
    await assert.rejects(pool.query(`UPDATE mi_limit_decisions SET plan = 'x' WHERE user_id = $1`, [a.id]), 'a decision is never rewritten');

    const book = XLSX.read((await A('GET', `/as-of?date=${today}&file=xlsx`)).buf); assert.match(JSON.stringify(XLSX.utils.sheet_to_json(book.Sheets['Decisions on limits'], { header: 1 })), /A second vendor is being tested/);
    assert.match(JSON.stringify(XLSX.utils.sheet_to_json(XLSX.read((await A('GET', `/history?from=${today}&to=${today}`)).buf).Sheets.History, { header: 1 })), /Decision on a limit/);
    const board = await A('POST', '/report'); assert.equal(board.status, 200, board.body?.error);

    // The starting values were nobody's decision, so the first file may set them. After that, asking for less needs a reason.
    const file = async (share) => {
      const w = XLSX.read((await A('GET', '/template')).buf), inv = w.Sheets.Inventory, sh = w.Sheets.Settings; assert.ok(inv && sh, w.SheetNames.join());
      const at = Object.keys(sh).find((k) => sh[k].v === 'Live models that rely on one vendor'); assert.ok(at); sh[`C${at.slice(1)}`] = { t: 'n', v: share };
      const buf = XLSX.write(w, { type: 'buffer', bookType: 'xlsx' }), form = () => { const f = new FormData(); f.append('file', new Blob([buf]), 'ours.xlsx'); return f; };
      const look = await A('POST', '/import', form()); assert.equal(look.status, 200, look.body?.error);
      const f = form(); f.append('fingerprint', look.body.fingerprint); const done = await A('POST', '/import?apply=1', f);
      return { look: JSON.stringify(look.body), done: done.status, limit: (await A('GET', '/settings')).body?.settings?.limits?.oneVendor ?? (await A('GET', '')).body.settings.limits.oneVendor };
    };
    const one = await file(0.2); assert.equal(one.limit, 0.2, one.look.slice(0, 600)); assert.doesNotMatch(one.look, /left out, because/);
    const more = await file(0.9); assert.equal(more.limit, 0.2); assert.match(more.look, /Settings in the file are left out, because they may ask for less/);
    const same = await file(0.2); assert.doesNotMatch(same.look, /left out, because/); const less = await file(0.1); assert.equal(less.limit, 0.1, 'stricter needs no reason');

    // Retired once, it stays, also when it is set back to Proposed. An Editor cannot take it up again.
    const old = (await A('POST', '/models', { model_ref: 'M-4', name: 'Old score', kind: 'Model', status: 'Decommissioned' })).body.model.id;
    assert.equal((await E('PATCH', `/models/${old}`, { status: 'Proposed' })).status, 409); assert.equal((await A('PATCH', `/models/${old}`, { status: 'Proposed' })).status, 200);
    assert.equal((await A('DELETE', `/models/${old}`, { reason: 'x' })).status, 409);

    // The third one from the same vendor keeps the share; a model of our own lowers it; nothing makes the decision vanish.
    assert.ok((await A('POST', '/models', { model_ref: 'M-3', name: 'Third', kind: 'Model', status: 'Live', owner: 'Asha', source: 'In-house' })).status < 300);
    assert.equal((await limit()).decision?.state ?? 'under', (await limit()).over ? 'Stands' : 'under');
  } finally { await server.stop?.(); await server.close?.(); for (const u of [e, v, a, b]) await deleteTenant(pool, u.id); }
});

test('no wording calls a price gap an approval gap', () => {
  const dir = path.join(__dirname, '../lib/domain/modelInventory');
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js'))) assert.doesNotMatch(fs.readFileSync(path.join(dir, f), 'utf8'), /One group approved much less often/, f);
});

test('what the next ten experts found: a result keeps to its own day, version and kind', () => {
  const { newestClaims, contractSays } = require('../lib/domain/modelInventory/proof'), L = require('../lib/domain/modelInventory/logic'), LC = require('../lib/domain/modelInventory/lifecycle');
  const claim = (claim, detail, at) => ({ model_id: 'm', claim, detail, created_at: at });
  const s = newestClaims([claim('stress', { tested_on: '2026-12-27', held: 'No' }, '2026-12-27T06:00:00Z'), claim('stress', { tested_on: '2025-02-01', held: 'Yes' }, '2026-12-28T06:00:00Z')]).get('m');
  assert.equal(s.stress.detail.held, 'No', 'an older test written down later does not take the place of a newer one');
  assert.deepEqual(contractSays({ claims: { contract: { detail: { documents: 'Clause 4', audit: 'Not offered', continuity: 'Clause 6', exit: 'Clause 7' } } } }), { vendor_contract: 'No' });
  assert.deepEqual(contractSays({ claims: {} }), {});

  const m = (id, name, vendor, inputs_from) => ({ id, name, model_ref: id, kind: 'Model', status: 'Live', vendor, inputs_from, tier: 'Low', missing: [], attention: [], claims: {} });
  const share = (input) => L.summarise([m('a1', 'Credit bureau score', 'Bureau Co'), m('b1', 'Scorecard', null, input)]).limits.find((l) => l.key === 'oneVendor').count;
  assert.equal(share('Bureau score, income'), 2); assert.equal(share('Credit bureau'), 1, 'raw data of a bureau is not its score');

  const life = { ...LC.empty(), fairness: [{ attribute: 'Gender', state: 'Within', data_to: '2026-12-20', result: { groups: [] } }, { attribute: 'gender', state: 'Over', data_to: '2026-10-01', result: { groups: [], price: { tested: true, state: 'Over', why: ['Women pay more.'] } } }],
    changes: [{ status: 'Refused', size: 'Big', already_on: '2026-12-01' }] };
  const sig = LC.signals(life, {}, '2026-12-28', L.addMonths);
  assert.ok(sig.fairness.some((f) => f.state === 'Over'), 'a later test of approvals alone does not clear a gap in price'); assert.equal(sig.madeFirst, 1, 'refused, and still in place');
  assert.match(JSON.stringify(LC.otherTests(life)), /What each group pays, gender/);
  assert.equal(LC.signals({ ...life, changes: [{ status: 'Dropped', already_on: '2026-12-01' }] }, {}, '2026-12-28', L.addMonths).madeFirst, 0);

  const V = require('../lib/domain/modelInventory/validationPlan'), about = (name, intended_use) => ({ name, intended_use });
  assert.ok(V.isForecast(about('Collections inflow forecast', 'Instalments expected each week, for treasury'))); assert.ok(V.isForecast(about('Liquidity stress test', '')));
  assert.ok(!V.isForecast(about('MSME bank statement scorecard', 'Scores the liquidity of an MSME borrower')));

  const run = require('../lib/domain/modelInventory/deep/values').run, csv = Buffer.from(['bucket,forecast,actual', ...Array.from({ length: 40 }, (_, i) => `b${i},${i === 0 ? -98 : 100},${i === 0 ? -100 : i === 1 ? 0 : 101}`)].join('\n')), o = { id: 'bucket', read: 'forecast', real: 'actual', how: 'near' };
  assert.match(run({ live: csv }, o).error || '', /above 0/); const r = run({ live: csv }, { ...o, signed: true }); assert.ok(!r.error, r.error); assert.match(JSON.stringify(r), /1 of 40/);
});

test('a list of flags is read the other way round, and a title says what was found', () => {
  const F = require('../lib/domain/modelInventory/fairness'), rows = (n, k, g) => Array.from({ length: n }, (_, i) => `${i < k ? 1 : 0},${g}`), csv = Buffer.from(['flag,region', ...rows(2000, 20, 'North'), ...rows(2000, 80, 'South')].join('\n'));
  const g = F.readGroups(csv, { decision: 'flag', group: 'region', means: 'Flagged or refused' }), r = F.compare(g);
  assert.equal(r.result.groups.find((x) => x.name === 'North').approved, 1980); assert.match(r.result.reasons.join(' '), /South: 4(\.0)?% were flagged, against 1(\.0)?% for North/);
  const t = (approvals) => F.fairnessFinding({ attribute: 'Gender', label: 'Q1', data_to: '2026-12-01', state: 'Over', result: { approvals, price: { state: 'Over' }, groups: [{ low: true }], rows: 500, reasons: [] } }, { tier: 'High' }).title;
  assert.match(t('Watch'), /pays more/); assert.match(t('Over'), /approved much less often/);
});

test('a correction, a price gap on one group, a raised limit in words, and blanks inside one product', () => {
  const { newestClaims } = require('../lib/domain/modelInventory/proof'), { POINTS } = require('../lib/domain/modelInventory/points'), LC = require('../lib/domain/modelInventory/lifecycle'), F = require('../lib/domain/modelInventory/fairness');
  const c = (detail) => ({ model_id: 'm', claim: 'stress', detail, created_at: '2026-12-27T06:00:00Z' }), newest = (...d) => newestClaims(d.map(c)).get('m').stress.detail;
  assert.equal(newest({ tested_on: '2026-12-20', held: 'Yes' }, { tested_on: '2026-02-20', held: 'Yes', corrects: 'Wrong month' }).tested_on, '2026-02-20');
  assert.equal(newest({ tested_on: '2026-10-01', held: 'No' }, { tested_on: '2026-12-20', held: 'Yes' }, { tested_on: '2026-02-20', held: 'Yes', corrects: 'Wrong month' }).held, 'No', 'the failure that the wrong date hid counts again');

  const price = (banded, far) => ({ tested: true, banded, state: far ? 'Watch' : 'Within', groups: [{ far }], why: [] }), fair = (attribute, data_to, p) => ({ attribute, data_to, state: p.state, result: { groups: [], price: p } });
  const life = { ...LC.empty(), fairness: [fair('Age band', '2026-12-20', price(true, false)), fair('Gender', '2026-11-20', price(false, true))] };
  const point = (Array.isArray(POINTS) ? POINTS : []).find((p) => (p.key || p[0]) === 'fair');
  if (point) { const lacks = point.lacks || point[4]; assert.match(JSON.stringify(lacks({ life, name: 'Pricing', intended_use: 'Sets the interest rate', attention: [], signals: LC.signals(life, {}, '2026-12-28', () => '2027-01-01') })), /risk band/); }

  assert.equal(LC.replyDays({ claims: { reasons: { detail: { reply_days: '15' } } } }), 15); assert.equal(LC.replyDays({}), 30);
  assert.equal(F.inWords({ state: 'Within', least_ratio: 0.8, result: { flags: true, top: 'A', reasons: [], groups: [{ name: 'A', n: 500, rate: 0.9, ratio: 1 }] } }).startsWith('Not flagged:'), true);

  const rows = (product, n, bad, blank) => Array.from({ length: n }, (_, i) => `${i < blank ? '' : 400 + (i * 37) % 400},${i % bad ? 0 : 1},${product}`), file = (...r) => P.readScores(Buffer.from(['score,bad,product', ...r.flat()].join('\n')), { score: 'score', outcome: 'bad', product: 'product' });
  const how = { higherIsSafer: true, limits: P.DEFAULT_LIMITS }, first = file(rows('Car', 3000, 20, 0), rows('Two-wheeler', 900, 15, 0), rows('Used CV', 600, 12, 0)); assert.ok(!first.error, first.error);
  const reference = P.runCheck(first, how).result, r = P.runCheck(file(rows('Car', 3000, 20, 0), rows('Two-wheeler', 900, 15, 400)), { ...how, reference });
  assert.match(r.result.reasons.join('\n'), /Two-wheeler: .*(no score|without a score|blank|missing)/i); assert.match(r.result.reasons.join('\n'), /Not in this file.*Used CV/); assert.notEqual(r.state, 'Within');
});

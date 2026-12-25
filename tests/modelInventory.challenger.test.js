// FILE: tests/modelInventory.challenger.test.js
// A model's score against a second score on the same loans.
//
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.challenger.test.js
// The HTTP part skips (never passes silently) without a database.

const test = require('node:test');
const assert = require('node:assert/strict');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');
const { getPool } = require('../lib/db/pg');
const CH = require('../lib/domain/modelInventory/challenger');
const { power } = require('../lib/domain/modelInventory/performance');
const { todayIST } = require('../lib/domain/modelInventory/logic');

// The same made-up loans every time: `sharp` says how well a score sees the risk.
function loans(n, sharp, otherSharp, seed = 7) {
  let s = seed;
  const rnd = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
  const rows = [];
  for (let i = 0; i < n; i++) { const bad = rnd() < 0.15, f = (k) => Math.round(700 - (bad ? 60 * k : 0) + (rnd() + rnd() + rnd() - 1.5) * 120); rows.push([f(sharp), f(otherSharp), bad ? 1 : 0]); }
  return rows;
}
const csv = (rows, head = 'vendor_score,own_score,bad') => Buffer.from([head, ...rows.map((r) => r.join(','))].join('\n'));
const COLS = { score: 'vendor_score', other_score: 'own_score', outcome: 'bad' };
const run = (rows, o = {}) => CH.challenge(CH.readPairs(csv(rows), COLS), { higherIsSafer: true, otherHigherIsSafer: true, otherName: 'Own score', ...o });

test('the areas and the test of the gap match a slow count done straight from the definition', () => {
  const p = CH.readPairs(csv(loans(400, 0.5, 1)), COLS), risk = [p.mine, p.other].map((v) => v.map((x) => -x));
  const slow = risk.map((r) => {
    const X = r.filter((_, i) => p.bad[i]), Y = r.filter((_, i) => !p.bad[i]), psi = (x, y) => (x > y ? 1 : x === y ? 0.5 : 0);
    const v10 = X.map((x) => Y.reduce((s, y) => s + psi(x, y), 0) / Y.length), v01 = Y.map((y) => X.reduce((s, x) => s + psi(x, y), 0) / X.length);
    return { auc: v10.reduce((a, b) => a + b, 0) / X.length, v10, v01 };
  });
  const cov = (a, b) => { const ma = a.reduce((s, v) => s + v, 0) / a.length, mb = b.reduce((s, v) => s + v, 0) / b.length; return a.reduce((s, v, i) => s + (v - ma) * (b[i] - mb), 0) / (a.length - 1); };
  const [a, b] = slow, part = (k) => (cov(a[k], a[k]) + cov(b[k], b[k]) - 2 * cov(a[k], b[k])) / a[k].length;
  const z = (b.auc - a.auc) / Math.sqrt(part('v10') + part('v01')), fast = risk.map((r) => CH.placements(r, p.bad));
  fast.forEach((f, i) => assert.ok(Math.abs(f.auc - slow[i].auc) < 1e-12));
  assert.ok(Math.abs(CH.deLong(fast[0], fast[1]) - z) < 1e-9);
  assert.ok(Math.abs(2 * fast[0].auc - 1 - power(p.mine, p.bad, true).gini) < 1e-12, 'the same Gini as the performance check');
});

test('a better second score, an equal one, a weak sample and a turned-round score', () => {
  const better = run(loans(3000, 0.4, 1.4));
  assert.equal(better.state, 'Over');
  assert.ok(better.result.gap > 0.05 && better.result.sure);
  assert.match(better.result.reasons[0], /^Own score tells good from bad better: Gini 0\.\d\d, against 0\.\d\d for this model\. Of the loans that went bad, the riskiest 20% by Own score hold/);
  const flipped = run(loans(3000, 0.4, 1.4).map(([a, b, c]) => [a, -b, c]), { otherHigherIsSafer: false });
  assert.equal(flipped.result.other.gini, better.result.other.gini, 'the direction of each score is its own');
  const same = run(loans(3000, 1, 1).map(([a, , c]) => [a, a, c]));
  assert.deepEqual([same.state, same.result.gap, same.result.sure], ['Within', 0, false]);
  assert.equal(run(loans(3000, 1.4, 0.4)).state, 'Within', 'a model that beats the second score is fine');
  assert.match(run(loans(3000, 1.4, 0.4)).result.reasons[0], /^This model tells good from bad better/);
  const wrong = run(loans(3000, 1, 1), { higherIsSafer: false, otherHigherIsSafer: false });
  assert.equal(wrong.state, 'Over');
  assert.match(wrong.result.reasons[0], /no better than guessing/);
});

test('the share of bad loans caught counts ties in proportion', () => {
  const bad = Array.from({ length: 100 }, (_, i) => i < 10);
  assert.equal(CH.caught(bad.map((b) => (b ? 9 : 1)), bad, 0.1), 1);
  assert.ok(Math.abs(CH.caught(bad.map(() => 5), bad, 0.2) - 0.2) < 1e-12, 'one score for everybody finds its share and no more');
});

test('files that cannot give an honest answer are refused, and no cell is repeated', () => {
  const err = (rows, cols = COLS) => CH.readPairs(csv(rows), cols).error;
  assert.match(err(loans(200, 1, 1)), /At least 50 loans that went bad/);
  assert.match(err(loans(900, 1, 1), { ...COLS, other_score: 'vendor_score' }), /different columns/);
  assert.match(err(loans(900, 1, 1), { ...COLS, outcome: 'x' }), /holds the outcome/);
  const odd = err([...loans(900, 1, 1), ['Ravi Kumar', 1, 0]]);
  assert.match(odd, /Line 902: a score is not a number/);
  assert.ok(!odd.includes('Ravi'));
  const p = CH.readPairs(csv([...loans(900, 1, 1), ['', 700, 1], [700, '', 0], [700, 700, '']]), COLS);
  assert.deepEqual([p.bad.length, p.blank], [900, 3], 'both scores are judged on the same loans');
  for (const x of ['0', '0.9', 'abc']) assert.ok(CH.gapLimit(x).error, x);
});

const ready = dbReady() && !!process.env.JWT_SECRET;
test('over HTTP: only results are kept, a person decides on the finding, and another lender sees nothing', { skip: ready ? false : 'needs DATABASE_URL and JWT_SECRET' }, async () => {
  const pool = getPool();
  const srv = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true' });
  const a = await createTenant(pool, 'cha'), b = await createTenant(pool, 'chb');
  const as = (u) => async (method, url, body) => {
    const form = body instanceof FormData, res = await fetch(`${srv.base}/api/model-inventory${url}`, { method, headers: { Authorization: `Bearer ${tokenFor(u)}`, ...(form ? {} : { 'Content-Type': 'application/json' }) }, body: form ? body : body && JSON.stringify(body) });
    const buf = Buffer.from(await res.arrayBuffer()); let json = null; try { json = JSON.parse(buf); } catch { /* a file */ }
    return { status: res.status, body: json, buf };
  };
  const A = as(a), B = as(b), today = todayIST();
  const send = (who, id, rows, extra = {}, q = '') => { const f = new FormData(); f.append('file', new Blob([csv(rows)]), 'loans.csv'); for (const [k, v] of Object.entries({ ...COLS, other: 'Own score', label: 'Loans of 2025', data_to: today, run_by: 'Asha', higher_is_safer: 'true', other_higher_is_safer: 'true', ...extra })) f.append(k, v); return who('POST', `/models/${id}/challenges${q}`, f); };
  try {
    assert.equal((await A('GET', '/status')).body.ready, true);
    const id = (await A('POST', '/models', { model_ref: 'V-1', name: 'Bought score', status: 'Live', kind: 'Model', source: 'Vendor', vendor: 'V', owner: 'Head of credit' })).body.model.id;
    const rows = loans(3000, 0.4, 1.4);
    assert.deepEqual((await send(A, id, rows, {}, '?columns=1')).body.headings, ['vendor_score', 'own_score', 'bad']);
    for (const bad of [{ higher_is_safer: '' }, { other: '' }, { data_to: '2999-01-01' }, { least: '2' }]) assert.equal((await send(A, id, rows, bad)).status, 400);
    const r = await send(A, id, rows);
    assert.equal(r.status, 201);
    assert.deepEqual([r.body.model.signals.challenge.state, r.body.model.life.challenges.length, r.body.suggestions.length], ['Over', 1, 1]);
    assert.match(r.body.suggestions[0].payload.title, /^A second score does better: Own score/);
    assert.equal(r.body.events[0].kind, 'challenge');
    assert.ok(!JSON.stringify((await pool.query('SELECT * FROM mi_challenges WHERE user_id = $1', [a.id])).rows).includes(`${rows[0][0]},${rows[0][1]}`), 'no row of the file is kept');
    await assert.rejects(pool.query(`UPDATE mi_challenges SET state = 'Within' WHERE user_id = $1`, [a.id]));
    assert.deepEqual((await A('GET', '/trust')).body.problems, []);
    assert.equal((await A('GET', `/as-of?date=${today}`)).status, 200);
    for (const u of ['/evidence', `/models/${id}/paper`]) assert.equal((await A('POST', u, {})).buf.subarray(0, 5).toString(), '%PDF-');
    assert.equal((await send(B, id, rows)).status, 404);
    const rule = (await A('POST', '/models', { model_ref: 'R-1', name: 'Age rule', status: 'Live', kind: 'Rule' })).body.model.id;
    assert.ok((await send(A, rule, rows)).status >= 400);
  } finally {
    await srv.stop();
    for (const u of [a, b]) await deleteTenant(pool, u.id);
  }
});

// FILE: tests/modelInventory.paper.test.js
// The approval paper for one model: what it asks for, and who may get it.
//
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.paper.test.js
// The HTTP part skips (never passes silently) without a database.

const test = require('node:test');
const assert = require('node:assert/strict');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');
const { getPool } = require('../lib/db/pg');
const { asks, committeePaper } = require('../lib/domain/modelInventory/committeePaper');

const model = (over = {}) => ({ name: 'M', model_ref: 'M-1', route: 'Senior management committee', status: 'Live', kind: 'Model', tier: 'High', tier_approved: true, calc: null, decision: null, switch: null, attention: [], missing: [], signals: null, ...over,
  life: { validations: [], findings: [], changes: [], checks: [], fairness: [], challenges: [], overrides: [], incidents: [], ...over.life } });

test('the paper asks only for what the record leaves open', () => {
  assert.deepEqual(asks(model()), []);
  const v = (o) => ({ id: 'v', finished_on: '2026-10-01', outcome: 'Fit for use', ...o });
  assert.match(asks(model({ status: 'Proposed' }))[0], /^Approve it for live use\. No validation is on record yet/);
  assert.match(asks(model({ status: 'In validation', life: { validations: [v()] } }))[0], /of 1 Oct 2026, found it fit for use\.$/);
  assert.match(asks(model({ status: 'Live with exception' }))[0], /No end date is set/);
  assert.match(asks(model({ calc: { score: 72, tier: 'High' }, tier_approved: false }))[0], /The score is 72 of 100, which gives High/);
  const change = (status) => ({ status, size: 'Big', what: 'New data source', asked_by: 'Asha', asked_on: '2026-12-01' });
  assert.deepEqual(asks(model({ life: { changes: [change('Asked'), change('Approved'), change('Refused')] } })), ['Approve or refuse a big change, asked for by Asha on 1 Dec 2026: New data source']);
  assert.match(asks(model({ signals: { unreported: [{ finished_on: '2026-10-01', due_on: '2027-01-01' }] } }))[0], /by 1 Jan 2027/);
  assert.equal(asks(model({ switch: { by: 'Asha', drill: true } })).length, 0, 'a drill is not a decision');
  assert.equal(asks(model({ switch: { by: 'Asha', drill: false } })).length, 1);
});

test('the paper prints for a model with nothing filled in, and for very long text', async () => {
  for (const over of [{ tier: 'Not scored', tier_approved: false, missing: ['Owner'] }, { intended_use: 'word '.repeat(800), attention: ['No fallback'], life: { changes: [{ status: 'Asked', size: 'Small', what: 'x '.repeat(3000), asked_by: 'A', asked_on: '2026-12-01' }] } }]) {
    const pdf = await committeePaper({ organisation: 'Example', today: '2026-12-25', preparedBy: 'a@example.invalid', model: model(over), seal: null });
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  }
});

const ready = dbReady() && !!process.env.JWT_SECRET;
test('over HTTP: every model gets a paper, rules and strangers do not', { skip: ready ? false : 'needs DATABASE_URL and JWT_SECRET' }, async () => {
  const pool = getPool();
  const srv = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true' });
  const a = await createTenant(pool, 'papera'), b = await createTenant(pool, 'paperb');
  const as = (u) => async (method, url) => {
    const res = await fetch(`${srv.base}/api/model-inventory${url}`, { method, headers: { Authorization: `Bearer ${tokenFor(u)}`, 'Content-Type': 'application/json' }, body: method === 'POST' ? '{}' : undefined });
    const buf = Buffer.from(await res.arrayBuffer()); let body = null; try { body = JSON.parse(buf); } catch { /* a file */ }
    return { status: res.status, body, buf, name: res.headers.get('content-disposition') };
  };
  const A = as(a), B = as(b);
  try {
    await A('POST', '/demo');
    const list = await A('GET', '/');
    assert.equal(list.status, 200, JSON.stringify(list.body));
    const { models } = list.body;
    let papers = 0;
    for (const m of models) {
      const r = await A('POST', `/models/${m.id}/paper`);
      if (m.kind === 'Rule' || m.status === 'Decommissioned') { assert.equal(r.status, 409, m.model_ref); continue; }
      assert.equal(r.buf.subarray(0, 5).toString(), '%PDF-', m.model_ref);
      assert.match(r.name, new RegExp(`approval-paper-${m.model_ref}-`));
      if (process.env.KEEP_PAPERS) require('fs').writeFileSync(`${process.env.KEEP_PAPERS}/${m.model_ref}.pdf`, r.buf);
      papers += 1;
    }
    assert.ok(papers >= 5);
    const one = models.find((m) => m.kind !== 'Rule' && m.status !== 'Decommissioned');
    assert.equal((await A('GET', `/models/${one.id}`)).body.events[0].kind, 'committee_paper', 'who took a copy is kept');
    assert.equal((await B('POST', `/models/${one.id}/paper`)).status, 404);
    assert.equal((await A('POST', '/models/nope/paper')).status, 404);
    assert.deepEqual((await A('GET', '/trust')).body.problems, []);
  } finally {
    await srv.stop();
    await pool.query('DELETE FROM mi_demos WHERE owner_id = ANY($1)', [[a.id, b.id]]);
    for (const u of [a, b]) await deleteTenant(pool, u.id);
  }
});

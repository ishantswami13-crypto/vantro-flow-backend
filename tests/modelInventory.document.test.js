// FILE: tests/modelInventory.document.test.js
// The model document in Word: what Halvor fills in, and what it leaves blank.
//
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.document.test.js
// The HTTP part skips (never passes silently) without a database.

const test = require('node:test');
const assert = require('node:assert/strict');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');
const { getPool } = require('../lib/db/pg');
const { modelDocument } = require('../lib/domain/modelInventory/modelDocument');
const { TYPES } = require('../lib/domain/modelInventory/catalog');

const model = (over = {}) => ({ name: 'Loan score', model_ref: 'M-1', status: 'Live', kind: 'Model', tier: 'Not scored', tier_approved: false, scores: null, decision: null, ...over,
  life: { validations: [], findings: [], changes: [], checks: [], fairness: [], challenges: [], overrides: [], incidents: [], ...over.life } });
const make = (m) => { const r = modelDocument({ organisation: 'Example', today: '2026-12-25', model: m }); return { ...r, text: r.buf.toString('utf8').replace(/<[^>]+>/g, '\u0001').replace(/\u0001+/g, ' ') }; };

test('an empty record gives a document of blanks, and it says how many', () => {
  const d = make(model());
  assert.ok(d.blanks > 30);
  assert.match(d.text, new RegExp(`${d.blanks} parts are marked in yellow`));
  assert.match(d.text, /Halvor holds no test of this model/);
});

test('what is on record is filled in, and "Not public" stays a blank', () => {
  const full = make(model({ owner: 'Asha <Head & credit>', validator: 'Not public', fallback: 'An officer decides', scores: Array(11).fill(3), tier: 'High', life: { findings: [{ title: 'Weak for new customers', severity: 'Medium', status: 'Open' }, { title: 'Old and settled', severity: 'Low', status: 'Fixed' }] } }));
  assert.ok(full.blanks < make(model()).blanks);
  assert.match(full.text, /Asha &lt;Head &amp; credit&gt;/);
  assert.match(full.text, /An officer decides/);
  assert.match(full.text, /Weak for new customers/);
  assert.ok(!/Not public|Old and settled/.test(full.text));
});

test('each type of model is asked its own questions, and each says where it is kept', () => {
  const by = Object.fromEntries(TYPES.map((t) => [t, make(model({ model_type: t })).text]));
  for (const t of TYPES) assert.match(by[t], /How one past result can be looked up/, t);
  assert.match(by['Generative AI'], /made-up answers/);
  assert.match(by['Agentic AI'], /What it may do by itself/);
  assert.match(by['Vision or biometric'], /cut-off for a match/);
  assert.match(by.Statistical, /90 days late within 12 months/);
  assert.ok(!by.Statistical.includes('vendor will not tell us'));
  assert.match(make(model({ source: 'Vendor' })).text, /vendor will not tell us/);
});

const ready = dbReady() && !!process.env.JWT_SECRET;
test('over HTTP: every model of the demo lender gets one, rules and strangers do not', { skip: ready ? false : 'needs DATABASE_URL and JWT_SECRET' }, async () => {
  const pool = getPool();
  const srv = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true' });
  const a = await createTenant(pool, 'doca'), b = await createTenant(pool, 'docb');
  const as = (u) => async (method, url) => {
    const res = await fetch(`${srv.base}/api/model-inventory${url}`, { method, headers: { Authorization: `Bearer ${tokenFor(u)}`, 'Content-Type': 'application/json' }, body: method === 'POST' ? '{}' : undefined });
    const buf = Buffer.from(await res.arrayBuffer()); let body = null; try { body = JSON.parse(buf); } catch { /* a file */ }
    return { status: res.status, body, buf, name: res.headers.get('content-disposition') };
  };
  const A = as(a), B = as(b);
  try {
    await A('POST', '/demo');
    const { models } = (await A('GET', '/')).body;
    for (const m of models) {
      const r = await A('POST', `/models/${m.id}/document`);
      if (m.kind === 'Rule') { assert.equal(r.status, 409); continue; }
      assert.equal(r.buf.subarray(0, 2).toString(), 'PK', m.model_ref);
      assert.match(r.name, new RegExp(`model-document-${m.model_ref}-`));
      if (process.env.KEEP_DOCS) require('fs').writeFileSync(`${process.env.KEEP_DOCS}/${m.model_ref}.docx`, r.buf);
    }
    const one = models.find((m) => m.kind !== 'Rule');
    assert.equal((await A('GET', `/models/${one.id}`)).body.events[0].kind, 'model_document');
    assert.equal((await B('POST', `/models/${one.id}/document`)).status, 404);
  } finally {
    await srv.stop();
    await pool.query('DELETE FROM mi_demos WHERE owner_id = ANY($1)', [[a.id, b.id]]);
    for (const u of [a, b]) await deleteTenant(pool, u.id);
  }
});

// FILE: tests/decisions.receiptRace.test.js (setup shared with decisions.delayReconcile.test.js)
// A supplier-delay decision that has been chosen, approved or run must not go
// stale when the facts change. Over real HTTP against a real local Postgres,
// with the Meridian Trading fixture (tests/fixtures/meridianTrading.js, every
// expected number worked out by hand there):
//
//   delay -> approve -> run (LIVE: 2 customer-update drafts) -> partial
//   receipt -> the run decision is SUPERSEDED (kept as history, exposure then
//   ₹2,62,575), its unsent drafts are expired with a reason, and a NEW open
//   decision says ₹75,000 and needs fresh approval -> full receipt -> RESOLVED,
//   no draft left that could be sent.
//
// Plus: shadow mode, a correction, idempotent re-discovery (no duplicates),
// data changing between approval and run, data changing between a draft
// being prepared and approved/sent, a receipt racing a run, tenant isolation,
// and other decision kinds untouched.
//
// Run: DATABASE_URL=postgres://...@127.0.0.1/... JWT_SECRET=... node --test tests/decisions.delayReconcile.test.js
// Skips (never passes silently) when no database is configured.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { dbReady, createTenant, deleteTenant, seedGolden, startServer, client, tokenFor, todayIso } = require('./helpers/decisionHarness');
const { testDatabaseProblem } = require('../lib/db/testDatabaseGuard');
const { plus } = require('./fixtures/realPilot');
const M = require('./fixtures/meridianTrading');

let env;
let server;
const tenants = [];
const today = todayIso();
const d = (n) => plus(today, n);

test.before(async () => {
  const problem = testDatabaseProblem();
  if (problem) { env = { ok: false, reason: problem }; return; }
  env = await dbReady();
  if (!env.ok) return;
  const t = await env.pool.query(`SELECT to_regclass('public.purchase_line_receipts') AS t`);
  if (!t.rows[0].t) { env = { ok: false, reason: 'migration 078_operational_imports_receipts.sql not applied' }; return; }
  // ai_message_drafts on so the send route reaches the send-time check; no
  // messaging provider is configured and external sending is off, so nothing
  // can leave this process.
  server = await startServer({ FEATURE_EXTERNAL_MESSAGE_SENDING_ENABLED: 'false', FEATURE_AI_MESSAGE_DRAFTS: 'true', STARLANE_GLOBAL_STOP: '', TWILIO_ACCOUNT_SID: '', TWILIO_AUTH_TOKEN: '', TWILIO_WHATSAPP_NUMBER: '' });
});

test.after(async () => {
  if (server) await server.stop();
  if (env?.ok) {
    for (const t of tenants) {
      for (const tbl of ['purchase_line_receipts', 'stock_movements', 'raw_observations', 'file_import_batches', 'order_line_items', 'orders', 'purchase_line_items', 'purchases', 'product_suppliers', 'product_components', 'products', 'suppliers', 'customers', 'invoices', 'disputes']) {
        await env.pool.query(`DELETE FROM ${tbl} WHERE user_id = $1`, [t.id]).catch(() => {});
      }
      await deleteTenant(env.pool, t.id).catch(() => {});
    }
    await env.pool.end();
  }
});

function api(user) {
  const base = client(server.base, user);
  const token = tokenFor(user);
  async function raw(method, url, body) {
    const r = await fetch(`${server.base}${url}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let json;
    try { json = JSON.parse(text); } catch { json = { raw: text }; }
    return { status: r.status, body: json };
  }
  async function upload(kind, buffer, filename, options) {
    const form = new FormData();
    form.append('kind', kind);
    if (options) form.append('options', JSON.stringify(options));
    form.append('file', new Blob([buffer]), filename);
    const r = await fetch(`${server.base}/api/decisions/operations/import/commit`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  }
  return { ...base, patch: (u, b) => raw('PATCH', u, b), upload };
}

const key = () => `test-${crypto.randomUUID()}`;
const q = async (sql, params) => (await env.pool.query(sql, params)).rows;

// A fresh tenant with the four Meridian files imported through the real
// import endpoint.
async function meridian(label, { live = false } = {}) {
  const user = await createTenant(env.pool, `reconcile-${label}`);
  tenants.push(user);
  const a = api(user);
  for (const [kind, buf, name, opts] of [
    ['products', M.productsCsv(), 'items.csv', M.PRODUCT_OPTIONS],
    ['components', M.componentsCsv(), 'bom.csv', M.COMPONENT_OPTIONS],
    ['purchase_lines', M.purchaseCsv(today), 'open-pos.csv', M.PURCHASE_OPTIONS],
    ['orders', M.ordersCsv(today), 'open-sos.csv', M.ORDER_OPTIONS],
  ]) {
    const r = await a.upload(kind, buf, name, opts);
    assert.equal(r.status, 200, `${kind}: ${JSON.stringify(r.body).slice(0, 400)}`);
  }
  if (live) {
    const c = await a.post('/api/decisions/controls', { pilotMode: 'LIVE' });
    assert.equal(c.status, 200, JSON.stringify(c.body));
  }
  const panels = (await q(`SELECT pli.id FROM purchase_line_items pli JOIN products p ON p.id = pli.product_id WHERE pli.user_id = $1 AND p.sku = 'LED-40W' AND pli.quantity = 300`, [user.id]))[0];
  assert.ok(panels, 'PO-A1 imported');
  return { user, a, panelLine: panels.id };
}

const atRiskOf = (dec) => Object.fromEntries(dec.analysis.supplierDelay.atRisk.map((l) => [l.customerName, l.slipDays]));
const delayDecisions = (userId) => q(`SELECT id, status, materiality, analysis, resolution_reason FROM decisions WHERE user_id = $1 AND kind = 'SUPPLIER_DELAY' ORDER BY created_at`, [userId]);
const activeDelay = async (userId) => (await delayDecisions(userId)).filter((x) => !['SUPERSEDED', 'RESOLVED', 'REJECTED', 'EXPIRED'].includes(x.status));
const notices = (userId, decisionId) => q(`SELECT id, status, block_reason, parameters, decision_id FROM ai_actions WHERE user_id = $1 AND action_type = 'COMMITMENT_DELAY_NOTICE' ${decisionId ? 'AND decision_id = $2' : ''} ORDER BY created_at`, decisionId ? [userId, decisionId] : [userId]);
const sendable = async (userId) => (await notices(userId)).filter((n) => ['pending', 'approved'].includes(n.status));

async function reportDelay(t, days = 9) {
  const rep = await t.a.post('/api/decisions/report-supplier-delay', { purchaseLineItemId: t.panelLine, newExpectedAt: d(days), reason: 'Port congestion (synthetic)' });
  assert.equal(rep.status, 200, JSON.stringify(rep.body));
  assert.ok(rep.body.decision, JSON.stringify(rep.body));
  return rep.body.decision.id;
}

async function approveAndRun(t, decisionId) {
  const s = await t.a.post(`/api/decisions/${decisionId}/select`, { optionKey: 'notify_customers' });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  const ap = await t.a.post(`/api/decisions/${decisionId}/approve`, { note: 'synthetic approval' });
  assert.equal(ap.status, 200, JSON.stringify(ap.body));
  return t.a.post(`/api/decisions/${decisionId}/execute`, {});
}

const receive = (t, quantity, extra = {}) => t.a.post(`/api/decisions/purchase-lines/${t.panelLine}/receipts`, { quantity: String(quantity), receivedOn: today, idempotencyKey: key(), ...extra });


// ── Aegis final gate: a goods receipt racing a supplier-delay run ───────────
// Each interleaving is forced with pause points inside the run (ctx.hooks in
// lifecycle.executeDecision, test-only) instead of random delays. The
// invariant after every sequence: no customer-update draft awaiting approval
// (pending or approved) belongs to a decision that is no longer current.
const lifecycle = require('../lib/domain/decisions/lifecycle');

async function staleDrafts(userId) {
  return q(`SELECT a.id, a.status, d.status AS decision_status FROM ai_actions a JOIN decisions d ON d.id = a.decision_id
            WHERE a.user_id = $1 AND a.action_type = 'COMMITMENT_DELAY_NOTICE' AND a.status IN ('pending', 'approved')
              AND d.status NOT IN ('OPEN', 'NEEDS_INFORMATION', 'SELECTED', 'APPROVED', 'EXECUTING', 'SHADOWED', 'EXECUTED')`, [userId]);
}
async function approved(m) {
  const d1 = await reportDelay(m);
  assert.equal((await m.a.post(`/api/decisions/${d1}/select`, { optionKey: 'notify_customers' })).status, 200);
  assert.equal((await m.a.post(`/api/decisions/${d1}/approve`, {})).status, 200);
  return d1;
}
const run = (m, d1, hooks) => lifecycle.executeDecision(env.pool, m.user.id, d1, {}, { correlationId: `race-${crypto.randomUUID()}`, hooks })
  .then((r) => ({ status: 200, body: r }), (e) => ({ status: e.status || 500, body: { error: e.message } }));
// Waits until another session is blocked on a row lock (the receipt's
// retirement waiting for the draft transaction): deterministic, no sleeps.
async function untilLockWait(ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const r = await q(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()`);
    if (r[0].n > 0) return true;
    await new Promise((res) => setImmediate(res));
  }
  return false;
}
async function settled(m, label) {
  await m.a.post('/api/decisions/discover', {});
  assert.deepEqual(await staleDrafts(m.user.id), [], `${label}: drafts left on a decision that is no longer current`);
  assert.equal((await activeDelay(m.user.id)).length, 1, `${label}: exactly one current delay decision`);
}

test('receipt before the drafts are written: none are written, the run is refused', async (t) => {
  if (!env.ok) return t.skip(`no database: ${env.reason}`);
  const m = await meridian('race-before', { live: true });
  const d1 = await approved(m);
  const r = await run(m, d1, { beforeStep: async () => { assert.equal((await receive(m, 150)).status, 201); } });
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal((await notices(m.user.id, d1)).length, 0, 'no draft was written for the outdated decision');
  await settled(m, 'before');
});

test('receipt while the drafts are being written: they commit first and are then withdrawn', async (t) => {
  if (!env.ok) return t.skip(`no database: ${env.reason}`);
  const m = await meridian('race-during', { live: true });
  const d1 = await approved(m);
  let rec;
  const r = await run(m, d1, { insideDraftWrite: async () => {
    rec = receive(m, 150);
    assert.ok(await untilLockWait(), 'the receipt waits for the draft transaction');
  } });
  assert.equal((await rec).status, 201);
  assert.equal(r.status, 409, JSON.stringify(r.body));
  const all = await notices(m.user.id, d1);
  assert.ok(all.length >= 1 && all.every((n) => n.status === 'expired'), JSON.stringify(all.map((n) => n.status)));
  await settled(m, 'during');
});

test('receipt after the drafts are written, before the run finishes: withdrawn, run refused', async (t) => {
  if (!env.ok) return t.skip(`no database: ${env.reason}`);
  const m = await meridian('race-after', { live: true });
  const d1 = await approved(m);
  const r = await run(m, d1, { afterSteps: async () => { assert.equal((await receive(m, 150)).status, 201); } });
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.ok((await notices(m.user.id, d1)).every((n) => n.status === 'expired'));
  await settled(m, 'after');
});

test('receipt racing approval of a prepared draft: never left approvable or approved', async (t) => {
  if (!env.ok) return t.skip(`no database: ${env.reason}`);
  const m = await meridian('race-approval', { live: true });
  const d1 = await approved(m);
  const r = await run(m, d1);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const [n1, n2] = await notices(m.user.id, d1);
  const [ap, rec] = await Promise.all([m.a.patch(`/api/ai-actions/${n1.id}`, { status: 'approved' }), receive(m, 150)]);
  assert.equal(rec.status, 201);
  assert.ok([200, 409].includes(ap.status), JSON.stringify(ap.body));
  // Approval after the receipt is refused outright.
  const late = await m.a.patch(`/api/ai-actions/${n2.id}`, { status: 'approved' });
  assert.notEqual(late.status, 200, JSON.stringify(late.body));
  assert.ok((await notices(m.user.id, d1)).every((n) => n.status === 'expired'), JSON.stringify(await notices(m.user.id, d1)));
  await settled(m, 'approval');
});

test('duplicate events: the same receipt twice and the run twice, concurrently', async (t) => {
  if (!env.ok) return t.skip(`no database: ${env.reason}`);
  const m = await meridian('race-dup', { live: true });
  const d1 = await approved(m);
  const idem = key();
  const [r1, r2, a, b] = await Promise.all([run(m, d1), run(m, d1), receive(m, 150, { idempotencyKey: idem }), receive(m, 150, { idempotencyKey: idem })]);
  assert.ok([r1.status, r2.status].every((s) => [200, 409].includes(s)), JSON.stringify([r1, r2]));
  assert.ok([a.status, b.status].every((s) => s >= 200 && s < 300), JSON.stringify([a.body, b.body]));
  const received = await q(`SELECT received_quantity FROM purchase_line_items WHERE id = $1`, [m.panelLine]);
  assert.equal(Number(received[0].received_quantity), 150, 'the duplicate receipt counted once');
  await settled(m, 'duplicates');
});

test('concurrent workers: runs, receipts and discoveries interleaved, five rounds', async (t) => {
  if (!env.ok) return t.skip(`no database: ${env.reason}`);
  for (let i = 0; i < 5; i++) {
    const m = await meridian(`race-workers-${i}`, { live: true });
    const d1 = await approved(m);
    await Promise.all([run(m, d1), receive(m, 150), m.a.post('/api/decisions/discover', {}), m.a.post('/api/decisions/discover', {})]);
    await settled(m, `workers round ${i}`);
  }
});

test('interrupted processing: a draft left on a retired decision is withdrawn by the next discovery', async (t) => {
  if (!env.ok) return t.skip(`no database: ${env.reason}`);
  const m = await meridian('race-crash', { live: true });
  const d1 = await approved(m);
  assert.equal((await run(m, d1)).status, 200);
  assert.equal((await receive(m, 150)).status, 201);
  // A relic of a crash: a pending draft re-attached to the retired decision.
  const [n] = await notices(m.user.id, d1);
  await env.pool.query(`UPDATE ai_actions SET status = 'pending' WHERE id = $1`, [n.id]);
  assert.equal((await staleDrafts(m.user.id)).length, 1);
  await settled(m, 'interrupted');
  const ev = await q(`SELECT 1 FROM decision_events WHERE user_id = $1 AND decision_id = $2 AND event_type = 'NOTICE_WITHDRAWN'`, [m.user.id, d1]);
  assert.equal(ev.length, 1, 'the withdrawal is recorded');
});

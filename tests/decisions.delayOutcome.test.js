// FILE: tests/decisions.delayOutcome.test.js
// A supplier-delay decision that was run gets a verified outcome from the
// ledger, instead of being closed with its outcome pending forever.
//
// Before this change: once the delayed goods arrived, the run decision was
// RESOLVED and its contract SUPERSEDED, so the mission read "Closed" with
// outcome PENDING and POST /verify answered 409. An active delay contract was
// checked as if it were a stockout (wrong metric).
//
// Over real HTTP against a local Postgres, with the Meridian Trading fixture
// (tests/fixtures/meridianTrading.js: PO-A1 300 panels due +4 slips to +9;
// Pioneer Builders promised +6 and Sai Contractors +7 become late):
//
//   SHADOW: run -> full receipt today -> contract UNKNOWN with the arrival
//           day ("no order ended up late", nothing sent), decision stays
//           RESOLVED, mission COMPLETED with OUTCOME_UNKNOWN, not PENDING.
//   LIVE:   run (2 drafts) -> check on day +3 -> still ACTIVE (waiting) ->
//           one update marked sent -> check on day +8 with nothing received ->
//           NOT_MET, "1 of 2 customers told".
//   LIVE:   both updates sent -> check on day +8 -> MET.
//   Pure verdicts for the edge cases, and tenant isolation of /verify.
//
// Run: DATABASE_URL=postgres://...@127.0.0.1/... JWT_SECRET=... node --test tests/decisions.delayOutcome.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { dbReady, createTenant, deleteTenant, startServer, client, tokenFor, todayIso } = require('./helpers/decisionHarness');
const { testDatabaseProblem } = require('../lib/db/testDatabaseGuard');
const { plus } = require('./fixtures/realPilot');
const M = require('./fixtures/meridianTrading');
const { supplierDelayVerdict, verifyContract } = require('../lib/domain/decisions/verification');

let env;
let server;
const tenants = [];
const today = todayIso();
const d = (n) => plus(today, n);
const DAY = 86400000;
const atNoon = (n) => Date.parse(`${d(n)}T12:00:00Z`);

test.before(async () => {
  const problem = testDatabaseProblem();
  if (problem) { env = { ok: false, reason: problem }; return; }
  env = await dbReady();
  if (!env.ok) return;
  const t = await env.pool.query(`SELECT to_regclass('public.purchase_line_receipts') AS t`);
  if (!t.rows[0].t) { env = { ok: false, reason: 'migration 078_operational_imports_receipts.sql not applied' }; return; }
  server = await startServer({ FEATURE_EXTERNAL_MESSAGE_SENDING_ENABLED: 'false', STARLANE_GLOBAL_STOP: '', TWILIO_ACCOUNT_SID: '', TWILIO_AUTH_TOKEN: '', TWILIO_WHATSAPP_NUMBER: '' });
});

test.after(async () => {
  if (server) await server.stop();
  if (env?.ok) {
    for (const t of tenants) {
      for (const tbl of ['purchase_line_receipts', 'stock_movements', 'raw_observations', 'file_import_batches', 'order_line_items', 'orders', 'purchase_line_items', 'purchases', 'product_suppliers', 'product_components', 'products', 'suppliers', 'customers', 'invoices']) {
        await env.pool.query(`DELETE FROM ${tbl} WHERE user_id = $1`, [t.id]).catch(() => {});
      }
      await deleteTenant(env.pool, t.id).catch(() => {});
    }
    await env.pool.end();
  }
});

const q = async (sql, params) => (await env.pool.query(sql, params)).rows;

async function meridian(label, { live = false } = {}) {
  const user = await createTenant(env.pool, `outcome-${label}`);
  tenants.push(user);
  const a = client(server.base, user);
  const token = tokenFor(user);
  for (const [kind, buf, name, opts] of [
    ['products', M.productsCsv(), 'items.csv', M.PRODUCT_OPTIONS],
    ['components', M.componentsCsv(), 'bom.csv', M.COMPONENT_OPTIONS],
    ['purchase_lines', M.purchaseCsv(today), 'open-pos.csv', M.PURCHASE_OPTIONS],
    ['orders', M.ordersCsv(today), 'open-sos.csv', M.ORDER_OPTIONS],
  ]) {
    const form = new FormData();
    form.append('kind', kind);
    form.append('options', JSON.stringify(opts));
    form.append('file', new Blob([buf]), name);
    const r = await fetch(`${server.base}/api/decisions/operations/import/commit`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form });
    assert.equal(r.status, 200, `${kind} import`);
  }
  if (live) assert.equal((await a.post('/api/decisions/controls', { pilotMode: 'LIVE' })).status, 200);
  const line = (await q(`SELECT pli.id FROM purchase_line_items pli JOIN products p ON p.id = pli.product_id WHERE pli.user_id = $1 AND p.sku = 'LED-40W' AND pli.quantity = 300`, [user.id]))[0];
  assert.ok(line, 'PO-A1 imported');
  const rep = await a.post('/api/decisions/report-supplier-delay', { purchaseLineItemId: line.id, newExpectedAt: d(9), reason: 'Port congestion (synthetic)' });
  assert.equal(rep.status, 200, JSON.stringify(rep.body));
  const decisionId = rep.body.decision.id;
  const dec = (await a.get(`/api/decisions/${decisionId}`)).body.decision;
  assert.deepEqual(Object.fromEntries(dec.analysis.supplierDelay.atRisk.map((l) => [l.customerName, l.slipDays])), M.EXPECTED.afterDelay.atRisk);
  assert.equal((await a.post(`/api/decisions/${decisionId}/select`, { optionKey: 'notify_customers' })).status, 200);
  assert.equal((await a.post(`/api/decisions/${decisionId}/approve`, { note: 'synthetic approval' })).status, 200);
  const run = await a.post(`/api/decisions/${decisionId}/execute`, {});
  assert.equal(run.status, 200, JSON.stringify(run.body));
  assert.equal(run.body.status, live ? 'EXECUTED' : 'SHADOWED');
  return { user, a, line: line.id, decisionId };
}

const contractOf = async (userId, decisionId) => (await q(`SELECT status, verification FROM decision_contracts WHERE user_id = $1 AND decision_id = $2 ORDER BY created_at DESC LIMIT 1`, [userId, decisionId]))[0];
const missionOf = async (a, decisionId) => ((await a.get('/api/os/missions')).body.missions || []).find((m) => m.sourceId === decisionId);
// Stands in for an update that left Starlane: external sending is off in
// tests, so the notice is marked done (sent) directly, with its send time.
const markSent = (userId, decisionId, customer, atMs) => env.pool.query(
  `UPDATE ai_actions SET status = 'done', completed_at = to_timestamp($4/1000.0), updated_at = to_timestamp($4/1000.0)
    WHERE user_id = $1 AND decision_id = $2 AND action_type = 'COMMITMENT_DELAY_NOTICE' AND title LIKE $3`,
  [userId, decisionId, `%${customer}%`, atMs]
);

test('SHADOW: the goods arrive, and the run decision gets a checked outcome instead of staying pending', async (t) => {
  if (!env.ok) return t.skip(`no database: ${env.reason}`);
  const m = await meridian('shadow');
  const before = await missionOf(m.a, m.decisionId);
  assert.equal(before.state, 'VERIFYING');
  assert.equal(before.outcome.status, 'PENDING');

  const r = await m.a.post(`/api/decisions/purchase-lines/${m.line}/receipts`, { quantity: '300', receivedOn: today, reference: 'GRN-1', idempotencyKey: `test-${crypto.randomUUID()}` });
  assert.equal(r.status, 201, JSON.stringify(r.body));

  const dec = (await m.a.get(`/api/decisions/${m.decisionId}`)).body.decision;
  assert.equal(dec.status, 'RESOLVED', 'the decision is still shown as resolved by the receipt');
  assert.match(dec.resolutionReason || '', /received in full/i);

  const c = await contractOf(m.user.id, m.decisionId);
  assert.equal(c.status, 'UNKNOWN', 'shadow: nothing was sent, so success cannot be claimed');
  assert.equal(c.verification.observation.receivedInFullOn, today);
  assert.deepEqual(c.verification.observation.orders.map((o) => [o.customerName, o.outcome, o.told]).sort(), [['Pioneer Builders', 'ON_TIME', false], ['Sai Contractors', 'ON_TIME', false]]);
  assert.match(c.verification.reason, /received in full on .* no order ended up late\. Shadow mode: no update was sent/);
  assert.match(c.verification.attributionNote, /goods receipts.*Shadow mode: no update was prepared or sent/);

  const after = await missionOf(m.a, m.decisionId);
  assert.equal(after.state, 'COMPLETED');
  assert.equal(after.outcome.status, 'OUTCOME_UNKNOWN', 'an outcome was checked: not left PENDING');
  assert.match(after.stateReason, /received in full/);

  const events = (await m.a.get(`/api/decisions/${m.decisionId}`)).body.events.map((e) => e.type);
  assert.ok(events.includes('RESOLVED_BY_REALITY') && events.includes('VERIFIED'), events.join(' > '));

  // Checking again changes nothing (idempotent), and another tenant cannot.
  const again = await m.a.post(`/api/decisions/${m.decisionId}/verify`, {});
  assert.equal(again.status, 200);
  assert.equal((await contractOf(m.user.id, m.decisionId)).status, 'UNKNOWN');
  const other = await createTenant(env.pool, 'outcome-intruder');
  tenants.push(other);
  assert.equal((await client(server.base, other).post(`/api/decisions/${m.decisionId}/verify`, {})).status, 404);
  assert.equal((await q(`SELECT count(*)::int n FROM outbound_send_jobs WHERE tenant_id = $1`, [m.user.id]).catch(() => [{ n: 0 }]))[0].n, 0, 'nothing was sent');
});

test('LIVE: nothing arrives by the promised dates; only one customer was told -> NOT_MET', async (t) => {
  if (!env.ok) return t.skip(`no database: ${env.reason}`);
  const m = await meridian('live-notmet', { live: true });
  const drafts = await q(`SELECT title, status FROM ai_actions WHERE user_id = $1 AND decision_id = $2 AND action_type = 'COMMITMENT_DELAY_NOTICE'`, [m.user.id, m.decisionId]);
  assert.equal(drafts.length, 2);

  const early = await verifyContract(env.pool, m.user.id, m.decisionId, { nowMs: atNoon(3) });
  assert.equal(early.contract.status, 'ACTIVE', 'before any promised date: still waiting');
  assert.match(early.contract.verification.reason, /^Waiting: .* first affected promised date/);

  await markSent(m.user.id, m.decisionId, 'Pioneer', atNoon(1));
  const late = await verifyContract(env.pool, m.user.id, m.decisionId, { nowMs: atNoon(8) });
  assert.equal(late.contract.status, 'NOT_MET');
  assert.deepEqual(late.contract.verification.observation.orders.map((o) => [o.customerName, o.outcome, o.told]).sort(), [['Pioneer Builders', 'LATE', true], ['Sai Contractors', 'LATE', false]]);
  assert.match(late.contract.verification.reason, /not received in full\. 2 orders ended up late .* 1 of 2 of those customers was told before their promised date/);
  const mission = await missionOf(m.a, m.decisionId);
  assert.equal(mission.outcome.status, 'VERIFIED_FAILURE');
});

test('LIVE: both customers told before their promised dates -> MET; an update sent after the date does not count', async (t) => {
  if (!env.ok) return t.skip(`no database: ${env.reason}`);
  const m = await meridian('live-met', { live: true });
  await markSent(m.user.id, m.decisionId, 'Pioneer', atNoon(2));
  await markSent(m.user.id, m.decisionId, 'Sai', atNoon(5));
  const v = await verifyContract(env.pool, m.user.id, m.decisionId, { nowMs: atNoon(8) });
  assert.equal(v.contract.status, 'MET');
  assert.equal((await missionOf(m.a, m.decisionId)).outcome.status, 'VERIFIED_SUCCESS');

  const m2 = await meridian('live-toolate', { live: true });
  await markSent(m2.user.id, m2.decisionId, 'Pioneer', atNoon(2));
  await markSent(m2.user.id, m2.decisionId, 'Sai', atNoon(8)); // promised +7: told a day late
  const v2 = await verifyContract(env.pool, m2.user.id, m2.decisionId, { nowMs: atNoon(9) });
  assert.equal(v2.contract.status, 'NOT_MET');
});

test('verdicts: edge cases are UNKNOWN, never a claimed success', () => {
  const o = (outcome, told = false, neededBy = '2026-12-10') => ({ customerName: 'X', neededBy, outcome, told });
  assert.equal(supplierDelayVerdict({ lineOnRecord: false, orders: [o('LATE')] }, 'chosen').status, 'UNKNOWN');
  assert.equal(supplierDelayVerdict({ lineOnRecord: true, orders: [] }, 'chosen').status, 'UNKNOWN');
  assert.equal(supplierDelayVerdict({ lineOnRecord: true, receivedInFull: true, orders: [o('UNKNOWN')] }, 'chosen').status, 'UNKNOWN');
  assert.equal(supplierDelayVerdict({ lineOnRecord: true, orders: [o('PENDING'), o('LATE', true)] }, 'chosen').status, 'ACTIVE');
  assert.equal(supplierDelayVerdict({ lineOnRecord: true, receivedInFullOn: '2026-12-01', orders: [o('ON_TIME', true)] }, 'chosen').status, 'UNKNOWN', 'no order late: telling cannot be credited');
  assert.equal(supplierDelayVerdict({ lineOnRecord: true, orders: [o('LATE', true)] }, 'do_nothing').status, 'UNKNOWN', 'shadow never claims MET');
  assert.equal(supplierDelayVerdict({ lineOnRecord: true, orders: [o('LATE', true)] }, 'chosen').status, 'MET');
  assert.equal(supplierDelayVerdict({ lineOnRecord: true, orders: [o('LATE', false)] }, 'chosen').status, 'NOT_MET');
  assert.ok(DAY > 0);
});

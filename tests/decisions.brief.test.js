// FILE: tests/decisions.brief.test.js
// The daily executive brief (GET /api/decisions/brief) over real HTTP against
// a real local Postgres, with the golden receivables fixture:
//
//   empty -> discover (a new decision needs the owner, with evidence) ->
//   choose, approve, run in shadow (moves to "under watch", nothing prepared)
//   -> a prepared action waiting -> outcome verified 61 days on (a result with
//   its honest attribution) -> `since` in the future shows no changes ->
//   another tenant sees none of it -> no token is refused.
//
// Run: DATABASE_URL=postgres://...@127.0.0.1/... JWT_SECRET=... node --test tests/decisions.brief.test.js
// Skips (never passes silently) when no database is configured.

const test = require('node:test');
const assert = require('node:assert/strict');
const { dbReady, createTenant, deleteTenant, seedGolden, startServer, client, todayIso } = require('./helpers/decisionHarness');
const { testDatabaseProblem } = require('../lib/db/testDatabaseGuard');
const { verifyContract } = require('../lib/domain/decisions/verification');
const { clampSince } = require('../lib/domain/decisions/brief');

const DAY = 86400000;
let env;
let server;
const tenants = [];

test.before(async () => {
  const problem = testDatabaseProblem();
  if (problem) { env = { ok: false, reason: problem }; return; }
  env = await dbReady();
  if (!env.ok) return;
  server = await startServer({ FEATURE_EXTERNAL_MESSAGE_SENDING_ENABLED: 'false', STARLANE_GLOBAL_STOP: '' });
});

test.after(async () => {
  if (server) await server.stop();
  if (env?.ok) {
    for (const t of tenants) {
      await env.pool.query('DELETE FROM ai_actions WHERE user_id = $1', [t.id]).catch(() => {});
      await deleteTenant(env.pool, t.id).catch(() => {});
    }
    await env.pool.end();
  }
});

test('since is clamped to the last 30 days and defaults to 24 hours', () => {
  const now = Date.parse('2026-12-05T06:00:00Z');
  assert.deepEqual(clampSince(undefined, now), { sinceMs: now - DAY, source: 'default' });
  assert.deepEqual(clampSince('not a date', now), { sinceMs: now - DAY, source: 'default' });
  assert.equal(clampSince('2020-01-01', now).sinceMs, now - 30 * DAY);
  assert.equal(clampSince('2030-01-01', now).sinceMs, now);
  assert.equal(clampSince('2026-12-04T06:00:00Z', now).source, 'reader');
});

test('the daily brief answers what changed, what is at stake, what needs a decision, what is prepared and what worked', async (t) => {
  if (!env.ok) return t.skip(`no database: ${env.reason}`);
  const user = await createTenant(env.pool, 'brief');
  tenants.push(user);
  await seedGolden(env.pool, user.id, todayIso());
  const api = client(server.base, user);

  // Before discovery: nothing needs the owner.
  const b0 = await api.get('/api/decisions/brief');
  assert.equal(b0.status, 200, JSON.stringify(b0.body));
  assert.equal(b0.body.attentionTotal, 0);
  assert.equal(b0.body.prepared.pending, 0);
  assert.equal(b0.body.headline, 'Nothing needs you right now.');
  assert.equal(b0.body.sinceSource, 'default');
  assert.equal(b0.body.pilotMode, 'SHADOW');
  assert.equal(b0.body.externalSendEnabled, false);
  assert.ok(b0.body.exposure.receivablesByCurrency, 'receivables totals are present');
  assert.match(b0.body.method, /no model/);

  // DISCOVER
  const disc = await api.post('/api/decisions/discover');
  assert.equal(disc.status, 200);
  const list = await api.get('/api/decisions');
  const sharma = list.body.decisions.find((d) => d.kind === 'RECEIVABLE_RISK' && /Sharma Traders/.test(d.title));
  assert.ok(sharma, 'Sharma decision discovered');
  const detail = (await api.get(`/api/decisions/${sharma.id}`)).body.decision;

  const b1 = await api.get('/api/decisions/brief');
  assert.equal(b1.status, 200);
  const att = b1.body.attention.find((a) => a.id === sharma.id);
  assert.ok(att, 'the new decision needs the owner');
  assert.equal(att.status, 'OPEN');
  assert.equal(att.currency, 'INR');
  assert.equal(att.stake, Number(detail.materiality.expectedUncollected90), 'stake is the decision\'s own expected-uncollected figure');
  assert.equal(att.evidenceCount, detail.evidence.length);
  assert.ok(att.evidenceCount > 0, 'evidence behind the decision is counted');
  assert.ok(att.recommendation && att.recommendation.key);
  assert.ok(att.deadline, 'a decision deadline is shown');
  // Exposure is per currency and equals the sum of the open decisions' stakes.
  const inrStake = b1.body.attention.filter((a) => a.currency === 'INR').reduce((s, a) => s + (a.stake || 0), 0);
  assert.equal(b1.body.exposure.atStakeByCurrency.INR, Math.round(inrStake * 100) / 100);
  assert.ok(b1.body.changed.counts.new >= 1, 'discovery is reported as a change');
  assert.ok(b1.body.changed.items.some((i) => i.decisionId === sharma.id && i.type === 'DISCOVERED' && i.label === 'New decision raised'));
  assert.match(b1.body.headline, /need/);

  // CHOOSE, APPROVE, RUN IN SHADOW
  assert.equal((await api.post(`/api/decisions/${sharma.id}/select`, { optionKey: detail.recommendation.key })).status, 200);
  assert.equal((await api.post(`/api/decisions/${sharma.id}/approve`, { note: 'ok' })).status, 200);
  const ex = await api.post(`/api/decisions/${sharma.id}/execute`);
  assert.equal(ex.status, 200, JSON.stringify(ex.body));
  assert.equal(ex.body.status, 'SHADOWED');

  const b2 = await api.get('/api/decisions/brief');
  assert.ok(!b2.body.attention.some((a) => a.id === sharma.id), 'a run decision no longer asks for a decision');
  assert.ok(b2.body.underWatch >= 1, 'it is under watch instead');
  assert.equal(b2.body.prepared.pending, 0, 'shadow mode prepares nothing');
  assert.ok(b2.body.changed.items.some((i) => i.decisionId === sharma.id && i.group === 'acted'));
  assert.ok(b2.body.awaitingFirstCheck >= 1, 'the contract is waiting for its first outcome check');

  // A prepared action waiting for approval (as a LIVE run would write it).
  await env.pool.query(
    `INSERT INTO ai_actions (user_id, action_type, title, description, priority, status, suggested_by, risk_level, requires_approval, decision_id)
     VALUES ($1, 'SEND_FIRM_REMINDER', 'Reminder to Sharma Traders', 'Prepared by a decision', 'urgent', 'pending', 'agent', 'high', true, $2)`,
    [user.id, sharma.id]
  );
  const b3 = await api.get('/api/decisions/brief');
  assert.equal(b3.body.prepared.pending, 1);
  assert.equal(b3.body.prepared.items[0].decisionId, sharma.id);
  assert.equal(b3.body.prepared.items[0].decisionTitle, sharma.title);
  assert.match(b3.body.headline, /1 prepared action waiting for approval/);

  // OUTCOME: verify 61 days on. The result carries its honest attribution.
  await verifyContract(env.pool, user.id, sharma.id, { nowMs: Date.now() + 61 * DAY });
  const b4 = await api.get('/api/decisions/brief');
  const r = b4.body.results.find((x) => x.decisionId === sharma.id);
  assert.ok(r, 'the verified outcome is reported as a result');
  assert.ok(['ON_TRACK', 'OFF_TRACK', 'MET', 'NOT_MET', 'ABORTED', 'UNKNOWN'].includes(r.status));
  assert.equal(r.mode, 'SHADOW');
  assert.equal(r.attribution, 'SHADOW_NO_ACTION_TAKEN', 'shadow outcomes are never credited to Starlane');
  assert.ok(r.reason && r.attributionNote);

  // `since` in the future: nothing has changed since then.
  const future = new Date(Date.now() + DAY).toISOString();
  const b5 = await api.get(`/api/decisions/brief?since=${encodeURIComponent(future)}`);
  assert.equal(b5.body.sinceSource, 'reader');
  assert.equal(b5.body.changed.items.length, 0);

  // TENANT ISOLATION: another account sees none of it.
  const other = await createTenant(env.pool, 'brief-other');
  tenants.push(other);
  const ob = await client(server.base, other).get('/api/decisions/brief');
  assert.equal(ob.status, 200);
  assert.equal(ob.body.attentionTotal, 0);
  assert.equal(ob.body.prepared.pending, 0);
  assert.equal(ob.body.results.length, 0);
  assert.equal(ob.body.changed.items.length, 0);
  assert.deepEqual(ob.body.exposure.atStakeByCurrency, {});

  // No token is refused.
  const anon = await fetch(`${server.base}/api/decisions/brief`);
  assert.equal(anon.status, 401);
});

'use strict';
// Upgrade safety for the shared customer key. Decisions stored before it used
// "sharma traders (fixture)"; the shared key is "sharma traders fixture".
// A discovery run after the upgrade must continue the stored decision (same
// id, renamed key), never retire it and open a duplicate. Needs DATABASE_URL.
const test = require('node:test');
const assert = require('node:assert/strict');
const { dbReady, createTenant, deleteTenant, seedGolden, todayIso } = require('./helpers/decisionHarness');
const { runDiscovery } = require('../lib/domain/decisions/discovery');
const { legacyNameKey, normalizeName } = require('../lib/domain/decisions/snapshot');

test('a decision stored under the old customer key is continued, not duplicated', async (t) => {
  const env = await dbReady();
  if (!env.ok) return t.skip(`no database: ${env.reason}`);
  const a = await createTenant(env.pool, 'keyupgrade');
  try {
    await seedGolden(env.pool, a.id, todayIso());
    await runDiscovery(env.pool, a.id, {});
    const rows = (await env.pool.query(`SELECT id, dedup_key, status FROM decisions WHERE user_id = $1 AND dedup_key LIKE 'receivables:%'`, [a.id])).rows;
    const names = (await env.pool.query('SELECT DISTINCT customer_name FROM invoices WHERE user_id = $1', [a.id])).rows.map((r) => r.customer_name);
    const name = names.find((n) => legacyNameKey(n) !== normalizeName(n) && rows.some((r) => r.dedup_key.startsWith(`receivables:${normalizeName(n)}:`)));
    assert.ok(name, `a customer whose old and new keys differ: ${JSON.stringify(names)}`);
    const withPunct = rows.find((r) => r.dedup_key.startsWith(`receivables:${normalizeName(name)}:`));
    assert.ok(withPunct, `a receivables decision for a "(Fixture)" customer exists: ${JSON.stringify(rows.map((r) => r.dedup_key))}`);
    const [, key, cur] = withPunct.dedup_key.match(/^receivables:(.*):([A-Z]{3})$/);
    // Simulate the row as the previous release stored it.
    assert.equal(normalizeName(name), key);
    const legacy = `receivables:${legacyNameKey(name)}:${cur}`;
    assert.notEqual(legacy, withPunct.dedup_key);
    await env.pool.query('UPDATE decisions SET dedup_key = $2 WHERE id = $1', [withPunct.id, legacy]);

    await runDiscovery(env.pool, a.id, {});
    const after = (await env.pool.query(`SELECT id, dedup_key, status FROM decisions WHERE user_id = $1 AND (dedup_key = $2 OR dedup_key = $3)`, [a.id, withPunct.dedup_key, legacy])).rows;
    const active = after.filter((r) => !['RESOLVED', 'EXPIRED', 'CANCELLED', 'SUPERSEDED', 'WITHDRAWN'].includes(r.status));
    assert.equal(active.length, 1, `one live decision for the customer: ${JSON.stringify(after)}`);
    assert.equal(active[0].id, withPunct.id, 'the same decision continues');
    assert.equal(active[0].dedup_key, withPunct.dedup_key, 'renamed to the shared key');
  } finally {
    await env.pool.query('DELETE FROM decisions WHERE user_id = $1', [a.id]).catch(() => {});
    await deleteTenant(env.pool, a.id);
  }
});

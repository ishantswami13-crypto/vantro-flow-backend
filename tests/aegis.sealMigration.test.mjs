// Project Aegis: re-sealing provider secrets is resumable, verifiable,
// rotates previous-key values, and never overwrites a value it cannot open.
// Synthetic users on a local database only.
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import { makeChecker, openPool, seedUser, deleteUsers } from './helpers/httpHarness.mjs';

const require = createRequire(import.meta.url);
const { run } = require('../scripts/seal-provider-secrets.js');
const providerSecrets = require('../lib/security/providerSecrets.js');
const sealed = require('../lib/security/crypto/sealed.js');
const { check, done } = makeChecker();

async function main() {
  if (!process.env.DATABASE_URL) { console.log('  SKIP needs DATABASE_URL'); return done(); }
  const pool = openPool();
  const users = [];
  const OLD = crypto.randomBytes(32).toString('hex');
  const NEW = crypto.randomBytes(32).toString('hex');
  const envOld = { OUTBOUND_CREDENTIALS_KEY: OLD, PROVIDER_SECRETS_WRITE_FORMAT: 'sealed' };
  const env = { OUTBOUND_CREDENTIALS_KEY: NEW, OUTBOUND_CREDENTIALS_KEY_PREVIOUS: OLD, PROVIDER_SECRETS_WRITE_FORMAT: 'sealed' };
  const quiet = () => {};
  try {
    // The job is scoped to this test's users (--users), so nothing else is touched.
    const plain = [];
    for (let i = 0; i < 3; i++) {
      const u = await seedUser(pool, `seal-plain-${i}`); users.push(u.id); plain.push(u);
      await pool.query('UPDATE users SET wati_token = $2, interakt_api_key = $3 WHERE id = $1', [u.id, `wati-${i}`, `ik-${i}`]);
    }
    const rotated = await seedUser(pool, 'seal-prev'); users.push(rotated.id);
    await pool.query('UPDATE users SET twilio_auth_token = $2 WHERE id = $1', [rotated.id, providerSecrets.sealFor(rotated.id, 'twilio_auth_token', 'tw-old', { env: envOld })]);
    const broken = await seedUser(pool, 'seal-broken'); users.push(broken.id);
    const foreign = providerSecrets.sealFor(rotated.id, 'wati_token', 'not-yours', { env }); // sealed for another business
    await pool.query('UPDATE users SET wati_token = $2 WHERE id = $1', [broken.id, foreign]);

    const scope = async () => (await pool.query('SELECT id, wati_token, interakt_api_key, twilio_auth_token FROM users WHERE id = ANY($1::uuid[])', [users])).rows;
    const kinds = (rows) => {
      const c = { plaintext: 0, previous: 0, current: 0, unreadable: 0 };
      for (const r of rows) for (const col of ['wati_token', 'interakt_api_key', 'twilio_auth_token']) {
        const v = r[col]; if (!v) continue;
        if (!sealed.isSealed(v)) c.plaintext++;
        else { try { c[sealed.open(v, { purpose: 'provider-secret', tenant: r.id, field: col }, { env }).current ? 'current' : 'previous']++; } catch { c.unreadable++; } }
      }
      return c;
    };

    let k = kinds(await scope());
    check('seeded: 6 plaintext, 1 previous-key, 1 unreadable', k.plaintext === 6 && k.previous === 1 && k.unreadable === 1, k);

    await run({ apply: false, userIds: users, env, log: quiet });
    k = kinds(await scope());
    check('a dry run changes nothing', k.plaintext === 6 && k.previous === 1, k);

    let refused = false;
    try { await run({ apply: true, userIds: users, env: {}, log: quiet }); } catch { refused = true; }
    check('without a key the job refuses to start', refused);
    refused = false;
    try { await run({ apply: true, userIds: users, env: { OUTBOUND_CREDENTIALS_KEY: NEW, OUTBOUND_CREDENTIALS_KEY_PREVIOUS: OLD, PROVIDER_SECRETS_WRITE_FORMAT: 'legacy' }, log: quiet }); } catch { refused = true; }
    k = kinds(await scope());
    check('with a stale or unknown write-format setting the job refuses to seal existing rows', refused && k.plaintext === 6);
    refused = false;
    try { await run({ apply: true, userIds: users, env: { OUTBOUND_CREDENTIALS_KEY: 'garbage', PROVIDER_SECRETS_WRITE_FORMAT: 'sealed' }, log: quiet }); } catch { refused = true; }
    check('with a malformed key the job refuses to start', refused);

    await run({ apply: true, limit: 3, userIds: users, env, log: quiet }); // interrupted after 3 writes
    k = kinds(await scope());
    const afterFirst = k.plaintext + k.previous;
    check('an interrupted run leaves a consistent mix (every value still opens)', k.unreadable === 1 && afterFirst < 7 && afterFirst >= 4, k);

    await run({ apply: true, userIds: users, env, log: quiet }); // resume
    k = kinds(await scope());
    check('resuming finishes: no plaintext, no previous-key values', k.plaintext === 0 && k.previous === 0 && k.current === 7, k);
    check('the value it could not open was left exactly as it was', (await pool.query('SELECT wati_token FROM users WHERE id = $1', [broken.id])).rows[0].wati_token === foreign);

    const second = await run({ apply: true, userIds: users, env, log: quiet });
    check('a re-run is a no-op for done rows', second.written === 0, second);

    // Previous key removed: every migrated value still opens to the original secret.
    const envNewOnly = { OUTBOUND_CREDENTIALS_KEY: NEW, PROVIDER_SECRETS_WRITE_FORMAT: 'sealed' };
    const rows = await scope();
    let all = true;
    for (const r of rows) {
      const i = plain.findIndex((p) => p.id === r.id);
      if (i >= 0) all = all && providerSecrets.openFor(r.id, 'wati_token', r.wati_token, { env: envNewOnly }) === `wati-${i}` && providerSecrets.openFor(r.id, 'interakt_api_key', r.interakt_api_key, { env: envNewOnly }) === `ik-${i}`;
      if (r.id === rotated.id) all = all && providerSecrets.openFor(r.id, 'twilio_auth_token', r.twilio_auth_token, { env: envNewOnly }) === 'tw-old';
    }
    check('after removing the previous key every migrated secret opens to its original value', all);
  } finally {
    await deleteUsers(pool, users);
    await pool.end();
  }
  done();
}
main().catch((e) => { console.error(e); process.exit(1); });

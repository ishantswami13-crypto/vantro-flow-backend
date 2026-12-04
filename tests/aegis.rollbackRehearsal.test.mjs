// Project Aegis stage B: rollback rehearsal with synthetic data and real
// server processes. Stage C (sealed writes) -> roll back to stage A (legacy
// writes, sealed reads) -> forward again. Nothing written by either stage
// becomes unreadable to the other, and a rollback never rewrites or strips a
// sealed value.
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import { makeChecker, openPool, seedUser, deleteUsers, startServer } from './helpers/httpHarness.mjs';

const require = createRequire(import.meta.url);
const jwt = require('jsonwebtoken');
const providerSecrets = require('../lib/security/providerSecrets.js');
const sealed = require('../lib/security/crypto/sealed.js');
const { check, done } = makeChecker();

async function main() {
  if (!process.env.DATABASE_URL) { console.log('  SKIP needs DATABASE_URL'); return done(); }
  const KEY = crypto.randomBytes(32).toString('hex');
  const pool = openPool();
  const users = [];
  let srv;
  try {
    const u = await seedUser(pool, 'aegis-rollback'); users.push(u.id);
    const token = jwt.sign({ userId: u.id, email: u.email, iat: Math.floor(Date.now() / 1000) - 60 }, process.env.JWT_SECRET, { expiresIn: '10m' });
    const call = (path, body, method = 'POST') => fetch(srv.base + path, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
    const row = async () => (await pool.query('SELECT business_name, wati_token, interakt_api_key FROM users WHERE id = $1', [u.id])).rows[0];
    const base = { OUTBOUND_CREDENTIALS_KEY: KEY, OUTBOUND_CREDENTIALS_KEY_PREVIOUS: '', FEATURE_EXTERNAL_MESSAGE_SENDING_ENABLED: 'false' };
    const stageA = { ...base, PROVIDER_SECRETS_WRITE_FORMAT: 'legacy' };
    const stageC = { ...base, PROVIDER_SECRETS_WRITE_FORMAT: 'sealed' };

    // 1. Stage A writes legacy.
    srv = await startServer(8951, stageA);
    let r = await call('/api/settings/whatsapp', { provider: 'interakt', interakt_api_key: 'ik-from-stage-a' });
    check('stage A: save accepted', r.status === 200, r.status);
    srv.stop();
    check('stage A stored the previous format (readable by older releases)', (await row()).interakt_api_key === 'ik-from-stage-a');

    // 2. Forward to stage C: writes sealed, reads the stage A value.
    srv = await startServer(8952, stageC);
    r = await call('/api/settings/whatsapp', { provider: 'wati', wati_api_url: 'https://live-server.wati.io', wati_token: 'wt-from-stage-c' });
    check('stage C: save accepted', r.status === 200, r.status);
    srv.stop();
    const afterC = await row();
    check('stage C sealed its write', sealed.isSealed(afterC.wati_token));
    check('stage C left the stage A value untouched', afterC.interakt_api_key === 'ik-from-stage-a');
    check('stage C reader opens both', providerSecrets.waCreds(u.id, afterC, { env: stageC }).wati_token === 'wt-from-stage-c' && providerSecrets.waCreds(u.id, afterC, { env: stageC }).interakt_api_key === 'ik-from-stage-a');

    // 3. Roll back to stage A: it must still read the sealed value and must not rewrite it.
    srv = await startServer(8953, stageA);
    r = await call('/api/settings', { business_name: 'Rollback Traders' }, 'PATCH');
    check('after rollback: unrelated settings still save', r.status === 200, r.status);
    r = await call('/api/settings', null, 'GET');
    const s = (await r.json()).settings || {};
    check('after rollback: settings show the secret as set (masked), not as ciphertext', s.wati_token && !String(s.wati_token).startsWith('sl2.'), s.wati_token);
    r = await call('/api/settings/whatsapp/test', {});
    check('after rollback: the test send runs (stopped only by the send switch)', r.status === 400 || r.status === 200, r.status);
    srv.stop();
    const afterRollback = await row();
    check('after rollback: the sealed value is still sealed and unchanged', afterRollback.wati_token === afterC.wati_token);
    check('after rollback: stage A reader opens the sealed value', providerSecrets.waCreds(u.id, afterRollback, { env: stageA }).wati_token === 'wt-from-stage-c');
    check('after rollback: the business name change landed', afterRollback.business_name === 'Rollback Traders');

    // 4. The key must stay: without it the sealed value is unusable (never misread).
    check('removing the key makes the sealed value unusable, not misread', providerSecrets.openFor(u.id, 'wati_token', afterRollback.wati_token, { env: { PROVIDER_SECRETS_WRITE_FORMAT: 'legacy' }, log: { warn() {} } }) === null);
    srv = null;
  } finally {
    if (srv) srv.stop();
    await deleteUsers(pool, users);
    await pool.end();
  }
  done();
}
main().catch((e) => { console.error(e); process.exit(1); });

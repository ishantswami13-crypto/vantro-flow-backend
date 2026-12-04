// Project Aegis P0: per-business provider secrets (Twilio, WATI, Interakt,
// WhatsApp, Razorpay) are sealed at rest, bound to the business, and the WATI
// address cannot point inside Starlane's network. Real DB, real HTTP.
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import { makeChecker, openPool, seedUser, deleteUsers, startServer } from './helpers/httpHarness.mjs';

const require = createRequire(import.meta.url);
const jwt = require('jsonwebtoken');
const providerSecrets = require('../lib/security/providerSecrets.js');
const sealed = require('../lib/security/crypto/sealed.js');
const { check, done } = makeChecker();

const KEY = crypto.randomBytes(32).toString('hex');

async function main() {
  // Unit level first: no database needed.
  const env = { OUTBOUND_CREDENTIALS_KEY: KEY };
  const v = providerSecrets.sealFor('biz-a', 'wati_token', 'tok-123', { env });
  check('sealFor seals when a key is set', sealed.isSealed(v) && !v.includes('tok-123'));
  check('openFor opens it for the same business and column', providerSecrets.openFor('biz-a', 'wati_token', v, { env }) === 'tok-123');
  const quiet = { warn() {} };
  check('a value copied to another business is not usable', providerSecrets.openFor('biz-b', 'wati_token', v, { env, log: quiet }) === null);
  check('a value moved to another column is not usable', providerSecrets.openFor('biz-a', 'interakt_api_key', v, { env, log: quiet }) === null);
  check('without the key a sealed value is not usable (fails closed)', providerSecrets.openFor('biz-a', 'wati_token', v, { env: {}, log: quiet }) === null);
  check('existing plaintext values keep working', providerSecrets.openFor('biz-a', 'wati_token', 'legacy-plain', { env }) === 'legacy-plain');
  check('without a key, writes stay as before (plaintext) and mode says so', providerSecrets.sealFor('biz-a', 'wati_token', 'x', { env: {} }) === 'x' && providerSecrets.mode({}) === 'plaintext');
  let refused = false;
  try { providerSecrets.sealFor('biz-a', 'wati_token', 'x', { env: { PROVIDER_SECRETS_REQUIRE_ENCRYPTION: 'true' } }); } catch (e) { refused = e.code === 'KEY_UNAVAILABLE'; }
  check('PROVIDER_SECRETS_REQUIRE_ENCRYPTION=true refuses a plaintext write', refused);
  let leaked = '';
  providerSecrets.openFor('biz-b', 'wati_token', v, { env, log: { warn: (m) => { leaked += m; } } });
  check('a failed open logs no secret material', leaked && !leaked.includes('tok-123') && !leaked.includes(v));
  check('waCreds opens both tokens and keeps the URL', JSON.stringify(providerSecrets.waCreds('biz-a', { interakt_api_key: providerSecrets.sealFor('biz-a', 'interakt_api_key', 'ik', { env }), wati_token: v, wati_api_url: 'https://live.wati.io' }, { env })) === JSON.stringify({ interakt_api_key: 'ik', wati_api_url: 'https://live.wati.io', wati_token: 'tok-123' }));

  if (!process.env.DATABASE_URL) { console.log('  SKIP HTTP part needs DATABASE_URL'); return done(); }
  const pool = openPool();
  const users = [];
  let server;
  try {
    const a = await seedUser(pool, 'aegis-a'); users.push(a.id);
    const b = await seedUser(pool, 'aegis-b'); users.push(b.id);
    server = await startServer(8947, { OUTBOUND_CREDENTIALS_KEY: KEY, OUTBOUND_CREDENTIALS_KEY_PREVIOUS: '', FEATURE_EXTERNAL_MESSAGE_SENDING_ENABLED: 'false', TWILIO_ACCOUNT_SID: '', TWILIO_AUTH_TOKEN: '' });
    const tok = (u) => jwt.sign({ userId: u.id, email: u.email, iat: Math.floor(Date.now() / 1000) - 60 }, process.env.JWT_SECRET, { expiresIn: '10m' });
    const call = (u, path, body, method = 'POST') => fetch(server.base + path, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok(u)}` }, body: body ? JSON.stringify(body) : undefined });
    const row = async (u) => (await pool.query('SELECT wati_api_url, wati_token, interakt_api_key, twilio_auth_token, razorpay_key_secret, whatsapp_token FROM users WHERE id = $1', [u.id])).rows[0];

    // SSRF: the WATI address must be a public https host.
    for (const bad of ['http://127.0.0.1:8080', 'https://169.254.169.254', 'https://localhost.', 'https://[::ffff:127.0.0.1]', 'https://10.0.0.5', 'https://metadata.google.internal']) {
      const r = await call(a, '/api/settings/whatsapp', { provider: 'wati', wati_api_url: bad, wati_token: 'tok-wati' });
      check(`WATI address ${bad} refused on save`, r.status === 400, r.status);
    }
    let r = await call(a, '/api/settings', { wati_api_url: 'https://169.254.169.254/latest' }, 'PATCH');
    check('WATI address to cloud metadata refused through PATCH /api/settings too', r.status === 400, r.status);
    check('nothing was stored by the refused saves', !(await row(a)).wati_api_url);

    r = await call(a, '/api/settings/whatsapp', { provider: 'wati', wati_api_url: 'https://live-server.wati.io/', wati_token: 'tok-wati-secret' });
    check('a public WATI address is accepted', r.status === 200, r.status);
    r = await call(a, '/api/settings/whatsapp', { provider: 'interakt', interakt_api_key: 'ik-secret' });
    check('Interakt key saved', r.status === 200, r.status);
    r = await call(a, '/api/settings/twilio', { account_sid: 'AC123', auth_token: 'tw-secret', phone_number: '+911234567890' });
    check('Twilio credentials saved', r.status === 200, r.status);
    r = await call(a, '/api/settings/razorpay', { key_id: 'rzp_test_x', key_secret: 'rz-secret' });
    check('Razorpay credentials saved', r.status === 200, r.status);
    r = await call(a, '/api/settings', { whatsapp_token: 'wa-secret' }, 'PATCH');
    check('WhatsApp token saved', r.status === 200, r.status);

    const ra = await row(a);
    check('WATI address normalised (no trailing slash)', ra.wati_api_url === 'https://live-server.wati.io', ra.wati_api_url);
    for (const [col, plain] of [['wati_token', 'tok-wati-secret'], ['interakt_api_key', 'ik-secret'], ['twilio_auth_token', 'tw-secret'], ['razorpay_key_secret', 'rz-secret'], ['whatsapp_token', 'wa-secret']]) {
      check(`${col} is sealed in the database (no plaintext at rest)`, sealed.isSealed(ra[col]) && !ra[col].includes(plain), String(ra[col]).slice(0, 30));
      check(`${col} opens for its own business`, providerSecrets.openFor(a.id, col, ra[col], { env: { OUTBOUND_CREDENTIALS_KEY: KEY } }) === plain);
    }

    r = await call(a, '/api/settings', null, 'GET');
    const s = (await r.json()).settings || {};
    const body = JSON.stringify(s);
    check('GET /api/settings returns no secret and no ciphertext', !/tok-wati-secret|ik-secret|wa-secret|sl2\./.test(body), body.slice(0, 200));

    // Cross-tenant: copy A's sealed secrets onto B's row (an insider or a SQL
    // bug); B's server-side reads must not get A's secrets.
    await pool.query('UPDATE users SET wati_token = $2, interakt_api_key = $3, twilio_auth_token = $4, twilio_account_sid = $5 WHERE id = $1', [b.id, ra.wati_token, ra.interakt_api_key, ra.twilio_auth_token, 'AC123']);
    const rb = await row(b);
    check('copied ciphertext does not open for another business', providerSecrets.openFor(b.id, 'wati_token', rb.wati_token, { env: { OUTBOUND_CREDENTIALS_KEY: KEY }, log: quiet }) === null
      && providerSecrets.openFor(b.id, 'interakt_api_key', rb.interakt_api_key, { env: { OUTBOUND_CREDENTIALS_KEY: KEY }, log: quiet }) === null
      && providerSecrets.openFor(b.id, 'twilio_auth_token', rb.twilio_auth_token, { env: { OUTBOUND_CREDENTIALS_KEY: KEY }, log: quiet }) === null);

    // Existing plaintext rows keep working end to end: the test send reaches
    // the provider step (sending is off, so it stops at the global switch).
    await pool.query('UPDATE users SET interakt_api_key = $2, phone = $3 WHERE id = $1', [b.id, 'legacy-plain-key', '9876543210']);
    r = await call(b, '/api/settings/whatsapp/test', {});
    check('a legacy plaintext row still answers the test send (blocked only by the send switch)', r.status === 400 || r.status === 200, r.status);
  } finally {
    if (server) server.stop();
    await deleteUsers(pool, users);
    await pool.end();
  }
  done();
}
main().catch((e) => { console.error(e); process.exit(1); });

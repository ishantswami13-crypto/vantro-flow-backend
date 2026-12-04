// Project Aegis P0 (Phase III): per-business provider secrets (Twilio, WATI,
// Interakt, WhatsApp, Razorpay) fail closed, are rolled out expand-and-
// contract, and the WATI address cannot point inside Starlane's network.
// Unit checks first, then real HTTP + Postgres.
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import { makeChecker, openPool, seedUser, deleteUsers, startServer } from './helpers/httpHarness.mjs';

const require = createRequire(import.meta.url);
const jwt = require('jsonwebtoken');
const providerSecrets = require('../lib/security/providerSecrets.js');
const policy = require('../lib/security/credentialPolicy.js');
const sealed = require('../lib/security/crypto/sealed.js');
const { check, done } = makeChecker();

const KEY = crypto.randomBytes(32).toString('hex');
const quiet = { warn() {} };
const refusedCode = (fn) => { try { fn(); return null; } catch (e) { return e.code; } };

async function main() {
  // ── Unit: fail closed ────────────────────────────────────────────────
  const sealedEnv = { OUTBOUND_CREDENTIALS_KEY: KEY, PROVIDER_SECRETS_WRITE_FORMAT: 'sealed' };
  const defaultEnv = { OUTBOUND_CREDENTIALS_KEY: KEY };
  for (const [name, env] of [
    ['missing key', {}],
    ['missing key, sealed format', { PROVIDER_SECRETS_WRITE_FORMAT: 'sealed' }],
    ['empty key', { OUTBOUND_CREDENTIALS_KEY: '   ' }],
    ['malformed key (short hex)', { OUTBOUND_CREDENTIALS_KEY: 'abcd1234' }],
    ['malformed key (base64 of 16 bytes)', { OUTBOUND_CREDENTIALS_KEY: crypto.randomBytes(16).toString('base64') }],
    ['malformed key (63 hex chars)', { OUTBOUND_CREDENTIALS_KEY: KEY.slice(1) }],
    ['previous key only', { OUTBOUND_CREDENTIALS_KEY_PREVIOUS: KEY }],
    ['unknown write format', { OUTBOUND_CREDENTIALS_KEY: KEY, PROVIDER_SECRETS_WRITE_FORMAT: 'plaintext' }],
    ['retired legacy (plaintext) write format', { OUTBOUND_CREDENTIALS_KEY: KEY, PROVIDER_SECRETS_WRITE_FORMAT: 'legacy' }],
  ]) {
    check(`${name}: write refused (no plaintext fallback)`, refusedCode(() => providerSecrets.sealFor('biz-a', 'wati_token', 'tok', { env })) === 'CREDENTIAL_STORAGE_UNAVAILABLE');
    check(`${name}: mode reports refused`, providerSecrets.mode(env) === 'refused');
  }
  check('the old opt-in switch no longer changes anything (refused either way)', refusedCode(() => providerSecrets.sealFor('biz-a', 'wati_token', 'tok', { env: { PROVIDER_SECRETS_REQUIRE_ENCRYPTION: 'false' } })) === 'CREDENTIAL_STORAGE_UNAVAILABLE');
  check('encryption provider failure: write refused, input not returned', refusedCode(() => providerSecrets.sealFor('biz-a', 'wati_token', 'tok', { env: sealedEnv, sealImpl: () => { throw new Error('HSM down'); } })) === 'CREDENTIAL_STORAGE_UNAVAILABLE');
  let pubMsg = '';
  try { providerSecrets.sealFor('biz-a', 'wati_token', 'tok-xyz', { env: {} }); } catch (e) { pubMsg = `${e.message} ${e.publicMessage}`; }
  check('refusal message names no configuration and no value', pubMsg && !/OUTBOUND|KEY|tok-xyz|hex|base64/.test(pubMsg), pubMsg);
  check('sealUpdates refuses the whole update when one secret cannot be stored (no partial update)', refusedCode(() => providerSecrets.sealUpdates('biz-a', { business_name: 'x', whatsapp_token: 'w' }, { env: {} })) === 'CREDENTIAL_STORAGE_UNAVAILABLE');
  check('empty values need no key (clearing a secret is allowed)', providerSecrets.sealFor('biz-a', 'wati_token', '', { env: {} }) === '');

  // ── Unit: expand and contract ────────────────────────────────────────
  const d = providerSecrets.sealFor('biz-a', 'wati_token', 'tok-1', { env: defaultEnv });
  check('default (format unset, key valid): sealed, never plaintext', sealed.isSealed(d) && !d.includes('tok-1') && providerSecrets.mode(defaultEnv) === 'sealed');
  let plainEver = false;
  for (const fmt of [undefined, '', 'sealed', 'SEALED', ' sealed ', 'legacy', 'plain', 'plaintext', 'none', 'off', 'false', '0', 'v1']) {
    try { const out = providerSecrets.sealFor('biz-a', 'wati_token', 'tok-probe', { env: { OUTBOUND_CREDENTIALS_KEY: KEY, PROVIDER_SECRETS_WRITE_FORMAT: fmt } }); if (!sealed.isSealed(out) || out.includes('tok-probe')) plainEver = true; } catch { /* refused is fine */ }
  }
  check('no write-format setting can produce plaintext (13 values tried: sealed or refused)', !plainEver);
  const v = providerSecrets.sealFor('biz-a', 'wati_token', 'tok-123', { env: sealedEnv });
  check('explicit sealed: sealed', sealed.isSealed(v) && !v.includes('tok-123') && providerSecrets.mode(sealedEnv) === 'sealed');
  check('reader opens a value stored before sealing (pre-Aegis rows keep working until stage D)', providerSecrets.openFor('biz-a', 'wati_token', 'tok-1', { env: sealedEnv }) === 'tok-1');
  check('copied to another business: not usable', providerSecrets.openFor('biz-b', 'wati_token', v, { env: sealedEnv, log: quiet }) === null);
  check('moved to another column: not usable', providerSecrets.openFor('biz-a', 'interakt_api_key', v, { env: sealedEnv, log: quiet }) === null);
  check('key removed: sealed value not usable (fails closed)', providerSecrets.openFor('biz-a', 'wati_token', v, { env: {}, log: quiet }) === null);
  const otherKey = crypto.randomBytes(32).toString('hex');
  check('wrong key / unknown key id: not usable', providerSecrets.openFor('biz-a', 'wati_token', v, { env: { OUTBOUND_CREDENTIALS_KEY: otherKey }, log: quiet }) === null);
  const parts = v.split('.'); const t = Buffer.from(parts[4], 'base64url'); t[0] ^= 1;
  check('tampered ciphertext: not usable', providerSecrets.openFor('biz-a', 'wati_token', [...parts.slice(0, 4), t.toString('base64url'), parts[5]].join('.'), { env: sealedEnv, log: quiet }) === null);
  let leaked = '';
  providerSecrets.openFor('biz-b', 'wati_token', v, { env: sealedEnv, log: { warn: (m) => { leaked += m; } } });
  check('a failed open logs no secret material', leaked && !leaked.includes('tok-123') && !leaked.includes(v));

  // ── Unit: startup validation ─────────────────────────────────────────
  const lines = [];
  const cap = { log: (m) => lines.push(['log', m]), warn: (m) => lines.push(['warn', m]), error: (m) => lines.push(['error', m]) };
  policy.validateAtStartup({}, cap, { production: true });
  policy.validateAtStartup({ OUTBOUND_CREDENTIALS_KEY: 'nope' }, cap, { production: false });
  policy.validateAtStartup({ OUTBOUND_CREDENTIALS_KEY: KEY }, cap, { production: true });
  check('startup: missing key in production is an error line', lines[0][0] === 'error' && /missing/.test(lines[0][1]));
  check('startup: malformed key is a warning line', lines[1][0] === 'warn' && /malformed/.test(lines[1][1]));
  check('startup: valid key logs only its id, never the key', lines[2][0] === 'log' && /id [0-9a-f]{16}/.test(lines[2][1]) && !lines.some(([, m]) => m.includes(KEY)));

  if (!process.env.DATABASE_URL) { console.log('  SKIP HTTP part needs DATABASE_URL'); return done(); }
  const pool = openPool();
  const users = [];
  const servers = [];
  try {
    const a = await seedUser(pool, 'aegis-a'); users.push(a.id);
    const b = await seedUser(pool, 'aegis-b'); users.push(b.id);
    const c = await seedUser(pool, 'aegis-c'); users.push(c.id);
    const base = { FEATURE_EXTERNAL_MESSAGE_SENDING_ENABLED: 'false', TWILIO_ACCOUNT_SID: '', TWILIO_AUTH_TOKEN: '', OUTBOUND_CREDENTIALS_KEY_PREVIOUS: '' };
    const sealedSrv = await startServer(8947, { ...base, OUTBOUND_CREDENTIALS_KEY: KEY, PROVIDER_SECRETS_WRITE_FORMAT: 'sealed' }); servers.push(sealedSrv);
    const nokeySrv = await startServer(8948, { ...base, OUTBOUND_CREDENTIALS_KEY: '', PROVIDER_SECRETS_WRITE_FORMAT: 'sealed' }); servers.push(nokeySrv);
    const badkeySrv = await startServer(8949, { ...base, OUTBOUND_CREDENTIALS_KEY: 'not-a-real-key' }); servers.push(badkeySrv);
    const tok = (u) => jwt.sign({ userId: u.id, email: u.email, iat: Math.floor(Date.now() / 1000) - 60 }, process.env.JWT_SECRET, { expiresIn: '10m' });
    const call = (srv, u, path, body, method = 'POST') => fetch(srv.base + path, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok(u)}` }, body: body ? JSON.stringify(body) : undefined });
    const row = async (u) => (await pool.query('SELECT business_name, wati_api_url, wati_token, interakt_api_key, twilio_auth_token, twilio_account_sid, razorpay_key_id, razorpay_key_secret, whatsapp_token FROM users WHERE id = $1', [u.id])).rows[0];

    // Fail closed over HTTP, for every write route, with no partial update.
    for (const [label, srv] of [['no key', nokeySrv], ['malformed key', badkeySrv]]) {
      const before = await row(c);
      const attempts = [
        ['/api/settings/whatsapp', { provider: 'wati', wati_api_url: 'https://live-server.wati.io', wati_token: 'secret-w' }, 'POST'],
        ['/api/settings/whatsapp', { provider: 'interakt', interakt_api_key: 'secret-i' }, 'POST'],
        ['/api/settings/twilio', { account_sid: 'AC999', auth_token: 'secret-t', phone_number: '+910000000000' }, 'POST'],
        ['/api/settings/razorpay', { key_id: 'rzp_test_new', key_secret: 'secret-r' }, 'POST'],
        ['/api/settings', { business_name: 'Renamed Ltd', whatsapp_token: 'secret-wa' }, 'PATCH'],
      ];
      for (const [path, body, method] of attempts) {
        const r = await call(srv, c, path, body, method);
        const j = await r.json().catch(() => ({}));
        check(`${label}: ${method} ${path} refused with 503`, r.status === 503 && j.code === 'CREDENTIAL_STORAGE_UNAVAILABLE', r.status);
        check(`${label}: ${method} ${path} error names no configuration`, !/OUTBOUND|KEY|secret-/.test(JSON.stringify(j)));
      }
      const after = await row(c);
      check(`${label}: nothing at all was written (incl. the business name and the Twilio SID in the same requests)`, JSON.stringify(before) === JSON.stringify(after));
      check(`${label}: server logs hold none of the submitted secrets`, !/secret-[wirta]/.test(srv.logs()));
    }
    check('startup log reports the missing key without values', /Credential encryption: current key missing/.test(nokeySrv.logs()));
    check('startup log reports the malformed key without its value', /current key malformed/.test(badkeySrv.logs()) && !badkeySrv.logs().includes('not-a-real-key'));

    // SSRF: the WATI address must be a public https host.
    for (const bad of ['http://127.0.0.1:8080', 'https://169.254.169.254', 'https://localhost.', 'https://[::ffff:127.0.0.1]', 'https://10.0.0.5', 'https://metadata.google.internal']) {
      const r = await call(sealedSrv, a, '/api/settings/whatsapp', { provider: 'wati', wati_api_url: bad, wati_token: 'tok-wati' });
      check(`WATI address ${bad} refused on save`, r.status === 400, r.status);
    }
    let r = await call(sealedSrv, a, '/api/settings', { wati_api_url: 'https://169.254.169.254/latest' }, 'PATCH');
    check('WATI address to cloud metadata refused through PATCH /api/settings too', r.status === 400, r.status);
    check('nothing was stored by the refused saves', !(await row(a)).wati_api_url);

    // Stage C writes.
    r = await call(sealedSrv, a, '/api/settings/whatsapp', { provider: 'wati', wati_api_url: 'https://live-server.wati.io/', wati_token: 'tok-wati-secret' });
    check('a public WATI address is accepted', r.status === 200, r.status);
    r = await call(sealedSrv, a, '/api/settings/whatsapp', { provider: 'interakt', interakt_api_key: 'ik-secret' });
    check('Interakt key saved', r.status === 200, r.status);
    r = await call(sealedSrv, a, '/api/settings/twilio', { account_sid: 'AC123', auth_token: 'tw-secret', phone_number: '+911234567890' });
    check('Twilio credentials saved', r.status === 200, r.status);
    r = await call(sealedSrv, a, '/api/settings/razorpay', { key_id: 'rzp_test_x', key_secret: 'rz-secret' });
    check('Razorpay credentials saved', r.status === 200, r.status);
    r = await call(sealedSrv, a, '/api/settings', { whatsapp_token: 'wa-secret' }, 'PATCH');
    check('WhatsApp token saved', r.status === 200, r.status);

    const ra = await row(a);
    check('WATI address normalised (no trailing slash)', ra.wati_api_url === 'https://live-server.wati.io', ra.wati_api_url);
    for (const [col, plain] of [['wati_token', 'tok-wati-secret'], ['interakt_api_key', 'ik-secret'], ['twilio_auth_token', 'tw-secret'], ['razorpay_key_secret', 'rz-secret'], ['whatsapp_token', 'wa-secret']]) {
      check(`${col} is sealed in the database (no plaintext at rest)`, sealed.isSealed(ra[col]) && !ra[col].includes(plain), String(ra[col]).slice(0, 30));
      check(`${col} opens for its own business`, providerSecrets.openFor(a.id, col, ra[col], { env: sealedEnv }) === plain);
    }
    r = await call(sealedSrv, a, '/api/settings', null, 'GET');
    const body = JSON.stringify((await r.json()).settings || {});
    check('GET /api/settings returns no secret and no ciphertext', !/tok-wati-secret|ik-secret|wa-secret|sl2\./.test(body), body.slice(0, 200));
    check('server logs hold none of the saved secrets', !/tok-wati-secret|ik-secret|tw-secret|rz-secret|wa-secret/.test(sealedSrv.logs()));

    // Cross-tenant: copy A's sealed secrets onto B's row.
    await pool.query('UPDATE users SET wati_token = $2, interakt_api_key = $3, twilio_auth_token = $4, twilio_account_sid = $5 WHERE id = $1', [b.id, ra.wati_token, ra.interakt_api_key, ra.twilio_auth_token, 'AC123']);
    const rb = await row(b);
    check('copied ciphertext does not open for another business', ['wati_token', 'interakt_api_key', 'twilio_auth_token'].every((col) => providerSecrets.openFor(b.id, col, rb[col], { env: sealedEnv, log: quiet }) === null));

    // Legacy rows keep working end to end (sending off, so it stops at the send switch).
    await pool.query('UPDATE users SET interakt_api_key = $2, phone = $3 WHERE id = $1', [b.id, 'legacy-plain-key', '9876543210']);
    r = await call(sealedSrv, b, '/api/settings/whatsapp/test', {});
    check('a legacy row still answers the test send (blocked only by the send switch)', r.status === 400 || r.status === 200, r.status);
  } finally {
    for (const s of servers) s.stop();
    await deleteUsers(pool, users);
    await pool.end();
  }
  done();
}
main().catch((e) => { console.error(e); process.exit(1); });

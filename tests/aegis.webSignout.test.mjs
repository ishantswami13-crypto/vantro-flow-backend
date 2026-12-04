// Project Aegis: one-time web sign-out migration (scripts/aegis/web-signout-migration.js).
// Local synthetic database only. The script is global by design, so this test
// must never point at a shared or production database.
//
// Proves: dry run changes nothing; apply ends every web session (rows and
// older row-less tokens); native/desktop sessions, their refresh, connector
// and OAuth tables and provider credentials are byte-for-byte unchanged; a new
// sign-in after the cut-off works; the CLI refuses
// --apply without the approval flag.
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { makeChecker, openPool, seedUser, deleteUsers } from './helpers/httpHarness.mjs';

const require = createRequire(import.meta.url);
const { run } = require('../scripts/aegis/web-signout-migration.js');
const webSessions = require('../lib/auth/webSessions.js');
const sessions = require('../lib/auth/sessions.js');
const { check, done } = makeChecker();

const UNTOUCHED = ['auth_sessions', 'starlane_connections', 'platform_app_connections', 'app_connector_accounts', 'connector_devices', 'data_connections', 'platform_sso_connections', 'push_devices'];

async function fingerprint(pool) {
  const out = {};
  for (const t of UNTOUCHED) {
    try { out[t] = (await pool.query(`SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS h, count(*)::int AS n FROM ${t} x`)).rows[0]; } catch (e) { out[t] = { missing: e.code }; }
  }
  out.provider_columns = (await pool.query(`SELECT md5(coalesce(string_agg(concat_ws(',', id, twilio_auth_token, interakt_api_key, wati_token, whatsapp_token, razorpay_key_secret), '|' ORDER BY id), '')) AS h FROM users`)).rows[0];
  return JSON.stringify(out);
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) { console.log('  SKIP needs DATABASE_URL'); return done(); }
  if (!/@(127\.0\.0\.1|localhost)[:/]/.test(url)) { console.log('  SKIP refuses to run against a non-local database'); return done(); }
  const pool = openPool();
  const users = [];
  const quiet = () => {};
  try {
    const a = await seedUser(pool, 'signout-a'); users.push(a.id);
    const b = await seedUser(pool, 'signout-b'); users.push(b.id);
    const wsA = await webSessions.create(pool, { id: a.id });
    await webSessions.create(pool, { id: b.id });
    const iat = Math.floor(Date.now() / 1000) - 120;
    const tokA = { userId: a.id, wsid: wsA, iat };
    const legacyB = { userId: b.id, iat }; // older web token without a session row
    const native = await sessions.createSession(pool, { id: a.id, email: a.email }, { client: 'desktop', deviceName: 'Aegis test' });
    await pool.query("UPDATE users SET wati_token = 'synthetic-provider-secret' WHERE id = $1", [a.id]);

    webSessions.__clearCache();
    check('before: row-backed web session is valid', await webSessions.check(pool, tokA));
    check('before: older row-less web token is valid', await webSessions.check(pool, legacyB));
    check('before: native session is active', await sessions.isActive(pool, native.sessionId));
    const fpBefore = await fingerprint(pool);

    const dry = await run({ connectionString: url, log: quiet });
    webSessions.__clearCache();
    check('dry run reports counts and applies nothing', dry.applied === false && dry.open_web_sessions >= 2 && await webSessions.check(pool, tokA));

    const applied = await run({ connectionString: url, apply: true, log: quiet });
    webSessions.__clearCache();
    check('apply ends the open web sessions', applied.applied && applied.revokedWebSessions >= 2);
    const fpAfterApply = await fingerprint(pool); // before any refresh rotates a native refresh hash
    check('native session, connector/OAuth/SSO/push tables and provider credentials byte-for-byte unchanged', fpAfterApply === fpBefore);
    check('after: row-backed web session is refused', !(await webSessions.check(pool, tokA)));
    check('after: older row-less web token is refused', !(await webSessions.check(pool, legacyB)));
    check('after: native/desktop session is still active', await sessions.isActive(pool, native.sessionId));
    const refreshed = await sessions.refreshSession(pool, native.refreshToken, {}).then(() => true, () => false);
    check('after: native refresh still works', refreshed);

    const freshWs = await webSessions.create(pool, { id: a.id });
    webSessions.__clearCache();
    check('a sign-in after the cut-off works', await webSessions.check(pool, { userId: a.id, wsid: freshWs, iat: Math.floor(Date.now() / 1000) }));
    const legacyFresh = { userId: b.id, iat: Math.floor(Date.now() / 1000) + 2 };
    check('a row-less token issued after the cut-off is not affected', await webSessions.check(pool, legacyFresh));

    let code = 0;
    try { execFileSync(process.execPath, ['scripts/aegis/web-signout-migration.js', '--apply'], { stdio: 'ignore', env: { ...process.env } }); } catch (e) { code = e.status; }
    check('CLI refuses --apply without --i-have-approval (exit 2)', code === 2, code);
  } catch (e) {
    check(`unexpected error: ${String(e.message).slice(0, 300)}`, false);
  } finally {
    await deleteUsers(pool, users);
    await pool.end();
  }
  done();
}

main();

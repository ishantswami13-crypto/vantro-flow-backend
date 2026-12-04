// Project Aegis IV: every way into a web session, through the same-origin
// proxy (lib/auth/bff.js), against the real server.js and a local database.
//
// Proves, in BFF mode: two-step sign-in (TOTP) issues no session until the
// second step and then only __Host- cookies; the app-to-web handoff lands in
// cookies, not page JavaScript; the browser-to-desktop handoff works while the
// native session itself is never issued through the proxy; password change
// needs CSRF, ends every other session (web and native) and keeps this one;
// password recovery ends every session; native sign-out is unaffected.
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import { makeChecker, openPool, seedUser, deleteUsers, startServer } from './helpers/httpHarness.mjs';

const require = createRequire(import.meta.url);
const bcrypt = require('bcryptjs');
const totp = require('../lib/auth/totp');
const bff = require('../lib/auth/bff.js');
const { check, done } = makeChecker();

if (!process.env.DATABASE_URL) { console.log('SKIP needs DATABASE_URL'); process.exit(0); }
const pool = openPool();
const ready = await pool.query(`SELECT to_regclass('public.user_mfa') AS m, to_regclass('public.web_sessions') AS w, to_regclass('public.auth_sessions') AS a`);
if (!ready.rows[0].m || !ready.rows[0].w || !ready.rows[0].a) { console.log('SKIP migrations for MFA / sessions not applied'); process.exit(0); }

const SECRET = crypto.randomBytes(32).toString('hex');
const PASSWORD = `Pw-${crypto.randomBytes(8).toString('hex')}`;
const cookiesFrom = (res) => {
  const jar = {};
  for (const c of res.headers.getSetCookie()) { const [pair] = c.split(';'); const i = pair.indexOf('='); jar[pair.slice(0, i)] = decodeURIComponent(pair.slice(i + 1)); }
  return jar;
};
const cookieHeader = (jar) => Object.entries(jar).filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('; ');
const noToken = (body) => body.token === undefined && body.refreshToken === undefined && !JSON.stringify(body).includes('eyJ');

const users = [];
let srv;
try {
  srv = await startServer(8961, { BFF_SHARED_SECRET: SECRET, FEATURE_EXTERNAL_MESSAGE_SENDING_ENABLED: 'false', AUTH_FAILURE_LIMIT_PER_15M: '200', OUTBOUND_CREDENTIALS_KEY: crypto.randomBytes(32).toString('base64') });
  const viaBff = async (path, { method = 'GET', jar = {}, body, headers = {} } = {}) => {
    const r = await fetch(srv.base + path, {
      method, redirect: 'manual',
      headers: { 'x-vantro-bff': SECRET, 'x-vantro-client-ip': '198.51.100.8', 'Content-Type': 'application/json', ...(Object.keys(jar).length ? { cookie: cookieHeader(jar) } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let j = {}; try { j = await r.json(); } catch { /* empty */ }
    return { status: r.status, body: j, jar: cookiesFrom(r) };
  };
  const direct = async (path, { method = 'GET', token, body } = {}) => {
    const r = await fetch(srv.base + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    let j = {}; try { j = await r.json(); } catch { /* empty */ }
    return { status: r.status, body: j };
  };
  const csrfOf = (jar) => ({ 'X-CSRF-Token': jar[bff.CSRF_COOKIE] });
  const seed = async (label) => {
    const u = await seedUser(pool, label); users.push(u.id);
    await pool.query('UPDATE users SET password_hash = $2 WHERE id = $1', [u.id, await bcrypt.hash(PASSWORD, 4)]);
    return u;
  };

  // ── Two-step sign-in (TOTP) through the proxy ──────────────────────────
  const m = await seed('aegis-flow-mfa');
  let r = await direct('/api/auth/mfa/setup', { method: 'POST', token: m.token, body: {} });
  const secret = r.body.secret;
  r = await direct('/api/auth/mfa/confirm', { method: 'POST', token: m.token, body: { code: totp.codeAt(secret, Date.now()) } });
  check('setup: TOTP turned on for the test account', r.status === 200, r);

  r = await viaBff('/api/auth/login', { method: 'POST', body: { email: m.email, password: PASSWORD } });
  check('MFA: password step asks for the second factor', r.status === 200 && r.body.mfaRequired === true && !!r.body.mfaToken, r.body);
  check('MFA: no session cookie before the second factor', !r.jar[bff.SESSION_COOKIE]);
  check('MFA: the challenge is not a session', (await viaBff('/api/auth/me', { headers: { Authorization: `Bearer ${r.body.mfaToken}` } })).status === 401);
  const challenge = r.body.mfaToken;
  r = await viaBff('/api/auth/mfa/verify', { method: 'POST', body: { mfaToken: challenge, code: '000000' === totp.codeAt(secret, Date.now() + 30_000) ? '111111' : '000000' } });
  check('MFA: a wrong code gives no session', r.status >= 400 && !r.jar[bff.SESSION_COOKIE], r.status);
  r = await viaBff('/api/auth/mfa/verify', { method: 'POST', body: { mfaToken: challenge, code: totp.codeAt(secret, Date.now() + 30_000) } });
  check('MFA: second factor completes sign-in', r.status === 200 && r.body.success === true, r);
  check('MFA: session arrives only as __Host- cookies, never in the body', !!r.jar[bff.SESSION_COOKIE] && !!r.jar[bff.CSRF_COOKIE] && noToken(r.body));
  const mJar = r.jar;
  r = await viaBff('/api/auth/mfa', { jar: mJar });
  check('MFA: the cookie session counts as verified', r.status === 200 && r.body.sessionVerified === true, r.body);

  // ── App → web handoff (open the web app from the desktop app) ─────────
  const d = await seed('aegis-flow-desktop');
  r = await direct('/api/auth/native/login', { method: 'POST', body: { email: d.email, password: PASSWORD, client: 'desktop', platform: 'windows', deviceName: 'CI', appVersion: '1.0.0' } });
  check('desktop: native sign-in direct to the API works', r.status === 200 && !!(r.body.accessToken || r.body.token), Object.keys(r.body));
  const nativeAccess = r.body.accessToken || r.body.token;
  const nativeRefresh = r.body.refreshToken;
  r = await direct('/api/auth/web/handoff', { method: 'POST', token: nativeAccess, body: {} });
  check('handoff: the desktop app gets a one-time web code', r.status === 200 && !!r.body.code, r);
  const hand = r.body;
  r = await viaBff('/api/auth/web/exchange', { method: 'POST', body: { id: hand.id, code: hand.code } });
  check('handoff: the browser exchanges it for cookies only', r.status === 200 && !!r.jar[bff.SESSION_COOKIE] && noToken(r.body), r.status);
  const dJar = r.jar;
  r = await viaBff('/api/auth/web/exchange', { method: 'POST', body: { id: hand.id, code: hand.code } });
  check('handoff: the code works once', r.status === 401, r.status);

  // ── Browser → desktop handoff; native sessions never through the proxy ─
  const state = crypto.randomBytes(16).toString('base64url');
  r = await viaBff('/api/auth/desktop/handoff', { method: 'POST', jar: dJar, headers: csrfOf(dJar), body: { state } });
  check('desktop handoff: the signed-in browser issues a code', r.status === 200 && !!r.body.code, r);
  const viaProxy = await viaBff('/api/auth/native/exchange', { method: 'POST', body: { code: r.body.code, state, client: 'desktop', platform: 'windows' } });
  check('native exchange through the proxy is refused (no long-lived token for page scripts)', viaProxy.status === 403 && viaProxy.body.code === 'NATIVE_ONLY' && noToken(viaProxy.body), viaProxy);
  const exch = await direct('/api/auth/native/exchange', { method: 'POST', body: { code: r.body.code, state, client: 'desktop', platform: 'windows', deviceName: 'CI', appVersion: '1.0.0' } });
  check('the desktop app exchanges the same code directly', exch.status === 200, exch.status);
  const viaProxyLogin = await viaBff('/api/auth/native/login', { method: 'POST', body: { email: d.email, password: PASSWORD, client: 'desktop', platform: 'windows' } });
  check('native password sign-in through the proxy is refused', viaProxyLogin.status === 403 && noToken(viaProxyLogin.body), viaProxyLogin.status);
  const viaProxyRefresh = await viaBff('/api/auth/native/refresh', { method: 'POST', body: { refreshToken: nativeRefresh } });
  check('native token refresh through the proxy is refused', viaProxyRefresh.status === 403 && noToken(viaProxyRefresh.body), viaProxyRefresh.status);
  check('native refresh direct to the API still works', (await direct('/api/auth/native/refresh', { method: 'POST', body: { refreshToken: nativeRefresh } })).status === 200);

  // ── Password change through the proxy ──────────────────────────────────
  const c = await seed('aegis-flow-change');
  const c1 = (await viaBff('/api/auth/login', { method: 'POST', body: { email: c.email, password: PASSWORD } })).jar;
  const c2 = (await viaBff('/api/auth/login', { method: 'POST', body: { email: c.email, password: PASSWORD } })).jar;
  const cNative = (await direct('/api/auth/native/login', { method: 'POST', body: { email: c.email, password: PASSWORD, client: 'desktop', platform: 'windows', deviceName: 'CI', appVersion: '1.0.0' } })).body;
  const NEWPW = `${PASSWORD}-new`;
  r = await viaBff('/api/auth/change-password', { method: 'POST', jar: c1, body: { current_password: PASSWORD, new_password: NEWPW } });
  check('password change without CSRF is refused', r.status === 403, r.status);
  r = await viaBff('/api/auth/change-password', { method: 'POST', jar: c1, headers: csrfOf(c1), body: { current_password: PASSWORD, new_password: NEWPW } });
  check('password change with CSRF succeeds, fresh cookie session, no token in body', r.status === 200 && !!r.jar[bff.SESSION_COOKIE] && noToken(r.body), r.status);
  const c1b = { ...c1, ...r.jar };
  await new Promise((res) => setTimeout(res, 1100)); // sessions_valid_after has 1 s resolution in checks
  check('this browser stays signed in', (await viaBff('/api/auth/me', { jar: c1b })).status === 200);
  check('the other browser is signed out', (await viaBff('/api/auth/me', { jar: c2 })).status === 401);
  check('the desktop app is signed out', (await direct('/api/auth/me', { token: cNative.accessToken || cNative.token })).status === 401);
  check('the old password no longer signs in', (await viaBff('/api/auth/login', { method: 'POST', body: { email: c.email, password: PASSWORD } })).status === 401);

  // ── Password recovery through the proxy ────────────────────────────────
  const p = await seed('aegis-flow-reset');
  const p1 = (await viaBff('/api/auth/login', { method: 'POST', body: { email: p.email, password: PASSWORD } })).jar;
  const pNative = (await direct('/api/auth/native/login', { method: 'POST', body: { email: p.email, password: PASSWORD, client: 'desktop', platform: 'windows', deviceName: 'CI', appVersion: '1.0.0' } })).body;
  r = await viaBff('/api/auth/forgot-password', { method: 'POST', body: { email: p.email } });
  const unknown = await viaBff('/api/auth/forgot-password', { method: 'POST', body: { email: `nobody-${crypto.randomUUID()}@test.starlane.invalid` } });
  check('recovery: same answer for known and unknown emails', r.status === 200 && unknown.status === 200 && r.body.message === unknown.body.message);
  const otp = (await pool.query('SELECT otp FROM password_reset_tokens WHERE email = $1 AND used = false ORDER BY created_at DESC LIMIT 1', [p.email.toLowerCase()])).rows[0]?.otp;
  r = await viaBff('/api/auth/reset-password', { method: 'POST', body: { email: p.email, otp: otp === '000000' ? '111111' : '000000', new_password: `${PASSWORD}-reset` } });
  check('recovery: a wrong code is refused', r.status === 400, r.status);
  r = await viaBff('/api/auth/reset-password', { method: 'POST', body: { email: p.email, otp, new_password: `${PASSWORD}-reset` } });
  check('recovery: the emailed code resets the password and issues no session', r.status === 200 && !r.jar[bff.SESSION_COOKIE] && noToken(r.body), r);
  await new Promise((res) => setTimeout(res, 1100));
  check('recovery: the browser session is ended', (await viaBff('/api/auth/me', { jar: p1 })).status === 401);
  check('recovery: the desktop session is ended', (await direct('/api/auth/me', { token: pNative.accessToken || pNative.token })).status === 401);
  check('recovery: the code cannot be used twice', (await viaBff('/api/auth/reset-password', { method: 'POST', body: { email: p.email, otp, new_password: `${PASSWORD}-again` } })).status === 400);
  r = await viaBff('/api/auth/login', { method: 'POST', body: { email: p.email, password: `${PASSWORD}-reset` } });
  check('recovery: the new password signs in through the proxy', r.status === 200 && !!r.jar[bff.SESSION_COOKIE]);

  // ── Native sign-out through the proxy stays possible ───────────────────
  r = await viaBff('/api/auth/native/logout', { method: 'POST', jar: dJar, headers: csrfOf(dJar), body: {} });
  check('native logout path is not blocked by the proxy rule', r.status !== 403 || r.body.code !== 'NATIVE_ONLY', r);
  check('server logs never contain the proxy secret', !srv.logs().includes(SECRET));
} catch (e) {
  check(`no unexpected error (${e.message})`, false);
  if (srv) console.log(srv.logs().slice(-1500));
} finally {
  if (srv) srv.stop();
  await deleteUsers(pool, users);
  await pool.end();
}
done();

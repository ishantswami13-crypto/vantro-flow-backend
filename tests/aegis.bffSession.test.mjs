// Project Aegis: web sessions through the same-origin proxy (lib/auth/bff.js).
// Real server processes, synthetic accounts, local database only.
//
// Proves: proxy credential required; tokens never returned to browser JS;
// host-only __Host- cookies (HttpOnly, Secure, SameSite=Lax, no Domain);
// no bearer fallback through the proxy; CSRF on writes and logout; fixation
// prevention; renewal keeps the same session row; revocation (self, other
// device, admin) takes effect; short lifetime; native/desktop bearer and
// direct login unchanged; WEB_AUTH_REQUIRE_BFF refuses direct cookie use.
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import { makeChecker, openPool, seedUser, deleteUsers, startServer } from './helpers/httpHarness.mjs';

const require = createRequire(import.meta.url);
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const bff = require('../lib/auth/bff.js');
const { check, done } = makeChecker();

const SECRET = crypto.randomBytes(32).toString('hex');
const PASSWORD = `Pw-${crypto.randomBytes(8).toString('hex')}`;

function cookiesFrom(res) {
  const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  const jar = {}; const raw = {};
  for (const c of list) { const [pair] = c.split(';'); const i = pair.indexOf('='); jar[pair.slice(0, i)] = decodeURIComponent(pair.slice(i + 1)); raw[pair.slice(0, i)] = c; }
  return { jar, raw, list };
}
const cookieHeader = (jar) => Object.entries(jar).filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('; ');

async function unitChecks() {
  const env = { BFF_SHARED_SECRET: SECRET };
  const mw = bff.middleware({ env });
  const runMw = (headers) => new Promise((resolve) => {
    const req = { headers: { ...headers }, path: '/x' };
    const res = { status(c) { this.code = c; return this; }, json(b) { resolve({ req, code: this.code, body: b }); } };
    mw(req, res, () => resolve({ req, code: null }));
  });
  let r = await runMw({ 'x-vantro-client-ip': '203.0.113.9' });
  check('unit: client-IP header is ignored (and removed) without the proxy credential', r.code === null && r.req.viaBff === false && r.req.ip === undefined && !('x-vantro-client-ip' in r.req.headers));
  r = await runMw({ 'x-vantro-bff': 'wrong', 'x-vantro-client-ip': '203.0.113.9' });
  check('unit: wrong proxy credential is refused with 401 BFF_REJECTED', r.code === 401 && r.body.code === 'BFF_REJECTED');
  r = await runMw({ 'x-vantro-bff': SECRET, 'x-vantro-client-ip': '203.0.113.9' });
  check('unit: valid proxy credential sets viaBff and the client IP', r.code === null && r.req.viaBff === true && r.req.ip === '203.0.113.9');
  check('unit: the proxy credential is stripped from the request', !('x-vantro-bff' in r.req.headers));
  r = await runMw({ 'x-vantro-bff': SECRET, 'x-vantro-client-ip': 'not-an-ip' });
  check('unit: a malformed client IP is not trusted', r.req.viaBff === true && r.req.ip === undefined);
  const short = bff.middleware({ env: { BFF_SHARED_SECRET: 'short' } });
  const shortRes = await new Promise((resolve) => { const req = { headers: { 'x-vantro-bff': 'short' }, path: '/' }; short(req, { status(c) { this.code = c; return this; }, json() { resolve(this.code); } }, () => resolve(null)); });
  check('unit: a secret shorter than 32 chars never enables proxy trust', shortRes === 401);
  check('unit: lifetime capped at 24h', bff.sessionHours({ BFF_SESSION_HOURS: '720' }) === 12 && bff.sessionHours({ BFF_SESSION_HOURS: '2' }) === 2);
  const now = Date.now();
  check('unit: renewal only after half the lifetime', !bff.shouldRenew({ iat: now / 1000 - 3600, exp: now / 1000 + 11 * 3600 }, {}, now) && bff.shouldRenew({ iat: now / 1000 - 7 * 3600, exp: now / 1000 + 5 * 3600 }, {}, now));
}

async function main() {
  await unitChecks();
  if (!process.env.DATABASE_URL) { console.log('  SKIP live checks: needs DATABASE_URL'); return done(); }
  const pool = openPool();
  const users = [];
  let srv; let strict;
  try {
    const u = await seedUser(pool, 'aegis-bff');
    users.push(u.id);
    await pool.query('UPDATE users SET password_hash = $2 WHERE id = $1', [u.id, await bcrypt.hash(PASSWORD, 8)]);
    srv = await startServer(8955, { BFF_SHARED_SECRET: SECRET, ENABLE_AUTH_COOKIES: 'true', FEATURE_EXTERNAL_MESSAGE_SENDING_ENABLED: 'false' });
    const viaBff = (path, { method = 'GET', jar = {}, body, headers = {} } = {}) => fetch(srv.base + path, {
      method, redirect: 'manual',
      headers: { 'x-vantro-bff': SECRET, 'x-vantro-client-ip': '198.51.100.7', 'Content-Type': 'application/json', ...(Object.keys(jar).length ? { cookie: cookieHeader(jar) } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const login = async (jar = {}) => viaBff('/api/auth/login', { method: 'POST', jar, body: { email: u.email, password: PASSWORD } });

    // Sign in through the proxy.
    let r = await login();
    let body = await r.json();
    const first = cookiesFrom(r);
    check('proxy login succeeds', r.status === 200 && body.success === true, r.status);
    check('proxy login returns no token to browser JavaScript', body.token === undefined && !JSON.stringify(body).includes('eyJ'));
    const sc = first.raw[bff.SESSION_COOKIE] || '';
    check('session cookie is __Host-, HttpOnly, Secure, SameSite=Lax, Path=/, no Domain',
      /HttpOnly/.test(sc) && /Secure/.test(sc) && /SameSite=Lax/.test(sc) && /Path=\//.test(sc) && !/Domain=/i.test(sc), sc.replace(/=[^;]+/, '=…'));
    const csrfRaw = first.raw[bff.CSRF_COOKIE] || '';
    check('CSRF cookie readable by the page but host-only', csrfRaw && !/HttpOnly/.test(csrfRaw) && !/Domain=/i.test(csrfRaw) && /Secure/.test(csrfRaw));
    check('no legacy SameSite=None cookie is set through the proxy', !first.list.some((c) => /SameSite=None/i.test(c)));
    const claims = jwt.decode(first.jar[bff.SESSION_COOKIE]);
    check('proxy session token is short-lived (12h) and bound to a session row', claims && claims.exp - claims.iat === 12 * 3600 && !!claims.wsid, claims && { life: claims.exp - claims.iat, wsid: !!claims.wsid });
    const jar = { ...first.jar };

    r = await viaBff('/api/auth/me', { jar });
    check('cookie session works through the proxy', r.status === 200, r.status);
    check('authenticated responses are not cacheable', /no-store/.test(r.headers.get('cache-control') || ''), r.headers.get('cache-control'));
    r = await viaBff('/api/auth/me', { headers: { Authorization: `Bearer ${first.jar[bff.SESSION_COOKIE]}` } });
    check('no bearer fallback through the proxy (token copied out of a browser is refused)', r.status === 401, r.status);
    r = await fetch(`${srv.base}/api/auth/me`, { headers: { cookie: cookieHeader(jar) } });
    check('the host-only cookie sent directly to the API (no proxy) is not a session', r.status === 401, r.status);
    r = await viaBff('/api/auth/me', { jar, headers: { 'x-vantro-bff': 'forged-secret-value-forged-secret-value' } });
    check('a forged proxy credential is refused', r.status === 401 && (await r.json()).code === 'BFF_REJECTED');

    // CSRF on writes.
    r = await viaBff('/api/settings', { method: 'PATCH', jar, body: { business_name: 'BFF Traders' } });
    check('write without CSRF header is refused (403)', r.status === 403, r.status);
    r = await viaBff('/api/settings', { method: 'PATCH', jar, body: { business_name: 'BFF Traders' }, headers: { 'X-CSRF-Token': 'not-the-cookie' } });
    check('write with a wrong CSRF header is refused (403)', r.status === 403, r.status);
    r = await viaBff('/api/settings', { method: 'PATCH', jar, body: { business_name: 'BFF Traders' }, headers: { 'X-CSRF-Token': jar[bff.CSRF_COOKIE] } });
    check('write with the matching CSRF header succeeds', r.status === 200, r.status);

    // Fixation: signing in with an existing session cookie yields a new session.
    r = await login(jar);
    const second = cookiesFrom(r);
    const claims2 = jwt.decode(second.jar[bff.SESSION_COOKIE]);
    check('sign-in always issues a new session (fixation prevention)', claims2 && claims2.wsid && claims2.wsid !== claims.wsid);
    check('sign-in rotates the CSRF value', second.jar[bff.CSRF_COOKIE] && second.jar[bff.CSRF_COOKIE] !== jar[bff.CSRF_COOKIE]);
    const jar2 = { ...second.jar };

    // Renewal: a token past half its life gets a fresh one for the same row.
    const { iat: _i, exp: _e, ...rest } = claims2; // eslint-disable-line no-unused-vars
    const aged = jwt.sign({ ...rest, iat: Math.floor(Date.now() / 1000) - 7 * 3600 }, process.env.JWT_SECRET, { expiresIn: '12h' });
    r = await viaBff('/api/auth/me', { jar: { ...jar2, [bff.SESSION_COOKIE]: aged } });
    const renewed = cookiesFrom(r);
    const rc = renewed.jar[bff.SESSION_COOKIE] && jwt.decode(renewed.jar[bff.SESSION_COOKIE]);
    check('active session past half-life is renewed for the same session row', r.status === 200 && rc && rc.wsid === claims2.wsid && rc.iat > claims2.iat - 1 && rc.exp - rc.iat === 12 * 3600);
    check('renewal keeps the CSRF value (no broken concurrent requests)', renewed.jar[bff.CSRF_COOKIE] === jar2[bff.CSRF_COOKIE]);
    r = await viaBff('/api/auth/me', { jar: jar2 });
    check('a fresh session is not renewed on every request', !cookiesFrom(r).jar[bff.SESSION_COOKIE]);

    // Revocation: end the first session from the second one.
    r = await viaBff(`/api/auth/account-sessions/${claims.wsid}`, { method: 'DELETE', jar: jar2, headers: { 'X-CSRF-Token': jar2[bff.CSRF_COOKIE] } });
    check('one session can end another (other device)', r.status === 200, r.status);
    await new Promise((res) => setTimeout(res, 50));
    r = await viaBff('/api/auth/me', { jar });
    check('the ended session is refused on its next request', r.status === 401, r.status);

    // Logout needs CSRF and ends the row.
    r = await viaBff('/api/auth/logout', { method: 'POST', jar: jar2 });
    check('logout without CSRF is refused (another site cannot sign you out)', r.status === 403, r.status);
    r = await viaBff('/api/auth/logout', { method: 'POST', jar: jar2, headers: { 'X-CSRF-Token': jar2[bff.CSRF_COOKIE] } });
    const cleared = cookiesFrom(r);
    check('logout with CSRF succeeds and clears both __Host- cookies', r.status === 200 && /Max-Age=0/.test(cleared.raw[bff.SESSION_COOKIE] || '') && /Max-Age=0/.test(cleared.raw[bff.CSRF_COOKIE] || ''));
    const row = (await pool.query('SELECT revoked_at FROM web_sessions WHERE id = $1', [claims2.wsid])).rows[0];
    check('logout revokes the session row server-side', row && row.revoked_at);
    r = await viaBff('/api/auth/me', { jar: jar2 });
    check('a cookie kept after logout is refused', r.status === 401, r.status);

    // Native / desktop compatibility: direct bearer and direct login unchanged.
    r = await fetch(`${srv.base}/api/auth/me`, { headers: { Authorization: `Bearer ${u.token}` } });
    check('direct bearer token (desktop/native) still works', r.status === 200, r.status);
    r = await fetch(`${srv.base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: u.email, password: PASSWORD }) });
    body = await r.json();
    check('direct login (desktop) still returns a token', r.status === 200 && typeof body.token === 'string');
    const legacyJar = cookiesFrom(r).jar;

    // Admin termination.
    r = await login();
    const jar3 = cookiesFrom(r).jar;
    const admin = await seedUser(pool, 'aegis-bff-nonadmin'); users.push(admin.id);
    r = await fetch(`${srv.base}/api/admin/users/${u.id}/sign-out`, { method: 'POST', headers: { Authorization: `Bearer ${admin.token}` } });
    check('a non-admin cannot end someone else\'s sessions', r.status === 403, r.status);
    await pool.query('UPDATE web_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [u.id]); // what the admin route does (webSessions.revokeAll)
    await new Promise((res) => setTimeout(res, 15100)); // server cache window
    r = await viaBff('/api/auth/me', { jar: jar3 });
    check('sessions ended server-side are refused within the 15 s cache window', r.status === 401, r.status);
    srv.stop(); srv = null;

    // Strict mode: browser cookies only through the proxy.
    strict = await startServer(8956, { BFF_SHARED_SECRET: SECRET, ENABLE_AUTH_COOKIES: 'true', WEB_AUTH_REQUIRE_BFF: 'true', FEATURE_EXTERNAL_MESSAGE_SENDING_ENABLED: 'false' });
    const legacyCookie = legacyJar.vantro_access_token;
    r = await fetch(`${strict.base}/api/auth/me`, { headers: { cookie: `vantro_access_token=${legacyCookie}` } });
    check('WEB_AUTH_REQUIRE_BFF: a cross-site cookie sent straight to the API is refused', legacyCookie && r.status === 401, { status: r.status, hadCookie: !!legacyCookie });
    r = await fetch(`${strict.base}/api/auth/me`, { headers: { Authorization: `Bearer ${u.token}` } });
    check('WEB_AUTH_REQUIRE_BFF: native bearer still works', r.status === 200, r.status);
    const logs = strict.logs();
    check('server logs never contain the proxy secret', !logs.includes(SECRET));
  } catch (e) {
    check(`unexpected error: ${String(e.message).slice(0, 300)}`, false);
  } finally {
    if (srv) srv.stop();
    if (strict) strict.stop();
    await deleteUsers(pool, users);
    await pool.end();
  }
  done();
}

main();

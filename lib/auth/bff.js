'use strict';
// Same-origin Backend-for-Frontend (BFF) trust.
//
// The web app (Next.js on Vercel) proxies /api/* to this server from its own
// origin. Browser session cookies then live on the web app's origin only
// (host-only, __Host- prefix, SameSite=Lax) and are never visible to, or sent
// directly to, this API's origin. The proxy proves itself with a shared secret
// header and passes the browser's IP so per-IP rate limits keep working.
//
// Env:
//   BFF_SHARED_SECRET     >= 32 chars. Unset: BFF mode is off and a request
//                         that claims to be from the BFF is refused.
//   WEB_AUTH_REQUIRE_BFF  'true': cookie-authenticated requests that did not
//                         come through the BFF are refused (bearer tokens for
//                         native and desktop apps are unaffected).
//   BFF_SESSION_HOURS     web session token lifetime through the BFF (default
//                         12, max 24). Renewed while in use; never past the
//                         session row's absolute expiry (lib/auth/webSessions).

const crypto = require('crypto');
const net = require('net');

const HEADER = 'x-vantro-bff';
const CLIENT_IP_HEADER = 'x-vantro-client-ip';
const SESSION_COOKIE = '__Host-vantro_session';
const CSRF_COOKIE = '__Host-vantro_csrf';
const MIN_SECRET = 32;

function secret(env = process.env) {
  const s = String(env.BFF_SHARED_SECRET || '');
  return s.length >= MIN_SECRET ? s : null;
}

function safeEqual(a, b) {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}

/** 'none' (no claim), 'ok' (valid proxy), or 'invalid' (claim that fails). */
function classify(req, env = process.env) {
  const claim = req.headers[HEADER];
  if (claim === undefined) return 'none';
  const s = secret(env);
  if (!s || typeof claim !== 'string' || !safeEqual(claim, s)) return 'invalid';
  return 'ok';
}

/**
 * Express middleware, installed before rate limiters. A request that claims
 * to be from the BFF but cannot prove it is refused outright.
 */
function middleware({ env = process.env, log = () => {} } = {}) {
  return function bffTrust(req, res, next) {
    const state = classify(req, env);
    // Never let the secret travel further (logs, handlers, upstream calls).
    delete req.headers[HEADER];
    if (state === 'none') {
      req.viaBff = false;
      delete req.headers[CLIENT_IP_HEADER];
      return next();
    }
    if (state === 'invalid') {
      log('warn', '[bff] refused a request with an invalid proxy credential', { path: req.path });
      return res.status(401).json({ error: 'Not authorized', code: 'BFF_REJECTED' });
    }
    req.viaBff = true;
    const ip = String(req.headers[CLIENT_IP_HEADER] || '').trim();
    delete req.headers[CLIENT_IP_HEADER];
    if (net.isIP(ip)) Object.defineProperty(req, 'ip', { value: ip, configurable: true, enumerable: true });
    return next();
  };
}

function sessionHours(env = process.env) {
  const h = Number(env.BFF_SESSION_HOURS || 12);
  return Number.isFinite(h) && h > 0 && h <= 24 ? h : 12;
}

function requireBffForCookies(env = process.env) {
  return env.WEB_AUTH_REQUIRE_BFF === 'true';
}

function cookie(name, value, { maxAge, httpOnly }) {
  // __Host- rules: Secure, Path=/, no Domain. SameSite=Lax: same-site
  // navigation keeps the session, cross-site subrequests never carry it.
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'Secure', 'SameSite=Lax', `Max-Age=${maxAge}`];
  if (httpOnly) parts.push('HttpOnly');
  return parts.join('; ');
}

function sessionCookies(token, csrf, env = process.env) {
  const maxAge = Math.round(sessionHours(env) * 3600);
  return [cookie(SESSION_COOKIE, token, { maxAge, httpOnly: true }), cookie(CSRF_COOKIE, csrf, { maxAge, httpOnly: false })];
}

function clearCookies() {
  return [cookie(SESSION_COOKIE, '', { maxAge: 0, httpOnly: true }), cookie(CSRF_COOKIE, '', { maxAge: 0, httpOnly: false })];
}

/** True when a BFF session token is past half its life and should be renewed. */
function shouldRenew(claims, env = process.env, now = Date.now()) {
  if (!claims || typeof claims.iat !== 'number' || typeof claims.exp !== 'number') return false;
  const half = (claims.exp - claims.iat) / 2;
  return now / 1000 - claims.iat >= half;
}

module.exports = {
  HEADER, CLIENT_IP_HEADER, SESSION_COOKIE, CSRF_COOKIE, MIN_SECRET,
  classify, middleware, secret, sessionHours, requireBffForCookies, sessionCookies, clearCookies, shouldRenew,
};

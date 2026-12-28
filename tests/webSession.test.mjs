// FILE: tests/webSession.test.mjs
// Signing out ends a browser's session on the server, a new password ends the
// others, and wrong passwords lock one account at one address, not an office.
// Real server, real database.
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { makeChecker, openPool, seedUser, deleteUsers, startServer } from './helpers/httpHarness.mjs';

const { check, done } = makeChecker();
const PORT = 3947;
const PASS = 'Web-Session-Test-1!', NEXT = 'Web-Session-Test-2!';

async function main() {
  const pool = openPool();
  const a = await seedUser(pool, 'websession-a'), b = await seedUser(pool, 'websession-b');
  const hash = await bcrypt.hash(PASS, 4);
  const mails = {};
  for (const u of [a, b]) mails[u.id] = (await pool.query('UPDATE users SET password_hash = $2 WHERE id = $1 RETURNING email', [u.id, hash])).rows[0].email;
  let server;
  try {
    server = await startServer(PORT, { ENABLE_AUTH_COOKIES: 'true' });
    const post = (path, body, headers = {}) => fetch(`${server.base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body || {}) });
    const login = async (u, password = PASS) => { const r = await post('/api/auth/login', { email: mails[u.id], password }); return { status: r.status, body: await r.json(), cookie: (r.headers.getSetCookie?.() || []).map((c) => c.split(';')[0]).join('; ') }; };
    const me = async (headers) => (await fetch(`${server.base}/api/auth/me`, { headers })).status;
    const bearer = (s) => ({ Authorization: `Bearer ${s.body.token}` });

    const one = await login(a), two = await login(a);
    check('signs in', one.status === 200 && two.status === 200, one.body);
    check('the session answers', (await me(bearer(one))) === 200);
    await post('/api/auth/logout', {}, bearer(one));
    check('after signing out, a copy of the token is refused', (await me(bearer(one))) === 401);
    check('another browser of the same person stays signed in', (await me(bearer(two))) === 200);

    const jar = await login(a);
    if (jar.cookie) {
      check('the cookie answers', (await me({ Cookie: jar.cookie })) === 200);
      await post('/api/auth/logout', {}, { Cookie: jar.cookie });
      check('after signing out, a copy of the cookie is refused', (await me({ Cookie: jar.cookie })) === 401);
    } else check('cookies are set', false, jar);

    // Browsers used to get a token without a session, which nothing could end.
    const before = jwt.sign({ userId: a.id, email: mails[a.id] }, process.env.JWT_SECRET, { expiresIn: '30d' });
    check('a token without a session is refused', (await me({ Authorization: `Bearer ${before}` })) === 401);
    check('and in a cookie', (await me({ Cookie: jar.cookie.replace(jar.body.token, before) })) === 401);
    check('a browser cannot open another browser session, only an app can', (await post('/api/auth/web/handoff', {}, bearer(two))).status === 403);

    const three = await login(a);
    const changed = await post('/api/auth/change-password', { current_password: PASS, new_password: NEXT }, bearer(two));
    check('the password changes', changed.status === 200, changed.status);
    check('the browser that changed it stays signed in', (await me(bearer(two))) === 200);
    check('every other browser is signed out', (await me(bearer(three))) === 401);
    check('signing out without a session is fine', (await post('/api/auth/logout')).status === 200);

    const wrong = [];
    for (let i = 0; i < 9; i++) wrong.push((await login(a, 'not it')).status);
    check('wrong passwords for one account are stopped after eight', wrong.slice(0, 7).every((s) => s === 401) && wrong[8] === 429, wrong);
    check('a colleague at the same address still signs in', (await login(b)).status === 200);
    check('someone already signed in is not touched', (await me(bearer(two))) === 200);
    check('signing out still works', (await post('/api/auth/logout', {}, bearer(two))).status === 200);

    const spray = [];
    for (let i = 0; i < 45; i++) spray.push((await post('/api/auth/login', { email: `nobody-${i}@example.invalid`, password: 'x' })).status);
    check('trying many accounts from one address is stopped', spray[0] === 401 && spray[44] === 429, spray.join());
  } finally {
    if (server) server.stop();
    await deleteUsers(pool, [a.id, b.id]);
    await pool.end();
  }
  done();
}
main().catch((e) => { console.error(e); process.exit(1); });

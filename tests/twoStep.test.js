// FILE: tests/twoStep.test.js
// The second step at sign-in: the codes themselves, guessing, using a code
// twice, and every way to sign in.
//
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/twoStep.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');
const { getPool } = require('../lib/db/pg');
const T = require('../lib/auth/twoStep');
const sessions = require('../lib/auth/sessions');

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const fromBase32 = (s) => Buffer.from((([...s].map((c) => ALPHABET.indexOf(c).toString(2).padStart(5, '0')).join('')).match(/.{8}/g) || []).map((b) => parseInt(b, 2)));
const wrongFor = (key) => { const near = [-2, -1, 0, 1, 2].map((d) => T.codeAt(key, T.stepAt() + d)); return ['000000', '111111', '222222', '333333', '444444', '555555'].find((c) => !near.includes(c)); };

test('codes match the published test values, and a clock 30 seconds off still works', () => {
  const secret = Buffer.from('12345678901234567890');
  // RFC 6238, appendix B (SHA-1).
  for (const [time, code] of [[59, '94287082'], [1111111109, '07081804'], [1111111111, '14050471'], [1234567890, '89005924'], [2000000000, '69279037'], [20000000000, '65353130']]) assert.equal(T.codeAt(secret, Math.floor(time / 30), 8), code);
  assert.equal(T.base32(Buffer.from('foobar')), 'MZXW6YTBOI'); // RFC 4648
  for (const [d, ok] of [[-2, false], [-1, true], [0, true], [1, true], [2, false]]) assert.equal(T.matchingStep(secret, T.codeAt(secret, 1000 + d), 0, 1000) !== null, ok, String(d));
  assert.equal(T.matchingStep(secret, T.codeAt(secret, 1000), 1000, 1000), null, 'already used');
  assert.deepEqual([T.readCode(' 123 456 '), T.readCode('abcd-efgh-2345-6723'), T.readCode('12345'), T.readCode(123456), T.readCode(null), T.readCode(['123456'])], [{ app: '123456' }, { recovery: 'ABCDEFGH23456723' }, null, null, null, null]);
});

test('the pass between the password and the code ends, cannot be changed, and is not a session', () => {
  const c = T.challengeFor('u-1');
  assert.equal(T.readChallenge(c), 'u-1');
  assert.equal(T.readChallenge(c, Date.now() + 11 * 60 * 1000), null);
  const [body, mac] = c.split('.');
  const other = Buffer.from(JSON.stringify({ u: 'u-2', x: Date.now() + 1e6 })).toString('base64url');
  for (const bad of [`${other}.${mac}`, `${body}.${mac.slice(1)}`, `${c}.x`, body, '', null, {}, tokenFor({ id: 'u-1', email: 'a@b.invalid' })]) assert.equal(T.readChallenge(bad), null);
  assert.throws(() => jwt.verify(c, process.env.JWT_SECRET));
});

test('a session is made in three places only, so a new way to sign in cannot skip the code', () => {
  const root = path.join(__dirname, '..');
  const files = ['server.js', ...fs.readdirSync(path.join(root, 'lib'), { recursive: true }).filter((f) => f.endsWith('.js')).map((f) => `lib/${f}`)];
  const found = [];
  for (const f of files) for (const line of fs.readFileSync(path.join(root, f), 'utf8').split('\n')) if (/jwt\.sign\(\{ *userId|[^n] issueWebSession\(|sessions\.createSession\(|\.\.\.issueWebSession\(/.test(line)) found.push(`${f}: ${line.trim().replace(/\{.*|\(.*/, '').trim()}`);
  assert.deepEqual(found.sort(), [
    'lib/auth/sessions.js: return jwt.sign',
    'lib/routes/authProviders.js: const s = await sessions.createSession', // from a signed-in browser
    'lib/routes/authProviders.js: res.json', // from a signed-in app
    'lib/routes/clientApi.js: const s = await sessions.createSession', // asks for the code itself
    'lib/routes/twoStep.js: res.json', // after the code
    'server.js: const preToken = jwt.sign', // refused by every page
    'server.js: const token = jwt.sign',
    'server.js: return', // finishWebSignIn
  ].sort());
});

test('guessing, using a code twice, recovery codes and changed keys', async (t) => {
  const ready = await dbReady();
  if (!ready.ok) { t.skip(ready.reason); return; }
  const pool = getPool(), [a, b] = await Promise.all(['ts-a', 'ts-b'].map((n) => createTenant(pool, n)));
  const turnOn = async (u) => {
    const key = fromBase32(await T.start(pool, u.id));
    const codes = await T.confirm(pool, u.id, T.codeAt(key, T.stepAt() - 1));
    assert.equal(codes.length, 10);
    return { key, codes };
  };
  const unlock = (u) => pool.query(`UPDATE user_two_step SET locked_until = NOW() - INTERVAL '1 second' WHERE user_id = $1`, [u.id]);
  try {
    assert.deepEqual(await T.state(pool, a.id), { on: false, since: null, left: 0 });
    await T.start(pool, a.id);
    assert.equal(await T.isOn(pool, a.id), false, 'not on before the app gave a code');
    assert.equal(await T.confirm(pool, a.id, '12'), null);
    assert.deepEqual(await T.check(pool, a.id, '123456'), { ok: false });
    const A = await turnOn(a), B = await turnOn(b);
    assert.equal(await T.start(pool, a.id), null, 'a new key cannot replace one in use');
    const stored = JSON.stringify((await pool.query(`SELECT t.*, (SELECT json_agg(c) FROM user_recovery_codes c WHERE c.user_id = t.user_id) AS codes FROM user_two_step t WHERE user_id = $1`, [a.id])).rows[0]);
    for (const s of [T.base32(A.key), A.key.toString('base64'), A.key.toString('hex'), A.codes[0], A.codes[0].replace(/-/g, '')]) assert.ok(!stored.includes(s), 'nothing readable is stored');

    // Once only, also when it is sent twenty times at the same moment.
    const code = T.codeAt(A.key, T.stepAt());
    assert.equal((await Promise.all(Array.from({ length: 20 }, () => T.check(pool, a.id, code)))).filter((r) => r.ok).length, 1);
    await pool.query(`UPDATE user_two_step SET failed = 0, locked_until = NULL WHERE user_id = $1`, [a.id]);
    assert.equal((await T.check(pool, a.id, T.codeAt(B.key, T.stepAt()))).ok, false, 'the code of someone else');
    assert.equal((await T.check(pool, a.id, B.codes[0])).ok, false);

    // Five wrong ones, all at once with more behind them, and then even the right one is refused.
    await pool.query(`UPDATE user_two_step SET failed = 0, locked_until = NULL WHERE user_id = $1`, [a.id]);
    const many = await Promise.all(Array.from({ length: 30 }, () => T.check(pool, a.id, wrongFor(A.key))));
    assert.equal(many.filter((r) => r.minutes).length, 25, 'only five were looked at');
    const right = () => T.codeAt(A.key, T.stepAt() + 1);
    assert.deepEqual(await T.check(pool, a.id, right()), { ok: false, minutes: 15 });
    assert.match(T.refusal({ minutes: 15 }), /15 minutes, or use a recovery code/);
    await unlock(a);
    for (let i = 0; i < 5; i++) assert.equal((await T.check(pool, a.id, wrongFor(A.key))).minutes, undefined);
    assert.equal((await T.check(pool, a.id, right())).minutes, 30, 'twice as long the second time');
    await pool.query(`UPDATE user_two_step SET failed = 994 WHERE user_id = $1`, [a.id]); await unlock(a);
    await T.check(pool, a.id, wrongFor(A.key));
    assert.equal((await T.check(pool, a.id, right())).minutes, 1440, 'a day at most');

    // A recovery code works during that time, once, typed in any way.
    assert.deepEqual(await T.check(pool, a.id, ` ${A.codes[0].toLowerCase().replace(/-/g, ' ')}`), { ok: true, by: 'recovery' });
    assert.equal((await T.check(pool, a.id, A.codes[0])).ok, false);
    assert.equal((await T.state(pool, a.id)).left, 9);
    assert.deepEqual(await T.check(pool, a.id, right()), { ok: true, by: 'app' });

    // The key follows a changed server secret while the old one is still known, and then no longer needs it.
    const was = process.env.JWT_SECRET, next = crypto.randomBytes(32).toString('hex');
    try {
      Object.assign(process.env, { JWT_SECRET: next, JWT_SECRET_PREVIOUS: was });
      assert.equal((await T.check(pool, b.id, T.codeAt(B.key, T.stepAt()))).ok, true);
      delete process.env.JWT_SECRET_PREVIOUS;
      assert.equal((await T.check(pool, b.id, T.codeAt(B.key, T.stepAt() + 1))).ok, true);
      process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');
      await pool.query(`UPDATE user_two_step SET last_step = 0 WHERE user_id = $1`, [b.id]);
      assert.equal((await T.check(pool, b.id, T.codeAt(B.key, T.stepAt()))).ok, false, 'a lost key lets nobody in');
      assert.equal((await T.check(pool, b.id, B.codes[1])).ok, true);
      process.env.JWT_SECRET = was;
      // A stored key moved to another account does not open there.
      await pool.query(`UPDATE user_two_step SET secret = (SELECT secret FROM user_two_step WHERE user_id = $1), last_step = 0 WHERE user_id = $2`, [a.id, b.id]);
      assert.equal((await T.check(pool, b.id, T.codeAt(A.key, T.stepAt()))).ok, false);
    } finally { process.env.JWT_SECRET = was; delete process.env.JWT_SECRET_PREVIOUS; }

    // A setup that was left lying around ends.
    await T.off(pool, b.id);
    const key = fromBase32(await T.start(pool, b.id));
    await pool.query(`UPDATE user_two_step SET started_at = NOW() - INTERVAL '31 minutes' WHERE user_id = $1`, [b.id]);
    assert.equal(await T.confirm(pool, b.id, T.codeAt(key, T.stepAt())), null);

    // Before the migration sign-in goes on; with any other database problem it stops.
    const broken = (code) => ({ query: async () => { throw Object.assign(new Error('x'), { code }); } });
    assert.equal(await T.isOn(broken('42P01'), a.id), false);
    await assert.rejects(T.isOn(broken('57P01'), a.id));

    const off = () => execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'two-step-off.js'), a.email.toUpperCase()], { env: process.env, encoding: 'utf8' });
    assert.match(off(), /is off for/);
    assert.match(off(), /was not on/);
    assert.equal(await T.isOn(pool, a.id), false);
    assert.equal((await pool.query(`SELECT 1 FROM user_recovery_codes WHERE user_id = $1`, [a.id])).rowCount, 0);
  } finally { await Promise.all([a, b].map((u) => deleteTenant(pool, u.id))); }
});

test('signing in, over HTTP', async (t) => {
  const ready = await dbReady();
  if (!ready.ok) { t.skip(ready.reason); return; }
  const pool = getPool(), PASSWORD = 'correct horse battery';
  const [a, b, google] = await Promise.all(['ts-c', 'ts-d', 'ts-e'].map((n) => createTenant(pool, n)));
  await pool.query(`UPDATE users SET password_hash = $1 WHERE id = ANY($2)`, [await bcrypt.hash(PASSWORD, 4), [a.id, b.id]]);
  const servers = [];
  const boot = async (over) => { const s = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true', ENABLE_AUTH_COOKIES: 'true', ...over }); servers.push(s); return s; };
  let srv = await boot();
  const call = async (method, url, body, token) => {
    const r = await fetch(`${srv.base}/api${url}`, { method, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body) });
    return { status: r.status, body: await r.json(), cookies: r.headers.getSetCookie() };
  };
  const login = () => call('POST', '/auth/login', { email: a.email, password: PASSWORD });
  try {
    const first = await login();
    assert.ok(first.status === 200 && first.body.token && first.cookies.length === 2);
    const me = first.body.token, other = tokenFor(b);
    const phone = await sessions.createSession(pool, a, { client: 'mobile' });
    assert.deepEqual((await call('GET', '/auth/two-step', null, me)).body, { available: true, on: false, since: null, recovery_left: 0, needs_password: true });
    assert.equal((await call('GET', '/auth/two-step')).status, 401);
    assert.equal((await call('POST', '/auth/two-step/start', { password: 'nope' }, me)).status, 400);
    const setup = (await call('POST', '/auth/two-step/start', { password: PASSWORD }, me)).body;
    assert.match(setup.link, /^otpauth:\/\/totp\/Halvor%3A[^?]+\?secret=[A-Z2-7]{32}&issuer=Halvor$/);
    const key = fromBase32(setup.key);
    assert.ok((await login()).body.token, 'half a setup asks for nothing');
    const on = await call('POST', '/auth/two-step/confirm', { code: T.codeAt(key, T.stepAt() - 1) }, me);
    assert.ok(on.body.on && on.body.recovery_codes.length === 10 && on.body.recovery_left === 10);
    assert.equal((await pool.query(`SELECT 1 FROM auth_sessions WHERE family_id = $1 AND revoked_at IS NULL`, [phone.sessionId])).rowCount, 0, 'the phone app has to sign in again');
    assert.equal((await call('POST', '/auth/two-step/start', { password: PASSWORD }, me)).status, 409);
    const codes = on.body.recovery_codes;

    // The password alone gives nothing that opens anything.
    const half = await login();
    assert.deepEqual(Object.keys(half.body).sort(), ['challenge', 'needs_code', 'success']);
    assert.deepEqual(half.cookies, []);
    assert.equal((await call('GET', '/auth/me', null, half.body.challenge)).status, 401);
    const { challenge } = half.body;
    assert.equal((await call('POST', '/auth/two-step/verify', { challenge, code: wrongFor(key) })).body.code, 'TWO_STEP_WRONG');
    const good = T.codeAt(key, T.stepAt());
    const done = await call('POST', '/auth/two-step/verify', { challenge, code: good });
    assert.ok(done.body.token && done.body.user.email === a.email && !done.body.user.password_hash && done.cookies.length === 2, JSON.stringify(done));
    assert.equal((await call('GET', '/auth/me', null, done.body.token)).body.user.id, a.id);

    // The apps: a clear answer, then the code.
    const app = (code) => call('POST', '/auth/native/login', { email: a.email, password: PASSWORD, client: 'mobile', code });
    const asked = await app();
    assert.ok(asked.status === 403 && asked.body.code === 'TWO_STEP_REQUIRED' && !asked.body.accessToken);
    const back = await app(codes[0]);
    assert.ok(back.status === 200 && back.body.accessToken);
    // A signed-in app opens its own window without asking again.
    const link = (await call('POST', '/auth/web/handoff', {}, back.body.accessToken)).body;
    assert.ok((await call('POST', '/auth/web/exchange', link)).body.token);

    // The code from a sign-up message does not go around it either.
    await require('../lib/auth/oneTimeCodes').discard(`signup:${a.id}`);
    srv = await boot({ OTP_VERIFICATION_DISABLED: 'true', FEATURE_TWO_STEP_SIGN_IN_ENABLED: 'false' });
    const pre = jwt.sign({ userId: a.id, email: a.email, preVerify: true }, process.env.JWT_SECRET, { expiresIn: '5m' });
    const viaSignup = await call('POST', '/auth/verify-otp', {}, pre);
    assert.ok(viaSignup.body.needs_code && !viaSignup.body.token);
    // The flag stops new people. It opens no account that has the code on.
    assert.ok((await login()).body.needs_code);
    assert.equal((await call('GET', '/auth/two-step', null, other)).body.available, false);
    assert.equal((await call('POST', '/auth/two-step/start', { password: PASSWORD }, other)).status, 503);

    // A lender can ask it of everyone.
    srv = await boot();
    const inv = (method, url, body, token) => call(method, `/model-inventory${url}`, body, token);
    assert.equal((await inv('PUT', '/team/two-step', { on: true }, other)).status, 400, 'not before their own is on');
    await pool.query(`INSERT INTO mi_members (member_id, user_id, access) VALUES ($1, $2, 'Editor')`, [b.id, a.id]);
    assert.equal((await inv('PUT', '/team/two-step', { on: true }, other)).status, 403, 'only an Admin');
    assert.equal((await inv('GET', '', null, other)).status, 200);
    const team = (await inv('PUT', '/team/two-step', { on: true }, me)).body;
    assert.ok(team.two_step && team.owner_code_on && team.members[0].code_on === false && team.log[0].detail.did === 'sign-in code needed from everyone');
    for (const [m, u] of [['GET', ''], ['GET', '/team'], ['POST', '/models'], ['POST', '/handover/copy']]) assert.equal((await inv(m, u, m === 'POST' ? {} : null, other)).body.code, 'NEEDS_TWO_STEP', u);
    const theirs = fromBase32((await call('POST', '/auth/two-step/start', { password: PASSWORD }, other)).body.key);
    assert.equal((await call('POST', '/auth/two-step/confirm', { code: T.codeAt(theirs, T.stepAt()) }, other)).status, 200);
    assert.equal((await inv('GET', '', null, other)).status, 200);
    assert.equal((await inv('PUT', '/team/two-step', { on: false }, me)).body.two_step, false);

    // New recovery codes end the old ones. Turning it off needs both the password and a code.
    const fresh = (await call('POST', '/auth/two-step/recovery-codes', { code: codes[1] }, me)).body.recovery_codes;
    assert.equal(fresh.length, 10);
    assert.equal((await call('POST', '/auth/two-step/off', { password: PASSWORD, code: codes[2] }, me)).status, 400);
    assert.equal((await call('POST', '/auth/two-step/off', { password: 'nope', code: fresh[0] }, me)).status, 400);
    assert.equal((await call('POST', '/auth/two-step/off', { password: PASSWORD, code: fresh[0] }, me)).body.on, false);
    assert.ok((await login()).body.token);
    // Someone without a password is not asked for one.
    assert.equal((await call('GET', '/auth/two-step', null, tokenFor(google))).body.needs_password, false);
    assert.equal((await call('POST', '/auth/two-step/start', {}, tokenFor(google))).status, 200);
  } finally { for (const s of servers) await s.stop(); await Promise.all([a, b, google].map((u) => deleteTenant(pool, u.id))); }
});

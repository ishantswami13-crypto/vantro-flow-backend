'use strict';
// lib/auth/twoStep.js — the second step at sign-in: a 6-digit code from an
// authenticator app (TOTP, RFC 6238), or a one-time recovery code. It needs no
// internet, no SMS and no email, so it also works in the offline build.
//
// - The app's secret is stored encrypted. The key comes from TWO_STEP_SECRET,
//   or from the JWT secret when that is not set. A code from the app can only
//   be checked while one of the keys it may have been stored with is there.
// - A code works once. After five wrong codes the account's codes are refused
//   for 15 minutes, then 30, and so on up to a day, whatever address they come
//   from. A recovery code is too long to guess, so it works during that time.
// - Before migration 087 is applied nobody can have it on, so sign-in goes on
//   as before. Any other database error stops the sign-in.

const crypto = require('crypto');

const STEP_SECONDS = 30, DIGITS = 6;
const WRONG_BEFORE_LOCK = 5;
const RECOVERY_CODES = 10;
const CHALLENGE_MS = 10 * 60 * 1000;
const SETUP_MINUTES = 30;
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

// ---- codes ---------------------------------------------------------------
function base32(buf) {
  let bits = '', out = '';
  for (const b of buf) bits += b.toString(2).padStart(8, '0');
  for (let i = 0; i < bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)];
  return out;
}

/** The code for one 30-second step (RFC 4226 and 6238, SHA-1, as every authenticator app uses). */
function codeAt(secret, step, digits = DIGITS) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = crypto.createHmac('sha1', secret).update(counter).digest();
  const at = mac[mac.length - 1] & 15;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 10 ** digits).padStart(digits, '0');
}
const stepAt = (ms = Date.now()) => Math.floor(ms / 1000 / STEP_SECONDS);
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** The step whose code this is: now, or one either side for a clock that is a little off. */
function matchingStep(secret, code, after = 0, now = stepAt()) {
  for (const step of [now, now - 1, now + 1]) if (step > after && same(codeAt(secret, step), code)) return step;
  return null;
}

/** What someone typed: { app } for a 6-digit code, { recovery } for a recovery code, or null. */
function readCode(v) {
  const s = typeof v === 'string' ? v.replace(/[\s-]/g, '').toUpperCase() : '';
  if (/^\d{6}$/.test(s)) return { app: s };
  return /^[A-Z2-7]{16}$/.test(s) ? { recovery: s } : null;
}
const hashOf = (code) => crypto.createHash('sha256').update(code).digest('hex');

// ---- keys ----------------------------------------------------------------
const env = (name) => process.env[name] || null;
/** The secrets it may have been stored with, the one to store with first. */
const secrets = () => [...new Set(['TWO_STEP_SECRET', 'JWT_SECRET_CURRENT', 'JWT_SECRET', 'JWT_SECRET_PREVIOUS'].map(env).filter(Boolean))];
const keyFrom = (secret, use) => Buffer.from(crypto.hkdfSync('sha256', secret, '', `halvor two-step ${use}`, 32));

function seal(userId, secret) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', keyFrom(secrets()[0], 'store'), iv);
  // Bound to the account, so a line copied to another account does not open.
  c.setAAD(Buffer.from(String(userId)));
  const data = Buffer.concat([c.update(secret), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), data]).toString('base64');
}
function open(userId, stored) {
  const raw = Buffer.from(stored, 'base64');
  for (const s of secrets()) {
    try {
      const d = crypto.createDecipheriv('aes-256-gcm', keyFrom(s, 'store'), raw.subarray(0, 12), { authTagLength: 16 });
      d.setAAD(Buffer.from(String(userId)));
      d.setAuthTag(raw.subarray(12, 28));
      return Buffer.concat([d.update(raw.subarray(28)), d.final()]);
    } catch { /* stored with another key */ }
  }
  return null;
}

// ---- between the password and the code -----------------------------------
// Says "this person got the first step right" for ten minutes. It is not a
// session: it has its own form and its own key, so nothing else accepts it.
const sign = (body, secret) => crypto.createHmac('sha256', keyFrom(secret, 'challenge')).update(body).digest('base64url');
function challengeFor(userId, now = Date.now()) {
  const body = Buffer.from(JSON.stringify({ u: userId, x: now + CHALLENGE_MS })).toString('base64url');
  return `${body}.${sign(body, secrets()[0])}`;
}
function readChallenge(v, now = Date.now()) {
  const [body, mac, more] = typeof v === 'string' ? v.split('.') : [];
  if (!body || !mac || more !== undefined || !secrets().some((s) => same(sign(body, s), mac))) return null;
  try { const { u, x } = JSON.parse(Buffer.from(body, 'base64url').toString()); return x > now ? u : null; } catch { return null; }
}

// ---- the account ---------------------------------------------------------
const missing = (err) => err.code === '42P01';

/** { on, since, left } for one account, or null when migration 087 is not applied. */
async function state(db, userId) {
  try {
    const r = (await db.query(
      `SELECT t.confirmed_at, (SELECT count(*)::int FROM user_recovery_codes c WHERE c.user_id = t.user_id AND c.used_at IS NULL) AS codes_left
         FROM user_two_step t WHERE t.user_id = $1`, [userId])).rows[0];
    return { on: !!r?.confirmed_at, since: r?.confirmed_at || null, left: r?.confirmed_at ? r.codes_left : 0 };
  } catch (err) { if (missing(err)) return null; throw err; }
}
const isOn = async (db, userId) => !!(await state(db, userId))?.on;

/** A new secret, not in use until confirm(). Null when it is on already. */
async function start(db, userId) {
  const secret = crypto.randomBytes(20);
  const r = await db.query(
    `INSERT INTO user_two_step (user_id, secret) VALUES ($1, $2)
     ON CONFLICT (user_id) DO UPDATE SET secret = EXCLUDED.secret, started_at = NOW(), last_step = 0, failed = 0, locked_until = NULL
       WHERE user_two_step.confirmed_at IS NULL`, [userId, seal(userId, secret)]);
  return r.rowCount ? base32(secret) : null;
}

async function newRecoveryCodes(db, userId) {
  const codes = Array.from({ length: RECOVERY_CODES }, () => base32(crypto.randomBytes(10)));
  await db.query(`DELETE FROM user_recovery_codes WHERE user_id = $1`, [userId]);
  await db.query(`INSERT INTO user_recovery_codes (user_id, code_hash) SELECT $1, unnest($2::text[])`, [userId, codes.map(hashOf)]);
  return codes.map((c) => c.match(/.{4}/g).join('-'));
}

async function inTransaction(pool, fn) {
  const client = await pool.connect();
  try { await client.query('BEGIN'); const out = await fn(client); await client.query('COMMIT'); return out; } catch (err) { await client.query('ROLLBACK').catch(() => {}); throw err; } finally { client.release(); }
}

/** Turns it on once the app gives the right code. Returns the recovery codes, or null for a wrong code. */
const confirm = (pool, userId, typed) => inTransaction(pool, async (db) => {
  const row = (await db.query(`SELECT secret FROM user_two_step WHERE user_id = $1 AND confirmed_at IS NULL AND started_at > NOW() - make_interval(mins => $2) FOR UPDATE`, [userId, SETUP_MINUTES])).rows[0];
  const secret = row && open(userId, row.secret), code = readCode(typed)?.app;
  const step = secret && code ? matchingStep(secret, code) : null;
  if (!step) return null;
  await db.query(`UPDATE user_two_step SET confirmed_at = NOW(), last_step = $2 WHERE user_id = $1`, [userId, step]);
  return newRecoveryCodes(db, userId);
});

/**
 * Checks and uses up one code. { ok: true, by: 'app' | 'recovery' } or
 * { ok: false, minutes } where minutes is set while codes are refused.
 */
async function check(db, userId, typed) {
  const code = readCode(typed);
  if (code?.recovery) {
    const hit = await db.query(
      `UPDATE user_recovery_codes c SET used_at = NOW() FROM user_two_step t
        WHERE c.user_id = $1 AND c.code_hash = $2 AND c.used_at IS NULL AND t.user_id = c.user_id AND t.confirmed_at IS NOT NULL`, [userId, hashOf(code.recovery)]);
    if (!hit.rowCount) return { ok: false };
    await db.query(`UPDATE user_two_step SET failed = 0, locked_until = NULL WHERE user_id = $1`, [userId]);
    return { ok: true, by: 'recovery' };
  }
  if (!code) return { ok: false };
  // The try is counted before the code is looked at, so many at once cannot slip past the limit.
  const row = (await db.query(
    `UPDATE user_two_step SET failed = failed + 1,
            locked_until = CASE WHEN (failed + 1) % $2 = 0 THEN NOW() + LEAST(15 * power(2, LEAST((failed + 1) / $2 - 1, 7)), 1440) * INTERVAL '1 minute' ELSE NULL END
      WHERE user_id = $1 AND confirmed_at IS NOT NULL AND (locked_until IS NULL OR locked_until <= NOW())
      RETURNING secret, last_step::int AS last_step`, [userId, WRONG_BEFORE_LOCK])).rows[0];
  if (!row) {
    const wait = (await db.query(`SELECT ceil(extract(epoch FROM locked_until - NOW()) / 60)::int AS minutes FROM user_two_step WHERE user_id = $1 AND locked_until > NOW()`, [userId])).rows[0];
    return { ok: false, ...(wait && { minutes: wait.minutes }) };
  }
  const secret = open(userId, row.secret);
  if (!secret) console.error('[two-step] A stored secret cannot be opened. Was TWO_STEP_SECRET or the JWT secret changed? Recovery codes still work.');
  const step = secret && matchingStep(secret, code.app, row.last_step);
  if (!step) return { ok: false };
  // Stored again with today's key, so an old one can be retired.
  const used = await db.query(`UPDATE user_two_step SET last_step = $2, failed = 0, locked_until = NULL, secret = $3 WHERE user_id = $1 AND last_step < $2`, [userId, step, seal(userId, secret)]);
  return used.rowCount ? { ok: true, by: 'app' } : { ok: false };
}

/** The sentence for a refused code. */
const refusal = (r) => (r.minutes
  ? `Too many wrong codes. Try again in ${r.minutes} ${r.minutes === 1 ? 'minute' : 'minutes'}, or use a recovery code.`
  : 'That code is wrong or was already used. Wait for the next one in the app and try again.');

const off = (pool, userId) => inTransaction(pool, async (db) => {
  await db.query(`DELETE FROM user_recovery_codes WHERE user_id = $1`, [userId]);
  return (await db.query(`DELETE FROM user_two_step WHERE user_id = $1`, [userId])).rowCount > 0;
});

module.exports = { base32, codeAt, stepAt, matchingStep, readCode, challengeFor, readChallenge, state, isOn, start, confirm, check, refusal, off, inTransaction, newRecoveryCodes };

'use strict';
// lib/routes/twoStep.js — the second step at sign-in (lib/auth/twoStep.js).
//
//   POST /api/auth/two-step/verify          { challenge, code } -> web session
//   GET  /api/auth/two-step          (auth) is it on, since when, recovery codes left
//   POST /api/auth/two-step/start    (auth) { password }        -> the key for the app
//   POST /api/auth/two-step/confirm  (auth) { code }            -> on, and the recovery codes, once
//   POST /api/auth/two-step/recovery-codes (auth) { code }      -> new recovery codes; the old ones stop
//   POST /api/auth/two-step/off      (auth) { password, code }
//
// Turning it on can be switched off for everyone with its flag. An account that
// has it on is always asked for a code, whatever the flag says.

const express = require('express');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const { guardRouter } = require('./guardAsync');
const twoStep = require('../auth/twoStep');
const sessions = require('../auth/sessions');
const { signInLog } = require('../auth/signInLog');

const WRONG = 'TWO_STEP_WRONG';

function twoStepRouter({ pool, authMiddleware, issueWebSession, isEnabled, track = () => {} }) {
  const router = guardRouter(express.Router());
  const limiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many sign-in attempts. Try again in a few minutes.' } });
  const me = (req) => req.user.userId || req.user.id;
  // 400, not 401: these people are signed in, and a 401 would sign them out.
  const refuse = (res, error, code) => res.status(400).json({ error, ...(code && { code }) });

  router.post('/auth/two-step/verify', limiter, async (req, res) => {
    const userId = twoStep.readChallenge(req.body?.challenge);
    if (!userId) return res.status(401).json({ error: 'This took too long. Sign in again.', code: 'TWO_STEP_EXPIRED' });
    const r = await twoStep.check(pool, userId, req.body?.code);
    if (!r.ok) { await signInLog(pool, req, 'wrong_code', { id: userId }); return res.status(401).json({ error: twoStep.refusal(r), code: WRONG }); }
    const user = (await pool.query('SELECT id, email, phone, business_name, owner_name, plan, created_at FROM users WHERE id = $1', [userId])).rows[0];
    if (!user) return res.status(401).json({ error: 'Sign in again.', code: 'TWO_STEP_EXPIRED' });
    track('auth.two_step', { req, userId, props: { outcome: r.by } });
    res.json({ success: true, ...(await issueWebSession(res, user)), user });
  });

  const passwordHash = async (userId) => (await pool.query('SELECT password_hash FROM users WHERE id = $1', [userId])).rows[0]?.password_hash || null;
  // Someone who only signs in with Google, Apple or a phone has no password to give.
  const passwordOk = async (userId, given) => { const h = await passwordHash(userId); return !h || (typeof given === 'string' && await bcrypt.compare(given, h)); };
  const status = async (userId) => {
    const s = await twoStep.state(pool, userId);
    return { available: !!s && isEnabled('two_step_sign_in_enabled'), on: !!s?.on, since: s?.since || null, recovery_left: s?.left || 0, needs_password: !!(await passwordHash(userId)) };
  };

  router.get('/auth/two-step', authMiddleware, async (req, res) => { res.json(await status(me(req))); });

  router.post('/auth/two-step/start', authMiddleware, async (req, res) => {
    const userId = me(req), now = await status(userId);
    if (now.on) return res.status(409).json({ error: 'It is already on.' });
    if (!now.available) return res.status(503).json({ error: 'The sign-in code is not switched on for this server yet.', code: 'TWO_STEP_UNAVAILABLE' });
    if (!(await passwordOk(userId, req.body?.password))) return refuse(res, 'The password is not correct.');
    const key = await twoStep.start(pool, userId);
    if (!key) return res.status(409).json({ error: 'It is already on.' });
    const { email } = (await pool.query('SELECT email FROM users WHERE id = $1', [userId])).rows[0];
    res.json({ key, link: `otpauth://totp/${encodeURIComponent(`Halvor:${email}`)}?secret=${key}&issuer=Halvor` });
  });

  router.post('/auth/two-step/confirm', authMiddleware, async (req, res) => {
    const userId = me(req);
    const recovery_codes = await twoStep.confirm(pool, userId, req.body?.code);
    if (!recovery_codes) return refuse(res, 'That code is not right. Check that the phone shows the right time, then try the newest code. After 30 minutes, start again.', WRONG);
    // Apps and browsers that signed in with only a password have to sign in again.
    await sessions.revokeAll(pool, userId, req.user.sid || null);
    await signInLog(pool, req, 'code_on', { id: userId });
    track('auth.two_step_on', { req, userId });
    res.json({ ...(await status(userId)), recovery_codes });
  });

  router.post('/auth/two-step/recovery-codes', authMiddleware, async (req, res) => {
    const userId = me(req), r = await twoStep.check(pool, userId, req.body?.code);
    if (!r.ok) return refuse(res, twoStep.refusal(r), WRONG);
    const recovery_codes = await twoStep.inTransaction(pool, (db) => twoStep.newRecoveryCodes(db, userId));
    res.json({ ...(await status(userId)), recovery_codes });
  });

  router.post('/auth/two-step/off', authMiddleware, async (req, res) => {
    const userId = me(req);
    if (!(await passwordOk(userId, req.body?.password))) return refuse(res, 'The password is not correct.');
    const r = await twoStep.check(pool, userId, req.body?.code);
    if (!r.ok) return refuse(res, twoStep.refusal(r), WRONG);
    await twoStep.off(pool, userId);
    await signInLog(pool, req, 'code_off', { id: userId });
    track('auth.two_step_off', { req, userId });
    res.json(await status(userId));
  });

  return router;
}

module.exports = { twoStepRouter };

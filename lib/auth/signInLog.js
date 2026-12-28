'use strict';
// lib/auth/signInLog.js — who signed in, from where, and which failed. An Admin
// reads it on the Team page. Writing a line never stops a person from signing
// in: if the table is not there yet, or the database is busy, the error is
// logged and the request goes on.

const clip = (v, n) => (v ? String(v).replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, n) : null);
/** "Chrome on Windows": enough to know a strange device, and no more. */
function deviceOf(agent) {
  const a = String(agent || '');
  if (!a) return null;
  const browser = (/Edg\//.test(a) && 'Edge') || (/OPR\//.test(a) && 'Opera') || (/Firefox\//.test(a) && 'Firefox') || (/Chrome\//.test(a) && 'Chrome') || (/Safari\//.test(a) && 'Safari') || 'Another program';
  const system = (/Windows/.test(a) && 'Windows') || (/Android/.test(a) && 'Android') || (/iPhone|iPad/.test(a) && 'iPhone or iPad') || (/Mac OS X/.test(a) && 'Mac') || (/Linux/.test(a) && 'Linux') || null;
  return system ? `${browser} on ${system}` : browser;
}

/** what: see migration 115. who: { id, tenant }. Without a tenant it is the team the person belongs to, or the person's own inventory. */
async function signInLog(pool, req, what, who = {}, detail = null) {
  if (!who.id) return; // no such account: nobody's log, and the address typed may be a password in the wrong box
  try {
    await pool.query(
      `INSERT INTO mi_sign_log (user_id, person_id, email, what, detail, ip, device)
       SELECT COALESCE($2::uuid, (SELECT m.user_id FROM mi_members m WHERE m.member_id = u.id), u.id), u.id, lower(u.email), $3, $4, $5, $6 FROM users u WHERE u.id = $1::uuid`,
      [who.id, who.tenant || null, what, clip(detail, 300), clip(req?.ip, 64), deviceOf(req?.headers?.['user-agent'])]);
  } catch (err) {
    if (err.code !== '42P01') console.error('[sign-in log]', err.code || err.message);
  }
}

/** Too many wrong tries: one line for the account that was tried, if there is one. */
async function signInLockout(pool, req, email) {
  if (typeof email !== 'string' || !email.trim()) return;
  try {
    const { rows } = await pool.query('SELECT id FROM users WHERE lower(email) = lower($1) LIMIT 1', [email.trim().slice(0, 320)]);
    await signInLog(pool, req, 'wrong_password', { id: rows[0]?.id }, 'Locked for up to 15 minutes after too many tries');
  } catch (err) { console.error('[sign-in log]', err.code || err.message); }
}

module.exports = { signInLockout, signInLog, deviceOf };

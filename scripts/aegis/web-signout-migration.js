#!/usr/bin/env node
'use strict';
// Project Aegis: one-time sign-out of every WEB session, for the move to
// cookie-only sessions through the same-origin web proxy.
//
// Ends: every open web_sessions row, and every older web token without a row
// (users.sessions_valid_after = cut-off). Running servers notice within
// 15 seconds (lib/auth/webSessions.js cache).
// Does NOT touch: native/desktop app sessions (auth_sessions), connector and
// OAuth tokens, API keys, provider credentials, push devices.
//
// Dry run by default (read-only transaction, counts only).
//   node scripts/aegis/web-signout-migration.js                       # counts
//   node scripts/aegis/web-signout-migration.js --apply --i-have-approval
// Production use needs separate founder authorization (see
// docs/security/project-aegis/SESSION_MIGRATION.md).

const { Client } = require('pg');

async function run({ connectionString, apply = false, log = console.log } = {}) {
  if (!connectionString) throw new Error('DATABASE_URL is required');
  const ssl = /sslmode=disable/.test(connectionString) || /@(127\.0\.0\.1|localhost)[:/]/.test(connectionString) ? false : { rejectUnauthorized: true };
  const client = new Client({ connectionString, ssl, application_name: 'aegis-web-signout' });
  await client.connect();
  try {
    await client.query(apply ? 'BEGIN' : 'BEGIN READ ONLY');
    await client.query("SET LOCAL statement_timeout = '60s'");
    await client.query("SET LOCAL lock_timeout = '5s'");
    const before = (await client.query(`SELECT
        (SELECT count(*) FROM web_sessions WHERE revoked_at IS NULL AND expires_at > now())::int AS open_web_sessions,
        (SELECT count(DISTINCT user_id) FROM web_sessions WHERE revoked_at IS NULL AND expires_at > now())::int AS users_with_web_sessions,
        (SELECT count(*) FROM users)::int AS users_total`)).rows[0];
    log(`[web-signout] ${apply ? 'APPLY' : 'dry run'}: ${before.open_web_sessions} open web sessions across ${before.users_with_web_sessions} accounts; ${before.users_total} accounts get the cut-off`);
    if (!apply) { await client.query('ROLLBACK'); return { applied: false, ...before }; }
    const cutoff = (await client.query('SELECT now() AS t')).rows[0].t;
    const revoked = await client.query('UPDATE web_sessions SET revoked_at = $1 WHERE revoked_at IS NULL', [cutoff]);
    const users = await client.query('UPDATE users SET sessions_valid_after = $1 WHERE sessions_valid_after IS NULL OR sessions_valid_after < $1', [cutoff]);
    await client.query('COMMIT');
    log(`[web-signout] done: ${revoked.rowCount} web sessions ended, cut-off set on ${users.rowCount} accounts at ${cutoff.toISOString()}`);
    return { applied: true, cutoff, revokedWebSessions: revoked.rowCount, usersCutOff: users.rowCount, ...before };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  if (apply && !args.includes('--i-have-approval')) {
    console.error('[web-signout] --apply needs --i-have-approval (founder authorization). Nothing changed.');
    process.exit(2);
  }
  require('dotenv').config();
  run({ connectionString: process.env.DATABASE_URL, apply })
    .catch((err) => { console.error('[web-signout] failed, nothing changed:', err.code || err.message); process.exit(1); });
}

module.exports = { run };

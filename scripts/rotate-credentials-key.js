#!/usr/bin/env node
'use strict';
// scripts/rotate-credentials-key.js — re-encrypt every stored credential under
// the current OUTBOUND_CREDENTIALS_KEY.
//
// Procedure:
//   1. Generate a new key: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
//   2. In the server environment set OUTBOUND_CREDENTIALS_KEY=<new> and
//      OUTBOUND_CREDENTIALS_KEY_PREVIOUS=<old>, and deploy. Old values still
//      decrypt (credentials.js tries the previous key second).
//   3. Run: DATABASE_URL=... OUTBOUND_CREDENTIALS_KEY=<new> OUTBOUND_CREDENTIALS_KEY_PREVIOUS=<old> \
//        node scripts/rotate-credentials-key.js            (dry run: counts only)
//        node scripts/rotate-credentials-key.js --apply    (re-encrypts)
//   4. Run scripts/seal-provider-secrets.js for the sealed provider secrets.
//   5. When both report 0 values on the previous key (safeToRemovePreviousKey), remove
//      OUTBOUND_CREDENTIALS_KEY_PREVIOUS and deploy.
//
// It never prints a decrypted value. Values no key can open are counted and
// left alone (they were already unusable).

require('dotenv').config();
const creds = require('../lib/domain/outbound/credentials');
const { getPool } = require('../lib/db/pg');

// Every column holding a v1 value (lib/domain/outbound/credentials.js), with
// the key that identifies its row. Sealed provider secrets (users.*) rotate
// with scripts/seal-provider-secrets.js instead.
const COLUMNS = [
  { table: 'outbound_provider_accounts', column: 'credentials_enc', pk: 'id' },
  { table: 'starlane_connections', column: 'secret_enc', pk: 'id' },
  { table: 'app_connector_accounts', column: 'credentials_enc', pk: 'id' },
  { table: 'platform_app_connections', column: 'credentials_enc', pk: 'id' },
  { table: 'platform_oauth_states', column: 'code_verifier_enc', pk: 'state_hash' },
  // Aegis IV: these four were missing. Rotating and then removing the previous
  // key would have made every MFA secret, SSO client secret and feed secret
  // unreadable (users locked out of two-step sign-in, SSO broken).
  { table: 'user_mfa', column: 'secret_enc', pk: 'user_id' },
  { table: 'user_mfa', column: 'pending_secret_enc', pk: 'user_id' },
  { table: 'platform_sso_connections', column: 'client_secret_enc', pk: 'organization_id' },
  { table: 'data_feeds', column: 'secret_enc', pk: 'id' },
];

/** Encrypted columns in the schema (named *_enc) that this script does not cover. */
async function uncoveredColumns(pool) {
  const { rows } = await pool.query(`SELECT table_name, column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND column_name LIKE '%\\_enc' ESCAPE '\\' ORDER BY 1, 2`);
  const known = new Set(COLUMNS.map((c) => `${c.table}.${c.column}`));
  return rows.map((r) => `${r.table_name}.${r.column_name}`).filter((k) => !known.has(k));
}

async function rotate(pool, { apply = false } = {}) {
  if (!creds.available()) throw new Error('OUTBOUND_CREDENTIALS_KEY is not set or not 32 bytes');
  // A rotation that skips a column strands its values on the previous key;
  // refuse to run at all rather than report a partial rotation as done.
  const missing = await uncoveredColumns(pool);
  if (missing.length) throw new Error(`encrypted columns not covered by this script: ${missing.join(', ')}`);
  const report = [];
  for (const { table, column, pk } of COLUMNS) {
    const exists = await pool.query('SELECT to_regclass($1) AS t', [`public.${table}`]);
    if (!exists.rows[0].t) { report.push({ table, column, skipped: 'table not present' }); continue; }
    const { rows } = await pool.query(`SELECT ${pk} AS k, ${column} AS v FROM ${table} WHERE ${column} IS NOT NULL`);
    const counts = { current: 0, previous: 0, unreadable: 0, reencrypted: 0 };
    for (const r of rows) {
      const status = creds.keyStatus(r.v);
      counts[status] += 1;
      if (status === 'previous' && apply) {
        const value = creds.decrypt(r.v);
        const next = creds.encrypt(value);
        // Verify before writing; compare-and-swap so a concurrent change wins.
        if (JSON.stringify(creds.decrypt(next)) !== JSON.stringify(value)) throw new Error(`verification failed for ${table}.${column}`);
        const u = await pool.query(`UPDATE ${table} SET ${column} = $2 WHERE ${pk} = $1 AND ${column} = $3`, [r.k, next, r.v]);
        counts.reencrypted += u.rowCount;
      }
    }
    report.push({ table, column, ...counts });
  }
  const remaining = report.reduce((n, r) => n + (r.previous || 0) - (r.reencrypted || 0), 0);
  // Values no key opens were already unusable; they do not block removal.
  return { report, previousRemaining: remaining, safeToRemovePreviousKey: remaining === 0 };
}

if (require.main === module) {
  const apply = process.argv.includes('--apply');
  const pool = getPool();
  rotate(pool, { apply })
    .then((out) => {
      console.log(JSON.stringify({ mode: apply ? 'apply' : 'dry-run', ...out }, null, 2));
      return pool.end();
    })
    .catch((err) => { console.error(`FAILED ${err.message}`); process.exit(1); });
}

module.exports = { rotate, uncoveredColumns, COLUMNS };

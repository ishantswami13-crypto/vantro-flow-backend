#!/usr/bin/env node
'use strict';
// scripts/seal-provider-secrets.js — re-seal per-business provider secrets
// (Project Aegis migration engine, smallest version).
//
//   node scripts/seal-provider-secrets.js                 dry run: counts only
//   node scripts/seal-provider-secrets.js --apply --i-have-approval [--limit N] [--users id1,id2]
//
// For each users row and each column in providerSecrets.COLUMNS:
//   plaintext            -> sealed under the current key
//   sealed, previous key -> re-sealed under the current key (rotation)
//   sealed, current key  -> left alone
//   sealed, unopenable   -> left alone and reported (never overwritten)
// Every write is verified before it is made (the new value must open to the
// same secret) and is a compare-and-swap on the old value, so a concurrent
// settings change wins and the job can be stopped and re-run at any point
// (it is resumable by construction: done rows are skipped). No secret or
// ciphertext is printed.
//
// Running --apply on real customer data needs the founder's approval
// (Project Aegis directive §14, §36). Keep OUTBOUND_CREDENTIALS_KEY_PREVIOUS
// set until a dry run reports zero "previous" values.

const { Client } = require('pg');
const providerSecrets = require('../lib/security/providerSecrets');
const sealed = require('../lib/security/crypto/sealed');

function classify(userId, column, value, env) {
  if (value === null || value === undefined || value === '') return 'empty';
  if (!sealed.isSealed(value)) return 'plaintext';
  try {
    return sealed.open(value, { purpose: 'provider-secret', tenant: String(userId), field: column }, { env }).current ? 'current' : 'previous';
  } catch {
    return 'unreadable';
  }
}

async function run({ connectionString = process.env.DATABASE_URL, apply = false, limit = Infinity, userIds = null, env = process.env, log = console.log } = {}) {
  if (!sealed.keyring(env).currentId) throw new Error('OUTBOUND_CREDENTIALS_KEY is not set or malformed; nothing can be sealed.');
  // Stage D only follows stage C: sealing existing rows while a release that
  // cannot read sealed values might still be rolled back to would break it.
  if (apply && providerSecrets.writeFormat(env) !== 'sealed') throw new Error('PROVIDER_SECRETS_WRITE_FORMAT is not "sealed" (stage C) on this environment; re-sealing existing rows is refused.');
  const db = new Client({ connectionString, application_name: 'aegis-seal-provider-secrets' });
  await db.connect();
  // Bounded waits: never hold a long lock on users, never run unbounded.
  await db.query("SET statement_timeout = '30s'");
  await db.query("SET lock_timeout = '2s'");
  if (!apply) await db.query('SET default_transaction_read_only = on');
  const counts = { rows: 0, empty: 0, plaintext: 0, previous: 0, current: 0, unreadable: 0, written: 0, skippedChanged: 0 };
  try {
    const cols = providerSecrets.COLUMNS;
    const present = (await db.query(
      `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'users' AND column_name = ANY($1::text[])`, [cols])).rows.map((r) => r.column_name);
    if (!present.length) { log('No provider secret columns on users; nothing to do.'); return counts; }
    const where = present.map((c) => `${c} IS NOT NULL AND ${c} <> ''`).join(' OR ');
    // userIds: a canary subset (e.g. Starlane's own test businesses) before everyone.
    const { rows } = await db.query(`SELECT id, ${present.join(', ')} FROM users WHERE (${where})${userIds ? ' AND id = ANY($1::uuid[])' : ''} ORDER BY id`, userIds ? [userIds] : []);
    for (const row of rows) {
      counts.rows++;
      for (const col of present) {
        const kind = classify(row.id, col, row[col], env);
        counts[kind]++;
        if (!apply || (kind !== 'plaintext' && kind !== 'previous') || counts.written >= limit) continue;
        const secret = providerSecrets.openFor(row.id, col, row[col], { env, log: { warn() {} } });
        const next = providerSecrets.sealFor(row.id, col, secret, { env });
        if (providerSecrets.openFor(row.id, col, next, { env, log: { warn() {} } }) !== secret) throw new Error(`verification failed for a ${col} value; stopped before writing it`);
        const u = await db.query(`UPDATE users SET ${col} = $3 WHERE id = $1 AND ${col} = $2`, [row.id, row[col], next]);
        if (u.rowCount === 1) counts.written++; else counts.skippedChanged++;
      }
    }
  } finally {
    await db.end();
  }
  log(`${apply ? 'Applied' : 'Dry run'}: ${JSON.stringify(counts)}`);
  return counts;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  if (apply && !args.includes('--i-have-approval')) {
    console.error('Refusing to write: re-sealing customer secrets needs explicit approval. Add --i-have-approval once it is given.');
    process.exit(2);
  }
  const li = args.indexOf('--limit');
  const ui = args.indexOf('--users');
  run({ apply, limit: li >= 0 ? Number(args[li + 1]) : Infinity, userIds: ui >= 0 ? String(args[ui + 1]).split(',') : null })
    .then((c) => process.exit(c.unreadable ? 1 : 0))
    .catch((e) => { console.error(e.message); process.exit(1); });
}

module.exports = { run, classify };

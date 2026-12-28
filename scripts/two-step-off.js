'use strict';
// scripts/two-step-off.js — for someone who lost both their phone and their
// recovery codes. Turns the sign-in code off for one account, so that they can
// sign in with their password and set it up again. Make sure it is really them
// first: call them on a number you already had.
//
//   DATABASE_URL=… node scripts/two-step-off.js person@lender.example

require('dotenv').config();
const { getPool } = require('../lib/db/pg');
const twoStep = require('../lib/auth/twoStep');
const { signInLog } = require('../lib/auth/signInLog');

async function main() {
  const email = String(process.argv[2] || '').trim();
  if (!email) throw new Error('Give the email address of the account.');
  const pool = getPool();
  const { rows } = await pool.query('SELECT id, email FROM users WHERE lower(email) = lower($1)', [email]);
  if (rows.length !== 1) throw new Error(rows.length ? 'More than one account has that email address.' : 'No account has that email address.');
  const off = await twoStep.off(pool, rows[0].id);
  if (off) await signInLog(pool, null, 'code_off', { id: rows[0].id }, 'With a command on the server');
  console.log(off ? `The sign-in code is off for ${rows[0].email}.` : `The sign-in code was not on for ${rows[0].email}.`);
}
main().then(() => process.exit(0), (e) => { console.error(e.message); process.exit(1); });

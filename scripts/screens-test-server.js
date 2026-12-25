'use strict';
// scripts/screens-test-server.js — the backend for the frontend's screen tests
// (`npm run test:screens` there). It makes fresh accounts in a test database on
// this machine and starts the server on port 3001 with the model inventory on.
//
//   DATABASE_URL=postgres://…@127.0.0.1/test SCREENS_USERS=a@example.invalid SCREENS_PASSWORD=… node scripts/screens-test-server.js

const { assertTestDatabase } = require('../lib/db/testDatabaseGuard');

const url = process.env.DATABASE_URL || '';
assertTestDatabase(url);
const host = (() => { try { return new URL(url).hostname; } catch { return ''; } })();
if (!['localhost', '127.0.0.1', '[::1]'].includes(host)) throw new Error('DATABASE_URL must name a test database on this machine.');
const users = (process.env.SCREENS_USERS || '').split(',').filter(Boolean), password = process.env.SCREENS_PASSWORD;
if (!users.length || !password) throw new Error('Set SCREENS_USERS and SCREENS_PASSWORD.');
// A reserved ending that no real person can have, because the old account is deleted.
if (!users.every((u) => u.endsWith('@example.invalid'))) throw new Error('Every account must end in @example.invalid.');

Object.assign(process.env, {
  PORT: '3001', NODE_ENV: 'development', FRONTEND_URL: 'http://localhost:3000', FEATURE_MODEL_INVENTORY_ENABLED: 'true', FEATURE_REVIEW_PROPOSAL_ENABLED: 'true',
  JWT_SECRET: process.env.JWT_SECRET || require('crypto').randomBytes(32).toString('hex'),
});

async function main() {
  const { Client } = require('pg'), bcrypt = require('bcryptjs');
  const db = new Client({ connectionString: url });
  await db.connect();
  for (const email of users) {
    await db.query('DELETE FROM users WHERE email = $1', [email]);
    await db.query(`INSERT INTO users (email, password_hash, business_name, owner_name, onboarding_done, phone_verified, email_verified)
      VALUES ($1, $2, 'Example Finance Limited', 'Screen Test', true, true, true)`, [email, bcrypt.hashSync(password, 8)]);
  }
  await db.end();
  require('../server');
}
main().catch((e) => { console.error(e.message); process.exit(1); });

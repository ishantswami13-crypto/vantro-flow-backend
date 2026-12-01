#!/usr/bin/env node
// FILE: scripts/seed-test-tenants.js
// Seeds two isolated, synthetic test tenants into a LOCAL test database so the
// DB suites that otherwise print "SKIP" on an empty database run their real
// assertions (tenant isolation, ai_action scoping, prepared/needs_you mapping,
// scenarios, forecast v2).
//
//   Tenant A  owner@test-tenant-a.invalid  2 customers, 3 open invoices, 2 pending ai_actions
//   Tenant B  owner@test-tenant-b.invalid  1 customer, 1 open invoice, 1 pending ai_action
//
// Refuses any non-local database (testDatabaseGuard). Idempotent: it removes
// and recreates only its own two tenants. All names, numbers and emails are
// invented. Usage (after migrations):
//   DATABASE_URL=postgres://...@localhost/<test db> node scripts/seed-test-tenants.js
'use strict';

const { Client } = require('pg');
const { assertTestDatabase } = require('../lib/db/testDatabaseGuard');

const TENANTS = [
  {
    email: 'owner@test-tenant-a.invalid',
    business: 'Test Tenant A Traders',
    customers: [
      { name: 'Alpha Hardware (test)', phone: '9000000001', invoices: [[48000, 'Pending', -12], [15500, 'Partial', -3]] },
      { name: 'Beta Builders (test)', phone: '9000000002', invoices: [[22000, 'Pending', 7]] },
    ],
    actions: [
      ['SEND_FIRM_REMINDER', 'Chase Alpha Hardware (test): 12 days overdue', 'high', 'high'],
      ['SEND_POLITE_REMINDER', 'Remind Beta Builders (test) before the due date', 'medium', 'low'],
    ],
  },
  {
    email: 'owner@test-tenant-b.invalid',
    business: 'Test Tenant B Industries',
    customers: [
      { name: 'Gamma Retail (test)', phone: '9000000003', invoices: [[9000, 'Pending', -5]] },
    ],
    actions: [['SEND_POLITE_REMINDER', 'Remind Gamma Retail (test)', 'medium', 'low']],
  },
];

const isoDate = (offsetDays) => new Date(Date.now() + offsetDays * 86400000).toISOString().slice(0, 10);

async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required (a local test database).');
  assertTestDatabase(process.env.DATABASE_URL);
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  const summary = [];
  try {
    await client.query('BEGIN');
    for (const t of TENANTS) {
      await client.query('DELETE FROM users WHERE email = $1', [t.email]); // ON DELETE CASCADE
      const { rows: [{ id: userId }] } = await client.query(
        `INSERT INTO users (email, business_name, plan, password_hash, owner_name, created_at)
         VALUES ($1, $2, 'free', 'x-not-a-real-hash', 'Test Owner', NOW()) RETURNING id`,
        [t.email, t.business]
      );
      let invoices = 0;
      const customerIds = [];
      for (const c of t.customers) {
        const { rows: [{ id: customerId }] } = await client.query(
          'INSERT INTO customers (user_id, name, phone) VALUES ($1, $2, $3) RETURNING id',
          [userId, c.name, c.phone]
        );
        customerIds.push(customerId);
        for (const [amount, status, dueOffset] of c.invoices) {
          invoices += 1;
          await client.query(
            `INSERT INTO invoices (user_id, customer_id, customer_name, invoice_number, invoice_amount, payment_status, due_date)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [userId, customerId, c.name, `TEST-${t.business.slice(12, 13)}-${invoices}`, amount, status, isoDate(dueOffset)]
          );
        }
      }
      for (const [i, [type, title, priority, risk]] of t.actions.entries()) {
        await client.query(
          `INSERT INTO ai_actions (user_id, customer_id, action_type, title, priority, status, suggested_by, risk_level)
           VALUES ($1, $2, $3, $4, $5, 'pending', 'rule', $6)`,
          [userId, customerIds[i % customerIds.length], type, title, priority, risk]
        );
      }
      summary.push(`${t.email}: user ${userId}, ${customerIds.length} customers, ${invoices} open invoices, ${t.actions.length} pending ai_actions`);
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    await client.end();
  }
  for (const line of summary) console.log(`seeded ${line}`);
}

main().catch((e) => { console.error(`seed-test-tenants failed: ${e.message}`); process.exit(1); });

'use strict';
// lib/connectors/apps/customers.js — write the customers a CRM reports into
// Starlane's customers table.
//
// CRM connectors (HubSpot, Salesforce, Pipedrive, Zoho CRM) bring the people
// and companies a business sells to, with the phone number and email that
// collections need. They bring no invoices, so they never touch receivables.
//
// Rules, same spirit as the invoice sync (sync.js ensureCustomer):
//   - matched by name, case-insensitively, within this tenant only;
//   - a customer that is not in Starlane yet is created;
//   - an existing customer only has gaps filled: a phone, email or GSTIN the
//     owner already has is never replaced by what the CRM says;
//   - nothing is ever deleted, and nothing is written back to the CRM.

const { normalizeName } = require('../../domain/decisions/snapshot');

const phoneOf = (p) => (p ? String(p).replace(/\D/g, '').slice(-10) || null : null);
const clean = (s) => String(s || '').trim().replace(/\s+/g, ' ');
const emailOf = (e) => {
  const v = clean(e).toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) && v.length <= 254 ? v : null;
};

/** Pure: one customer per normalized name; later records only fill gaps. */
function dedupe(records) {
  const byName = new Map();
  const rejected = [];
  for (const r of records) {
    const name = clean(r.name).slice(0, 200);
    if (!name) { rejected.push({ sourceId: r.sourceId ?? null, reason: 'no name' }); continue; }
    const key = normalizeName(name);
    const prev = byName.get(key);
    const next = { name, phone: phoneOf(r.phone), email: emailOf(r.email), gstin: r.gstin ? clean(r.gstin).toUpperCase().slice(0, 15) : null };
    if (!prev) { byName.set(key, next); continue; }
    byName.set(key, { name: prev.name, phone: prev.phone || next.phone, email: prev.email || next.email, gstin: prev.gstin || next.gstin });
  }
  return { customers: [...byName.values()], rejected };
}

async function writeCustomers(pool, userId, records) {
  const { customers, rejected } = dedupe(records);
  const counts = { customersCreated: 0, customersUpdated: 0, customersUnchanged: 0, rejected: rejected.length };
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const c of customers) {
      const prev = (await client.query(
        'SELECT id, phone, email, gstin FROM customers WHERE user_id = $1 AND lower(name) = lower($2) ORDER BY created_at LIMIT 1',
        [userId, c.name])).rows[0];
      if (!prev) {
        const ins = await client.query(
          'INSERT INTO customers (user_id, name, phone, email, gstin) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING id',
          [userId, c.name, c.phone, c.email, c.gstin]);
        if (ins.rows[0]) counts.customersCreated++; else counts.customersUnchanged++;
        continue;
      }
      const fills = (!prev.phone && c.phone) || (!prev.email && c.email) || (!prev.gstin && c.gstin);
      if (!fills) { counts.customersUnchanged++; continue; }
      await client.query(
        'UPDATE customers SET phone = COALESCE(phone, $3), email = COALESCE(email, $4), gstin = COALESCE(gstin, $5), updated_at = now() WHERE id = $1 AND user_id = $2',
        [prev.id, userId, c.phone, c.email, c.gstin]);
      counts.customersUpdated++;
    }
    await client.query('COMMIT');
    return { counts, rejected };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { writeCustomers, dedupe, phoneOf, emailOf };

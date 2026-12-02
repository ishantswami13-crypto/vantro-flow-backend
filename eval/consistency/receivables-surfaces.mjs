#!/usr/bin/env node
// Run: PGSSLMODE=disable DATABASE_URL=postgres://...local... node eval/consistency/receivables-surfaces.mjs
// Local databases only; seeds one synthetic tenant and deletes it afterwards.
// Same synthetic ledger through (1) lib/finance/receivables (shared contract, now used by Ask Starlane + Agent Studio)
// and (2) the #93 data-layer read model. Expected values are hand-computed in the comments.
import { createRequire } from 'node:module'; import { randomUUID } from 'node:crypto';
const require = createRequire(process.cwd() + '/');
const { Pool } = require('pg'); const { buildSanitizedPgConfig } = require('./lib/db/pgConfig');
const { withTenant } = require('./lib/data/tenantDb'); const rm = require('./lib/data/readModels/receivables');
const { receivablesPosition } = require('./lib/finance/receivables');
if (!['127.0.0.1','localhost','::1'].includes(new URL(process.env.DATABASE_URL).hostname)) { console.error('Local databases only.'); process.exit(2); }
const pool = new Pool(buildSanitizedPgConfig(process.env.DATABASE_URL));
const day = (o) => { const d = new Date(); d.setUTCHours(12,0,0,0); d.setUTCDate(d.getUTCDate()+o); return d.toISOString().slice(0,10); };
const uid = randomUUID();
await pool.query(`INSERT INTO users (id,email,password_hash,business_name,created_at) VALUES ($1,$2,'x','Consistency Test',NOW())`, [uid, `cons-${uid.slice(0,8)}@test.starlane.invalid`]);
const rows = [
  { c: 'Cascade Robotics Inc', n: 'US-1', amt: 1000, due: -10, cur: 'USD' },
  { c: 'Cascade Robotics Inc', n: 'US-1', amt: 1000, due: -10, cur: 'USD' },        // duplicate import
  { c: 'Harbour Pte Ltd', n: 'SG-1', amt: 2000, due: -8, cur: 'SGD' },
  { c: 'Harbour Pte Ltd', n: 'CN-1', amt: -300, due: -2, cur: 'SGD' },              // credit note
  { c: 'Deccan Precision', n: 'IN-1', amt: 5000, due: null, dueRaw: '03/11/2026', cur: 'INR' }, // ambiguous date
];
for (const r of rows) await pool.query(`INSERT INTO invoices (id,user_id,customer_name,invoice_number,invoice_amount,payment_status,due_date,currency,created_at) VALUES ($1,$2,$3,$4,$5,'Pending',$6,$7,NOW())`, [randomUUID(), uid, r.c, r.n, r.amt, r.dueRaw || day(r.due), r.cur]);
// Truth: USD overdue 1000 (dup once). SGD overdue 1700 (2000-300). INR outstanding 5000, overdue unknown.
const truth = { USD: { outstanding: 1000, overdue: 1000 }, SGD: { outstanding: 1700, overdue: 1700 }, INR: { outstanding: 5000, overdue: 'unknown' } };
const { rows: inv } = await pool.query('SELECT * FROM invoices WHERE user_id=$1', [uid]);
const pos = receivablesPosition(inv);
const shared = Object.fromEntries(Object.entries(pos.totals).map(([k, t]) => [k, { outstanding: t.outstanding, overdue: t.overdue, overdue_unknown: t.overdue_unknown }]));
let model;
try {
  model = await withTenant(uid, async (db) => { await rm.refreshReceivables(db); return rm.readSummary(db); }, { pool });
} catch (e) { model = { error: e.message }; }
const rmTotals = model.error ? model : Object.fromEntries((model.tenant || model.rows || model.currencies || model.totals || []).map?.((t) => [t.currency, { outstanding: Number(t.open_amount), overdue: Number(t.overdue_amount) }]) || []);
console.log(JSON.stringify({ truth, shared_contract: shared, read_model_93: Object.keys(rmTotals).length ? rmTotals : model }, null, 1));
await pool.query('DELETE FROM users WHERE id=$1', [uid]); await pool.end();

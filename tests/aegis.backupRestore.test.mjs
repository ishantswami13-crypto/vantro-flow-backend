// backup-restore-check.js: refuses production, and its comparison catches a
// missing table, lost RLS, lost policies and a row-count difference.
// (The full dump/restore was run against a local database; see FOUNDER_DECISIONS.md.)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { compare, refuseProduction } = require('../scripts/aegis/backup-restore-check.js');

test('refuses the production project as source or target', () => {
  assert.throws(() => refuseProduction('postgresql://postgres.alepdpyqesevldobjxbo:x@aws-0-ap-south-1.pooler.supabase.com:6543/postgres', 'SOURCE'), /production/);
  assert.throws(() => refuseProduction('postgres://x@db.alepdpyqesevldobjxbo.supabase.co/postgres', 'TARGET'), /production/);
  assert.doesNotThrow(() => refuseProduction('postgres://x@db.tsrqponmlkjihgfedcba.supabase.co/postgres', 'SOURCE'));
});

test('comparison catches every kind of incomplete restore', () => {
  const src = { tables: { users: true, invoices: true }, counts: { users: 2, invoices: 5 }, policies: 3, functions: 4 };
  assert.ok(compare(src, structuredClone(src)).every((c) => c.ok));
  const bad = compare(src, { tables: { users: false }, counts: { users: 1 }, policies: 2, functions: 3 });
  const failed = bad.filter((c) => !c.ok).map((c) => c.name);
  assert.deepEqual(failed.sort(), ['RLS flags preserved', 'every table restored', 'functions preserved', 'policies preserved', 'row counts match on every table'].sort());
});

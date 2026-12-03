#!/usr/bin/env node
// FILE: scripts/run-seeded-tests.js
// `npm run test:seeded`: seeds isolated synthetic tenants into the LOCAL test
// database, then runs the DB suites that print "SKIP" and exit 0 when the
// database is empty. Here a skip is a failure: each file must run its real
// assertions. Reports PASS, FAIL and SKIPPED per file, never folding a skip
// into a pass.
'use strict';

const { spawnSync } = require('child_process');
const path = require('path');
const { assertTestDatabase } = require('../lib/db/testDatabaseGuard');

const ROOT = path.join(__dirname, '..');
const FILES = [
  'lib/domain/ingestion/deviceEnrollment.test.mjs',
  'lib/domain/intelligence/opportunityPropagation.test.mjs',
  'lib/routes/aiActions.test.mjs',
  'lib/routes/forecastV2.test.mjs',
  'lib/routes/prepared.test.mjs',
  'lib/routes/scenarios.test.mjs',
  'lib/services/watchEvaluator.test.mjs',
  'tests/outcomeVerification.test.js',
  'tests/predictionVersioning.test.js',
  'tests/supplyChainOrchestrator.test.js',
];
const SEEDS = ['scripts/seed-test-tenants.js', 'scripts/seed-2xa-demo.js', 'scripts/trigger-2xa-event.js'];

if (!process.env.DATABASE_URL) { console.error('DATABASE_URL is required (a local test database).'); process.exit(2); }
assertTestDatabase(process.env.DATABASE_URL);
// The suites build their own .xlsx files to test Excel import, so the reader
// (off by default while F12 is open; lib/import/xlsxGate.js) is switched on
// for them. tests/xlsxGate.test.mjs checks the default-off behaviour itself.
if (process.env.FEATURE_XLSX_IMPORT_ENABLED === undefined) process.env.FEATURE_XLSX_IMPORT_ENABLED = 'true';
if (!process.env.JWT_SECRET) process.env.JWT_SECRET = require('crypto').randomBytes(32).toString('hex');

const run = (file) => spawnSync(process.execPath, [file], { cwd: ROOT, env: process.env, encoding: 'utf8', timeout: 180000 });

for (const seed of SEEDS) {
  const r = run(seed);
  if (r.status !== 0) {
    console.error(`seed ${seed} failed (exit ${r.status}):\n${`${r.stdout || ''}${r.stderr || ''}`.split('\n').slice(-20).join('\n')}`);
    process.exit(1);
  }
  console.log(`seeded: ${seed}`);
}

const results = FILES.map((file) => {
  const r = run(file);
  const output = `${r.stdout || ''}${r.stderr || ''}`;
  const skips = (output.match(/^\s*(?:\[SKIP\]|SKIP\b)/gm) || []).length;
  let status = 'PASS';
  if (r.status !== 0) status = 'FAIL';
  else if (skips) status = 'SKIPPED';
  if (status !== 'PASS') process.stdout.write(`\n── ${file} (${status}) ──\n${output.split('\n').slice(-30).join('\n')}\n`);
  return { file, status, note: status === 'FAIL' ? `exit ${r.status}` : skips ? `${skips} check(s) skipped` : '' };
});

console.log('\nSeeded DB suites:');
for (const r of results) console.log(`  ${r.status.padEnd(7)} ${r.file}${r.note ? ` — ${r.note}` : ''}`);
const count = (s) => results.filter((r) => r.status === s).length;
console.log(`\n${count('PASS')} passed, ${count('FAIL')} failed, ${count('SKIPPED')} skipped (of ${results.length})`);
process.exit(count('PASS') === results.length ? 0 : 1);

#!/usr/bin/env node
'use strict';
// Project Deep Core proof of concept: unfamiliar files -> meaning -> one
// financially important exception -> affected relationships -> evidence ->
// interventions compared -> authorised action prepared -> simulated outcome
// verified. Pure: no database, no network, no model calls, nothing sent.
//
//   node scripts/deep-core/poc.js meridian            # Allzone demo files
//   node scripts/deep-core/poc.js generated electronics_assembly coded 5003
//   add --json to print the full result
//
// The people are synthetic identities. For a dataset directory the data
// steward's answers come from its manifest.json (what a person would say);
// for a generated enterprise they come from the generator's ground truth and
// are labelled a simulated steward.

const fs = require('fs');
const path = require('path');
const { readLedgerFile } = require('../../lib/domain/decisions/ledgerImport');
const { run } = require('../../lib/domain/semantics/pipeline');
const { generateEnterprise } = require('../../bench/deep-core/generator');
const { truthSteward } = require('../../bench/deep-core/steward');

const TENANT = 'tenant_demo';
const people = {
  steward: { id: 'steward@demo', tenantId: TENANT, roles: ['data_steward'] },
  maker: { id: 'ops@demo', tenantId: TENANT, roles: ['operations'] },
  checker: { id: 'owner@demo', tenantId: TENANT, roles: ['owner'] },
};

function loadDir(dir) {
  const man = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const read = (f) => { const r = readLedgerFile(fs.readFileSync(path.join(dir, f)), path.basename(f)); return { headers: r.headers, rows: r.rows }; };
  const tables = fs.readdirSync(dir).filter((f) => /\.csv$/i.test(f)).sort().map((f) => ({ name: f, ...read(f) }));
  const later = read(man.snapshot.file);
  return {
    name: man.name, asOfDay: man.asOfDay, baseCurrency: man.baseCurrency || 'INR', tables,
    snapshot: { of: man.snapshot.of, day: man.snapshot.day, headers: later.headers, rows: later.rows },
    answerQuestion: (q) => man.answers[q.assertionId] || null,
    assumptions: man.assumptions || {},
    stewardLabel: 'answers from manifest.json (what the business owner would say)',
  };
}

function loadGenerated(industry, headerStyle, seed) {
  const e = generateEnterprise({ seed: Number(seed), industry, headerStyle });
  return {
    name: e.id, asOfDay: e.asOfDay, baseCurrency: 'INR', tables: e.files, snapshot: e.snapshots[0],
    answerQuestion: truthSteward(e),
    assumptions: ({ line, delayedLine }) => ({
      expedite: { available: true, newDay: delayedLine.originalExpectedAt, cost: Math.round(0.05 * line.unitCost * (line.quantity - line.receivedQuantity)), note: 'illustrative quote: 5% of the line cost to keep the original date' },
      altSource: { available: true, leadDays: 4, unitPremium: Math.round(0.12 * line.unitCost), supplier: 'an alternative supplier', note: 'illustrative: 12% above the current cost' },
    }),
    stewardLabel: 'SIMULATED steward answering from the generator ground truth',
  };
}

function main() {
  const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const json = process.argv.includes('--json');
  const ds = args[0] === 'generated' ? loadGenerated(args[1], args[2], args[3]) : loadDir(path.join(__dirname, '../../bench/deep-core/datasets', args[0] || 'meridian'));
  const res = run({ tenantId: TENANT, tables: ds.tables, snapshot: ds.snapshot, asOfDay: ds.asOfDay, baseCurrency: ds.baseCurrency, people, answerQuestion: ds.answerQuestion, assumptions: ds.assumptions });
  if (json) {
    process.stdout.write(`${JSON.stringify({ dataset: ds.name, steward: ds.stewardLabel, ok: res.ok, stoppedAt: res.stoppedAt, reason: res.reason, trace: res.trace }, null, 2)}\n`);
    return;
  }
  console.log(`Dataset: ${ds.name}\nSteward: ${ds.stewardLabel}\n`);
  for (const s of res.trace.steps) {
    console.log(`── ${s.n}. ${s.title}  (${res.trace.timingsMs[s.n]} ms)`);
    // eslint-disable-next-line no-unused-vars
    const { n, title, ...rest } = s;
    console.log(JSON.stringify(rest, null, 2).split('\n').slice(0, 80).join('\n'));
  }
  if (!res.ok) { console.log(`\nSTOPPED at step ${res.stoppedAt}: ${res.reason}`); process.exitCode = 1; return; }
  console.log(`\nManual comparison: ${JSON.stringify(res.trace.manualComparison)}`);
  console.log(`Total: ${res.trace.totalMs} ms, 0 model calls, 0 messages sent.`);
}

main();

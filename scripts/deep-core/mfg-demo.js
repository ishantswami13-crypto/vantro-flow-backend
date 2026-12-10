#!/usr/bin/env node
'use strict';
// Starlane manufacturing intelligence demo: a supplier delay in a
// build-to-order automation cell business, as one reproducible run.
//
// SYNTHETIC DATA ONLY. Kestrel Automation Co. is a fictional robotic
// machine-tending cell builder. It is not HHO Automation and contains no
// HHO data, workflows or prices.
//
//   node scripts/deep-core/mfg-demo.js                  narrative in the terminal
//   node scripts/deep-core/mfg-demo.js --html out.html  also write the offline walkthrough
//   node scripts/deep-core/mfg-demo.js --json           full machine-readable result
//
// Everything below is existing Deep Core code (lib/domain/semantics/pipeline.js)
// plus the build lead time added to the planner for this demo
// (commitments.planFulfilment `buildDays`): a cell is ready to ship only
// after its last part arrives AND it has been assembled, taught and tested.
// No database, no network, no model calls, nothing sent.

const fs = require('fs');
const path = require('path');
const { readLedgerFile } = require('../../lib/domain/decisions/ledgerImport');
const { run } = require('../../lib/domain/semantics/pipeline');

const ROOT = path.join(__dirname, '../..');
const DATASET = path.join(ROOT, 'bench/deep-core/datasets/kestrel-cells');
const TENANT = 'tenant_kestrel_demo';
const people = {
  steward: { id: 'planner@kestrel.example', tenantId: TENANT, roles: ['data_steward'] },
  maker: { id: 'purchasing@kestrel.example', tenantId: TENANT, roles: ['operations'] },
  checker: { id: 'gm@kestrel.example', tenantId: TENANT, roles: ['owner'] },
};

function load(dir = DATASET) {
  const man = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const read = (f) => { const r = readLedgerFile(fs.readFileSync(path.join(dir, f)), path.basename(f)); return { headers: r.headers, rows: r.rows }; };
  const tables = fs.readdirSync(dir).filter((f) => /\.csv$/i.test(f)).sort().map((f) => ({ name: f, ...read(f) }));
  const later = read(man.snapshot.file);
  return { man, tables, snapshot: { of: man.snapshot.of, day: man.snapshot.day, headers: later.headers, rows: later.rows } };
}

function runDemo({ dir = DATASET, withBuildLead = true } = {}) {
  const d = load(dir);
  return run({
    tenantId: TENANT, tables: d.tables, snapshot: d.snapshot, asOfDay: d.man.asOfDay, baseCurrency: d.man.baseCurrency, people,
    answerQuestion: (q) => d.man.answers[q.assertionId] || null,
    assumptions: d.man.assumptions,
    buildDays: withBuildLead ? d.man.buildDays : null,
  });
}

function main() {
  const t0 = process.hrtime.bigint();
  const d = load();
  const dc = runDemo();
  if (!dc.ok) throw new Error(`Deep Core stopped at step ${dc.stoppedAt}: ${dc.reason}`);
  const withoutLead = runDemo({ withBuildLead: false });
  const finding = dc.findings.find((f) => f.type === 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY');
  const a = finding.assessment;
  const cmp = dc.comparison;
  const build = d.man.buildDays;
  const skuOf = (productId) => (dc.inputs.products.find((p) => p.id === productId) || {}).sku;
  const schedule = a.lines.map((l) => ({
    order: l.orderId, customer: l.customerName, item: l.productName, sku: skuOf(l.productId), qty: l.quantity, value: l.value,
    promised: l.neededBy, buildDays: build[skuOf(l.productId)] ? build[skuOf(l.productId)].days : 0,
    readyBefore: l.plannedReadyAt, readyNow: l.readyAt, slipDays: l.slipDays, classification: l.classification,
  }));
  const best = cmp.options.find((o) => o.key === cmp.recommendation.key);
  const doNothing = cmp.options.find((o) => o.key === 'DO_NOTHING');
  const result = {
    label: 'SYNTHETIC DATA. Kestrel Automation Co. is fictional and is not HHO Automation. Quotes, penalties and lead times are labelled assumptions. Outcomes are SIMULATED. Nothing was sent.',
    company: d.man.name,
    asOfDay: d.man.asOfDay,
    currency: d.man.baseCurrency,
    deepCore: dc.trace,
    findings: dc.findings.map((f) => ({ type: f.type, title: f.title, amount: f.money.amount })),
    schedule,
    withoutBuildLead: { ok: withoutLead.ok, findings: (withoutLead.findings || []).length, reason: withoutLead.reason || null },
    economics: {
      grossAtRisk: finding.money.amount,
      doNothing: { total: doNothing.money.totalBase, penalty: doNothing.money.penaltyBase, costOfMoney: doNothing.money.costOfMoneyBase, range: doNothing.money.totalRange },
      recommended: { key: best.key, label: best.label, total: best.money.totalBase, range: best.money.totalRange },
      sensitivity: cmp.sensitivity, stress: cmp.stress,
      assumptions: { penalty: cmp.assumptions.latePenaltyPctPerWeek, cap: cmp.assumptions.penaltyCapPct, money: cmp.assumptions.costOfMoneyPctPerYear, expedite: cmp.assumptions.expedite, altSource: cmp.assumptions.altSource },
    },
    missingInformation: [
      'Integration capacity: the plan assumes each cell can start assembly the day its last part arrives. If one team builds cells one after another, later cells slip further. No capacity model exists in Starlane today.',
      'Build lead times (21/14/7 days) are stated by the planner, not measured from past builds.',
      'Late-delivery terms (0.5% per week, 5% cap) and the 4% cost of money are placeholders until the real contract and finance terms are given.',
      'Milestone billing: if part of each order is invoiced at shipment or acceptance, cash arrives later by the same slip. The payment schedule is not in the data.',
      'The "Recv Qty" column of the PO export was left unread because every value in it is 0, which carries no evidence of meaning. Nothing is received yet, so the result is unaffected; in the variant test where it holds a receipt, it is read correctly.',
      'Whether the customer can accept a later date (their own line start-up) is unknown and is the first thing to ask.',
    ],
    timingsMs: Math.round(Number(process.hrtime.bigint() - t0) / 1e5) / 10,
    modelCalls: 0,
    messagesSent: 0,
  };
  const args = process.argv.slice(2);
  if (args.includes('--json')) { process.stdout.write(`${JSON.stringify(result, null, 2)}\n`); return result; }
  narrate(result);
  const h = args.indexOf('--html');
  if (h >= 0) {
    const file = args[h + 1] || 'mfg-demo.html';
    fs.writeFileSync(file, require('./mfg-demo-html').render(result));
    console.log(`\nWalkthrough page written: ${file}`);
  }
  return result;
}

const ntd = (n) => `NT$${Number(n).toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
function narrate(r) {
  const s = (n) => r.deepCore.steps.find((x) => x.n === n);
  console.log(`\n${r.label}\n${r.company}, as of ${r.asOfDay}\n`);
  console.log('1. INTERPRET: four ERP exports, no mapping');
  s(2).tables.forEach((x) => console.log(`   ${x.name}: ${x.role}, ${x.accepted} columns understood, ${x.needConfirmation} to confirm${x.unmapped.length ? `, not understood: ${x.unmapped.join(', ')}` : ''}`));
  console.log(`   Questions asked: ${s(2).questionsAsked}`); s(2).answered.forEach((q) => console.log(`     "${q.question}" -> ${q.decision}`));
  console.log('\n2. RELATIONSHIPS'); s(2).relationships.forEach((x) => console.log(`   ${x}`));
  console.log('\n3. WHAT CHANGED'); s(3).events.forEach((e) => console.log(`   ${e.poRef}: ${e.from} -> ${e.to}`));
  r.findings.forEach((f) => console.log(`   ${f.title} (${ntd(f.amount)})`));
  console.log(`   Without build lead times the same engine finds ${r.withoutBuildLead.findings} exception(s).`);
  console.log('\n4. PRODUCTION SCHEDULE (ready = last part + build days)');
  r.schedule.forEach((x) => console.log(`   ${x.order} ${x.customer.padEnd(20)} ${x.sku.padEnd(9)} promised ${x.promised || '—'} ready ${x.readyBefore || '—'} -> ${x.readyNow || '—'} ${x.classification}${x.slipDays ? ` (${x.slipDays} days late)` : ''}`));
  console.log('\n5. PATHS'); s(4).paths.forEach((p) => console.log(`   ${p}`));
  console.log('\n6. OPTIONS AND TRADE-OFFS');
  s(6).options.forEach((o) => console.log(`   ${o.key.padEnd(11)} late lines ${o.lateLines}, direct ${ntd(o.directCost ?? 0)}, expected total ${ntd(o.totalBase)} (${ntd(o.totalRange.low)}–${ntd(o.totalRange.high)})`));
  s(6).sensitivity.forEach((x) => console.log(`   • ${x.statement}`));
  console.log(`   • Stress: ${r.economics.stress.scenario}: ${r.economics.stress.doNothingLateLines} lines late`);
  console.log('\n7. MISSING INFORMATION'); r.missingInformation.forEach((m) => console.log(`   • ${m}`));
  const act = s(7).action;
  console.log(`\n8. DECISION FOR AUTHORIZATION: ${act.option}, prepared by ${act.maker}, approved by ${act.approvedBy}, spend ${ntd(act.spend || 0)}`);
  s(7).guards.forEach((g) => console.log(`   ${g.check}: ${g.result}`));
  console.log(`\n9. SIMULATED OUTCOME: ${s(8).verdict.verdict} (${s(8).verdict.mode})`);
  console.log(`\n10. DECISION RECORD: ${s(8).ledger.entries.length} entries, chain ok=${s(8).ledger.verify.ok}`);
  console.log(`\n${r.timingsMs} ms, ${r.modelCalls} model calls, ${r.messagesSent} messages sent.`);
}

if (require.main === module) main();
module.exports = { main, runDemo, load };

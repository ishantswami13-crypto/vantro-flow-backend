#!/usr/bin/env node
'use strict';
// Starlane x Tally: the seven-minute demo, as one reproducible run.
// SYNTHETIC DATA ONLY. Apex Industrial Supplies Pvt Ltd is a fictional company.
//
//   node scripts/deep-core/tally-demo.js                 narrative in the terminal
//   node scripts/deep-core/tally-demo.js --html out.html also write the walkthrough page
//   node scripts/deep-core/tally-demo.js --json          full machine-readable result
//
// What runs, all of it existing product code except the receivables join:
//   1. The Tally bridge's own parser (tally-connector/tally-sync.mjs --test)
//      reads a TallyPrime-shaped Day Book and Bills Receivable export.
//      Tally is not contacted; nothing is sent.
//   2. Bill-wise receivables (lib/domain/discovery/receivables.js).
//   3. Deep Core (lib/domain/semantics/pipeline.js) reads the operations
//      exports without a mapping, asks what it is unsure of, finds the
//      supplier delay, walks the relationships, compares interventions in
//      money, gets the action approved by a second person and verifies a
//      SIMULATED outcome in a hash-chained ledger.
//   4. The cross-system finding: the customer whose order is now late also
//      owes overdue money in Tally. A payment request is PREPARED for
//      approval; nothing is sent (FEATURE_EXTERNAL_MESSAGE_SENDING_ENABLED
//      governs any send and is not touched here).
// No database, no network, no model calls.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { readLedgerFile } = require('../../lib/domain/decisions/ledgerImport');
const { run } = require('../../lib/domain/semantics/pipeline');
const { billwise, creditExposureAtRisk } = require('../../lib/domain/discovery/receivables');
const L = require('../../lib/domain/decisions/decisionLedger');

const ROOT = path.join(__dirname, '../..');
const DATASET = path.join(ROOT, 'bench/deep-core/datasets/apex-tally');
const TENANT = 'tenant_apex_demo';
const people = {
  steward: { id: 'accounts@apex.example', tenantId: TENANT, roles: ['data_steward'] },
  maker: { id: 'ops@apex.example', tenantId: TENANT, roles: ['operations'] },
  checker: { id: 'owner@apex.example', tenantId: TENANT, roles: ['owner'] },
};

function readTallyViaBridge() {
  const out = execFileSync(process.execPath, [
    path.join(ROOT, 'tally-connector/tally-sync.mjs'), '--test',
    '--sample=demo-apex-daybook.xml', '--opening=demo-apex-bills-receivable.xml',
  ], { encoding: 'utf8', env: { ...process.env, NODE_ENV: 'test' } });
  const start = out.indexOf('[', out.indexOf('WOULD be sent'));
  const end = out.indexOf('\n]', start);
  const rows = JSON.parse(out.slice(start, end + 2));
  const log = out.slice(0, out.indexOf('📋')).split('\n').map((l) => l.trim()).filter(Boolean);
  return { rows, log };
}

function loadOps() {
  const man = JSON.parse(fs.readFileSync(path.join(DATASET, 'manifest.json'), 'utf8'));
  const read = (f) => { const r = readLedgerFile(fs.readFileSync(path.join(DATASET, f)), path.basename(f)); return { headers: r.headers, rows: r.rows }; };
  const tables = fs.readdirSync(DATASET).filter((f) => /\.csv$/i.test(f)).sort().map((f) => ({ name: f, ...read(f) }));
  const later = read(man.snapshot.file);
  return { man, tables, snapshot: { of: man.snapshot.of, day: man.snapshot.day, headers: later.headers, rows: later.rows } };
}

// Maker-checker for the payment request. Same rules as preparedAction:
// a different person with an approving role, on unchanged facts.
function preparePaymentRequest(x, recvDigest) {
  const b = x.oldestOverdueBill;
  return {
    id: `pr_${L.digest({ c: x.customer, b: b.bill }).slice(0, 12)}`,
    type: 'PAYMENT_REQUEST',
    status: 'PENDING_APPROVAL',
    to: x.customer,
    maker: people.maker,
    factsDigest: recvDigest,
    text: `Dear ${x.customer}, our bill ${b.bill} for Rs ${b.outstanding.toLocaleString('en-IN')} has been due for ${b.daysOverdue} days. Separately, a supplier delay moves your order ${x.orders.join(', ')}; we will confirm the new date. Could you share when we can expect payment of ${b.bill}?`,
    sent: false,
  };
}
function approve(action, who, currentDigest) {
  if (who.id === action.maker.id) { const e = new Error('maker cannot approve own action'); e.code = 'FORBIDDEN'; throw e; }
  if (!who.roles.some((r) => r === 'owner' || r === 'finance')) { const e = new Error('role cannot approve'); e.code = 'FORBIDDEN'; throw e; }
  if (currentDigest !== action.factsDigest) { const e = new Error('facts changed'); e.code = 'STALE'; throw e; }
  return { ...action, status: 'APPROVED', approvedBy: who };
}

function main() {
  const t0 = process.hrtime.bigint();
  const ms = () => Math.round(Number(process.hrtime.bigint() - t0) / 1e5) / 10;
  const timings = {};

  // 1. Tally accounting, through the bridge's parser.
  const tally = readTallyViaBridge();
  timings.tally = ms();
  const asOfDay = JSON.parse(fs.readFileSync(path.join(DATASET, 'manifest.json'), 'utf8')).asOfDay;
  const recv = billwise(tally.rows, { asOfDay });
  timings.receivables = ms();

  // 2. Operations exports, through Deep Core.
  const ops = loadOps();
  const dc = run({ tenantId: TENANT, tables: ops.tables, snapshot: ops.snapshot, asOfDay: ops.man.asOfDay, baseCurrency: 'INR', people, answerQuestion: (q) => ops.man.answers[q.assertionId] || null, assumptions: ops.man.assumptions });
  timings.deepCore = ms();
  if (!dc.ok) throw new Error(`Deep Core stopped at step ${dc.stoppedAt}: ${dc.reason}`);
  const finding = dc.findings.find((f) => f.type === 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY');

  // 3. Cross-system: who is late AND owes us money.
  const cmp = dc.comparison;
  const cost = cmp.assumptions.costOfMoneyPctPerYear.base;
  const exposure = creditExposureAtRisk(recv, finding, { costOfMoneyPctPerYear: cost });
  const top = exposure[0];
  const recvDigest = L.digest(recv.bills.map((b) => [b.party, b.bill, b.outstanding]));
  const pr = preparePaymentRequest(top, recvDigest);
  const guards = [];
  try { approve(pr, people.maker, recvDigest); guards.push({ check: 'maker cannot approve own payment request', result: 'NOT ENFORCED' }); } catch (e) { guards.push({ check: 'maker cannot approve own payment request', result: `refused (${e.code})` }); }
  const changed = L.digest(recv.bills.map((b) => [b.party, b.bill, b.bill === top.oldestOverdueBill.bill ? b.outstanding - 1 : b.outstanding]));
  try { approve(pr, people.checker, changed); guards.push({ check: 'a receipt booked in Tally after preparing withdraws it', result: 'NOT ENFORCED' }); } catch (e) { guards.push({ check: 'a receipt booked in Tally after preparing withdraws it', result: `refused (${e.code})` }); }
  const approved = approve(pr, people.checker, recvDigest);
  const ledger = L.createLedger({ tenantId: TENANT, decisionId: `dec_${pr.id}` });
  const sys = { id: 'starlane', kind: 'system', tenantId: TENANT };
  L.append(ledger, 'EVIDENCE', { customer: top.customer, overdue: top.overdue, bill: top.oldestOverdueBill, orderValueAtRisk: top.orderValueAtRisk, exposureIfDispatched: top.exposureIfDispatched }, sys);
  L.append(ledger, 'SELECTED', { option: 'PAYMENT_REQUEST', text: pr.text }, people.maker);
  L.append(ledger, 'AUTHORIZED', { action: pr.id }, people.checker);
  L.append(ledger, 'EXECUTED', { mode: 'SIMULATED', sent: 0 }, sys);
  timings.total = ms();

  const delayCost = cmp.options.find((o) => o.key === cmp.recommendation.key);
  const result = {
    label: 'SYNTHETIC DATA. Apex Industrial Supplies Pvt Ltd is fictional. Outcomes are SIMULATED. Nothing was sent.',
    asOfDay,
    tally: { parserLog: tally.log, vouchers: tally.rows.length, byType: tally.rows.reduce((m, r) => ((m[r.type] = (m[r.type] || 0) + 1), m), {}) },
    receivables: recv,
    deepCore: dc.trace,
    findings: dc.findings.map((f) => ({ type: f.type, title: f.title, amount: f.money.amount })),
    economics: {
      grossAtRisk: finding.money.amount,
      expectedCostOfDelay: { option: cmp.recommendation.key, base: delayCost.money.totalBase, range: delayCost.money.totalRange },
      sensitivity: cmp.sensitivity,
      stress: cmp.stress,
      receivablesCarryingCostPerDay: top.carryingCostPerDay,
      costOfMoneyPctPerYear: cost,
    },
    crossSystem: exposure,
    paymentRequest: { id: approved.id, status: approved.status, maker: approved.maker.id, approvedBy: approved.approvedBy.id, text: approved.text, sent: false, guards },
    paymentLedger: { entries: ledger.entries.map((e) => `${e.seq} ${e.type} by ${e.actor.id} ${e.hash.slice(0, 12)}`), verify: L.verify(ledger) },
    timingsMs: timings,
    modelCalls: 0,
    messagesSent: 0,
  };

  const args = process.argv.slice(2);
  if (args.includes('--json')) { process.stdout.write(`${JSON.stringify(result, null, 2)}\n`); return result; }
  narrate(result);
  const h = args.indexOf('--html');
  if (h >= 0) {
    const file = args[h + 1] || 'tally-demo.html';
    fs.writeFileSync(file, require('./tally-demo-html').render(result));
    console.log(`\nWalkthrough page written: ${file}`);
  }
  return result;
}

const inr = (n) => `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
function narrate(r) {
  const s = (n) => r.deepCore.steps.find((x) => x.n === n);
  console.log(`\n${r.label}\nAs of ${r.asOfDay}\n`);
  console.log('1. TALLY ACCOUNTING, READ BY THE STARLANE BRIDGE (Tally not contacted in this demo)');
  r.tally.parserLog.forEach((l) => console.log(`   ${l}`));
  const t = r.receivables.totals;
  console.log(`   Receivables: ${t.bills} open bills, ${t.customers} customers, outstanding ${inr(t.outstanding)}, overdue ${inr(t.overdue)}, over 90 days ${inr(t.over90)}`);
  r.receivables.customers.slice(0, 3).forEach((c) => console.log(`     ${c.party}: outstanding ${inr(c.outstanding)}, overdue ${inr(c.overdue)}${c.oldestDaysOverdue ? `, oldest ${c.oldestDaysOverdue} days` : ''}`));
  console.log('\n2. OPERATIONS EXPORTS, UNDERSTOOD WITHOUT A MAPPING (Deep Core)');
  s(2).tables.forEach((x) => console.log(`   ${x.name}: ${x.role}, ${x.accepted} columns understood, ${x.needConfirmation} to confirm`));
  console.log(`   Questions asked: ${s(2).questionsAsked}`); s(2).answered.forEach((a) => console.log(`     "${a.question}" -> ${a.decision}`));
  console.log(`   Refused rows: ${s(2).rejectedRows.length}`);
  console.log('\n3. DISCOVERED BEFORE ANYONE ASKED');
  r.findings.forEach((f, i) => console.log(`   ${i + 1}. ${f.title} (${inr(f.amount)})`));
  console.log('\n4. RELATIONSHIPS'); s(4).paths.forEach((p) => console.log(`   ${p}`));
  console.log('\n5. EVIDENCE'); s(5).evidence.forEach((e) => console.log(`   ${e.file} row ${e.row}: ${e.says}`));
  console.log('\n6. INTERVENTIONS (calculated; quotes and penalty rate are labelled assumptions)');
  s(6).options.forEach((o) => console.log(`   ${o.key.padEnd(11)} late lines ${o.lateLines}, direct cost ${inr(o.directCost ?? 0)}, expected total ${inr(o.totalBase)} (range ${inr(o.totalRange.low)}–${inr(o.totalRange.high)})`));
  s(6).sensitivity.forEach((x) => console.log(`   • ${x.statement}`));
  console.log(`   • Stress: ${r.economics.stress.scenario}: ${r.economics.stress.doNothingLateLines} lines late, ${inr(r.economics.stress.doNothingLateValue)}`);
  console.log('\n7. THE CROSS-SYSTEM INSIGHT (Tally + operations)');
  r.crossSystem.forEach((x) => console.log(`   ${x.customer}: order ${inr(x.orderValueAtRisk)} now late; owes ${inr(x.outstanding)} (${inr(x.overdue)} overdue${x.oldestOverdueBill ? `, ${x.oldestOverdueBill.bill} ${x.oldestOverdueBill.daysOverdue} days` : ''}); exposure if dispatched ${inr(x.exposureIfDispatched)}; overdue carrying cost ${inr(x.carryingCostPerDay)}/day at ${r.economics.costOfMoneyPctPerYear}%`));
  console.log(`   Gross value at risk ${inr(r.economics.grossAtRisk)} vs expected economic cost of the delay ${inr(r.economics.expectedCostOfDelay.base)}`);
  console.log('\n8. HUMAN APPROVAL');
  const a = s(7).action;
  console.log(`   Delay: ${a.option}, prepared by ${a.maker}, approved by ${a.approvedBy}, spend ${inr(a.spend)}`);
  s(7).guards.forEach((g) => console.log(`     ${g.check}: ${g.result}`));
  console.log(`   Payment request to ${r.paymentRequest.text.split(',')[0].replace('Dear ', '')}: prepared by ${r.paymentRequest.maker}, approved by ${r.paymentRequest.approvedBy}`);
  r.paymentRequest.guards.forEach((g) => console.log(`     ${g.check}: ${g.result}`));
  console.log('\n9. SIMULATED EXECUTION AND VERIFICATION');
  console.log(`   Delay decision outcome: ${s(8).verdict.verdict} (${s(8).verdict.mode}); ledger ${s(8).ledger.entries.length} entries, chain ok=${s(8).ledger.verify.ok}`);
  console.log(`   Payment request ledger: ${r.paymentLedger.entries.length} entries, chain ok=${r.paymentLedger.verify.ok}; messages sent: ${r.messagesSent}`);
  console.log(`\nTotal ${r.timingsMs.total} ms, ${r.modelCalls} model calls.`);
}

if (require.main === module) main();
module.exports = { main };

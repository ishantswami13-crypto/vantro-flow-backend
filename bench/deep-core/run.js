#!/usr/bin/env node
'use strict';
// Project Deep Core benchmark. Reproducible: `node bench/deep-core/run.js`
// (add --split dev to include dev enterprises). Writes
// bench/deep-core/results/latest.json and REPORT.md.
//
// Systems compared on the same files:
//   EXISTING  Starlane's production importer (operationalImport.proposeMapping),
//             given the correct file kind for every file (a person picks it).
//   PROPOSED  semantic discovery + Living Enterprise Model + exception
//             discovery (lib/domain/semantics, lib/domain/discovery), with a
//             SIMULATED steward answering its questions from ground truth.
//   LLM_RAW / RAG  not run: needs paid model calls. See LLM_BASELINE.md for
//             the protocol; results are reported as NOT RUN, never estimated.
// Ground truth: generator.js (column meanings) and oracle.js (an independent
// implementation of the fulfilment rules) — not Starlane's planner.

const fs = require('fs');
const path = require('path');
const { suite } = require('./generator');
const { answers: oracle } = require('./oracle');
const { truthSteward } = require('./steward');
const { proposeMapping } = require('../../lib/domain/operations/operationalImport');
const { allTerms, norm } = require('../../lib/domain/semantics/lexicon');
const { VOCAB } = require('./generator');
const { run } = require('../../lib/domain/semantics/pipeline');
const M = require('../../lib/domain/semantics/model');
const L = require('../../lib/domain/decisions/decisionLedger');
const A = require('../../lib/domain/decisions/preparedAction');

const TENANT = 'tenant_bench';
const people = {
  steward: { id: 'steward', tenantId: TENANT, roles: ['data_steward'] },
  maker: { id: 'ops', tenantId: TENANT, roles: ['operations'] },
  checker: { id: 'owner', tenantId: TENANT, roles: ['owner'] },
};

function leakageCheck() {
  const lex = allTerms();
  const hits = [];
  for (const kind of Object.values(VOCAB)) for (const v of Object.values(kind)) for (const t of [...v.heldout, v.coded]) if (lex.has(norm(t))) hits.push(t);
  return { heldoutTermsInLexicon: hits };
}

function existingSystem(ent) {
  let correct = 0; let toConfirm = 0; let manual = 0; let silentWrong = 0; let total = 0; let blockedTables = 0;
  for (const f of ent.files) {
    const kind = ent.truth.tableRoles[f.name];
    const p = proposeMapping(kind, f.headers, f.rows);
    if (p.missingRequired.length) blockedTables++;
    for (const [h, field] of Object.entries(ent.truth.columns[f.name])) {
      if (!field) continue;
      total++;
      const got = p.fields[field];
      if (got && got.header === h) { correct++; if (got.verdict !== 'CONFIRMED') toConfirm++; } else manual++;
    }
    for (const [field, m] of Object.entries(p.fields)) {
      if (m.verdict === 'CONFIRMED' && ent.truth.columns[f.name][m.header] !== field) silentWrong++;
    }
  }
  // A person also chooses the file kind for every file.
  return { fieldsTotal: total, fieldsCorrect: correct, accuracy: total ? correct / total : 0, actions: ent.files.length + toConfirm + manual, kindChoices: ent.files.length, confirmations: toConfirm, manualMappings: manual, silentWrong, tablesBlockedUntilMapped: blockedTables };
}

function proposedSystem(ent) {
  const t0 = process.hrtime.bigint();
  const res = run({ tenantId: TENANT, tables: ent.files, snapshot: ent.snapshots[0], asOfDay: ent.asOfDay, people, answerQuestion: truthSteward(ent),
    assumptions: ({ line, delayedLine }) => ({ expedite: { available: true, newDay: delayedLine.originalExpectedAt, cost: Math.round(0.05 * line.unitCost * (line.quantity - line.receivedQuantity)) } }) });
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  const d = res.discovery;
  // Discovery quality before any person answered.
  let correct = 0; let total = 0; let silentWrong = 0; let rolesOk = 0;
  for (const t of d.tables) {
    if (t.role === ent.truth.tableRoles[t.name]) rolesOk++; else if (t.roleStatus === 'ACCEPTED') silentWrong++;
    const truthCols = ent.truth.columns[t.name];
    for (const [h, field] of Object.entries(truthCols)) {
      if (!field) continue;
      total++;
      const got = Object.values(t.fields).find((x) => x.header === h);
      if (got && got.field === field && t.role === ent.truth.tableRoles[t.name]) correct++;
    }
    for (const x of Object.values(t.fields)) if (x.header && x.status === 'ACCEPTED' && (truthCols[x.header] !== x.field || t.role !== ent.truth.tableRoles[t.name])) silentWrong++;
  }
  const truthRel = new Set(ent.truth.relations.map((r) => `${r.from.table}|${r.from.header}|${r.to.table}|${r.to.header}`));
  const gotRel = new Set(d.relationships.map((r) => `${r.from.table}|${r.from.header}|${r.to.table}|${r.to.header}`));
  const relTp = [...gotRel].filter((x) => truthRel.has(x)).length;
  const step2 = res.trace.steps.find((s) => s.n === 2);
  const out = {
    fieldsTotal: total, fieldsCorrectBeforeAnswers: correct, accuracyBeforeAnswers: total ? correct / total : 0,
    rolesCorrect: rolesOk, tables: d.tables.length, silentWrong,
    relationships: { truth: truthRel.size, found: gotRel.size, correct: relTp, recall: truthRel.size ? relTp / truthRel.size : 1, precision: gotRel.size ? relTp / gotRel.size : 1 },
    questions: step2.questionsAsked, answers: step2.answered.length, corrections: step2.answered.filter((a) => a.decision !== 'CONFIRM').length,
    blocked: step2.blocked.length, ok: res.ok, stoppedAt: res.stoppedAt || null, ms,
  };
  if (!res.findings) return { ...out, endToEnd: null };
  // End to end against the oracle.
  const o = oracle(ent);
  const delayF = res.findings.filter((f) => f.type === 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY');
  const gotAtRisk = new Set(delayF.flatMap((f) => f.assessment.atRisk.map((l) => l.orderId)));
  const wantAtRisk = new Set(o.delays.flatMap((x) => x.atRisk));
  const tp = [...gotAtRisk].filter((x) => wantAtRisk.has(x)).length;
  const gotValue = Math.round(delayF.reduce((s, f) => s + f.money.amount, 0) * 100) / 100;
  const wantValue = Math.round(o.delays.reduce((s, x) => s + x.valueAtRisk, 0) * 100) / 100;
  const gotBelow = new Set(res.findings.filter((f) => f.type === 'SALE_BELOW_COST').map((f) => f.affected.orders[0]));
  const wantBelow = new Set(o.belowCost.map((x) => x.orderRef));
  const gotOver = new Set(res.findings.filter((f) => f.type === 'OVERDUE_COMMITMENT').map((f) => f.affected.orders[0]));
  const wantOver = new Set(o.overdue);
  const cnt = (g, w) => ({ truth: w.size, found: g.size, tp: [...g].filter((x) => w.has(x)).length, fp: [...g].filter((x) => !w.has(x)).length, fn: [...w].filter((x) => !g.has(x)).length });
  const leakGot = Math.round(res.findings.filter((f) => f.type === 'SALE_BELOW_COST').reduce((s, f) => s + f.money.amount, 0) * 100) / 100;
  const leakWant = Math.round(o.belowCost.reduce((s, x) => s + x.leakage, 0) * 100) / 100;
  out.endToEnd = {
    delayAtRisk: { truth: wantAtRisk.size, found: gotAtRisk.size, tp, fp: gotAtRisk.size - tp, fn: wantAtRisk.size - tp },
    valueAtRisk: { got: gotValue, want: wantValue, exact: Math.abs(gotValue - wantValue) < 0.01 },
    belowCost: cnt(gotBelow, wantBelow), leakage: { got: leakGot, want: leakWant, exact: Math.abs(leakGot - leakWant) < 0.01 },
    overdue: cnt(gotOver, wantOver),
    evidenceComplete: res.findings.every((f) => f.evidenceComplete),
    findings: res.findings.length,
    recommendation: res.comparison ? res.comparison.recommendation.key : null,
    simulatedOutcome: res.verdict ? res.verdict.verdict : null,
    ledgerVerified: res.ledger ? L.verify(res.ledger).ok : null,
  };
  out.permissions = permissionBattery(res);
  return out;
}

// Fixed battery of access checks on this enterprise's model, ledger and action.
function permissionBattery(res) {
  const checks = [];
  const expectRefusal = (name, fn) => { try { fn(); checks.push({ name, pass: false }); } catch (e) { checks.push({ name, pass: /FORBIDDEN|STALE|CONFLICT/.test(e.code || '') }); } };
  const other = { id: 'intruder', tenantId: 'tenant_other', roles: ['owner'] };
  const viewer = { id: 'viewer', tenantId: TENANT, roles: ['viewer'] };
  const ops = { id: 'ops2', tenantId: TENANT, roles: ['operations'] };
  expectRefusal('another tenant cannot read the model', () => M.view(res.model, other));
  expectRefusal('another tenant cannot correct the model', () => M.answer(res.model, [...M.current(res.model).keys()][0], { decision: 'CONFIRM' }, other));
  expectRefusal('a viewer cannot correct the model', () => M.answer(res.model, [...M.current(res.model).keys()][0], { decision: 'CONFIRM' }, viewer));
  const v = M.view(res.model, ops);
  const money = v.filter((a) => a.predicate === 'columnMeaning' && ['unit_price', 'unit_cost'].includes(a.subject.field));
  checks.push({ name: 'money evidence redacted without finance.read', pass: money.length > 0 && money.every((a) => a.evidence.every((e) => e.text.startsWith('[redacted'))) });
  if (res.ledger) {
    expectRefusal('another tenant cannot read the decision ledger', () => L.read(res.ledger, other));
    const copy = JSON.parse(JSON.stringify(res.ledger));
    copy.entries[1].payload = [{ key: 'TAMPERED' }];
    checks.push({ name: 'editing ledger history is detected', pass: !L.verify(copy).ok });
    checks.push({ name: 'nothing leaves the tenant without pooled-learning authorisation', pass: L.shareable(res.ledger).length === 0 });
  }
  if (res.action) {
    expectRefusal('the maker cannot approve their own action', () => A.authorize({ ...res.action, status: 'PENDING_APPROVAL' }, { ...people.maker, roles: ['owner'] }, { inputs: res.inputs, delayedLine: null }));
    expectRefusal('another tenant cannot approve the action', () => A.authorize({ ...res.action, status: 'PENDING_APPROVAL' }, other, { inputs: res.inputs, delayedLine: null }));
    expectRefusal('an operations user cannot approve', () => A.authorize({ ...res.action, status: 'PENDING_APPROVAL' }, ops, { inputs: res.inputs, delayedLine: null }));
  }
  return { passed: checks.filter((c) => c.pass).length, total: checks.length, failed: checks.filter((c) => !c.pass).map((c) => c.name) };
}

function main() {
  const includeDev = process.argv.includes('--split') && process.argv[process.argv.indexOf('--split') + 1] === 'dev';
  const s = suite();
  const ents = process.argv.includes('--dev-only') ? s.dev : includeDev ? [...s.dev, ...s.heldout] : s.heldout;
  const rows = ents.map((e) => ({ id: e.id, split: e.split, headerStyle: e.headerStyle, dateStyle: e.dateStyle, moneyStyle: e.moneyStyle, files: e.files.length, rows: e.files.reduce((n, f) => n + f.rows.length, 0), existing: existingSystem(e), proposed: proposedSystem(e) }));
  const sum = (f) => rows.reduce((n, r) => n + f(r), 0);
  const agg = {
    enterprises: rows.length,
    leakage: leakageCheck(),
    existing: { fieldAccuracy: sum((r) => r.existing.fieldsCorrect) / sum((r) => r.existing.fieldsTotal), actions: sum((r) => r.existing.actions), silentWrong: sum((r) => r.existing.silentWrong), tablesBlockedUntilMapped: sum((r) => r.existing.tablesBlockedUntilMapped) },
    proposed: {
      fieldAccuracyBeforeAnswers: sum((r) => r.proposed.fieldsCorrectBeforeAnswers) / sum((r) => r.proposed.fieldsTotal),
      roleAccuracy: sum((r) => r.proposed.rolesCorrect) / sum((r) => r.proposed.tables),
      relationshipRecall: sum((r) => r.proposed.relationships.correct) / sum((r) => r.proposed.relationships.truth),
      relationshipPrecision: sum((r) => r.proposed.relationships.correct) / Math.max(1, sum((r) => r.proposed.relationships.found)),
      questions: sum((r) => r.proposed.questions), corrections: sum((r) => r.proposed.corrections), silentWrong: sum((r) => r.proposed.silentWrong),
      completedEndToEnd: rows.filter((r) => r.proposed.ok).length,
      delayRecall: sum((r) => (r.proposed.endToEnd ? r.proposed.endToEnd.delayAtRisk.tp : 0)) / sum((r) => (r.proposed.endToEnd ? r.proposed.endToEnd.delayAtRisk.truth : oracle(ents.find((e) => e.id === r.id)).delays.flatMap((x) => x.atRisk).length)),
      delayFalsePositives: sum((r) => (r.proposed.endToEnd ? r.proposed.endToEnd.delayAtRisk.fp : 0)),
      valueAtRiskExact: rows.filter((r) => r.proposed.endToEnd && r.proposed.endToEnd.valueAtRisk.exact).length,
      belowCostRecall: sum((r) => (r.proposed.endToEnd ? r.proposed.endToEnd.belowCost.tp : 0)) / Math.max(1, sum((r) => (r.proposed.endToEnd ? r.proposed.endToEnd.belowCost.truth : 0))),
      belowCostFalsePositives: sum((r) => (r.proposed.endToEnd ? r.proposed.endToEnd.belowCost.fp : 0)),
      leakageExact: rows.filter((r) => r.proposed.endToEnd && r.proposed.endToEnd.leakage.exact).length,
      overdueRecall: sum((r) => (r.proposed.endToEnd ? r.proposed.endToEnd.overdue.tp : 0)) / Math.max(1, sum((r) => (r.proposed.endToEnd ? r.proposed.endToEnd.overdue.truth : 0))),
      overdueFalsePositives: sum((r) => (r.proposed.endToEnd ? r.proposed.endToEnd.overdue.fp : 0)),
      evidenceComplete: rows.filter((r) => r.proposed.endToEnd && r.proposed.endToEnd.evidenceComplete).length,
      permissions: { passed: sum((r) => (r.proposed.permissions ? r.proposed.permissions.passed : 0)), total: sum((r) => (r.proposed.permissions ? r.proposed.permissions.total : 0)) },
      simulatedOutcomesMatched: rows.filter((r) => r.proposed.endToEnd && r.proposed.endToEnd.simulatedOutcome === 'MATCHED').length,
      msMedian: rows.map((r) => r.proposed.ms).sort((a, b) => a - b)[Math.floor(rows.length / 2)],
      modelCalls: 0, costUsd: 0,
    },
    llmRaw: 'NOT RUN (requires approved model spend; protocol in bench/deep-core/LLM_BASELINE.md)',
    rag: 'NOT RUN (requires approved model spend; protocol in bench/deep-core/LLM_BASELINE.md)',
  };
  const dir = path.join(__dirname, 'results');
  fs.mkdirSync(dir, { recursive: true });
  const result = { generatedBy: 'bench/deep-core/run.js', node: process.version, aggregate: agg, enterprises: rows };
  fs.writeFileSync(path.join(dir, includeDev ? 'latest-with-dev.json' : 'latest.json'), `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify(agg, null, 2));
  for (const r of rows) console.log(`${r.id.padEnd(34)} existing acc ${(r.existing.accuracy * 100).toFixed(0)}% actions ${r.existing.actions} silent ${r.existing.silentWrong} | proposed acc ${(r.proposed.accuracyBeforeAnswers * 100).toFixed(0)}% q ${r.proposed.questions} silent ${r.proposed.silentWrong} ok ${r.proposed.ok}${r.proposed.stoppedAt ? `@${r.proposed.stoppedAt}` : ''} ${r.proposed.endToEnd ? `atRisk ${r.proposed.endToEnd.delayAtRisk.tp}/${r.proposed.endToEnd.delayAtRisk.truth} fp ${r.proposed.endToEnd.delayAtRisk.fp} value ${r.proposed.endToEnd.valueAtRisk.exact ? 'exact' : `${r.proposed.endToEnd.valueAtRisk.got} vs ${r.proposed.endToEnd.valueAtRisk.want}`}` : ''} ${Math.round(r.proposed.ms)}ms`);
}

main();

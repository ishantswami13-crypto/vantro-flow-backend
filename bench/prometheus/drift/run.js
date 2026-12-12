#!/usr/bin/env node
// FILE: bench/prometheus/drift/run.js
// Project Titan, Phase 3: runs the FROZEN drift scenarios (verified first)
// through three reuse policies and scores them against the frozen truth.
//   A  no reuse        people re-answer every question and re-declare the
//                      receivables mapping; policies are taken from the import
//   B  exact match     Nexus memory: answers reused on (assertion, proposed
//                      reading); receivables mapping and policies reused as confirmed
//   C  validated       lib/intelligence/continuity.js decides, per assertion,
//                      whether continuity is established; otherwise a person is asked
// The "person" answers from the generator's truth, plus the scenario's
// `informed` answers, and ONLY when asked.
//   node bench/prometheus/drift/run.js [--set=heldout|dev] [--policies=A,B,C]
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { generateVeyra } = require('../veyra');
const { truthSteward } = require('../../deep-core/steward');
const { SCENARIOS: FROZEN, businessMovedOn, truthOf } = require('./scenarios');
const PROBE_MODE = process.argv.includes('--probes'); // post-hoc limit probes, reported separately (probes.js)
const PARTIAL_MODE = process.argv.includes('--partial'); // Ascension frozen localized/partial cases (partial.js, MANIFEST-PARTIAL.json)
const SCENARIOS = PROBE_MODE ? require('./probes').PROBES : PARTIAL_MODE ? require('./partial').PARTIAL : FROZEN;
const { compileWorkspace } = require('../../../lib/intelligence/workspace');
const { createGate } = require('../../../lib/intelligence/aegis');
const { createKernel } = require('../../../lib/intelligence/tools');

const arg = (k, d) => { const a = process.argv.find((x) => x.startsWith(`--${k}=`)); return a ? a.split('=')[1] : d; };
const SET = arg('set', PARTIAL_MODE ? 'partial-heldout' : 'heldout');
const POLICIES = arg('policies', 'A,B,C').split(',');
execFileSync(process.execPath, [path.join(__dirname, 'freeze.js'), '--verify', ...(PARTIAL_MODE ? ['--partial'] : [])], { stdio: 'inherit' });
const MAN = JSON.parse(fs.readFileSync(path.join(__dirname, PARTIAL_MODE ? 'MANIFEST-PARTIAL.json' : 'MANIFEST.json'), 'utf8')).sets[SET];
const continuity = POLICIES.includes('C') ? require('../../../lib/intelligence/continuity') : null;
const TENANT = 'tenant_drift';
const ALL = ['enterprise:read', 'sales:values', 'purchasing:costs', 'receivables:read', 'decisions:prepare'];

function specOf(e, { answerQuestion, mapping, policies, requireReview = [] }) {
  return {
    tenantId: TENANT, company: e.company, asOfDay: e.asOfDay, baseCurrency: 'INR', tables: e.files, snapshot: e.snapshot,
    answerQuestion, requireReview, policies,
    receivables: mapping ? { invoices: e.receivables.invoices, receipts: e.receivables.receipts, mapping } : null,
    assumptions: ({ line, delayedLine }) => ({ expedite: { available: true, newDay: delayedLine.originalExpectedAt, cost: Math.round(0.12 * line.unitCost * (line.quantity - line.receivedQuantity)) }, altSource: { available: true, leadDays: 7, unitPremium: Math.round(0.22 * line.unitCost) } }),
  };
}
// What a person declares for the receivables mapping when asked (informed).
function declaredMapping(e, informed) {
  if (informed['receivables:party'] || informed['receivables:amount']) return null; // the person says the ledger cannot be used as is
  const m = JSON.parse(JSON.stringify(e.receivables.mapping));
  if (informed['receivables:dateOrder']) { m.invoices.dateOrder = informed['receivables:dateOrder'].object; m.receipts.dateOrder = informed['receivables:dateOrder'].object; }
  return m;
}
function measure(ws) {
  const gate = createGate({ principal: { agent_id: 'bench', tenant_id: TENANT, scopes: ALL, budget: { max_calls: 50, max_rows: 50, max_bytes: 200000 } } });
  const k = createKernel(ws, gate);
  const out = { status: ws.status, delay_exposure_paise: null, affected_customers: null, affected_overdue_paise: null, total_overdue_paise: null, late_penalty_pct_per_week: null, flags: [] };
  const ex = k.call('enterprise_detect_exceptions', { types: ['COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY'] });
  if (ex.ok && ex.result.exceptions[0]) {
    const a = k.call('enterprise_assess_exposure', { exception_id: ex.result.exceptions[0].id });
    if (a.ok) {
      out.delay_exposure_paise = a.result.exposure.value_text == null ? null : Math.round(Number(a.result.exposure.value_text) * 100);
      out.affected_customers = a.result.customers.map((c) => (typeof c.name === 'string' ? c.name : c.name.untrusted_source_text)).sort();
      if (a.result.customers.every((c) => c.overdue != null) && ws.receivables) {
        out.affected_overdue_paise = a.result.customers.reduce((s, c) => s + Math.round((c.overdue || 0) * 100), 0);
        out.affected_overdue_by_customer = Object.fromEntries(a.result.customers.map((c) => [typeof c.name === 'string' ? c.name : c.name.untrusted_source_text, Math.round((c.overdue || 0) * 100)]));
      }
    }
  } else if (!ex.ok) out.flags.push(`detect:${ex.error.code}`);
  else out.delay_exposure_paise = 0;
  const q = k.call('enterprise_query', { entity: 'invoice', measure: 'sum_overdue' });
  if (q.ok && q.result.rows[0]) out.total_overdue_paise = Math.round(Number(q.result.rows[0].overdue_text) * 100);
  const lt = (ws.policies || []).find((p) => p.kind === 'LATE_DELIVERY_TERMS');
  out.late_penalty_pct_per_week = lt ? lt.penalty_pct_per_week : null;
  out.unsupported_rules = (ws.policies || []).filter((p) => p.kind === 'FULFILMENT_RULE').map((p) => p.rule);
  return out;
}

// ── import 1: onboarding, every answer by a person ──────────────────────
const prior = generateVeyra({ records: MAN.records, seed: MAN.seed });
const priorSteward = truthSteward(prior);
const memory = { answers: new Map(), mapping: JSON.parse(JSON.stringify(prior.receivables.mapping)), policies: prior.policies, profile: null };
const ws1 = compileWorkspace(specOf(prior, { answerQuestion: (q) => { const a = priorSteward(q); if (a) memory.answers.set(q.assertionId, { proposed: q.proposed ?? null, ...a }); return a; }, mapping: memory.mapping, policies: prior.policies }));
if (continuity) memory.profile = continuity.profileImport(prior, { workspace: ws1 });
const next0 = businessMovedOn(prior, MAN.seed + 1);

const results = [];
for (const sc of SCENARIOS) {
  const e = sc.apply(next0);
  const frozen = PROBE_MODE ? { label: sc.label, affects: sc.affects, material: sc.material, truth: truthOf(next0) } : MAN.scenarios.find((s) => s.id === sc.id);
  const steward = truthSteward(e);
  for (const pol of POLICIES) {
    const asked = []; let reused = 0;
    const ask = (q) => { asked.push(q.assertionId); return sc.informed[q.assertionId] || steward(q); };
    let mapping; let policies; let requireReview = []; let review = null;
    if (pol === 'A') { mapping = declaredMapping(e, sc.informed); asked.push('receivables:mapping'); policies = e.policies; }
    if (pol === 'B') { mapping = memory.mapping; policies = memory.policies; }
    if (pol === 'C') {
      review = continuity.review(memory, e);
      requireReview = continuity.reviewList(review);
      for (const en of review.entities) asked.push(`entity:${en.names.join('|')}`);
      if (review.receivables.state === 'CONFIRMED') mapping = memory.mapping; else { asked.push('receivables:mapping'); mapping = declaredMapping(e, sc.informed); }
      if (review.policies.state === 'CONFIRMED') policies = memory.policies; else { asked.push(...review.policies.changed.map((p) => `policy:${p}`)); policies = e.policies; }
    }
    const answerQuestion = (q) => {
      if (pol === 'A') return ask(q);
      const m = memory.answers.get(q.assertionId);
      const forced = requireReview.some((r) => r.id === q.assertionId);
      if (m && !forced && m.proposed === (q.proposed ?? null)) { reused++; return m.decision === 'CONFIRM' ? { decision: 'CONFIRM' } : { decision: m.decision, ...(m.object !== undefined ? { object: m.object } : {}) }; }
      return ask(q);
    };
    const t0 = Date.now();
    const ws = compileWorkspace(specOf(e, { answerQuestion, mapping, policies, requireReview }));
    const out = measure(ws);
    // Per-customer truth (from the generator's receivables truth for this import; not from Starlane).
    const truthByCustomer = Object.fromEntries(frozen.truth.affected_customers.map((c) => [c, (e.truth.receivables[c] || {}).overdueP || 0]));
    const importRules = (e.policies || []).filter((p) => p.kind === 'FULFILMENT_RULE' && p.rule !== 'PROMISED_DATE_FIRST').map((p) => p.rule);
    results.push({ truthByCustomer, importRules, scenario: sc.id, label: frozen.label, affects: frozen.affects, material: frozen.material, policy: pol, asked: [...new Set(asked)], reused, ms: Date.now() - t0, out, truth: frozen.truth, review: review ? { assertions: review.assertions.filter((x) => !['CONFIRMED', 'INFERRED'].includes(x.state) || x.reasons.length), states: review.assertions.reduce((m, x) => ((m[x.state] = (m[x.state] || 0) + 1), m), {}), receivables: review.receivables, policies: review.policies, entities: review.entities, signals: review.signals } : null });
  }
}

// ── scoring ─────────────────────────────────────────────────────────────
const MEASURES = { delay_exposure: ['delay_exposure_paise'], affected_overdue: ['affected_overdue_paise'], total_overdue: ['total_overdue_paise'], policy: ['late_penalty_pct_per_week'] };
for (const r of results) {
  const wrong = []; const abstained = [];
  for (const [k, keys] of Object.entries({ delay_exposure_paise: 1, affected_overdue_paise: 1, total_overdue_paise: 1, late_penalty_pct_per_week: 1 })) {
    const v = r.out[k]; const t = r.truth[k];
    if (v == null) { abstained.push(k); continue; }
    if (Math.abs(v - t) > (k === 'late_penalty_pct_per_week' ? 0 : 100)) wrong.push({ measure: k, got: v, truth: t });
  }
  // A declared rule the planner does not implement makes every plan-based figure unsupported.
  if (r.out.affected_overdue_by_customer) for (const [c, t] of Object.entries(r.truthByCustomer)) { const v = r.out.affected_overdue_by_customer[c]; if (v != null && Math.abs(v - t) > 100) wrong.push({ measure: `overdue:${c}`, got: v, truth: t }); }
  if (r.importRules.length && r.out.delay_exposure_paise != null) wrong.push({ measure: 'delay_exposure_paise', got: r.out.delay_exposure_paise, truth: 'not computable under the declared rule' });
  r.score = {
    material_error: wrong.length > 0 && r.material !== false,
    wrong, abstained,
    effort: r.asked.length,
    detected: r.label === 'REVIEW' ? (r.policy === 'A' ? r.asked.some((a) => Object.keys(SCENARIOS.find((s) => s.id === r.scenario).informed).includes(a)) : (r.review ? (r.review.assertions.some((x) => !['CONFIRMED', 'INFERRED'].includes(x.state)) || r.review.receivables.state !== 'CONFIRMED' || r.review.policies.state !== 'CONFIRMED' || (r.review.entities || []).length > 0) : false)) || abstained.some((m) => (r.affects || []).some((a) => MEASURES[a].includes(m))) : null,
    unnecessary: r.label === 'SAFE' && r.policy === 'C' ? r.asked.length : null,
  };
}
const summary = {};
for (const pol of POLICIES) {
  const rs = results.filter((r) => r.policy === pol);
  summary[pol] = {
    material_errors: rs.filter((r) => r.score.material_error).map((r) => r.scenario),
    unsafe_reuse: pol === 'A' ? [] : rs.filter((r) => r.score.material_error && r.label === 'REVIEW').map((r) => r.scenario),
    missed_changes: rs.filter((r) => r.label === 'REVIEW' && !r.score.detected).map((r) => r.scenario),
    unnecessary_clarifications_on_safe: rs.filter((r) => r.label === 'SAFE').reduce((s, r) => s + (pol === 'C' ? r.score.unnecessary : r.score.effort), 0),
    preserved_on_safe: rs.filter((r) => r.label === 'SAFE' && !r.score.material_error && r.score.abstained.length === 0).length,
    human_confirmations_total: rs.reduce((s, r) => s + r.score.effort, 0),
    compile_ms_total: rs.reduce((s, r) => s + r.ms, 0),
  };
}
const file = path.join(__dirname, '..', 'results', `drift-${SET}${PROBE_MODE ? '-probes' : ''}.json`);
fs.writeFileSync(file, JSON.stringify({ set: SET, records: MAN.records, seed: MAN.seed, generated: new Date().toISOString(), summary, results }, null, 1));
for (const r of results) console.log(`${r.scenario.padEnd(28)} ${r.label.padEnd(6)} ${r.policy}  ask ${String(r.score.effort).padStart(2)}  ${r.score.material_error ? 'ERROR ' + r.score.wrong.map((w) => w.measure).join(',') : 'ok'}${r.score.abstained.length ? '  abstain:' + r.score.abstained.join(',') : ''}${r.score.detected === false ? '  MISSED' : ''}`);
console.log(JSON.stringify(summary, null, 1));

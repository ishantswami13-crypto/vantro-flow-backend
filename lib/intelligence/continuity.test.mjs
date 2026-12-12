// Project Titan: semantic continuity checks (in process, synthetic data only).
//  - an assertion sent back for review blocks strict materialization until a
//    person answers; a REJECT of a drifted money/quantity field blocks rather
//    than silently dropping the field;
//  - an unknown unit price makes exposure UNKNOWN, never zero;
//  - the frozen drift benchmark (dev set) keeps validated reuse at zero
//    material errors and zero clarifications on the SAFE scenarios.
// Zero errors on this benchmark is not proof of safety on real data.
import assert from 'node:assert';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const M = require('../domain/semantics/model');
const { fromGenerator } = require('./datasets');
const { compileWorkspace } = require('./workspace');
const { createGate } = require('./aegis');
const { createKernel } = require('./tools');
const continuity = require('./continuity');

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log(`ok ${name}`); };
const ALL = ['enterprise:read', 'sales:values', 'purchasing:costs', 'receivables:read', 'decisions:prepare'];
const kernelOf = (ws) => createKernel(ws, createGate({ principal: { agent_id: 'agent:test', tenant_id: 'tenant_a', scopes: ALL } }));

const g = fromGenerator(1000, 20261210, 'tenant_a');
const base = compileWorkspace(g.spec);
const priceField = [...M.current(base.model).values()].find((a) => a.predicate === 'columnMeaning' && a.subject.field === 'unit_price' && a.object && /order|contract|sales/i.test(a.subject.table + (M.current(base.model).get(`role:${a.subject.table}`) || {}).object));

ok('baseline workspace is READY with a priced exposure', () => {
  assert.strictEqual(base.status, 'READY');
  const K = kernelOf(base);
  const id = K.call('enterprise_detect_exceptions', { types: ['COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY'] }).result.exceptions[0].id;
  assert.ok(K.call('enterprise_assess_exposure', { exception_id: id }).result.exposure.value_text);
});

ok('requireReview reopens an assertion with DRIFT evidence, and strict materialization blocks until answered', () => {
  assert.ok(priceField, 'order price assertion found');
  const ws = compileWorkspace({ ...g.spec, answerQuestion: (q) => (q.assertionId === priceField.id ? null : g.spec.answerQuestion(q)), requireReview: [{ id: priceField.id, reason: 'test drift' }] });
  const cur = M.current(ws.model).get(priceField.id);
  assert.strictEqual(cur.status, 'NEEDS_CONFIRMATION');
  assert.ok(cur.evidence.some((e) => e.kind === 'DRIFT'));
  assert.strictEqual(ws.status, 'NEEDS_CLARIFICATION');
});

ok('REJECT of a drifted price column blocks (it is not silently dropped)', () => {
  const ws = compileWorkspace({ ...g.spec, answerQuestion: (q) => (q.assertionId === priceField.id ? { decision: 'REJECT', reason: 'now tax inclusive' } : g.spec.answerQuestion(q)), requireReview: [{ id: priceField.id, reason: 'test drift' }] });
  assert.strictEqual(M.current(ws.model).get(priceField.id).status, 'REJECTED');
  assert.strictEqual(ws.status, 'NEEDS_CLARIFICATION');
  assert.ok(ws.rec.blocked.some((b) => (b.blockedBy || []).includes(priceField.id)));
});

ok('order lines with no usable unit price give exposure UNKNOWN, never zero', () => {
  // Kernel path checked directly: the prices are removed after compilation,
  // as happens when a price column is rejected at onboarding without drift.
  const ws2 = compileWorkspace({ ...g.spec });
  for (const o of ws2.inputs.orderLines) o.unitPrice = null;
  for (const f of ws2.findings) { f._exactPaise = null; f._priceUnknown = true; }
  const K = kernelOf(ws2);
  const ex = K.call('enterprise_detect_exceptions', { types: ['COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY'] }).result.exceptions[0];
  assert.strictEqual(ex.value, null);
  const r = K.call('enterprise_assess_exposure', { exception_id: ex.id }).result;
  assert.strictEqual(r.exposure.status, 'UNKNOWN');
  assert.strictEqual(r.exposure.value_text, null);
  assert.ok(r.lines.every((l) => l.price_unknown === true && l.value === null));
});

ok('continuity states never include a confidence percentage', () => {
  const memory = { answers: new Map(), mapping: g.spec.receivables && g.spec.receivables.mapping, policies: g.spec.policies, profile: continuity.profileImport(g.enterprise, { workspace: base }) };
  const r = continuity.review(memory, g.enterprise);
  const states = new Set(r.assertions.map((a) => a.state));
  for (const s of states) assert.ok(['CONFIRMED', 'INFERRED', 'UNCERTAIN', 'CONFLICTING', 'STALE', 'REQUIRES_REVIEW'].includes(s), s);
  assert.ok(!/confidence|%\s*sure|probability/i.test(JSON.stringify(r).replace(/\d+% of \d+ continuing records/g, '')));
  assert.strictEqual(continuity.reviewList(r).length, 0, 'an unchanged re-import needs no review');
});

ok('frozen drift benchmark (dev): validated reuse has 0 material errors, 0 missed changes, 0 clarifications on SAFE', () => {
  execFileSync(process.execPath, [path.join(process.cwd(), 'bench/prometheus/drift/run.js'), '--set=dev', '--policies=C'], { stdio: 'ignore' });
  const r = require(path.join(process.cwd(), 'bench/prometheus/results/drift-dev.json'));
  assert.deepStrictEqual(r.summary.C.material_errors, []);
  assert.deepStrictEqual(r.summary.C.missed_changes, []);
  assert.strictEqual(r.summary.C.unnecessary_clarifications_on_safe, 0);
});

console.log(`\ntitan continuity: ${n} checks passed`);

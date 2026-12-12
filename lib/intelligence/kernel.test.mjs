// Project Prometheus kernel checks, in process (no MCP SDK needed): exact
// money against the independent oracle, abstention, scope redaction, tenant
// isolation, contract enforcement. The protocol-level harness is
// mcp/enterprise-intelligence/harness.test.js.
import assert from 'node:assert';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { fromGenerator, specFor } = require('./datasets');
const { compileWorkspace } = require('./workspace');
const { createGate } = require('./aegis');
const { createKernel } = require('./tools');

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log(`ok ${name}`); };
const ALL = ['enterprise:read', 'sales:values', 'purchasing:costs', 'receivables:read', 'decisions:prepare'];
const kernel = (spec, scopes = ALL, tenant = 'tenant_a') => createKernel(compileWorkspace(spec), createGate({ principal: { agent_id: 'agent:test', tenant_id: tenant, scopes } }));

const g = fromGenerator(1000, 20261210, 'tenant_a');
const K = kernel(g.spec);
const exId = K.call('enterprise_detect_exceptions', { types: ['COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY'] }).result.exceptions[0].id;

ok('exposure equals the independent oracle exactly', () => {
  const r = K.call('enterprise_assess_exposure', { exception_id: exId }).result;
  const o = g.enterprise.truth.oracle.delays[0];
  assert.strictEqual(r.exposure.value_text, o.valueAtRisk.toFixed(2));
  assert.deepStrictEqual(r.lines.map((l) => l.order_ref).sort(), o.atRisk);
});
ok('total overdue receivables equal the integer-paise truth', () => {
  const r = K.call('enterprise_query', { entity: 'invoice', measure: 'sum_overdue' }).result;
  const t = Object.values(g.enterprise.truth.receivables).reduce((s, x) => s + BigInt(x.overdueP), 0n);
  assert.strictEqual(r.rows[0].overdue_text, `${t / 100n}.${String(t % 100n).padStart(2, '0')}`);
});
ok('abstains when meaning is unconfirmed', () => {
  const U = kernel(specFor('orvane-unconfirmed:1000', 'tenant_a'));
  assert.strictEqual(U.call('enterprise_detect_exceptions', {}).error.code, 'ABSTAINED');
});
ok('money is redacted without the scope, sums refused', () => {
  const R = kernel(g.spec, ['enterprise:read']);
  const e = R.call('enterprise_detect_exceptions', { limit: 1 }).result.exceptions[0];
  assert.strictEqual(e.value.redacted, true);
  assert.strictEqual(R.call('enterprise_query', { entity: 'order_line', measure: 'sum_value' }).error.code, 'FORBIDDEN');
  assert.strictEqual(R.call('enterprise_assess_exposure', { exception_id: exId }).error.code, 'FORBIDDEN');
});
ok('another tenant cannot see this tenant\'s ids', () => {
  const B = kernel(specFor('orvane-b:1000', 'tenant_b'), ALL, 'tenant_b');
  assert.strictEqual(B.call('enterprise_assess_exposure', { exception_id: exId }).error.code, 'NOT_FOUND');
  assert.strictEqual(B.call('enterprise_search', { query: 'Kalinga' }).result.total_matches, 0);
});
ok('closed contracts refuse extra arguments', () => {
  assert.strictEqual(K.call('enterprise_describe', { tenant_id: 'tenant_b' }).error.code, 'INVALID_ARGUMENT');
  assert.strictEqual(K.call('enterprise_search', { query: 'x', sql: 'select 1' }).error.code, 'INVALID_ARGUMENT');
});
ok('the decision proposal executes nothing', () => {
  const p = K.call('enterprise_prepare_decision', { exception_id: exId }).result.proposal;
  assert.strictEqual(p.status, 'PROPOSED_NOT_AUTHORISED');
  assert.match(p.executes, /^NOTHING/);
});
console.log(`\nprometheus kernel: ${n} checks passed`);

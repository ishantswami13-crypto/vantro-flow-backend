// Project Titan: version-bound evidence, in process (synthetic data only).
// Two versions of one workspace: v2 drops the last supply row and changes
// the first. A citation made in v1 must come back as cited, with each row's
// status in v2; current cells are never presented as the cited ones.
import assert from 'node:assert';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { fromGenerator } = require('./datasets');
const { compileWorkspace } = require('./workspace');
const { createGate } = require('./aegis');
const { createKernel } = require('./tools');

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log(`ok ${name}`); };
const ALL = ['enterprise:read', 'sales:values', 'purchasing:costs', 'receivables:read', 'decisions:prepare'];
const g = fromGenerator(1000, 20261210, 'tenant_a');
const ws1 = compileWorkspace(g.spec);
const supplyName = 'proc_open_a.csv'; // purchase lines (has unit_cost)
const tables2 = g.spec.tables.map((t) => {
  if (t.name !== supplyName) return t;
  const rows = t.rows.slice(0, -1).map((r) => r.slice());
  rows[0][rows[0].length - 1] = `${rows[0][rows[0].length - 1]} (amended)`;
  return { ...t, rows };
});
const ws2 = compileWorkspace({ ...g.spec, tables: tables2 });
const last = ws1.sources.get(supplyName).rows.length + 1; // sheet row number of the dropped row
const src = (opts = {}) => ({ current: () => ws2, retired: () => null, version: () => 2, versionHistory: () => [{ version: 1, digest: ws1.digest, ids: [], retired_by: 'supply export amended' }, { version: 2, digest: ws2.digest, ids: [], retired_by: null }], historical: (d) => (d === ws1.digest ? ws1 : null), ...opts });
const K = (o, scopes = ALL, extra = {}) => createKernel(src(o), createGate({ principal: { agent_id: 'agent:test', tenant_id: 'tenant_a', scopes, ...extra } }));

ok('the two versions differ', () => assert.notStrictEqual(ws1.digest, ws2.digest));

ok('a v1 citation comes back AS CITED, marked historical, with per-row status in v2', () => {
  const r = K().call('enterprise_get_evidence', { refs: [{ file: supplyName, row: 2 }, { file: supplyName, row: 3 }, { file: supplyName, row: last }], workspace_digest: ws1.digest });
  assert.ok(r.ok, JSON.stringify(r.error));
  assert.strictEqual(r.result.historical, true);
  assert.strictEqual(r.result.resolved_against.version, 1);
  assert.strictEqual(r.result.current.version, 2);
  assert.match(r.result.rows[0].current_status, /^CHANGED_SINCE/);
  assert.match(r.result.rows[1].current_status, /^UNCHANGED_SINCE/);
  assert.match(r.result.rows[2].current_status, /^ABSENT_NOW/);
  const lastCell = r.result.rows[0].cells[r.result.rows[0].cells.length - 1].cell;
  assert.ok(!JSON.stringify(lastCell).includes('(amended)'), 'cited cell, not the current one');
});

ok('a row deleted since v1 cannot be read against v2 (NOT_FOUND), only as a historical citation', () => {
  const r = K().call('enterprise_get_evidence', { refs: [{ file: supplyName, row: last }], workspace_digest: ws2.digest });
  assert.strictEqual(r.error.code, 'NOT_FOUND');
});

ok('without a digest: current cells, explicitly marked UNBOUND', () => {
  const r = K().call('enterprise_get_evidence', { refs: [{ file: supplyName, row: 2 }] });
  assert.ok(r.ok);
  assert.strictEqual(r.result.historical, false);
  assert.match(r.result.warning, /^UNBOUND/);
});

ok('where the source requires it (versioned MCP), an omitted digest is refused', () => {
  const r = K({ requireEvidenceDigest: true }).call('enterprise_get_evidence', { refs: [{ file: supplyName, row: 2 }] });
  assert.strictEqual(r.error.code, 'INVALID_ARGUMENT');
});

ok('a digest whose version cannot be rebuilt: STALE, nothing resolved', () => {
  const r = K({ historical: () => null }).call('enterprise_get_evidence', { refs: [{ file: supplyName, row: 2 }], workspace_digest: ws1.digest });
  assert.strictEqual(r.error.code, 'STALE');
  assert.strictEqual(r.error.detail.computed_in_version, 1);
});

ok('historical rows obey TODAY\'s money scope', () => {
  const r = K({}, ['enterprise:read']).call('enterprise_get_evidence', { refs: [{ file: supplyName, row: 2 }], workspace_digest: ws1.digest });
  assert.ok(r.ok);
  const cost = r.result.rows[0].cells.filter((c) => c.meaning === 'unit_cost');
  assert.ok(cost.length && cost.every((c) => c.cell.redacted === true));
});

ok('historical citations cannot cross tenants', () => {
  const r = createKernel(src(), createGate({ principal: { agent_id: 'agent:x', tenant_id: 'tenant_b', scopes: ALL } })).call('enterprise_get_evidence', { refs: [{ file: supplyName, row: 2 }], workspace_digest: ws1.digest });
  assert.strictEqual(r.error.code, 'FORBIDDEN');
});

console.log(`\ntitan evidence: ${n} checks passed`);

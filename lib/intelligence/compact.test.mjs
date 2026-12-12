// Titan: compact results are lossless on every archived benchmark result and on fresh kernel output.
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { compact, expand } = require('./compact');
const { fromGenerator } = require('./datasets');
const { compileWorkspace } = require('./workspace');
const { createGate } = require('./aegis');
const { createKernel } = require('./tools');
const canon = (o) => JSON.stringify(o, (k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort()) : v));
const strip = (o) => { const x = JSON.parse(JSON.stringify(o)); if (x.result) delete x.result.computed_by; return x; };
let n = 0; let before = 0; let after = 0;
for (const S of ['B', 'C']) {
  const d = path.join(process.cwd(), 'bench/prometheus/results/titan-agent-benchmark', S, 'q');
  for (const f of fs.readdirSync(d).filter((x) => x.endsWith('.out.json'))) {
    const o = JSON.parse(fs.readFileSync(path.join(d, f), 'utf8'));
    assert.strictEqual(canon(expand(compact(o))), canon(strip(o)), `${S}/${f}`);
    before += JSON.stringify(o).length; after += JSON.stringify(compact(o)).length; n++;
  }
}
const g = fromGenerator(1000, 20261210, 'tenant_a');
const K = createKernel(compileWorkspace(g.spec), createGate({ principal: { agent_id: 'a', tenant_id: 'tenant_a', scopes: ['enterprise:read', 'sales:values', 'purchasing:costs', 'receivables:read', 'decisions:prepare'] } }));
const ex = K.call('enterprise_detect_exceptions', {});
for (const [t, a] of [['enterprise_describe', {}], ['enterprise_detect_exceptions', {}], ['enterprise_assess_exposure', { exception_id: ex.result.exceptions.find((x) => x.type === 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY').id }]]) {
  const r = K.call(t, a); assert.ok(r.ok);
  assert.strictEqual(canon(expand(compact(r))), canon(strip(r)), t); n++;
}
const tricky = { result: { a: '§0', b: null, c: [], d: [{ x: 1, y: 2 }, { x: 3, y: 4 }, { x: 5, y: 6 }], m: { value: 12.5, value_text: '12.50', currency: 'INR' } } };
assert.strictEqual(canon(expand(compact(tricky))), canon(tricky)); n++;
console.log(`compact: ${n} results round-trip exactly; archived chars ${before} -> ${after} (${((1 - after / before) * 100).toFixed(1)}% smaller)`);

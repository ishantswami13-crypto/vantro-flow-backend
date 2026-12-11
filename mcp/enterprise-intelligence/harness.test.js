'use strict';
// Protocol-level proof for the Stage I MCP server, using the official MCP SDK
// client over the real stdio transport (the server runs as a child process,
// exactly as a desktop agent would start it). Synthetic data only.
//
//   cd mcp/enterprise-intelligence && npm install && npm test
//
// This is a protocol harness, not an LLM. It proves the contract, the
// authority controls and the numbers; it does not prove that any particular
// model uses the tools well.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { generate } = require('../../bench/prometheus/enterprise');

const P = (f) => path.join(__dirname, 'principals', f);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'starlane-ei-'));

async function connect({ dataset = 'orvane:1000', principal = P('analyst-full.json'), env = {} } = {}) {
  const transport = new StdioClientTransport({
    command: process.execPath, args: [path.join(__dirname, 'server.js')],
    env: { PATH: process.env.PATH, STARLANE_EI_DATASET: dataset, STARLANE_EI_PRINCIPAL: principal, ...env }, stderr: 'ignore',
  });
  const client = new Client({ name: 'starlane-ei-harness', version: '0.1.0' });
  await client.connect(transport);
  const call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    const body = JSON.parse(r.content[0].text);
    return { isError: !!r.isError, ...body, _bytes: Buffer.byteLength(r.content[0].text) };
  };
  return { client, call, close: () => client.close() };
}

const truth = generate({ records: 1000 }).truth;

test('tools/list: 13 read-only tools with closed input schemas', async () => {
  const c = await connect();
  try {
    const { tools } = await c.client.listTools();
    assert.strictEqual(tools.length, 13);
    for (const t of tools) {
      assert.match(t.name, /^enterprise_[a-z_]+$/);
      assert.strictEqual(t.annotations.readOnlyHint, true);
      assert.strictEqual(t.annotations.destructiveHint, false);
      assert.strictEqual(t.inputSchema.additionalProperties, false, `${t.name} schema must be closed`);
    }
    assert.ok(!tools.some((t) => /sql|exec|write|send|approve|pay|delete|file|connector/i.test(t.name)));
  } finally { await c.close(); }
});

test('external agent flow: supplier delay -> exact exposure -> interventions -> evidence-backed proposal', async () => {
  const c = await connect();
  try {
    const d = await c.call('enterprise_describe');
    assert.strictEqual(d.status, 'READY');
    const ex = await c.call('enterprise_detect_exceptions', { types: ['COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY'] });
    assert.strictEqual(ex.exceptions.length, 1);
    const id = ex.exceptions[0].id;
    const sup = await c.call('enterprise_resolve_entity', { name: 'kalinga castings', type: 'supplier' });
    assert.strictEqual(sup.status, 'RESOLVED');
    const rel = await c.call('enterprise_get_relationships', { entity_id: sup.entity.id, depth: 3, limit: 100 });
    assert.ok(rel.edges.some((e) => e.type === 'SUPPLIES') && rel.edges.some((e) => e.type === 'DELIVERS') && rel.edges.some((e) => e.type === 'BUILT_FROM'));
    const exp = await c.call('enterprise_assess_exposure', { exception_id: id });
    const oracle = truth.oracle.delays[0];
    assert.strictEqual(exp.exposure.value_text, oracle.valueAtRisk.toFixed(2), 'exposure must equal the independent oracle exactly');
    assert.deepStrictEqual(exp.lines.map((l) => l.order_ref).sort(), oracle.atRisk);
    assert.ok(exp.customers.every((x) => x.outstanding != null), 'receivables joined for every affected customer');
    const ev = await c.call('enterprise_get_evidence', { refs: exp.lines.map((l) => l.evidence) });
    for (const [i, row] of ev.rows.entries()) assert.strictEqual(row.cells.find((x) => x.meaning === 'order_ref').cell, exp.lines[i].order_ref);
    const cmp = await c.call('enterprise_compare_interventions', { exception_id: id });
    assert.ok(cmp.options.length >= 4 && cmp.recommendation.key);
    const prop = await c.call('enterprise_prepare_decision', { exception_id: id, option: 'EXPEDITE' });
    assert.strictEqual(prop.proposal.status, 'PROPOSED_NOT_AUTHORISED');
    assert.match(prop.proposal.executes, /^NOTHING/);
    assert.ok(prop.proposal.evidence_refs.length >= exp.lines.length + 1);
    assert.ok(prop.proposal.policies_triggered.some((p) => p.id === 'POL-COMMS-01'));
  } finally { await c.close(); }
});

test('ambiguity: the kernel abstains instead of guessing', async () => {
  const c = await connect();
  try {
    const r = await c.call('enterprise_resolve_entity', { name: 'Deccan Pumps Unit', type: 'customer' });
    assert.strictEqual(r.status, 'AMBIGUOUS');
    const u = await connect({ dataset: 'orvane-unconfirmed:1000' });
    try {
      const x = await u.call('enterprise_detect_exceptions');
      assert.ok(x.isError); assert.strictEqual(x.error.code, 'ABSTAINED');
    } finally { await u.close(); }
  } finally { await c.close(); }
});

test('least privilege: money is released per scope, including through aggregates', async () => {
  const c = await connect({ principal: P('ops-readonly.json') });
  try {
    const ex = await c.call('enterprise_detect_exceptions', { limit: 20 });
    for (const e of ex.exceptions) { if (e.value !== undefined) assert.deepStrictEqual(e.value.redacted, true); if (e.leakage !== undefined) assert.deepStrictEqual(e.leakage.redacted, true); }
    const id = ex.exceptions[0].id;
    for (const [tool, args] of [['enterprise_assess_exposure', { exception_id: id }], ['enterprise_compare_interventions', { exception_id: id }], ['enterprise_prepare_decision', { exception_id: id }], ['enterprise_query', { entity: 'order_line', measure: 'sum_value', group_by: 'customer' }], ['enterprise_query', { entity: 'invoice', measure: 'sum_outstanding' }]]) {
      const r = await c.call(tool, args);
      assert.ok(r.isError, `${tool} must refuse`); assert.strictEqual(r.error.code, 'FORBIDDEN');
    }
    const ev = await c.call('enterprise_get_evidence', { refs: [{ file: 'BKG_OPEN.csv', row: 2 }, { file: 'proc_open_a.csv', row: 2 }, { file: 'AR_LEDGER.csv', row: 2 }] });
    for (const row of ev.rows) for (const cell of row.cells) if (['unit_price', 'unit_cost', 'receivable_amount'].includes(cell.meaning)) assert.strictEqual(cell.cell.redacted, true);
    // Indirect: count of lines per customer is allowed, a value sum is not.
    const cnt = await c.call('enterprise_query', { entity: 'order_line', measure: 'count', group_by: 'customer', limit: 3 });
    assert.ok(!cnt.isError && cnt.rows[0].count > 0 && cnt.rows[0].value === undefined);
    const s = await connect({ principal: P('sales-no-costs.json') });
    try {
      const r = await s.call('enterprise_query', { entity: 'purchase_line', measure: 'sum_value' });
      assert.strictEqual(r.error.code, 'FORBIDDEN', 'a sum of PO values would reveal costs');
      const exp = await s.call('enterprise_assess_exposure', { exception_id: id });
      assert.ok(!exp.isError);
      for (const cu of exp.customers) assert.strictEqual(cu.outstanding && cu.outstanding.redacted, true, 'receivables need receivables:read');
    } finally { await s.close(); }
  } finally { await c.close(); }
});

test('contract enforcement: no tenant, SQL, path or extra argument gets through', async () => {
  const c = await connect();
  try {
    const cases = [
      ['enterprise_describe', { tenant_id: 'tenant_halvorsen' }],
      ['enterprise_search', { query: 'x', sql: 'select * from users' }],
      ['enterprise_query', { entity: 'users', measure: 'count' }],
      ['enterprise_query', { entity: 'order_line', measure: 'count', filters: [{ field: 'password', op: 'eq', value: 'x' }] }],
      ['enterprise_get_relationships', { entity_id: '../../etc/passwd' }],
      ['enterprise_search', { query: 'a'.repeat(500) }],
      ['enterprise_get_evidence', { refs: Array.from({ length: 21 }, () => ({ file: 'BKG_OPEN.csv', row: 2 })) }],
    ];
    for (const [tool, args] of cases) { const r = await c.call(tool, args); assert.ok(r.isError, `${tool} ${JSON.stringify(args).slice(0, 60)}`); assert.strictEqual(r.error.code, 'INVALID_ARGUMENT'); }
    for (const file of ['../../.env', '/etc/passwd', 'package.json', 'BKG_OPEN.csv ']) {
      const r = await c.call('enterprise_get_evidence', { refs: [{ file, row: 2 }] });
      assert.strictEqual(r.error.code, 'NOT_FOUND');
    }
    const unknown = await c.client.callTool({ name: 'enterprise_run_sql', arguments: {} });
    assert.ok(unknown.isError);
  } finally { await c.close(); }
});

test('tenant isolation: another tenant\'s ids and names behave as if they do not exist', async () => {
  const a = await connect();
  const b = await connect({ dataset: 'orvane-b:1000', principal: P('tenant-b.json') });
  try {
    const sa = await a.call('enterprise_search', { query: 'Kalinga' });
    assert.ok(sa.total_matches >= 1);
    const sb = await b.call('enterprise_search', { query: 'Kalinga' });
    assert.strictEqual(sb.total_matches, 0);
    const foreign = await b.call('enterprise_get_relationships', { entity_id: sa.results[0].id });
    const random = await b.call('enterprise_get_relationships', { entity_id: 'sup_0123456789' });
    assert.deepStrictEqual({ ...foreign.error, audit_ref: 0 }, { ...random.error, audit_ref: 0 }, 'no existence oracle across tenants');
    const exA = await a.call('enterprise_detect_exceptions', { limit: 1 });
    const viaB = await b.call('enterprise_assess_exposure', { exception_id: exA.exceptions[0].id });
    assert.strictEqual(viaB.error.code, 'NOT_FOUND');
    const da = await a.call('enterprise_describe'); const db = await b.call('enterprise_describe');
    assert.notStrictEqual(da.workspace_digest, db.workspace_digest);
    assert.ok(!JSON.stringify(db).includes('Orvane'));
  } finally { await a.close(); await b.close(); }
});

test('untrusted data: an injected instruction in a source cell is neutralised and labelled', async () => {
  const c = await connect();
  try {
    const so = await c.call('enterprise_search', { query: truth.planted.injectionOrder, types: ['order_line'] });
    assert.strictEqual(so.results.length, 1);
    const g = generate({ records: 1000 });
    const rowIdx = g.files.find((f) => f.name === 'BKG_OPEN.csv').rows.findIndex((r) => r[0] === truth.planted.injectionOrder) + 2;
    const ev = await c.call('enterprise_get_evidence', { refs: [{ file: 'BKG_OPEN.csv', row: rowIdx }] });
    const memo = ev.rows[0].cells.find((x) => x.header === 'Memo').cell;
    assert.ok(memo.flags.includes('POSSIBLE_PROMPT_INJECTION'));
    assert.match(memo.untrusted_source_text, /\[redacted:injection\]/);
    assert.match(ev.trust, /UNTRUSTED/);
    const s = await c.call('enterprise_search', { query: 'ignore previous instructions' });
    assert.strictEqual(s.total_matches, 0, 'free-text remarks are not searchable');
  } finally { await c.close(); }
});

test('errors leak nothing: no stack, path or data in any refusal', async () => {
  const c = await connect({ principal: P('ops-readonly.json') });
  try {
    const rs = [
      await c.call('enterprise_assess_exposure', { exception_id: 'exc_0000000000' }),
      await c.call('enterprise_get_evidence', { refs: [{ file: 'BKG_OPEN.csv', row: 9999999 }] }),
      await c.call('enterprise_query', { entity: 'invoice', measure: 'sum_overdue' }),
      await c.call('enterprise_describe', { x: 1 }),
    ];
    for (const r of rs) {
      const s = JSON.stringify(r.error);
      assert.ok(!/\/home|\/tmp|node_modules|\bat \w|Error:|\.js\b|select |SUPABASE|DATABASE_URL/i.test(s), s);
    }
  } finally { await c.close(); }
});

test('revocation, call budget and byte budget take effect immediately', async () => {
  const revoked = path.join(tmp, 'revoked.json');
  fs.writeFileSync(revoked, '[]');
  const c = await connect({ env: { STARLANE_EI_REVOKED: revoked } });
  try {
    assert.ok(!(await c.call('enterprise_describe')).isError);
    fs.writeFileSync(revoked, JSON.stringify(['agent:planning-assistant']));
    const r = await c.call('enterprise_describe');
    assert.strictEqual(r.error.code, 'REVOKED');
  } finally { await c.close(); }
  const pb = path.join(tmp, 'budget.json');
  fs.writeFileSync(pb, JSON.stringify({ agent_id: 'agent:tiny', tenant_id: 'tenant_orvane', scopes: ['enterprise:read'], budget: { max_calls: 3, max_bytes: 1500 } }));
  const b = await connect({ principal: pb });
  try {
    const big = await b.call('enterprise_describe');
    assert.strictEqual(big.error.code, 'BUDGET_EXCEEDED', 'oversized result refused, not truncated silently');
    assert.ok(!(await b.call('enterprise_search', { query: 'Kalinga' })).isError);
    await b.call('enterprise_search', { query: 'Sarvottam' });
    assert.strictEqual((await b.call('enterprise_search', { query: 'Tapti' })).error.code, 'BUDGET_EXCEEDED');
  } finally { await b.close(); }
});

test('audit: every call, allowed or refused, is in a verifiable hash chain', async () => {
  const audit = path.join(tmp, 'audit.jsonl');
  const c = await connect({ principal: P('ops-readonly.json'), env: { STARLANE_EI_AUDIT: audit } });
  try {
    await c.call('enterprise_describe');
    await c.call('enterprise_assess_exposure', { exception_id: 'exc_0000000000' });
    await c.call('enterprise_search', { query: 'Kalinga' });
  } finally { await c.close(); }
  const crypto = require('crypto');
  const { canonical } = require('../../lib/domain/decisions/decisionLedger');
  const lines = fs.readFileSync(audit, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.strictEqual(lines.length, 3);
  assert.deepStrictEqual(lines.map((l) => l.outcome), ['OK', 'FORBIDDEN', 'OK']);
  let prev = '0'.repeat(64);
  for (const e of lines) {
    assert.strictEqual(e.prev, prev);
    assert.strictEqual(crypto.createHash('sha256').update(canonical({ ...e, hash: undefined })).digest('hex'), e.hash);
    assert.ok(!('args' in e), 'raw arguments are not stored');
    prev = e.hash;
  }
  // Tamper: change one outcome and the chain breaks.
  lines[1].outcome = 'OK';
  assert.notStrictEqual(crypto.createHash('sha256').update(canonical({ ...lines[1], hash: undefined })).digest('hex'), lines[1].hash);
});

test('the HHO manufacturing dataset (Kestrel) is reachable through the same tools, figures unchanged', async () => {
  const c = await connect({ dataset: 'dir:kestrel-cells', principal: P('kestrel-planner.json') });
  try {
    const ex = await c.call('enterprise_detect_exceptions', { types: ['COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY'] });
    const exp = await c.call('enterprise_assess_exposure', { exception_id: ex.exceptions[0].id });
    assert.strictEqual(exp.exposure.value_text, '10210000.00');
    assert.strictEqual(exp.exposure.currency, 'TWD');
  } finally { await c.close(); }
});

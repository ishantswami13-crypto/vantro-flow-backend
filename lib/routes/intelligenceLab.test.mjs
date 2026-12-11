// Enterprise Intelligence lab routes: off by default, auth required, synthetic only,
// view-as presets only remove access, changes make old ids STALE.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import http from 'node:http';
const require = createRequire(import.meta.url);
const express = require('express');

function appWith(flag) {
  process.env.FEATURE_ENTERPRISE_INTELLIGENCE_LAB_ENABLED = flag ? 'true' : 'false';
  for (const k of Object.keys(require.cache)) if (/featureFlags|intelligenceLab\.js/.test(k)) delete require.cache[k];
  const { intelligenceLabRouter } = require('./intelligenceLab');
  const app = express();
  const auth = (req, res, next) => { const u = req.headers['x-test-user']; if (!u) return res.status(401).json({ error: 'auth' }); req.user = { userId: u }; next(); };
  app.use('/api/intelligence-lab', intelligenceLabRouter({ authMiddleware: auth }));
  return app;
}
async function serve(app, fn) {
  const srv = http.createServer(app); await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}/api/intelligence-lab`;
  try { await fn(async (method, p, body, user = 'u1') => { const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(user ? { 'x-test-user': user } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json() }; }); } finally { srv.close(); }
}
let n = 0; const ok = (m) => { n++; console.log(`ok ${m}`); };

await serve(appWith(false), async (req) => { assert.equal((await req('GET', '/datasets')).status, 404); ok('flag off: 404'); });
await serve(appWith(true), async (req) => {
  assert.equal((await req('GET', '/datasets', null, null)).status, 401); ok('auth required');
  const d = await req('GET', '/datasets'); assert.equal(d.body.synthetic_only, true); ok('datasets are synthetic only');
  assert.equal((await req('POST', '/..%2f..%2fetc/call', { tool: 'enterprise_describe' })).status, 404); ok('unknown dataset refused');
  assert.equal((await req('POST', '/veyra-1k/call', { tool: 'run_sql', args: {} })).status, 400); ok('unknown tool refused');
  assert.equal((await req('POST', '/veyra-1k/call', { tool: '__proto__', args: {} })).status, 400); ok('prototype tool name refused');
  assert.equal((await req('POST', '/veyra-1k/call', { tool: 'enterprise_search', args: { query: 'x'.repeat(20000) } })).status, 413); ok('request bodies over 16 KB refused');
  const ex = (await req('POST', '/veyra-1k/call', { tool: 'enterprise_detect_exceptions', args: { types: ['COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY'] } })).body.result.exceptions[0];
  const full = (await req('POST', '/veyra-1k/call', { tool: 'enterprise_assess_exposure', args: { exception_id: ex.id } })).body.result;
  const north = (await req('POST', '/veyra-1k/call', { tool: 'enterprise_assess_exposure', args: { exception_id: ex.id }, as: 'desk-north' })).body.result;
  assert.ok(north.lines.length <= full.lines.length); assert.match(north.scope, /North/); ok('view-as desk narrows, never widens');
  const ops = (await req('POST', '/veyra-1k/call', { tool: 'enterprise_assess_exposure', args: { exception_id: ex.id }, as: 'ops-readonly' })).body;
  assert.equal(ops.ok, false); assert.equal(ops.error.code, 'FORBIDDEN'); ok('view-as without money scope is refused money');
  const bogus = (await req('POST', '/veyra-1k/call', { tool: 'enterprise_assess_exposure', args: { exception_id: ex.id }, as: 'superuser' })).body;
  assert.equal(bogus.error, 'Unknown view-as preset'); ok('unknown view-as preset refused (no free-form scopes)');
  // another user sees their own tenant: the same id does not exist there
  const other = (await req('POST', '/veyra-1k/call', { tool: 'enterprise_assess_exposure', args: { exception_id: ex.id } }, 'u2')).body;
  assert.equal(other.ok, false); assert.equal(other.error.code, 'NOT_FOUND'); ok('lab tenants are per user: ids do not cross users');
  const h = (await req('GET', '/veyra-1k/history')).body; assert.ok(h.changes.length >= 3); ok('fixed change list offered');
  const c = await req('POST', '/veyra-1k/change', { change: 'supplier-delay-plus-6' }); assert.equal(c.status, 200);
  const stale = (await req('POST', '/veyra-1k/call', { tool: 'enterprise_assess_exposure', args: { exception_id: ex.id } })).body;
  assert.equal(stale.error.code, 'STALE'); ok('after a change, the old id is STALE');
  assert.equal((await req('POST', '/veyra-1k/change', { change: 'drop table' })).status, 400); ok('arbitrary changes refused');
  const a = (await req('GET', '/veyra-1k/audit')).body; assert.ok(a.gates.every((g) => g.chain.ok)); ok('audit chain verifies');
  const e = (await req('GET', '/experiments')).body; assert.ok(Array.isArray(e.results)); ok('experiment results readable');
});
await serve(appWith(true), async (req) => {
  let o = (await req('GET', '/sandbox')).body; assert.equal(o.status, 'EMPTY');
  assert.equal((await req('POST', '/sandbox/import', { file: '../../etc/passwd' })).status, 400); ok('sandbox: only library files can be imported');
  for (const l of o.library) o = (await req('POST', '/sandbox/import', { file: l.id })).body;
  assert.equal(o.status, 'NEEDS_CLARIFICATION'); ok('sandbox: unfamiliar files raise questions');
  const abst = (await req('POST', '/sandbox/call', { tool: 'enterprise_detect_exceptions', args: {} })).body; assert.equal(abst.error.code, 'ABSTAINED'); ok('sandbox: tools abstain until a person answers');
  const roleQ = o.questions.find((q) => q.id === 'role:VMC-supply.csv');
  if (roleQ) { const r = await req('POST', '/sandbox/answer', { id: roleQ.id, decision: 'CORRECT', object: 'orders' }); assert.equal(r.status, 400); assert.match(r.body.error, /written reason/); ok('sandbox: re-labelling the purchase file as sales orders needs a written reason, with the evidence shown'); }
  for (let i = 0; i < 4 && o.questions.length; i++) for (const q of o.questions) o = (await req('POST', '/sandbox/answer', { id: q.id, decision: 'CONFIRM' })).body;
  assert.equal(o.status, 'READY'); ok('sandbox: READY after the person answers');
  const a = (await req('POST', '/sandbox/agents', { name: 'Guard', objective: 'protect-delivery-revenue', preset: 'analyst', tools: ['enterprise_describe', 'enterprise_detect_exceptions', 'enterprise_context_packet'] })).body;
  const run = (await req('POST', `/sandbox/agents/${a.id}/run`)).body;
  assert.ok(run.steps.length >= 3 && run.steps.every((x) => x.tool !== 'enterprise_compare_interventions' || !x.ok)); ok('sandbox: the agent only uses the tools it was given');
  assert.equal(typeof run.objective.measured.value, 'number'); ok('sandbox: objective measured from tool results');
  const ev = (await req('POST', '/sandbox/events', { event: 'supplier-delay-plus-6' })).body; assert.ok(ev.retired_ids.length >= 1); ok('sandbox: a business event retires earlier ids');
  const other = (await req('GET', '/sandbox', null, 'u2')).body; assert.equal(other.status, 'EMPTY'); ok('sandbox: each person has their own sandbox');
});
console.log(`\nintelligence lab routes: ${n} checks passed`);

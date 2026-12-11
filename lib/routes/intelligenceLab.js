// FILE: lib/routes/intelligenceLab.js
// Project Prometheus II: the Enterprise Intelligence kernel inside the real
// Starlane API, as a LAB. Smallest safe integration:
//
//   - behind FEATURE_ENTERPRISE_INTELLIGENCE_LAB_ENABLED (default OFF: every
//     route answers 404 when off)
//   - behind the existing authMiddleware; the lab tenant is derived from the
//     JWT user id (never from the browser)
//   - SYNTHETIC data only: an allow-list of generated companies. There is no
//     parameter that reaches a database, a file path, a URL or a customer
//     upload. No pool is passed in.
//   - read-only: the same 13 tools as the MCP server, through the same gate
//     (scopes, record scope, budgets, revocation, audit, redaction)
//   - "view as" presets can only REMOVE access (fewer scopes, one desk)
//   - organisational changes are a fixed list applied to the caller's own
//     in-memory lab copy; nothing is persisted
//
//   GET  /api/intelligence-lab/datasets
//   GET  /api/intelligence-lab/:dataset/contracts
//   POST /api/intelligence-lab/:dataset/call      { tool, args, as }
//   POST /api/intelligence-lab/:dataset/change    { change }
//   GET  /api/intelligence-lab/:dataset/history
//   GET  /api/intelligence-lab/:dataset/audit
//   POST /api/intelligence-lab/:dataset/reset
//   GET  /api/intelligence-lab/experiments

const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { isEnabled } = require('../featureFlags');
const { specFor } = require('../intelligence/datasets');
const { createRevisions, change } = require('../intelligence/revisions');
const { createGate } = require('../intelligence/aegis');
const { createKernel } = require('../intelligence/tools');
const { TOOLS, COMMON } = require('../intelligence/contracts');
const { createSandbox } = require('../intelligence/sandbox');

const DATASETS = {
  'veyra-1k': { source: 'veyra:1000', label: 'Veyra Motion Controls (fictional), about 1,000 records' },
  'veyra-10k': { source: 'veyra:10000', label: 'Veyra Motion Controls (fictional), about 10,000 records' },
  'orvane-1k': { source: 'orvane:1000', label: 'Orvane Drive Systems (fictional), about 1,000 records' },
};
const ALL = ['enterprise:read', 'sales:values', 'purchasing:costs', 'receivables:read', 'decisions:prepare'];
const VIEW_AS = {
  analyst: { label: 'Planning analyst (all scopes)', scopes: ALL },
  'ops-readonly': { label: 'Operations (no money)', scopes: ['enterprise:read'] },
  'sales-no-costs': { label: 'Sales (no purchase costs)', scopes: ['enterprise:read', 'sales:values', 'receivables:read', 'decisions:prepare'] },
  'desk-north': { label: 'North desk only (Veyra)', scopes: ALL, record_scope: { attribute: 'Region Desk', values: ['North'] } },
  'desk-west': { label: 'West desk only (Veyra)', scopes: ALL, record_scope: { attribute: 'Region Desk', values: ['West'] } },
};
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

// Fixed organisational changes a person can apply to their own lab copy.
function changesFor(ws, spec) {
  const delay = ws.findings.find((f) => f.type === 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY');
  if (!delay || !spec.snapshot || !/^VMC-/.test(spec.snapshot.of)) return {};
  const line = ws.inputs.inbound.find((l) => l.purchaseLineId === delay.event.lineKey);
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const fmt = (d) => { const [y, m, dd] = d.split('-'); return `${dd} ${MON[+m - 1]} ${y.slice(2)}`; };
  const add = (d, k) => new Date(Date.parse(`${d}T00:00:00Z`) + k * 864e5).toISOString().slice(0, 10);
  const day = add(spec.snapshot.day, 1);
  const first = ws.findingIds && delay.assessment.atRisk[0] && ws.inputs.orderLines.find((o) => o.orderLineId === delay.assessment.atRisk[0].orderLineId);
  const conflict = ws.gaps.find((g) => g.kind === 'CONFLICTING_BILL');
  return {
    'supplier-delay-plus-6': { label: `${line.supplier} moves ${line.poRef} a further 6 days`, apply: (s) => change.supplyExport(s, day, { match: (r, c) => r[c('Supply Agreement')] === line.poRef, edit: (r, c) => { r[c('Arrival Due')] = fmt(add(delay.event.to, 6)); return r; } }) },
    'partial-receipt-20': { label: `20 units of ${line.poRef} received today`, apply: (s) => change.supplyExport(change.table(s, 'VMC-articles.csv', (r, c) => r[c('Article Ident')] === line.sku || r[c('Article Ident')] === (ws.inputs.products.find((p) => p.id === line.productId) || {}).sku, (r, c) => { r[c('Physically Present')] = String(Number(r[c('Physically Present')]) + 20); return r; }), day, { match: (r, c) => r[c('Supply Agreement')] === line.poRef, edit: (r, c) => { r[c('Units In')] = '20'; return r; } }) },
    ...(first ? { 'customer-repromise': { label: `${first.customerName} agrees to take ${first.orderId} 30 days later`, apply: (s) => change.table(s, 'VMC-contracts.csv', (r, c) => r[c('Contract No')] === first.orderId, (r, c) => { r[c('Handover Due')] = add(delay.event.to, 30).replace(/-/g, '/'); return r; }) } } : {}),
    ...(conflict ? { 'invoice-correction': { label: `Accounts correct the duplicate bill ${conflict.bill}`, apply: (s) => change.receivables(s, 'invoices', s.receivables.invoices.rows.filter((r, i, all) => !(r[0] === conflict.bill && all.findIndex((x) => x[0] === conflict.bill) !== i))) } } : {}),
  };
}

function intelligenceLabRouter({ authMiddleware, maxSessions = 30 }) {
  const router = express.Router();
  router.use((req, res, next) => (isEnabled('enterprise_intelligence_lab_enabled') ? next() : res.status(404).json({ error: 'Not found' })));
  router.use(authMiddleware);
  router.use(express.json({ limit: '16kb' }));

  // Per (user, dataset) lab session: its own revisions, gates and audit. In memory only.
  const sessions = new Map();
  const userOf = (req) => req.user && (req.user.userId || req.user.id);
  function session(req, key) {
    const user = userOf(req);
    if (!user) { const e = new Error('Not signed in'); e.status = 401; throw e; }
    const ds = DATASETS[key];
    if (!ds) { const e = new Error('Not found'); e.status = 404; throw e; }
    const sid = `${user}|${key}`;
    let s = sessions.get(sid);
    if (!s) {
      const tenant = `lab_${sha(user).slice(0, 12)}`;
      const revisions = createRevisions(specFor(ds.source, tenant));
      s = { tenant, revisions, gates: new Map(), at: Date.now() };
      sessions.set(sid, s);
      if (sessions.size > maxSessions) sessions.delete(sessions.keys().next().value);
    }
    s.at = Date.now();
    return s;
  }
  function kernelFor(req, s, as) {
    const v = VIEW_AS[as] || VIEW_AS.analyst;
    const key = VIEW_AS[as] ? as : 'analyst';
    if (!s.gates.has(key)) s.gates.set(key, createGate({ principal: { agent_id: `lab:${key}`, on_behalf_of: `user:${sha(userOf(req)).slice(0, 8)}`, tenant_id: s.tenant, scopes: v.scopes, ...(v.record_scope ? { record_scope: v.record_scope } : {}), budget: { max_calls: 500, max_rows: 50, max_bytes: 64000 } } }));
    return createKernel(s.revisions, s.gates.get(key));
  }
  const wrap = (fn) => (req, res) => { try { fn(req, res); } catch (err) { res.status(err.status && err.status < 500 ? err.status : 500).json({ error: err.status && err.status < 500 ? err.message : 'The lab request failed. Nothing was changed.' }); } };

  router.get('/datasets', wrap((req, res) => res.json({
    synthetic_only: true,
    datasets: Object.entries(DATASETS).map(([id, d]) => ({ id, label: d.label })),
    view_as: Object.entries(VIEW_AS).map(([id, v]) => ({ id, label: v.label, scopes: v.scopes, record_scope: v.record_scope || null })),
  })));
  router.get('/experiments', wrap((req, res) => {
    const dir = path.join(__dirname, '../../bench/prometheus/results');
    const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^experiment-.*\.json$/.test(f) && !f.includes('partial')) : [];
    res.json({ results: files.sort().map((f) => { const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); return { file: f, label: j.label, mode: j.mode, dataset: j.dataset, records: j.records, summary: j.summary, runs: j.runs.map(({ sql, ...r }) => r) }; }) });
  }));
  // ── Founder Sandbox: one isolated in-memory sandbox per signed-in person ──
  const sandboxes = new Map();
  const sbx = (req) => {
    const u = userOf(req);
    if (!u) { const e = new Error('Not signed in'); e.status = 401; throw e; }
    let s = sandboxes.get(u);
    if (!s) { s = createSandbox({ userId: u }); sandboxes.set(u, s); if (sandboxes.size > maxSessions) sandboxes.delete(sandboxes.keys().next().value); }
    return s;
  };
  const sw = (fn) => wrap((req, res) => res.json(fn(sbx(req), req.body || {}, req)));
  router.get('/sandbox', sw((s) => s.overview()));
  router.post('/sandbox/import', sw((s, b) => s.importFile(String(b.file || ''))));
  router.post('/sandbox/answer', sw((s, b) => s.answer(String(b.id || ''), b)));
  router.post('/sandbox/knowledge', sw((s, b) => s.addKnowledge(b)));
  router.post('/sandbox/agents', sw((s, b) => s.createAgent(b)));
  router.post('/sandbox/agents/:id/run', sw((s, b, req) => s.runAgent(String(req.params.id))));
  router.get('/sandbox/runs', sw((s) => ({ runs: s.runs() })));
  router.post('/sandbox/events', sw((s, b) => s.applyEvent(String(b.event || ''))));
  router.post('/sandbox/call', sw((s, b) => {
    if (typeof b.tool !== 'string' || !Object.hasOwn(TOOLS, b.tool)) { const e = new Error('Unknown tool'); e.status = 400; throw e; }
    const k = s.kernelFor(typeof b.as === 'string' ? b.as : 'analyst');
    const t0 = process.hrtime.bigint();
    const out = k.call(b.tool, b.args && typeof b.args === 'object' && !Array.isArray(b.args) ? b.args : {});
    return { ...out, ms: Number(process.hrtime.bigint() - t0) / 1e6 };
  }));
  router.post('/sandbox/reset', wrap((req, res) => { sandboxes.delete(userOf(req)); res.json({ reset: true }); }));

  router.get('/:dataset/contracts', wrap((req, res) => { session(req, req.params.dataset); res.json({ common: COMMON, tools: Object.entries(TOOLS).map(([name, t]) => ({ name, ...t })) }); }));
  router.post('/:dataset/call', wrap((req, res) => {
    const s = session(req, req.params.dataset);
    const { tool, args, as } = req.body || {};
    if (typeof tool !== 'string' || !Object.hasOwn(TOOLS, tool)) return res.status(400).json({ error: 'Unknown tool' });
    if (as !== undefined && !VIEW_AS[as]) return res.status(400).json({ error: 'Unknown view-as preset' });
    const k = kernelFor(req, s, as || 'analyst');
    const t0 = process.hrtime.bigint();
    const out = k.call(tool, args && typeof args === 'object' && !Array.isArray(args) ? args : {});
    res.json({ ...out, ms: Number(process.hrtime.bigint() - t0) / 1e6, revision: s.revisions.history().length });
  }));
  router.post('/:dataset/change', wrap((req, res) => {
    const s = session(req, req.params.dataset);
    const all = changesFor(s.revisions.current(), s.revisions.spec());
    const c = all[req.body && req.body.change];
    if (!c) return res.status(400).json({ error: 'Unknown change', available: Object.entries(all).map(([id, x]) => ({ id, label: x.label })) });
    const ws = s.revisions.revise(c.apply, c.label);
    res.json({ applied: c.label, digest: ws.digest, as_of: ws.day, history: s.revisions.history() });
  }));
  router.get('/:dataset/history', wrap((req, res) => {
    const s = session(req, req.params.dataset);
    res.json({ history: s.revisions.history(), changes: Object.entries(changesFor(s.revisions.current(), s.revisions.spec())).map(([id, x]) => ({ id, label: x.label })) });
  }));
  router.get('/:dataset/audit', wrap((req, res) => {
    const s = session(req, req.params.dataset);
    res.json({ gates: [...s.gates.entries()].map(([as, g]) => ({ as, chain: g.verifyAudit(), entries: g.audit().slice(-50) })) });
  }));
  router.post('/:dataset/reset', wrap((req, res) => { sessions.delete(`${userOf(req)}|${req.params.dataset}`); res.json({ reset: true }); }));
  // Malformed or oversized bodies: a JSON refusal, never the default HTML error page.
  // eslint-disable-next-line no-unused-vars
  router.use((err, req, res, next) => res.status(err.status === 413 ? 413 : 400).json({ error: err.status === 413 ? 'Request too large.' : 'Malformed request.' }));
  return router;
}

module.exports = { intelligenceLabRouter, DATASETS, VIEW_AS };

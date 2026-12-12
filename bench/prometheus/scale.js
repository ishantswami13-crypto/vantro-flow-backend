#!/usr/bin/env node
// Prometheus III scale run. Synthetic Veyra (development seed 777).
//   node --expose-gc bench/prometheus/scale.js            # 1k, 10k, 100k, each in its own process
//   node --expose-gc bench/prometheus/scale.js --one 10000
// Measures, per size: compile phases (semantics, model+relationships, index),
// heap retained by one workspace, tool latency (first call and repeat, p50/p95),
// authorisation overhead (full credential vs a desk-scoped one), a business
// change (recompile + retire ids), and context-packet size vs raw exports.
// Writes bench/prometheus/results/scale-veyra.json. No network, no database.
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFileSync } = require('child_process');

const SIZES = [1000, 10000, 100000];
const OUT = path.join(__dirname, 'results', 'scale-veyra.json');

function one(n) {
  const { fromVeyra } = require('../../lib/intelligence/datasets');
  const { compileWorkspace } = require('../../lib/intelligence/workspace');
  const { createRevisions, change } = require('../../lib/intelligence/revisions');
  const { createGate } = require('../../lib/intelligence/aegis');
  const { createKernel } = require('../../lib/intelligence/tools');
  const FULL = ['enterprise:read', 'sales:values', 'purchasing:costs', 'receivables:read', 'decisions:prepare'];
  const now = () => Number(process.hrtime.bigint()) / 1e6;
  const gc = () => { if (global.gc) { global.gc(); global.gc(); } };
  const pct = (xs, p) => { const s = xs.slice().sort((a, b) => a - b); return +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(2); };

  const { spec, enterprise: e } = fromVeyra(n, 777, 'tenant_scale');
  const rawBytes = [...spec.tables, spec.snapshot, spec.receivables && spec.receivables.invoices, spec.receivables && spec.receivables.receipts].filter(Boolean)
    .reduce((s, t) => s + Buffer.byteLength([t.headers.join(','), ...t.rows.map((r) => r.join(','))].join('\n')), 0);
  const records = [...spec.tables, spec.receivables && spec.receivables.invoices, spec.receivables && spec.receivables.receipts].filter(Boolean).reduce((s, t) => s + t.rows.length, 0);

  gc(); const heap0 = process.memoryUsage().heapUsed;
  const t0 = now();
  const ws = compileWorkspace(spec);
  const compileMs = now() - t0;
  gc(); const heapMb = (process.memoryUsage().heapUsed - heap0) / 1048576;
  const tm = ws.timings || {};

  const gate = (extra = {}) => createGate({ principal: { agent_id: 'agent:scale', tenant_id: 'tenant_scale', scopes: FULL, budget: { max_calls: 100000, max_rows: 50, max_bytes: 256000 }, ...extra } });
  const K = createKernel(ws, gate());
  const D = createKernel(ws, gate({ record_scope: { attribute: 'Region Desk', values: ['North'] } }));
  const okr = (r) => { if (!r.ok) throw new Error(JSON.stringify(r.error)); return r.result; };
  const ex = okr(K.call('enterprise_detect_exceptions', { types: ['COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY'] })).exceptions[0];
  const sup = okr(K.call('enterprise_search', { query: e.truth.planted.delay.supplier })).results[0];
  const calls = {
    describe: ['enterprise_describe', {}],
    search: ['enterprise_search', { query: 'Ludhiana' }],
    relationships: ['enterprise_get_relationships', { entity_id: sup.id, depth: 2 }],
    detect_exceptions: ['enterprise_detect_exceptions', {}],
    assess_exposure: ['enterprise_assess_exposure', { exception_id: ex.id }],
    explain: ['enterprise_explain', { exception_id: ex.id }],
    compare_interventions: ['enterprise_compare_interventions', { exception_id: ex.id }],
    context_packet: ['enterprise_context_packet', { task: 'supplier_delay_impact', subject_id: ex.id }],
    query_grouped: ['enterprise_query', { entity: 'invoice', measure: 'sum_outstanding', group_by: 'customer', limit: 50 }],
    list_data_issues: ['enterprise_list_data_issues', {}],
  };
  const tools = {};
  for (const [k, [tool, args]] of Object.entries(calls)) {
    const kk = createKernel(ws, gate()); // fresh caches for the first call
    const a = now(); const r = kk.call(tool, args); const first = now() - a;
    if (!r.ok) throw new Error(`${k}: ${r.error.code}`);
    const reps = [];
    for (let i = 0; i < 30; i++) { const b = now(); kk.call(tool, args); reps.push(now() - b); }
    tools[k] = { first_ms: +first.toFixed(2), repeat_p50_ms: pct(reps, 0.5), repeat_p95_ms: pct(reps, 0.95), bytes: Buffer.byteLength(JSON.stringify(r.result)) };
  }
  const auth = {};
  for (const [k, [tool, args]] of Object.entries({ query_grouped: calls.query_grouped, assess_exposure: calls.assess_exposure, search: calls.search })) {
    const f = []; const d = [];
    for (let i = 0; i < 30; i++) { let b = now(); K.call(tool, args); f.push(now() - b); b = now(); D.call(tool, args); d.push(now() - b); }
    auth[k] = { full_credential_p50_ms: pct(f, 0.5), desk_scoped_p50_ms: pct(d, 0.5) };
  }

  // A business change: the delayed PO moves a further 6 days in a newer export.
  const R = createRevisions(spec);
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const P = e.truth.planted.delay;
  const a = now();
  R.revise((s) => change.supplyExport(s, s.snapshot.day, { match: (r, c) => r[c('Supply Agreement')] === P.poRef, edit: (r, c) => { const [dd, mm, yy] = r[c('Arrival Due')].split(' '); const d = new Date(Date.UTC(2000 + +yy, MON.indexOf(mm), +dd + 6)); r[c('Arrival Due')] = `${String(d.getUTCDate()).padStart(2, '0')} ${MON[d.getUTCMonth()]} ${String(d.getUTCFullYear()).slice(2)}`; return r; } }), 'further 6 days');
  const changeMs = now() - a;
  const KR = createKernel(R, gate());
  const stale = KR.call('enterprise_assess_exposure', { exception_id: ex.id });

  return {
    records, raw_export_bytes: rawBytes, raw_export_tokens_est: Math.round(rawBytes / 4),
    compile: { total_ms: +compileMs.toFixed(1), semantics_ms: tm.semantic, model_and_relationships_ms: tm.model != null && tm.semantic != null ? +(tm.model - tm.semantic).toFixed(1) : null, index_ms: tm.indexed != null && tm.model != null ? +(tm.indexed - tm.model).toFixed(1) : null },
    workspace: { entities: ws.entities.size, edges: Array.isArray(ws.edges) ? ws.edges.length : (ws.edges && ws.edges.size) || null, heap_retained_mb: +heapMb.toFixed(1) },
    tools, authorisation: auth,
    change: { kind: 'new supply export moves one PO 6 days; FULL recompile (no incremental path yet)', ms: +changeMs.toFixed(1), old_id_after_change: stale.ok ? 'ANSWERED (unexpected)' : stale.error.code },
    context_packet_vs_raw: { packet_bytes: tools.context_packet.bytes, raw_bytes: rawBytes, ratio: +(rawBytes / tools.context_packet.bytes).toFixed(0) },
  };
}

if (process.argv[2] === '--one') {
  process.stdout.write(JSON.stringify(one(Number(process.argv[3]))));
} else {
  const results = {};
  for (const n of SIZES) {
    process.stderr.write(`size ${n}…\n`);
    results[n] = JSON.parse(execFileSync(process.execPath, ['--expose-gc', '--max-old-space-size=8192', __filename, '--one', String(n)], { maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'] }).toString());
  }
  const out = {
    label: 'Prometheus III scale run (synthetic Veyra, development seed 777). Single process per size, in memory, no database.',
    at: new Date().toISOString(),
    hardware: { cpu: (os.cpus()[0] || {}).model, cores: os.cpus().length, memory_gb: Math.round(os.totalmem() / 1073741824), node: process.version, platform: `${os.platform()} ${os.release()}`, note: 'shared cloud container; timings are indicative, not a benchmark of dedicated hardware' },
    method: 'compile once and time phases from workspace.timings; heap measured after forced GC; each tool: one first call on a fresh kernel, then 30 repeats; authorisation: same call under a full credential and a desk-scoped one; change: revise() with a newer supply export then ask about the old id',
    results,
  };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 1));
}

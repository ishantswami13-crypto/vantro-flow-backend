// FILE: bench/prometheus/incremental.js
// Prometheus IV: incremental recompute study.
//
// Question: when a supplier moves a date (only the supply export changes),
// can Starlane avoid recompiling everything, and are the answers EXACTLY the
// same as a full recompile?
//
// Method: compileWorkspace(spec, { memo }) reuses the semantic stage (Deep
// Core discovery, model, people's answers, base materialization) when the
// base tables, day, tenant and answers are unchanged, and recomputes the rest
// (later export, events, planner, exceptions, indexes). For every step of a
// change sequence we compile both ways and compare a canonical projection of
// the workspace AND the kernel's tool answers (minus audit refs).
//
//   node bench/prometheus/incremental.js [--sizes 1000,10000,100000] [--reps 3]
//
// The memo is OFF in every production path; this script is the evidence for
// whether to turn it on.

const fs = require('fs');
const path = require('path');
const { createSandbox } = require('../../lib/intelligence/sandbox');
const { compileWorkspace } = require('../../lib/intelligence/workspace');
const { createGate } = require('../../lib/intelligence/aegis');
const { createKernel } = require('../../lib/intelligence/tools');

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const SIZES = arg('--sizes', '1000,10000,100000').split(',').map(Number);
const REPS = Number(arg('--reps', '3'));

const canon = (v) => JSON.stringify(v, (k, x) => {
  if (k === 'timings' || k === 'audit_ref' || k === 'model' || k === 'd') return undefined;
  if (x instanceof Map) return [...x.entries()];
  if (x instanceof Set) return [...x];
  if (typeof x === 'bigint') return x.toString();
  return x;
});
function projection(ws) {
  return canon({
    digest: ws.digest, status: ws.status, day: ws.day, findingIds: [...ws.findingIds.keys()],
    findings: ws.findings.map((f) => ({ type: f.type, title: f.title, money: f.money, exact: f._exactPaise, atRisk: f.assessment && f.assessment.atRisk })),
    events: ws.events, inbound: ws.inputs && ws.inputs.inbound, entities: [...ws.entities.values()], edges: ws.edges, gaps: ws.gaps,
    receivables: ws.receivables && ws.receivables.exact, meaning: ws.meaning, asked: ws.asked, answered: ws.answered,
  });
}
function toolAnswers(ws) {
  const gate = createGate({ principal: { agent_id: 'study', tenant_id: ws.tenantId, scopes: ['enterprise:read', 'sales:values', 'purchasing:costs', 'receivables:read', 'decisions:prepare'], budget: { max_calls: 100, max_rows: 50, max_bytes: 200000 } } });
  const k = createKernel(ws, gate);
  const out = [k.call('enterprise_detect_exceptions', { limit: 20 })];
  const first = out[0].ok && out[0].result.exceptions[0];
  if (first) {
    out.push(k.call('enterprise_assess_exposure', { exception_id: first.id }));
    out.push(k.call('enterprise_compare_interventions', { exception_id: first.id }));
    out.push(k.call('enterprise_context_packet', { task: 'supplier_delay_impact', subject_id: first.id, include_options: true }));
  }
  out.push(k.call('enterprise_list_data_issues', { limit: 50 }));
  return canon(out);
}
const time = (fn) => { const t = process.hrtime.bigint(); const r = fn(); return { r, ms: Number(process.hrtime.bigint() - t) / 1e6 }; };
const median = (xs) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)];

function readyWorkspace(records) {
  const sb = createSandbox({ userId: 'study', tenantKey: 'incremental-study', records });
  for (const l of sb.library()) sb.importFile(l.id);
  // Answers come from a simulated steward who knows the files (the
  // generator's ground truth), as in the Prometheus II/III experiments.
  const e = require('./veyra').generateVeyra({ records, seed: 4242 });
  const steward = require('../deep-core/steward').truthSteward(e);
  for (let i = 0; i < 40 && sb.overview().questions.length; i += 1) {
    const q = sb.overview().questions[0];
    const a = steward({ assertionId: q.id, proposed: q.proposed }) || { decision: 'REJECT' };
    sb.answer(q.id, q.id.startsWith('role:') && a.decision === 'CORRECT' ? { ...a, reason: 'steward knows this file' } : a);
  }
  return sb;
}

const results = { generated_at: new Date().toISOString(), hardware: `${require('os').cpus().length} vCPU ${require('os').cpus()[0].model}, node ${process.version}`, method: 'full compileWorkspace(spec) vs compileWorkspace(spec, { memo }) on the same spec; equality of canonical workspace projection and of kernel tool answers (audit refs removed)', sizes: [] };

for (const n of SIZES) {
  const sb = readyWorkspace(n);
  if (sb.overview().status !== 'READY') { results.sizes.push({ records: n, error: 'workspace not READY after confirming proposals' }); continue; }
  const snap0 = sb.snapshot();
  // Change sequence. Each step is the full state after the change(s).
  const steps = [
    { name: 'baseline', state: snap0, kind: 'none' },
    { name: 'supplier date +6 days', state: { ...snap0, events: ['supplier-delay-plus-6'] }, kind: 'supplier-only' },
    { name: 'same supplier moves again (+6 twice, repeated update)', state: { ...snap0, events: ['supplier-delay-plus-6', 'supplier-delay-plus-6'] }, kind: 'supplier-only' },
    { name: 'partial receipt of 20 units (stock table and supply export change)', state: { ...snap0, events: ['supplier-delay-plus-6', 'supplier-delay-plus-6', 'partial-receipt-20'] }, kind: 'base-table' },
    { name: 'two changes at once: supplier +6 and customer re-promise', state: { ...snap0, events: ['supplier-delay-plus-6', 'customer-repromise'] }, kind: 'base-table' },
    { name: 'back to a supplier-only change after other changes', state: { ...snap0, events: ['supplier-delay-plus-6', 'customer-repromise', 'supplier-delay-plus-6'] }, kind: 'supplier-only' },
    { name: 'a person edits an answer (the decision set changes)', state: { ...snap0, answers: Object.fromEntries(Object.entries(snap0.answers).map(([k, v], i) => [k, i === 0 ? { ...v, reason: 'reviewed again' } : v])), events: ['supplier-delay-plus-6'] }, kind: 'answers' },
  ];
  const memo = {};
  const rows = [];
  let staleChecked = null;
  let prevIds = null;
  for (const st of steps) {
    const b = createSandbox({ userId: 'study', tenantKey: 'incremental-study', records: n });
    b.restore(st.state);
    const spec = b.revisions().spec();
    const fullT = []; const incT = []; let full; let inc; let reused = false;
    for (let r = 0; r < REPS; r += 1) {
      const f = time(() => compileWorkspace(spec)); fullT.push(f.ms); full = f.r;
      const m = { ...memo }; // same primed memo each rep, so every rep measures the same thing
      const i = time(() => compileWorkspace(spec, { memo: m })); incT.push(i.ms); inc = i.r;
      reused = !!(i.r.timings && i.r.timings.reused_semantic);
      if (r === REPS - 1) Object.assign(memo, m);
    }
    const sameWs = projection(full) === projection(inc);
    const sameTools = toolAnswers(full) === toolAnswers(inc);
    // STALE: ids from the previous step that this step retired must not resolve here.
    if (prevIds) {
      const retired = prevIds.filter((id) => !inc.findingIds.has(id));
      staleChecked = (staleChecked || 0) + retired.length;
      if (retired.some((id) => full.findingIds.has(id))) throw new Error('full and incremental disagree on retired ids');
    }
    prevIds = [...inc.findingIds.keys()];
    rows.push({ step: st.name, change: st.kind, reused_semantic_stage: reused, full_ms: Math.round(median(fullT)), incremental_ms: Math.round(median(incT)), speedup: +(median(fullT) / median(incT)).toFixed(2), identical_workspace: sameWs, identical_tool_answers: sameTools, exceptions: full.findingIds.size, digest: full.digest });
    console.log(`${n} | ${st.name.padEnd(80)} reuse=${reused ? 'Y' : 'N'} full=${Math.round(median(fullT))}ms inc=${Math.round(median(incT))}ms same=${sameWs && sameTools}`);
  }
  results.sizes.push({ records: n, steps: rows, retired_ids_checked: staleChecked, all_identical: rows.every((r) => r.identical_workspace && r.identical_tool_answers) });
}
const out = path.join(__dirname, 'results', 'incremental-study.json');
fs.writeFileSync(out, JSON.stringify(results, null, 1) + '\n');
console.log(`wrote ${path.relative(process.cwd(), out)}`);

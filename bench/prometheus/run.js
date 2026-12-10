#!/usr/bin/env node
'use strict';
// Project Prometheus benchmark: the same tasks, information and rules for
//   A  manual configuration: a person writes every column mapping and query
//   B  ordinary retrieval: BM25 over the raw export rows, top-k into context
//   C  Starlane: the read-only enterprise tools, called over real MCP stdio
// at increasing sizes. SYNTHETIC data only. No language model is called by
// any approach here; see the "Not measured" block in the output.
//
//   node bench/prometheus/run.js                 # 1k x3 seeds, 10k x3, 100k x1
//   node bench/prometheus/run.js --sizes 1000    # quick
//
// Ground truth: bench/deep-core/oracle.js (independent fulfilment rules, no
// shared code with Starlane's planner) and integer-paise receivables computed
// by the generator. Token counts are ESTIMATES (UTF-8 bytes / 4); no
// tokenizer for a specific model is used.

const fs = require('fs');
const path = require('path');
const { generate } = require('./enterprise');
const { compileWorkspace } = require('../../lib/intelligence/workspace');
const { fromGenerator } = require('../../lib/intelligence/datasets');

const est = (bytes) => Math.round(bytes / 4);
const args = process.argv.slice(2);
const sizesArg = args.includes('--sizes') ? args[args.indexOf('--sizes') + 1].split(',').map(Number) : null;
const PLAN = sizesArg ? sizesArg.map((s) => [s, [20261210]]) : [[1000, [20261210, 11, 12]], [10000, [20261210, 11, 12]], [100000, [20261210]]];
const P = (x) => Math.round(x * 10) / 10;

// ── Truth helpers ────────────────────────────────────────────────────────
function truthOf(e) {
  const d = e.truth.oracle.delays[0];
  const custs = new Set(d.customers);
  const aliasToCanon = new Map(e.truth.customerAliases);
  let affOverdue = 0n; let allOverdue = 0n;
  for (const [canon, r] of Object.entries(e.truth.receivables)) { allOverdue += BigInt(r.overdueP); if (custs.has(canon)) affOverdue += BigInt(r.overdueP); }
  void aliasToCanon;
  return { atRisk: d.atRisk, valueAtRisk: d.valueAtRisk.toFixed(2), affectedOverdue: (Number(affOverdue) / 100).toFixed(2), allOverdue: (Number(allOverdue) / 100).toFixed(2) };
}

/** Rows a reader must see to answer T1/T2 correctly (minimal sufficient set). */
function sufficientRows(e) {
  const c = e.truth.canonical;
  const d = e.truth.oracle.delays[0];
  const parents = new Set(c.bom.filter((b) => b.component === d.sku).map((b) => b.finished));
  const items = new Set([d.sku, ...parents]);
  for (const b of c.bom) if (parents.has(b.finished)) items.add(b.component);
  const need = [];
  const so = e.files.find((f) => f.name === 'BKG_OPEN.csv');
  so.rows.forEach((r, i) => { if (items.has(r[2]) && Number(r[4]) > 0) need.push(`BKG_OPEN.csv#${i}`); });
  const st = e.files.find((f) => f.name === 'ods_struct.csv');
  st.rows.forEach((r, i) => { if (parents.has(r[0])) need.push(`ods_struct.csv#${i}`); });
  const im = e.files.find((f) => f.name === 'ODS_ITM_MSTR.csv');
  im.rows.forEach((r, i) => { if (items.has(r[0])) need.push(`ODS_ITM_MSTR.csv#${i}`); });
  const po = e.files.find((f) => f.name === 'proc_open_a.csv');
  po.rows.forEach((r, i) => { if (items.has(r[2])) need.push(`proc_open_a.csv#${i}`); });
  e.snapshot.rows.forEach((r, i) => { if (r[0] === d.poRef) need.push(`later#${i}`); });
  return need;
}

// ── A: manual configuration ──────────────────────────────────────────────
function approachA(e) {
  // Every column a person must map by hand in a configured integration, plus
  // the file-to-file joins, date formats per date column and the receivables
  // mapping. Answers are then exact by construction (the same engine runs on
  // a correct mapping); this is an UPPER BOUND on A's accuracy and its cost
  // is the configuration, which is counted, not timed.
  let mapped = 0; let dates = 0;
  for (const cols of Object.values(e.truth.columns)) for (const [h, f] of Object.entries(cols)) { if (f) mapped++; if (f && /date/.test(f)) dates++; void h; }
  const joins = 4;
  const recv = Object.keys(e.receivables.mapping.invoices).length - 1 + Object.keys(e.receivables.mapping.receipts).length - 1;
  return { configItems: mapped + dates + joins + recv, breakdown: { columnMappings: mapped, dateFormats: dates, joins, receivablesColumns: recv }, accuracy: 'exact by construction if the mapping is right (upper bound; not measured with a person)' };
}

// ── B: ordinary retrieval (BM25 over rows) ───────────────────────────────
function tokenize(s) { return String(s).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1); }
function approachB(e, tasks) {
  const docs = [];
  const addFile = (tag, f) => f.rows.forEach((r, i) => docs.push({ id: `${tag}#${i}`, text: f.headers.map((h, j) => `${h}: ${r[j]}`).join('; ') }));
  for (const f of e.files) addFile(f.name, f);
  addFile('later', e.snapshot);
  addFile('AR_LEDGER.csv', e.receivables.invoices);
  addFile('COLLECTIONS.csv', e.receivables.receipts);
  const t0 = process.hrtime.bigint();
  const N = docs.length; const df = new Map(); let total = 0;
  const tfs = docs.map((d) => { const tf = new Map(); const toks = tokenize(d.text); total += toks.length; for (const w of toks) tf.set(w, (tf.get(w) || 0) + 1); for (const w of tf.keys()) df.set(w, (df.get(w) || 0) + 1); return { tf, len: toks.length }; });
  const avg = total / N;
  const indexMs = Number(process.hrtime.bigint() - t0) / 1e6;
  const search = (q, k) => {
    const qs = tokenize(q);
    const scores = tfs.map((t, i) => {
      let s = 0;
      for (const w of qs) { const f = t.tf.get(w); if (!f) continue; const idf = Math.log(1 + (N - df.get(w) + 0.5) / (df.get(w) + 0.5)); s += idf * (f * 2.2) / (f + 1.2 * (0.25 + 0.75 * t.len / avg)); }
      return [s, i];
    });
    return scores.filter((x) => x[0] > 0).sort((a, b) => b[0] - a[0]).slice(0, k).map((x) => docs[x[1]]);
  };
  const fullBytes = docs.reduce((s, d) => s + Buffer.byteLength(d.text) + 1, 0);
  const need = new Set(sufficientRows(e));
  const out = { rows: N, fullContextTokensEst: est(fullBytes), indexMs: P(indexMs), tasks: {} };
  for (const [key, q] of Object.entries(tasks)) {
    for (const k of [20, 100]) {
      const t1 = process.hrtime.bigint();
      const hits = search(q, k);
      const ms = Number(process.hrtime.bigint() - t1) / 1e6;
      const got = hits.filter((h) => need.has(h.id)).length;
      out.tasks[`${key}@${k}`] = { neededRows: need.size, retrievedNeeded: got, recall: P(100 * got / need.size), contextTokensEst: est(hits.reduce((s, h) => s + Buffer.byteLength(h.text) + 1, 0)), queryMs: P(ms), sufficient: got === need.size };
    }
  }
  // T4 (all overdue receivables) needs every invoice and receipt row.
  const recvRows = e.receivables.invoices.rows.length + e.receivables.receipts.rows.length;
  out.tasks['T4@100'] = { neededRows: recvRows, retrievedNeededMax: Math.min(100, recvRows), recall: P(100 * Math.min(100, recvRows) / recvRows), sufficient: recvRows <= 100 };
  return out;
}

// ── C: Starlane through MCP ─────────────────────────────────────────────
async function approachC(records, seed, truth, e) {
  const { Client } = require('../../mcp/enterprise-intelligence/node_modules/@modelcontextprotocol/sdk/dist/cjs/client/index.js');
  const { StdioClientTransport } = require('../../mcp/enterprise-intelligence/node_modules/@modelcontextprotocol/sdk/dist/cjs/client/stdio.js');
  const t0 = Date.now();
  const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(__dirname, '../../mcp/enterprise-intelligence/server.js')], env: { PATH: process.env.PATH, STARLANE_EI_DATASET: `orvane:${records}:${seed}`, STARLANE_EI_PRINCIPAL: path.join(__dirname, '../../mcp/enterprise-intelligence/principals/analyst-full.json') }, stderr: 'ignore' });
  const client = new Client({ name: 'prometheus-bench', version: '0.1.0' });
  await client.connect(transport);
  const startupMs = Date.now() - t0;
  const calls = [];
  const call = async (name, a = {}) => {
    const t = process.hrtime.bigint();
    const r = await client.callTool({ name, arguments: a });
    const ms = Number(process.hrtime.bigint() - t) / 1e6;
    const bytes = Buffer.byteLength(r.content[0].text);
    calls.push({ name, ms: P(ms), tokensEst: est(bytes) });
    return JSON.parse(r.content[0].text);
  };
  const listBytes = Buffer.byteLength(JSON.stringify((await client.listTools()).tools));
  const d = await call('enterprise_describe');
  const ex = await call('enterprise_detect_exceptions', { types: ['COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY'], limit: 3 });
  const id = ex.exceptions[0].id;
  const exp = await call('enterprise_assess_exposure', { exception_id: id });
  const ev = await call('enterprise_get_evidence', { refs: [...exp.event.evidence, ...exp.lines.map((l) => l.evidence)].slice(0, 20) });
  const cmp = await call('enterprise_compare_interventions', { exception_id: id });
  const prop = await call('enterprise_prepare_decision', { exception_id: id });
  const all = await call('enterprise_query', { entity: 'invoice', measure: 'sum_overdue' });
  await client.close();
  const affectedOverdue = exp.customers.reduce((s, c) => s + BigInt(Math.round((c.overdue || 0) * 100)), 0n);
  const answers = {
    T1: JSON.stringify(exp.lines.map((l) => l.order_ref).sort()) === JSON.stringify(truth.atRisk),
    T2: exp.exposure.value_text === truth.valueAtRisk,
    T3: (Number(affectedOverdue) / 100).toFixed(2) === truth.affectedOverdue,
    T4: all.rows[0].overdue_text === truth.allOverdue,
  };
  const evidenceLinked = prop.proposal.evidence_refs.length >= exp.lines.length + 1 && ev.rows.length === Math.min(20, exp.lines.length + exp.event.evidence.length);
  void d; void cmp; void e;
  return { startupMs, toolListTokensEst: est(listBytes), calls, totalCallMs: P(calls.reduce((s, c) => s + c.ms, 0)), totalTokensEst: est(listBytes) + calls.reduce((s, c) => s + c.tokensEst, 0), answers, evidenceLinked, recommendation: prop.proposal.option };
}

// Semantic accuracy of discovery (before and after the steward), from the workspace.
function semantics(ws, e) {
  let total = 0; let auto = 0; let silent = 0; let final = 0;
  const cur = new Map();
  for (const a of require('../../lib/domain/semantics/model').current(ws.model).values()) if (a.predicate === 'columnMeaning') cur.set(`${a.subject.table}|${a.subject.field}`, a);
  for (const [table, cols] of Object.entries(e.truth.columns)) {
    const dt = ws.discovery.tables.find((t) => t.name === table);
    for (const [h, f] of Object.entries(cols)) {
      if (!f) continue;
      total++;
      const df = dt && dt.fields[f];
      if (df && df.status === 'ACCEPTED' && df.header === h) auto++;
      const a = cur.get(`${table}|${f}`);
      if (a && a.object === h && require('../../lib/domain/semantics/model').USABLE.has(a.status)) final++;
    }
    if (dt) for (const [f, df] of Object.entries(dt.fields)) if (df.status === 'ACCEPTED' && df.header && cols[df.header] !== f) silent++;
  }
  const roles = ws.discovery.tables.map((t) => ({ t: t.name, auto: t.roleStatus === 'ACCEPTED' && t.role === e.truth.tableRoles[t.name], silentWrong: t.roleStatus === 'ACCEPTED' && t.role !== e.truth.tableRoles[t.name] }));
  const truthRefs = [['ods_struct.csv', 'Assembly Ref'], ['ods_struct.csv', 'Input Ref'], ['BKG_OPEN.csv', 'Mat Ref'], ['proc_open_a.csv', 'Mat Ref']];
  const found = ws.discovery.relationships.map((r) => `${r.from.table}|${r.from.header}->${r.to.table}`);
  const refsOk = truthRefs.filter(([t, h]) => found.includes(`${t}|${h}->ODS_ITM_MSTR.csv`)).length;
  return { fields: total, autoCorrect: auto, autoPct: P(100 * auto / total), finalCorrect: final, finalPct: P(100 * final / total), silentFieldErrors: silent, rolesAuto: roles.filter((r) => r.auto).length, rolesSilentWrong: roles.filter((r) => r.silentWrong).length, questions: ws.asked.length, answers: ws.answered.length, relationships: { truth: 4, found: refsOk, spurious: found.length - refsOk } };
}

async function main() {
  const rows = [];
  for (const [size, seeds] of PLAN) {
    for (const seed of seeds) {
      const e = generate({ records: size, seed });
      const truth = truthOf(e);
      const t0 = Date.now();
      const ws = compileWorkspace(fromGenerator(size, seed, 'bench').spec);
      const compileMs = Date.now() - t0;
      const rss = Math.round(process.memoryUsage().rss / 1e6);
      const sem = semantics(ws, e);
      const d = e.truth.oracle.delays[0];
      const tasks = {
        T1: `Kalinga Castings delayed purchase order ${d.poRef} for ${d.sku} by 12 days. Which customer orders become late and what is the value at risk?`,
      };
      const A = approachA(e);
      const B = approachB(e, tasks);
      const C = await approachC(size, seed, truth, e);
      const row = { size, seed, records: e.records, truth: { atRisk: truth.atRisk.length, valueAtRisk: truth.valueAtRisk }, compileMs, rssMB: rss, semantics: sem, A, B, C };
      rows.push(row);
      process.stderr.write(`${size}/${seed}: records ${e.records} compile ${compileMs}ms C answers ${JSON.stringify(C.answers)} tokens ${C.totalTokensEst} | B full ${B.fullContextTokensEst} recall@20 ${B.tasks['T1@20'].recall}% @100 ${B.tasks['T1@100'].recall}% | auto ${sem.autoPct}% final ${sem.finalPct}% q ${sem.questions} silent ${sem.silentFieldErrors}\n`);
    }
  }
  const result = {
    generatedAt: new Date().toISOString(),
    label: 'SYNTHETIC data (fictional Orvane Drive Systems). No language model was called by any approach.',
    notMeasured: [
      'LLM answer accuracy for B (an agent reading retrieved rows) and for an agent using C: no approved model access in this environment (the Claude CLI in the container is not signed in). Protocol: bench/deep-core/LLM_BASELINE.md.',
      'Onboarding time with a real person for A or C: configuration items and questions are counted, not timed.',
      'Dollar cost per task: depends on the model the customer chooses; token estimates are given instead.',
    ],
    rows,
  };
  const out = path.join(__dirname, 'results');
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'latest.json'), `${JSON.stringify(result, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(rows.map((r) => ({ size: r.size, seed: r.seed, records: r.records, compileMs: r.compileMs, rssMB: r.rssMB, C: r.C.answers, CtokensEst: r.C.totalTokensEst, CcallMs: r.C.totalCallMs, BfullTokensEst: r.B.fullContextTokensEst, Brecall20: r.B.tasks['T1@20'].recall, Brecall100: r.B.tasks['T1@100'].recall, Bneeded: r.B.tasks['T1@20'].neededRows, Aconfig: r.A.configItems, autoPct: r.semantics.autoPct, finalPct: r.semantics.finalPct, q: r.semantics.questions, silent: r.semantics.silentFieldErrors, rolesSilentWrong: r.semantics.rolesSilentWrong, rels: r.semantics.relationships })), null, 1)}\n`);
}

main().catch((e) => { console.error(e); process.exit(1); });

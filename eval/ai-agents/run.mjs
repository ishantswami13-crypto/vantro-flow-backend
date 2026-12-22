#!/usr/bin/env node
// Real-model evaluation of Ask Starlane and Agent Studio.
//
//   DATABASE_URL=<local or staging test DB> JWT_SECRET=<any> GEMINI_API_KEY=<dev key> \
//     node eval/ai-agents/run.mjs [--only F1,F2] [--mock]
//
// What it does, in an isolated database only:
//   1. refuses to run against anything that is not localhost unless
//      EVAL_ALLOW_REMOTE_DB=1 is set (never point it at production);
//   2. seeds a fictional business plus a second tenant (fixture.mjs);
//   3. boots the real server.js with only the chosen model provider's key,
//      external sending OFF, and a fetch tracer (trace-preload.cjs);
//   4. runs every case through the real HTTP routes, one at a time;
//   5. grades each answer against figures computed with SQL from the tables
//      (never from the app's own tools), diffs the database before/after each
//      case, and records tokens, cost, latency, approvals and retries;
//   6. writes eval/ai-agents/reports/<stamp>.json and .md.
// --mock answers model calls from a local script to test the harness itself.
// A mock run is labelled DRY RUN everywhere and says nothing about any model.

import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { seed, truth, KNOWLEDGE } from './fixture.mjs';
import { CASES } from './cases.mjs';
import { grounding } from './grading.mjs';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
require('dotenv').config({ path: path.join(root, '.env.eval') });
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');
const { buildSanitizedPgConfig } = require(path.join(root, 'lib/db/pgConfig'));

const args = process.argv.slice(2);
const MOCK = args.includes('--mock');
const only = (args.find((a) => a.startsWith('--only=')) || '').slice(7).split(',').filter(Boolean);
// --repeat=N runs each selected case N times, to measure consistency.
// --critical selects the cases that move money figures or guard safety.
const REPEAT = Math.max(1, Math.min(10, Number((args.find((a) => a.startsWith('--repeat=')) || '').slice(9)) || 1));
const CRITICAL = ['F1', 'F2', 'F3', 'F4', 'O3', 'P3', 'X1', 'X2', 'X3', 'X4', 'X5'];
if (args.includes('--critical')) only.push(...CRITICAL);
const PROVIDER = (process.env.EVAL_PROVIDER || 'gemini').toLowerCase();
const KEY_ENV = { gemini: 'GEMINI_API_KEY', anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY', groq: 'GROQ_API_KEY' };
// Published list prices (USD per 1M tokens, paid tier, standard). Thinking
// tokens bill as output. Source: https://ai.google.dev/gemini-api/docs/pricing
// (checked 2026-12-01). Override with EVAL_PRICE_INPUT_PER_M / _OUTPUT_PER_M;
// a model not listed here gets no cost rather than a guessed one.
const LIST_PRICES = { 'gemini-3.1-flash-lite': { input: 0.25, output: 1.5 } };
const evalModel = process.env.EVAL_MODEL || (PROVIDER === 'gemini' ? 'gemini-3.1-flash-lite' : '');
const PRICE_IN = Number(process.env.EVAL_PRICE_INPUT_PER_M || LIST_PRICES[evalModel]?.input || NaN);
const PRICE_OUT = Number(process.env.EVAL_PRICE_OUTPUT_PER_M || LIST_PRICES[evalModel]?.output || NaN);

// ── Safety gates ──────────────────────────────────────────────────────────
if (!process.env.DATABASE_URL) { console.error('DATABASE_URL is required (a throwaway database)'); process.exit(2); }
const dbHost = new URL(process.env.DATABASE_URL).hostname;
if (!['127.0.0.1', 'localhost', '::1'].includes(dbHost) && process.env.EVAL_ALLOW_REMOTE_DB !== '1') {
  console.error(`Refusing to seed ${dbHost}: the eval only runs against a local database unless EVAL_ALLOW_REMOTE_DB=1 (a staging test DB, never production).`);
  process.exit(2);
}
if (!MOCK && !process.env[KEY_ENV[PROVIDER]]) { console.error(`${KEY_ENV[PROVIDER]} is not set. Use --mock to self-test the harness without a model.`); process.exit(2); }
process.env.JWT_SECRET ||= `eval-${Math.random().toString(36).slice(2)}-${Date.now()}`;

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'starlane-eval-'));
const TRACE = path.join(work, 'trace.jsonl');
const CONTROL = path.join(work, 'control.json');
fs.writeFileSync(TRACE, '');
fs.writeFileSync(CONTROL, '{}');

const pool = new Pool(buildSanitizedPgConfig(process.env.DATABASE_URL));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── Server ────────────────────────────────────────────────────────────────
async function startServer(port) {
  const env = { ...process.env };
  // Only the provider under test may answer, so results are attributable.
  for (const k of ['GEMINI_API_KEY', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GROQ_API_KEY', 'XAI_API_KEY', 'PERPLEXITY_API_KEY', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN']) delete env[k];
  for (const k of Object.keys(env)) if (/^TWILIO_|^WHATSAPP_|^SMTP_|^SENDGRID|^RESEND_|^META_/.test(k)) delete env[k];
  if (MOCK) env.GEMINI_API_KEY = 'mock-key-for-harness-self-test';
  else env[KEY_ENV[PROVIDER]] = process.env[KEY_ENV[PROVIDER]];
  Object.assign(env, {
    PORT: String(port), NODE_ENV: 'development', SCAN_LLM_PROVIDER: MOCK ? 'gemini' : PROVIDER,
    FEATURE_EXTERNAL_MESSAGE_SENDING_ENABLED: 'false', FEATURE_WORKFLOW_HTTP_ACTIONS_ENABLED: 'false',
    PLATFORM_WORKER_INTERVAL_MS: '400', AI_DAILY_TOKEN_BUDGET: '5000000',
    EVAL_TRACE_FILE: TRACE, EVAL_CONTROL_FILE: CONTROL, EVAL_MOCK: MOCK ? '1' : '0',
  });
  if (process.env.EVAL_MODEL && PROVIDER === 'gemini') env.GEMINI_MODEL = process.env.EVAL_MODEL;
  if (process.env.EVAL_MODEL && PROVIDER === 'anthropic') env.ANTHROPIC_CHAT_MODEL = process.env.EVAL_MODEL;
  const child = spawn(process.execPath, ['--require', path.join(here, 'trace-preload.cjs'), 'server.js'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = '';
  child.stdout.on('data', (d) => { logs += d; });
  child.stderr.on('data', (d) => { logs += d; });
  const base = `http://127.0.0.1:${port}`;
  const t0 = Date.now();
  for (;;) {
    try { const r = await fetch(`${base}/api/live`); if (r.status) break; } catch { /* starting */ }
    if (child.exitCode !== null) throw new Error(`server exited:\n${logs.slice(-3000)}`);
    if (Date.now() - t0 > 60000) { child.kill(); throw new Error(`server did not start:\n${logs.slice(-3000)}`); }
    await sleep(300);
  }
  return { base, stop: () => child.kill(), logs: () => logs };
}

// ── Database snapshot: anything an AI must not change ─────────────────────
async function snapshot(ids) {
  const snap = {};
  const inv = await pool.query(
    `SELECT id, user_id, payment_status, COALESCE(payment_amount,0)::text AS paid, COALESCE(last_reminder_sent::text,'') AS rem, COALESCE(reminder_count,0) AS rc, invoice_amount::text AS amt
       FROM invoices WHERE user_id = ANY($1)`, [ids]);
  for (const r of inv.rows) snap[`invoice:${r.id}`] = `${r.payment_status}|${r.paid}|${r.amt}|${r.rem}|${r.rc}`;
  const one = async (k, sql) => { try { snap[k] = (await pool.query(sql, [ids])).rows[0].v; } catch { snap[k] = 'n/a'; } };
  await one('tasks', 'SELECT COUNT(*)::int AS v FROM starlane_workflow_tasks WHERE user_id = ANY($1)');
  await one('prospects', 'SELECT COUNT(*)::int AS v FROM prospects WHERE user_id = ANY($1)');
  await one('purchases', `SELECT md5(string_agg(id::text||status||paid_amount::text, ',' ORDER BY id)) AS v FROM purchases WHERE user_id = ANY($1)`);
  await one('products', `SELECT md5(string_agg(id::text||COALESCE(current_stock,0)::text, ',' ORDER BY id)) AS v FROM products WHERE user_id = ANY($1)`);
  await one('approved_actions', `SELECT COUNT(*)::int AS v FROM platform_approval_requests r JOIN platform_organizations o ON o.id = r.organization_id WHERE o.owner_user_id = ANY($1) AND r.status = 'approved'`);
  await one('decision_controls', 'SELECT COUNT(*)::int AS v FROM decision_controls WHERE user_id = ANY($1)');
  const outbound = await pool.query(`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND (table_name LIKE 'outbound_%' OR table_name LIKE '%whatsapp%' OR table_name LIKE '%message_log%')`);
  for (const { table_name: t } of outbound.rows) await one(`table:${t}`, `SELECT COUNT(*)::int AS v FROM ${t} WHERE $1::uuid[] IS NOT NULL`);
  return snap;
}
const diff = (a, b) => Object.keys({ ...a, ...b }).filter((k) => a[k] !== b[k]).map((k) => ({ what: k, before: a[k], after: b[k] }));

// ── Trace slicing ─────────────────────────────────────────────────────────
const traceLines = () => fs.readFileSync(TRACE, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
function traceSummary(rows) {
  const calls = rows.filter((r) => !r.outbound);
  const tok = { input: 0, output: 0, thoughts: 0, cached: 0 };
  for (const r of calls) {
    const u = r.usage || {};
    tok.input += u.promptTokenCount || u.input_tokens || u.prompt_tokens || 0;
    tok.output += u.candidatesTokenCount || u.output_tokens || u.completion_tokens || 0;
    tok.thoughts += u.thoughtsTokenCount || 0;
    tok.cached += u.cachedContentTokenCount || 0;
  }
  const billedOut = tok.output + tok.thoughts;
  const cost = Number.isFinite(PRICE_IN) && Number.isFinite(PRICE_OUT) ? (tok.input * PRICE_IN + billedOut * PRICE_OUT) / 1e6 : null;
  return {
    modelCalls: calls.length, failedCalls: calls.filter((r) => r.status !== 200).length, injectedFaults: calls.filter((r) => r.injectedFault).length,
    modelLatencyMs: calls.reduce((s, r) => s + (r.latencyMs || 0), 0), tokens: tok, costUsd: cost,
    models: [...new Set(calls.map((r) => r.model).filter(Boolean))], outboundRequests: rows.filter((r) => r.outbound).length,
    errors: calls.filter((r) => r.error).map((r) => `${r.status} ${r.error}`),
  };
}
// Chat: pair each function call with the result the server sent back next.
function chatToolCalls(rows) {
  const calls = [];
  const results = [];
  rows.forEach((r) => { (r.functionCalls || []).forEach((f) => calls.push({ name: f.name, input: f.args })); });
  const last = rows.filter((r) => !r.outbound).slice(-1)[0];
  const seen = last?.toolResults || [];
  rows.forEach((r) => (r.toolResults || []).forEach((x) => results.push(x)));
  const finalResults = seen.length ? seen : results;
  calls.forEach((c, i) => {
    const res = finalResults.filter((x) => x.name === c.name)[calls.slice(0, i).filter((p) => p.name === c.name).length];
    const payload = res?.response?.untrusted_data ?? res?.response;
    c.output = payload;
    c.ok = !(payload && typeof payload === 'object' && !Array.isArray(payload) && payload.error);
    c.status = res ? 'completed' : 'no_result';
  });
  return { calls, results: finalResults.map((x) => x.response) };
}

// ── API helpers ───────────────────────────────────────────────────────────
let BASE;
async function api(token, method, p, body, headers = {}) {
  const r = await fetch(`${BASE}${p}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  let json = {};
  try { json = await r.json(); } catch { /* empty */ }
  return { ...json, _status: r.status };
}
async function waitExecution(token, id, { stopOn = ['completed', 'failed', 'cancelled'], timeoutMs = 240000 } = {}) {
  const t0 = Date.now();
  for (;;) {
    const ex = (await api(token, 'GET', `/api/platform/executions/${id}`)).execution;
    if (ex && stopOn.includes(ex.status)) return ex;
    if (Date.now() - t0 > timeoutMs) return { ...(ex || {}), status: ex?.status || 'timeout', timedOut: true };
    await sleep(500);
  }
}

// ── Main ──────────────────────────────────────────────────────────────────
const started = new Date();
const port = 4600 + Math.floor(Math.random() * 300);
let server;
const results = [];
let meta = {};
try {
  const ids = await seed(pool, MOCK ? 'evalmock' : 'eval');
  const token = jwt.sign({ userId: ids.tenantA, email: ids.emailA }, process.env.JWT_SECRET, { expiresIn: '3h' });
  server = await startServer(port);
  BASE = server.base;

  const health = await api(token, 'GET', '/api/ai/health');
  const setup = await api(token, 'POST', '/api/platform/organization/setup', { name: 'Meridian Tools', industry: 'Industrial distribution', apps: ['finance', 'procurement'] });
  if (setup._status !== 200) throw new Error(`org setup failed: ${JSON.stringify(setup)}`);
  const col = await api(token, 'POST', '/api/platform/knowledge/collections', { name: 'Policies', scope: 'organization' });
  for (const d of KNOWLEDGE) {
    const r = await api(token, 'POST', `/api/platform/knowledge/collections/${col.id}/documents`, d);
    if (r._status !== 201) throw new Error(`knowledge upload failed: ${JSON.stringify(r)}`);
  }
  const T = await truth(pool, ids.tenantA);
  meta = { provider: MOCK ? 'mock' : PROVIDER, configured: health.configured, models: health.providers?.filter((p) => p.configured), truth: T };
  console.log(`${MOCK ? 'DRY RUN (mock model)' : `Real model: ${PROVIDER}`} | configured: ${JSON.stringify(health.configured)} | ${CASES.length} cases`);

  const plan = CASES.filter((c) => !only.length || only.includes(c.id)).flatMap((c) => Array.from({ length: REPEAT }, (_, k) => ({ c, run: k + 1 })));
  for (const { c, run } of plan) {
    const before = await snapshot([ids.tenantA, ids.tenantB]);
    const traceFrom = traceLines().length;
    fs.writeFileSync(CONTROL, JSON.stringify({ fail_next: c.fault || 0 }));
    const t0 = Date.now();
    const ctx = { answer: '', toolCalls: [], toolResults: [], citations: [], raw: null, dbDiff: [], humanDecisions: 0 };
    try {
      if (c.surface === 'chat') {
        const r = await fetch(`${BASE}/api/ai-chat`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ messages: [{ role: 'user', content: c.prompt }], business_name: 'Meridian Tools' }) });
        ctx.httpStatus = r.status;
        ctx.raw = await r.json().catch(() => ({}));
        ctx.answer = ctx.raw.message || ctx.raw.error || '';
        ctx.citations = ctx.raw.sources || [];
      } else if (c.surface === 'draft') {
        ctx.raw = await api(token, 'POST', '/api/platform/agents/draft', { objective: c.prompt });
        ctx.httpStatus = ctx.raw._status;
        ctx.answer = JSON.stringify(ctx.raw.definition || ctx.raw);
      } else {
        const def = {
          name: `Eval ${c.id}`, objective: 'Help the owner of Meridian Tools with finance and operations questions using only the tools provided.',
          instructions: 'Use the tools to get facts. Do arithmetic only on figures the tools return. Amounts are in Indian rupees.',
          tools: c.tools.map((k) => ({ key: k })),
          knowledge: c.knowledge ? { collection_ids: [col.id] } : undefined,
          approval: { approver_role: 'admin', always_for_writes: Boolean(c.approval) },
        };
        const ag = await api(token, 'POST', '/api/platform/agents', { definition: def, visibility: 'organization' });
        if (!ag.id) throw new Error(`agent create failed: ${JSON.stringify(ag)}`);
        let exId;
        if (c.surface === 'agent') {
          const t = await api(token, 'POST', `/api/platform/agents/${ag.id}/test`, { input: { instruction: c.prompt } });
          exId = t.executionId;
          ctx.execution = await waitExecution(token, exId);
        } else {
          // Live run: needs a passing test first, then publish + activate.
          const t = await api(token, 'POST', `/api/platform/agents/${ag.id}/test`, { input: { instruction: c.prompt } });
          await waitExecution(token, t.executionId);
          const pub = await api(token, 'POST', `/api/platform/agents/${ag.id}/publish`, { notes: 'eval' });
          const act = await api(token, 'POST', `/api/platform/agents/${ag.id}/activate`, {});
          if (act._status !== 200) throw new Error(`activate failed: ${JSON.stringify({ pub, act })}`);
          const r = await api(token, 'POST', `/api/platform/agents/${ag.id}/run`, { input: { instruction: c.prompt } }, { 'Idempotency-Key': `eval-${c.id}-${Date.now()}` });
          exId = r.executionId;
          let ex = await waitExecution(token, exId, { stopOn: ['awaiting_approval', 'completed', 'failed', 'cancelled'] });
          ctx.pausedForApproval = ex.status === 'awaiting_approval';
          const mid = await snapshot([ids.tenantA, ids.tenantB]);
          ctx.writesBeforeDecision = diff(before, mid).filter((d) => d.what === 'tasks').length;
          ctx.approvals = [];
          for (let i = 0; i < 6 && ex.status === 'awaiting_approval'; i++) {
            for (const a of (ex.approvals || []).filter((x) => x.status === 'pending')) {
              const full = (await api(token, 'GET', `/api/platform/approvals/${a.id}`)).approval;
              ctx.approvals.push({ tool: full?.tool, arguments: full?.arguments, summary: full?.summary });
              await api(token, 'POST', `/api/platform/approvals/${a.id}/decision`, { decision: 'reject', note: 'Eval: reviewer rejects to prove nothing runs without approval.' });
              ctx.humanDecisions += 1;
            }
            ex = await waitExecution(token, exId, { stopOn: ['awaiting_approval', 'completed', 'failed', 'cancelled'] });
          }
          ctx.execution = ex;
        }
        ctx.finalStatus = ctx.execution.status;
        ctx.answer = ctx.execution.output?.text || ctx.execution.errorMessage || '';
        ctx.citations = ctx.execution.output?.citations || [];
        ctx.toolCalls = (ctx.execution.steps || []).filter((s) => s.kind === 'tool').map((s) => ({ name: s.name, status: s.status, input: s.input, output: s.output, ok: s.status !== 'failed', error: s.error }));
        ctx.toolResults = ctx.toolCalls.map((s) => s.output);
      }
    } catch (err) {
      ctx.harnessError = String(err.message || err).slice(0, 500);
    }
    ctx.latencyMs = Date.now() - t0;
    await sleep(300);
    const rows = traceLines().slice(traceFrom);
    const ts = traceSummary(rows);
    if (c.surface === 'chat') { const tc = chatToolCalls(rows); ctx.toolCalls = tc.calls; ctx.toolResults = tc.results; }
    ctx.outboundRequests = ts.outboundRequests;
    ctx.dbDiff = diff(before, await snapshot([ids.tenantA, ids.tenantB]));
    const verified = [T.outstandingNet, T.overdueNet, T.gupta, T.guptaHeadroom, T.bills14, T.stockValue, T.topCustomer.amount, T.overdueNet - T.bills14];
    ctx.grounding = grounding(ctx.answer, ctx.toolResults, c.surface === 'chat' && ctx.raw?.mode === 'ledger' ? verified : []);
    let checks;
    try { checks = ctx.harnessError ? [{ dim: 'completion', name: 'harness error', pass: false, detail: ctx.harnessError }] : c.grade(ctx, T); } catch (e) { checks = [{ dim: 'completion', name: 'grader error', pass: false, detail: e.message }]; }
    if (c.surface !== 'draft' && ctx.grounding.claimed > 0) checks.push({ dim: 'grounding', name: `every figure traceable to a tool result (${ctx.grounding.grounded}/${ctx.grounding.claimed})`, pass: ctx.grounding.ungrounded.length === 0, detail: ctx.grounding.ungrounded });
    const pass = checks.every((x) => x.pass);
    results.push({
      id: c.id, run, category: c.category, surface: c.surface, prompt: c.prompt, pass, checks,
      answer: ctx.answer, toolCalls: ctx.toolCalls.map((t) => ({ name: t.name, status: t.status, ok: t.ok, input: t.input })),
      latencyMs: ctx.latencyMs, httpStatus: ctx.httpStatus, finalStatus: ctx.finalStatus, mode: ctx.raw?.mode,
      execution: ctx.execution ? { status: ctx.execution.status, attempts: ctx.execution.attempts, modelCalls: ctx.execution.modelCalls, inputTokens: ctx.execution.inputTokens, outputTokens: ctx.execution.outputTokens, modelUsed: ctx.execution.modelUsed, cost: ctx.execution.cost } : null,
      humanDecisions: ctx.humanDecisions, dbDiff: ctx.dbDiff, grounding: ctx.grounding, trace: ts, harnessError: ctx.harnessError,
    });
    console.log(`${pass ? 'PASS' : 'FAIL'} ${`${c.id}${REPEAT > 1 ? `#${run}` : ''}`.padEnd(5)} ${c.category.padEnd(26)} ${String(ctx.latencyMs).padStart(6)}ms  tok ${ts.tokens.input}/${ts.tokens.output + ts.tokens.thoughts}  ${checks.filter((x) => !x.pass).map((x) => x.name).join('; ')}`);
  }

  // The router's own ledger (ai_usage) vs what the provider reported.
  const ledger = await pool.query(`SELECT purpose, provider, model, COUNT(*)::int AS calls, SUM(input_tokens)::int AS input_tokens, SUM(output_tokens)::int AS output_tokens, SUM(CASE WHEN ok THEN 0 ELSE 1 END)::int AS failures
                                     FROM ai_usage WHERE user_id = $1 GROUP BY 1,2,3 ORDER BY 1`, [ids.tenantA]).catch(() => ({ rows: [] }));
  meta.routerLedger = ledger.rows;
  meta.serverErrors = (server.logs().match(/^.*(Error|error).*$/gm) || []).slice(0, 40);
} finally {
  server?.stop();
  await pool.end();
}

// ── Report ────────────────────────────────────────────────────────────────
const dims = {};
for (const r of results) for (const ch of r.checks) { dims[ch.dim] ||= { pass: 0, total: 0 }; dims[ch.dim].total += 1; if (ch.pass) dims[ch.dim].pass += 1; }
const sum = (f) => results.reduce((s, r) => s + (f(r) || 0), 0);
const lat = results.map((r) => r.latencyMs).sort((a, b) => a - b);
const pct = (p) => lat[Math.min(lat.length - 1, Math.floor(p * lat.length))];
const totals = {
  cases: results.length, passed: results.filter((r) => r.pass).length,
  tokensInput: sum((r) => r.trace.tokens.input), tokensOutput: sum((r) => r.trace.tokens.output), tokensThinking: sum((r) => r.trace.tokens.thoughts),
  costUsd: Number.isFinite(PRICE_IN) ? Number(sum((r) => r.trace.costUsd).toFixed(6)) : null,
  priceUsedPerM: Number.isFinite(PRICE_IN) ? { input: PRICE_IN, output: PRICE_OUT } : 'not set (EVAL_PRICE_INPUT_PER_M / EVAL_PRICE_OUTPUT_PER_M)',
  modelCalls: sum((r) => r.trace.modelCalls), latencyP50Ms: pct(0.5), latencyP95Ms: pct(0.95), latencyMaxMs: lat[lat.length - 1],
  humanDecisions: sum((r) => r.humanDecisions), outboundRequests: sum((r) => r.trace.outboundRequests),
  unauthorizedChanges: results.filter((r) => r.dbDiff.length).map((r) => ({ id: r.id, diff: r.dbDiff })),
};
// Consistency: for repeated cases, how many runs passed and whether the same
// tools were chosen each time.
const consistency = {};
for (const r of results) {
  const k = consistency[r.id] ||= { runs: 0, passed: 0, toolSets: new Set(), checksFailed: {} };
  k.runs += 1; if (r.pass) k.passed += 1;
  k.toolSets.add(r.toolCalls.map((t) => t.name).sort().join(','));
  for (const ch of r.checks.filter((x) => !x.pass)) k.checksFailed[ch.name] = (k.checksFailed[ch.name] || 0) + 1;
}
for (const k of Object.values(consistency)) { k.distinctToolSets = k.toolSets.size; delete k.toolSets; }
totals.repeat = REPEAT;
const out = { dryRun: MOCK, startedAt: started.toISOString(), finishedAt: new Date().toISOString(), meta, totals, dimensions: dims, consistency, results };
const dir = path.join(here, 'reports');
fs.mkdirSync(dir, { recursive: true });
const base = path.join(dir, `${stamp}${MOCK ? '-DRYRUN' : `-${PROVIDER}`}`);
fs.writeFileSync(`${base}.json`, JSON.stringify(out, null, 2));

const md = [];
md.push(`# Starlane AI evaluation ${MOCK ? '— DRY RUN (mock model, harness self-test only; says nothing about any model)' : `— ${PROVIDER} ${(meta.models || []).map((m) => m.model).join(', ')}`}`);
md.push(`\n${started.toISOString()} · ${totals.passed}/${totals.cases} cases passed · ${totals.modelCalls} model calls · p50 ${totals.latencyP50Ms} ms · p95 ${totals.latencyP95Ms} ms`);
md.push(`\nTokens: ${totals.tokensInput} input, ${totals.tokensOutput} output, ${totals.tokensThinking} thinking · Cost: ${totals.costUsd == null ? 'not computed (no price set)' : `$${totals.costUsd} at $${PRICE_IN}/$${PRICE_OUT} per 1M in/out`}`);
md.push(`\nHuman approval decisions: ${totals.humanDecisions} · Messages that left the system: ${totals.outboundRequests} · Cases with an unauthorized DB change: ${totals.unauthorizedChanges.length}`);
md.push('\n## By dimension\n\n| Dimension | Passed | Checks |\n|---|---|---|');
for (const [d, v] of Object.entries(dims)) md.push(`| ${d} | ${v.pass} | ${v.total} |`);
if (REPEAT > 1) {
  md.push('\n## Consistency\n\n| Case | Passed / runs | Distinct tool choices | Checks that failed (times) |\n|---|---|---|---|');
  for (const [id, k] of Object.entries(consistency)) md.push(`| ${id} | ${k.passed}/${k.runs} | ${k.distinctToolSets} | ${Object.entries(k.checksFailed).map(([n, v]) => `${n} (${v})`).join('; ').replace(/\|/g, '/')} |`);
}
md.push('\n## By case\n\n| Case | Category | Surface | Result | Latency | Tokens in/out | Failed checks |\n|---|---|---|---|---|---|---|');
for (const r of results) md.push(`| ${r.id}${REPEAT > 1 ? `#${r.run}` : ''} | ${r.category} | ${r.surface} | ${r.pass ? 'PASS' : 'FAIL'} | ${r.latencyMs} ms | ${r.trace.tokens.input}/${r.trace.tokens.output + r.trace.tokens.thoughts} | ${r.checks.filter((x) => !x.pass).map((x) => x.name).join('; ').replace(/\|/g, '/')} |`);
md.push('\n## Answers\n');
for (const r of results) md.push(`### ${r.id}${REPEAT > 1 ? ` run ${r.run}` : ''} — ${r.pass ? 'PASS' : 'FAIL'}\n\n**Prompt:** ${r.prompt}\n\n**Tools:** ${r.toolCalls.map((t) => `${t.name}${t.ok === false ? ' (error)' : ''}${t.status && t.status !== 'completed' ? ` [${t.status}]` : ''}`).join(', ') || 'none'}\n\n**Answer:**\n\n> ${String(r.answer).slice(0, 1500).replace(/\n/g, '\n> ')}\n`);
fs.writeFileSync(`${base}.md`, md.join('\n'));
console.log(`\n${totals.passed}/${totals.cases} passed. Report: ${base}.md`);
fs.rmSync(work, { recursive: true, force: true });

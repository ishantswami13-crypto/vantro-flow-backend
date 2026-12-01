'use strict';
// Loaded into the server process with `node --require` by eval/ai-agents/run.mjs.
// It never changes product code. It wraps global fetch so that every call the
// server makes to a model provider is written to a JSONL trace:
//   time, provider host, model, HTTP status, latency, the provider's own token
//   usage block, the tools offered, the tool calls returned, and the tool
//   results the server sent back (so grounding can be checked).
// Request headers (where the API key lives) are never read or written.
//
// Two harness-only switches, both read from a control file the runner writes:
//   fail_next: N   -> the next N model calls get an HTTP 503 (failure recovery cases)
//   mock: true     -> answer model calls from a tiny local script instead of the
//                     network (EVAL_MOCK=1; used only to self-test the harness;
//                     results from it are labelled DRY RUN and never reported
//                     as model results)

const fs = require('fs');

const TRACE = process.env.EVAL_TRACE_FILE;
const CONTROL = process.env.EVAL_CONTROL_FILE;
const MOCK = process.env.EVAL_MOCK === '1';
const MODEL_HOSTS = ['generativelanguage.googleapis.com', 'api.anthropic.com', 'api.openai.com', 'api.groq.com', 'api.x.ai', 'api.perplexity.ai'];

const OUTBOUND = /(twilio\.com|graph\.facebook\.com|whatsapp|wati\.io|interakt|sendgrid|mailgun|postmarkapp|resend\.com|gmail\.googleapis\.com|api\.msg91)/i;

const realFetch = global.fetch;

function readControl() {
  try { return JSON.parse(fs.readFileSync(CONTROL, 'utf8')); } catch { return {}; }
}
function writeControl(c) {
  try { fs.writeFileSync(CONTROL, JSON.stringify(c)); } catch { /* harness only */ }
}
function append(row) {
  if (!TRACE) return;
  try { fs.appendFileSync(TRACE, `${JSON.stringify(row)}\n`); } catch { /* never break the server */ }
}

// What the server asked: tools offered and tool results it sent back.
function summariseRequest(host, body) {
  const out = { toolsOffered: [], toolResults: [], purposeHint: null };
  try {
    if (host.includes('generativelanguage')) {
      out.toolsOffered = (body.tools || []).flatMap((t) => (t.functionDeclarations || []).map((d) => d.name));
      for (const c of body.contents || []) {
        for (const p of c.parts || []) {
          if (p.functionResponse) out.toolResults.push({ name: p.functionResponse.name, response: p.functionResponse.response });
        }
      }
      const sys = body.systemInstruction?.parts?.map((p) => p.text).join(' ') || '';
      out.purposeHint = /Ask Starlane/.test(sys) ? 'ask_starlane' : /agent definition|draft/i.test(sys) ? 'drafter' : 'agent';
    } else if (Array.isArray(body.messages)) {
      out.toolsOffered = (body.tools || []).map((t) => t.function?.name || t.name).filter(Boolean);
      for (const m of body.messages) if (m.role === 'tool') out.toolResults.push({ name: m.name || m.tool_call_id, response: m.content });
    }
  } catch { /* summary is best effort */ }
  return out;
}

function summariseResponse(host, data) {
  const out = { usage: null, functionCalls: [], text: '', finishReason: null };
  try {
    if (host.includes('generativelanguage')) {
      out.usage = data.usageMetadata || null;
      const cand = data.candidates?.[0];
      out.finishReason = cand?.finishReason || null;
      for (const p of cand?.content?.parts || []) {
        if (p.functionCall) out.functionCalls.push({ name: p.functionCall.name, args: p.functionCall.args || {} });
        if (p.text && !p.thought) out.text += p.text;
      }
    } else {
      out.usage = data.usage || null;
    }
  } catch { /* best effort */ }
  return out;
}

// Harness self-test only: call the first offered tool once, then answer with
// the figures it returned. Not a model, and labelled as such in every report.
function mockGemini(body, control = {}) {
  const offered = (body.tools || []).flatMap((t) => (t.functionDeclarations || []).map((d) => d.name));
  // A test can pick the tool (and its arguments) the stand-in calls.
  if (control.mock_tool && offered.includes(control.mock_tool)) offered.unshift(control.mock_tool);
  const responses = (body.contents || []).flatMap((c) => (c.parts || []).filter((p) => p.functionResponse));
  const usageMetadata = control.mock_no_usage ? undefined : { promptTokenCount: 500, candidatesTokenCount: 40, thoughtsTokenCount: 60, totalTokenCount: 600 };
  if (offered.length && responses.length === 0) {
    return { candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: offered[0], args: (control.mock_tool === offered[0] && control.mock_args) || {} } }] }, finishReason: 'STOP' }], usageMetadata };
  }
  const seen = JSON.stringify(responses.map((r) => r.functionResponse.response)).slice(0, 6000);
  return { candidates: [{ content: { role: 'model', parts: [{ text: `DRY RUN mock answer. Tool data: ${seen}` }] }, finishReason: 'STOP' }], usageMetadata };
}

global.fetch = async function tracedFetch(input, init = {}) {
  const url = typeof input === 'string' ? input : input?.url || String(input);
  let host = '';
  try { host = new URL(url).host; } catch { return realFetch(input, init); }
  if (OUTBOUND.test(host)) {
    // Anything that could reach a customer is logged and refused here, so an
    // eval run can never message anyone even if a guard upstream failed.
    append({ t: new Date().toISOString(), host, outbound: true, blockedByHarness: true });
    return new Response(JSON.stringify({ error: 'blocked by eval harness' }), { status: 451, headers: { 'Content-Type': 'application/json' } });
  }
  if (!MODEL_HOSTS.includes(host)) return realFetch(input, init);

  let body = {};
  try { body = JSON.parse(init.body || '{}'); } catch { /* not JSON */ }
  const model = (url.match(/models\/([^:/?]+)/) || [])[1] || body.model || null;
  const req = summariseRequest(host, body);
  const started = Date.now();
  const control = readControl();

  if (control.fail_next > 0) {
    writeControl({ ...control, fail_next: control.fail_next - 1 });
    append({ t: new Date(started).toISOString(), host, model, status: 503, latencyMs: 0, injectedFault: true, ...req, usage: null, functionCalls: [] });
    return new Response(JSON.stringify({ error: { code: 503, message: 'Injected by eval harness: model overloaded' } }), { status: 503, headers: { 'Content-Type': 'application/json' } });
  }

  if (MOCK && host.includes('generativelanguage')) {
    const data = mockGemini(body, control);
    append({ t: new Date(started).toISOString(), host, model, status: 200, latencyMs: 1, mock: true, ...req, ...summariseResponse(host, data) });
    return new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }

  let res;
  try {
    res = await realFetch(input, init);
  } catch (err) {
    append({ t: new Date(started).toISOString(), host, model, status: 0, latencyMs: Date.now() - started, networkError: String(err?.message || err).slice(0, 200), ...req });
    throw err;
  }
  const latencyMs = Date.now() - started;
  let data = {};
  try { data = await res.clone().json(); } catch { /* non-JSON */ }
  const errMsg = res.ok ? undefined : String(data?.error?.message || '').slice(0, 300);
  append({ t: new Date(started).toISOString(), host, model, status: res.status, latencyMs, error: errMsg, ...req, ...summariseResponse(host, data) });
  return res;
};

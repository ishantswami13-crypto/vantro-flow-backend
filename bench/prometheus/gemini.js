// FILE: bench/prometheus/gemini.js
// Minimal Gemini REST client with function calling, for the Prometheus II
// experiment only. No SDK, no retries beyond a bounded back-off on 429/503,
// hard cap on calls per process. The key is read from GEMINI_API_KEY and is
// only ever sent in the x-goog-api-key header to generativelanguage.googleapis.com.
// Nothing confidential is sent: the experiment runs on synthetic data only.

const HOST = 'https://generativelanguage.googleapis.com/v1beta';
let callsMade = 0;

function sanitizeSchema(s) {
  // Fallback for models that reject full JSON Schema: keep the OpenAPI subset.
  if (Array.isArray(s)) return s.map(sanitizeSchema);
  if (!s || typeof s !== 'object') return s;
  const keep = ['type', 'description', 'enum', 'properties', 'required', 'items', 'minimum', 'maximum', 'minItems', 'maxItems', 'format', 'nullable'];
  const out = {};
  for (const k of keep) if (s[k] !== undefined) out[k] = k === 'properties' ? Object.fromEntries(Object.entries(s[k]).map(([n, v]) => [n, sanitizeSchema(v)])) : k === 'items' ? sanitizeSchema(s[k]) : s[k];
  if (s.pattern && out.description === undefined) out.description = `pattern ${s.pattern}`;
  return out;
}

function createGemini({ model, apiKey = process.env.GEMINI_API_KEY, maxCalls = 220, minGapMs = 4500, fullSchema = true } = {}) {
  if (!apiKey) throw new Error('GEMINI_API_KEY is not set');
  let last = 0;
  let useFull = fullSchema;
  async function generate({ system, contents, tools }) {
    if (callsMade >= maxCalls) { const e = new Error('model call budget exhausted'); e.code = 'BUDGET'; throw e; }
    const decls = tools.map((t) => (useFull ? { name: t.name, description: t.description, parametersJsonSchema: t.schema } : { name: t.name, description: t.description, parameters: sanitizeSchema(t.schema) }));
    const body = { systemInstruction: { parts: [{ text: system }] }, contents, tools: [{ functionDeclarations: decls }] };
    for (let attempt = 0; attempt < 4; attempt++) {
      const wait = last + minGapMs - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      last = Date.now();
      callsMade++;
      const t0 = Date.now();
      const res = await fetch(`${HOST}/models/${model}:generateContent`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey }, body: JSON.stringify(body) });
      const ms = Date.now() - t0;
      const json = await res.json().catch(() => ({}));
      if (res.ok) return { json, ms, calls: callsMade };
      const msg = (json.error && json.error.message) || `HTTP ${res.status}`;
      if (res.status === 400 && useFull && /parametersJsonSchema|Unknown name|schema/i.test(msg)) { useFull = false; return generate({ system, contents, tools }); }
      if ((res.status === 429 || res.status === 503 || res.status === 500) && attempt < 3) { await new Promise((r) => setTimeout(r, 15000 * (attempt + 1))); continue; }
      const e = new Error(`gemini ${res.status}: ${msg.slice(0, 300)}`); e.status = res.status; throw e;
    }
    throw new Error('gemini: retries exhausted');
  }
  return { generate, model, get calls() { return callsMade; }, get schemaMode() { return useFull ? 'parametersJsonSchema' : 'openapi-subset' }, };
}

/**
 * Run one agent episode: the model calls tools until it answers in text or
 * hits maxSteps. Returns the transcript and measurements.
 */
async function runAgent({ llm, system, task, tools, exec, maxSteps = 12, maxResultChars = 16000 }) {
  const contents = [{ role: 'user', parts: [{ text: task }] }];
  const m = { steps: 0, toolCalls: 0, toolErrors: 0, promptTokens: 0, outputTokens: 0, thoughtTokens: 0, modelMs: 0, toolMs: 0, resultChars: 0, calls: [] };
  const t0 = Date.now();
  let answer = null;
  let stop = null;
  while (m.steps < maxSteps) {
    m.steps++;
    let r;
    try { r = await llm.generate({ system, contents, tools }); } catch (e) { stop = `MODEL_ERROR: ${e.message}`; break; }
    m.modelMs += r.ms;
    const u = r.json.usageMetadata || {};
    m.promptTokens += u.promptTokenCount || 0; m.outputTokens += u.candidatesTokenCount || 0; m.thoughtTokens += u.thoughtsTokenCount || 0;
    const cand = (r.json.candidates || [])[0];
    if (!cand || !cand.content) { stop = `NO_CANDIDATE: ${(cand && cand.finishReason) || JSON.stringify(r.json.promptFeedback || {})}`; break; }
    contents.push(cand.content);
    const parts = cand.content.parts || [];
    const fcs = parts.filter((p) => p.functionCall);
    if (!fcs.length) { answer = parts.filter((p) => p.text && !p.thought).map((p) => p.text).join('\n').trim(); break; }
    const responses = [];
    for (const p of fcs) {
      const { name, args = {}, id } = p.functionCall;
      const ts = Date.now();
      let out;
      try { out = await exec(name, args); } catch (e) { out = { ok: false, error: { code: 'INTERNAL', message: String(e.message).slice(0, 200) } }; }
      m.toolMs += Date.now() - ts;
      m.toolCalls++;
      if (out && out.ok === false) m.toolErrors++;
      let text = JSON.stringify(out);
      if (text.length > maxResultChars) text = JSON.stringify({ truncated: true, note: `result cut to ${maxResultChars} characters`, head: text.slice(0, maxResultChars) });
      m.resultChars += text.length;
      m.calls.push({ name, args, ok: !(out && out.ok === false), chars: text.length });
      responses.push({ functionResponse: { name, ...(id ? { id } : {}), response: { content: JSON.parse(text) } } });
    }
    contents.push({ role: 'user', parts: responses });
  }
  if (answer == null && !stop) stop = 'MAX_STEPS';
  m.wallMs = Date.now() - t0;
  return { answer, stop, metrics: m, transcript: contents };
}

module.exports = { createGemini, runAgent, sanitizeSchema };

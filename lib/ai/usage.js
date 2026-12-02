'use strict';
// lib/ai/usage.js — token usage as the provider reported it, and what it cost.
//
// Every provider reports usage in its own shape. normalizeUsage() turns each
// into one shape and says whether the provider reported anything at all:
//   { input, cachedInput, output, thinking, reported }
//   - input        prompt tokens billed at the input rate (excludes cachedInput)
//   - cachedInput  prompt tokens served from the provider's cache
//   - output       visible answer tokens
//   - thinking     reasoning / "thoughts" tokens. Providers bill these as
//                  output; Gemini reports them separately from the answer
//                  (thoughtsTokenCount), OpenAI inside completion_tokens.
//   - reported     false when the provider returned no usage. Callers must
//                  then treat tokens and cost as unknown, never as zero.
//
// costOf() prices usage with a list of published prices. A model with no
// price, or usage that was not reported, gives { known: false, reason } —
// never a cost of 0.

const int = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : 0);
const has = (o, k) => o && o[k] !== undefined && o[k] !== null;

function normalizeUsage(raw) {
  const none = { input: 0, cachedInput: 0, output: 0, thinking: 0, reported: false };
  if (!raw || typeof raw !== 'object') return none;
  // Gemini generateContent usageMetadata.
  if (has(raw, 'promptTokenCount') || has(raw, 'candidatesTokenCount') || has(raw, 'totalTokenCount')) {
    const cached = int(raw.cachedContentTokenCount);
    return {
      input: Math.max(int(raw.promptTokenCount) + int(raw.toolUsePromptTokenCount) - cached, 0),
      cachedInput: cached,
      output: int(raw.candidatesTokenCount),
      thinking: int(raw.thoughtsTokenCount),
      reported: true,
    };
  }
  // OpenAI-compatible chat completions (Groq too): reasoning is inside completion_tokens.
  if (has(raw, 'prompt_tokens') || has(raw, 'completion_tokens')) {
    const cached = int(raw.prompt_tokens_details?.cached_tokens);
    const reasoning = int(raw.completion_tokens_details?.reasoning_tokens);
    return {
      input: Math.max(int(raw.prompt_tokens) - cached, 0), cachedInput: cached,
      output: Math.max(int(raw.completion_tokens) - reasoning, 0), thinking: reasoning, reported: true,
    };
  }
  // OpenAI Responses API and Anthropic Messages: input_tokens / output_tokens.
  if (has(raw, 'input_tokens') || has(raw, 'output_tokens')) {
    const reasoning = int(raw.output_tokens_details?.reasoning_tokens);
    const cached = int(raw.input_tokens_details?.cached_tokens) + int(raw.cache_read_input_tokens);
    return {
      // Responses counts cached tokens inside input_tokens; Anthropic reports them beside it.
      input: has(raw, 'cache_read_input_tokens') ? int(raw.input_tokens) + int(raw.cache_creation_input_tokens) : Math.max(int(raw.input_tokens) - cached, 0),
      cachedInput: cached,
      output: Math.max(int(raw.output_tokens) - reasoning, 0), thinking: reasoning, reported: true,
    };
  }
  // Already normalised by a provider wrapper.
  if (has(raw, 'input') || has(raw, 'output')) {
    return { input: int(raw.input), cachedInput: int(raw.cachedInput), output: int(raw.output), thinking: int(raw.thinking), reported: raw.reported !== false };
  }
  return none;
}

/** Tokens billed at the output rate. */
const billedOutput = (u) => u.output + u.thinking;

// Published list prices, USD per 1M tokens, standard (non-batch) tier.
// Add a model only with its source and the date it was checked. Anything not
// here has an unknown cost until an admin sets AI_MODEL_PRICES.
const LIST_PRICES = Object.freeze({
  'gemini/gemini-3.1-flash-lite': { input: 0.25, cachedInput: 0.025, output: 1.5, source: 'https://ai.google.dev/gemini-api/docs/pricing', checked: '2026-12-01' },
});

/** Prices in force: the list above, overridden or extended by AI_MODEL_PRICES (JSON). */
function priceTable(env = process.env) {
  let extra = {};
  try { extra = env.AI_MODEL_PRICES ? JSON.parse(env.AI_MODEL_PRICES) : {}; } catch { extra = {}; }
  const out = { ...LIST_PRICES };
  for (const [k, p] of Object.entries(extra || {})) {
    const input = Number(p?.input);
    const output = Number(p?.output);
    if (/^[a-z0-9_-]+\/\S+$/i.test(k) && Number.isFinite(input) && input >= 0 && Number.isFinite(output) && output >= 0) {
      const cachedInput = Number.isFinite(Number(p?.cachedInput)) ? Number(p.cachedInput) : input;
      out[k.toLowerCase()] = { input, cachedInput, output, source: 'AI_MODEL_PRICES' };
    }
  }
  return out;
}

const modelKey = (provider, model) => `${String(provider || '').toLowerCase()}/${String(model || '').toLowerCase().replace(/^models\//, '')}`;

/**
 * Cost of one call or a sum of calls on one model.
 * @returns {{known:true, usd:number, price:object} | {known:false, usd:null, reason:string}}
 */
function costOf(provider, model, usage, { env = process.env, prices = null } = {}) {
  const u = normalizeUsage(usage);
  if (!u.reported) return { known: false, usd: null, reason: 'The provider did not report token usage for this call.' };
  const table = prices || priceTable(env);
  const p = table[modelKey(provider, model)];
  if (!p) return { known: false, usd: null, reason: `No price is on record for ${modelKey(provider, model)}. Set it in AI_MODEL_PRICES to see a cost.` };
  const usd = (u.input * p.input + u.cachedInput * (p.cachedInput ?? p.input) + billedOutput(u) * p.output) / 1e6;
  return { known: true, usd: Math.round(usd * 1e8) / 1e8, price: { input: p.input, cachedInput: p.cachedInput ?? p.input, output: p.output, source: p.source } };
}

/** Add usages together (only meaningful for one model). */
function addUsage(a, b) {
  return { input: a.input + b.input, cachedInput: a.cachedInput + b.cachedInput, output: a.output + b.output, thinking: a.thinking + b.thinking, reported: a.reported && b.reported };
}
const ZERO = Object.freeze({ input: 0, cachedInput: 0, output: 0, thinking: 0, reported: true });

/**
 * Cost over several models: known only if every part is known.
 * parts: [{ provider, model, usage }]
 */
function totalCost(parts, opts) {
  let usd = 0;
  const unknown = [];
  for (const part of parts) {
    const c = costOf(part.provider, part.model, part.usage, opts);
    if (c.known) usd += c.usd; else unknown.push({ model: modelKey(part.provider, part.model), reason: c.reason });
  }
  if (!parts.length) return { known: false, usd: null, reason: 'No model was called.' };
  if (unknown.length) return { known: false, usd: null, reason: unknown.map((x) => x.reason).filter((v, i, a) => a.indexOf(v) === i).join(' '), unknown };
  return { known: true, usd: Math.round(usd * 1e8) / 1e8 };
}

// ai_usage rows have no column for "not reported"; the router marks such a
// successful call with this note in `error` so cost stays unknown for it.
const UNREPORTED_NOTE = 'usage_not_reported';

module.exports = { normalizeUsage, billedOutput, costOf, totalCost, addUsage, priceTable, modelKey, LIST_PRICES, ZERO, UNREPORTED_NOTE };

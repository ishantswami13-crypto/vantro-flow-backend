'use strict';
// Embeddings for meaning-based record search. OFF unless
// FEATURE_RECORD_EMBEDDINGS_ENABLED=true and a provider key is set, because
// indexing sends record text (customer names, amounts, notes) to that
// provider. When off or failing, retrieval uses word search only and says so.
//
// Same providers and key names as the Ask Starlane model router, so no new
// secret is needed: OPENAI_API_KEY (text-embedding-3-small) or GEMINI_API_KEY
// (gemini-embedding-001). RECORD_EMBEDDINGS_PROVIDER picks one explicitly.

const PROVIDERS = {
  openai: {
    keyEnv: 'OPENAI_API_KEY', modelEnv: 'OPENAI_EMBEDDING_MODEL', model: 'text-embedding-3-small',
    async embed(texts, { key, model, fetchImpl, timeoutMs }) {
      const r = await fetchImpl('https://api.openai.com/v1/embeddings', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({ model, input: texts }), signal: AbortSignal.timeout(timeoutMs),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !Array.isArray(j.data)) throw new Error(`OpenAI embeddings ${r.status}: ${j.error?.message || 'unexpected answer'}`);
      return { vectors: j.data.sort((a, b) => a.index - b.index).map((d) => d.embedding), inputTokens: j.usage?.prompt_tokens ?? null };
    },
  },
  gemini: {
    keyEnv: 'GEMINI_API_KEY', modelEnv: 'GEMINI_EMBEDDING_MODEL', model: 'gemini-embedding-001',
    async embed(texts, { key, model, fetchImpl, timeoutMs }) {
      const r = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:batchEmbedContents`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({ requests: texts.map((t) => ({ model: `models/${model}`, content: { parts: [{ text: t }] } })) }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !Array.isArray(j.embeddings)) throw new Error(`Gemini embeddings ${r.status}: ${j.error?.message || 'unexpected answer'}`);
      return { vectors: j.embeddings.map((e) => e.values), inputTokens: null };
    },
  },
};

let override = null;
/** Test seam: inject an embedder ({ model, embed(texts) -> vectors[] }) or null to use the environment. */
function useEmbedder(e) { override = e; }

const usable = (v) => typeof v === 'string' && v.trim().length > 0 && !/your[-_]|placeholder|example/i.test(v);
const flagOn = (env) => String(env.FEATURE_RECORD_EMBEDDINGS_ENABLED || '').toLowerCase() === 'true';

/** The configured embedder, or { embedder: null, reason }. */
function current(env = process.env, fetchImpl = globalThis.fetch) {
  if (override) return { embedder: override, reason: null };
  if (require('../../ai/providerGate').modelProvidersOff(env)) return { embedder: null, reason: 'External model providers are switched off on this server (STARLANE_MODEL_PROVIDERS=off), so retrieval matches words only.' };
  if (!flagOn(env)) return { embedder: null, reason: 'Meaning-based search is off on this server (FEATURE_RECORD_EMBEDDINGS_ENABLED), so retrieval matches words only.' };
  const wanted = String(env.RECORD_EMBEDDINGS_PROVIDER || '').trim().toLowerCase();
  if (wanted && !PROVIDERS[wanted]) return { embedder: null, reason: `Unknown embeddings provider "${wanted}".` };
  for (const name of wanted ? [wanted] : ['openai', 'gemini']) {
    const p = PROVIDERS[name];
    const key = env[p.keyEnv];
    if (!usable(key)) continue;
    const model = (env[p.modelEnv] || '').trim() || p.model;
    return {
      embedder: {
        model: `${name}/${model}`,
        provider: name,
        embed: (texts, { timeoutMs = 20000 } = {}) => p.embed(texts, { key, model, fetchImpl, timeoutMs }),
      },
      reason: null,
    };
  }
  return { embedder: null, reason: 'No embeddings provider key is set (OPENAI_API_KEY or GEMINI_API_KEY), so retrieval matches words only.' };
}

function unit(v) {
  if (!Array.isArray(v) || !v.length) throw new Error('The embeddings provider returned an empty vector.');
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  if (!Number.isFinite(n) || n === 0) throw new Error('The embeddings provider returned an empty vector.');
  return v.map((x) => x / n);
}

/** Embed texts and normalise to unit length. Returns { vectors, inputTokens }. */
async function embedAll(embedder, texts, opts = {}) {
  const raw = await embedder.embed(texts.map((t) => String(t).slice(0, 8000)), opts);
  const vectors = Array.isArray(raw) ? raw : raw?.vectors;
  if (!Array.isArray(vectors) || vectors.length !== texts.length) throw new Error('The embeddings provider returned the wrong number of vectors.');
  return { vectors: vectors.map(unit), inputTokens: Array.isArray(raw) ? null : raw.inputTokens ?? null };
}

module.exports = { current, useEmbedder, embedAll, unit, PROVIDERS };

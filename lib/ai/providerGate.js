'use strict';
// lib/ai/providerGate.js: one switch that stops every call to an external
// model provider from this process.
//
//   STARLANE_MODEL_PROVIDERS=off   (also: false, 0, disabled)
//
// Model calls are made from many places (server.js routes, the model router,
// embeddings, the Anthropic SDK), all through the global fetch(). This wraps
// fetch once at startup and refuses any request to a known model-provider
// host before a byte leaves the process, so a forgotten call site cannot
// leak. Configuration checks (configuredProviders, scan provider order) also
// read modelProvidersOff() so the product says "no model configured" instead
// of failing per request.
//
// With the switch off, everything deterministic keeps working: imports,
// receivables, decisions, supplier delay, approvals, outcome verification.
// What stops: Ask Starlane chat, Agent Studio model runs, document/photo
// scanning, AI-written messages and insights, voice transcription, embeddings.
//
// The switch is read on every call, so it can be flipped by redeploying the
// variable; the default (unset) keeps today's behaviour.

const PROVIDER_HOSTS = [
  'api.anthropic.com',
  'api.openai.com',
  'api.groq.com',
  'generativelanguage.googleapis.com',
  'api.x.ai',
  'api.perplexity.ai',
  'openrouter.ai',
  'router.huggingface.co',
  'api-inference.huggingface.co',
  'api.ocr.space',
];

const OFF = new Set(['off', 'false', '0', 'disabled', 'no']);

function modelProvidersOff(env = process.env) {
  return OFF.has(String(env.STARLANE_MODEL_PROVIDERS || '').trim().toLowerCase());
}

// Hosts configured by base-URL overrides count as providers too.
function providerHosts(env = process.env) {
  const extra = [];
  for (const k of ['GROQ_BASE_URL', 'ANTHROPIC_BASE_URL', 'OPENAI_BASE_URL']) {
    try { if (env[k]) extra.push(new URL(env[k]).hostname); } catch { /* not a URL */ }
  }
  return new Set([...PROVIDER_HOSTS, ...extra]);
}

function hostOf(input) {
  try {
    if (typeof input === 'string') return new URL(input).hostname;
    if (input instanceof URL) return input.hostname;
    if (input && typeof input.url === 'string') return new URL(input.url).hostname;
  } catch { /* relative or invalid: not a provider */ }
  return null;
}

function isProviderRequest(input, env = process.env) {
  const h = hostOf(input);
  if (!h) return false;
  const hosts = providerHosts(env);
  return hosts.has(h) || [...hosts].some((p) => h.endsWith(`.${p}`));
}

class ModelProvidersDisabledError extends Error {
  constructor(host) {
    super('External model providers are switched off on this server (STARLANE_MODEL_PROVIDERS=off).');
    this.name = 'ModelProvidersDisabledError';
    this.code = 'MODEL_PROVIDERS_DISABLED';
    this.status = 503;
    this.host = host;
  }
}

let blockedCount = 0;

function installProviderGate({ env = process.env, logger = console } = {}) {
  const original = globalThis.fetch;
  if (typeof original !== 'function' || original.__providerGate) return original;
  const gated = function fetchWithProviderGate(input, init) {
    if (modelProvidersOff(env) && isProviderRequest(input, env)) {
      blockedCount += 1;
      const host = hostOf(input);
      // Host only: never the URL (keys can sit in query strings) or the body.
      try { logger.warn(`[ai-gate] blocked a model-provider call to ${host}`); } catch { /* ignore */ }
      return Promise.reject(new ModelProvidersDisabledError(host));
    }
    return original(input, init);
  };
  gated.__providerGate = true;
  if (original.__hasDefaultTimeout) gated.__hasDefaultTimeout = true;
  globalThis.fetch = gated;
  return gated;
}

module.exports = {
  PROVIDER_HOSTS,
  modelProvidersOff,
  isProviderRequest,
  installProviderGate,
  ModelProvidersDisabledError,
  blockedCalls: () => blockedCount,
};

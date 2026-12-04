#!/usr/bin/env node
'use strict';
// scripts/aegis/env-fingerprint.js: isolation evidence without secrets.
//
// Prints, for the environment it runs in, only facts that are safe to paste
// in a chat:
//   - which database(s), Supabase project and storage bucket it points at
//   - which role the Supabase server key acts as (from its public claims)
//   - whether external messaging, payments in live mode and each external
//     model provider are configured, and the model-provider switch
//   - a keyed fingerprint of every secret, so two environments can be
//     compared ("do staging and production share a key?") without revealing
//     anything about any value
//
// Fingerprints are HMAC-SHA256(salt, value), first 12 hex digits. The salt is
// generated on the founder's machine and never shared, so a fingerprint
// cannot be used to guess a weak secret offline. Run both environments in
// the same shell so they use the same salt:
//
//   export FINGERPRINT_SALT=$(openssl rand -hex 32)
//   railway run -e staging    node scripts/aegis/env-fingerprint.js > staging.json
//   railway run -e production node scripts/aegis/env-fingerprint.js > production.json
//   unset FINGERPRINT_SALT
//
// Share the two JSON files, never the salt. Without FINGERPRINT_SALT the
// script prints presence only (true/false) for each secret.
//
// What it does NOT do: no network connection, no file write, no database
// query, no change to any variable. It reads process.env and prints JSON.
const crypto = require('crypto');
const { keyRole } = require('../../lib/config/supabaseKeyRole');

const SECRETS = [
  // Session and signing keys
  'JWT_SECRET', 'JWT_SECRET_CURRENT', 'DEVICE_TOKEN_SECRET', 'PUBLIC_LINK_SECRET', 'ACTION_APPROVAL_SECRET', 'BFF_SHARED_SECRET', 'UPLOAD_SIGNING_KEY', 'METRICS_TOKEN',
  // Encryption at rest (connector, MFA, SSO, feed secrets)
  'OUTBOUND_CREDENTIALS_KEY', 'OUTBOUND_CREDENTIALS_KEY_PREVIOUS',
  // Database and storage
  'DATABASE_URL', 'NEON_READONLY_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_KEY',
  // Payments and messaging
  'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET', 'RAZORPAYX_KEY_SECRET', 'TWILIO_AUTH_TOKEN', 'INTERAKT_API_KEY', 'WATI_TOKEN', 'RESEND_API_KEY', 'VAPID_PRIVATE_KEY', 'EXPO_ACCESS_TOKEN', 'VOICE_WEBHOOK_SECRET', 'WHATSAPP_WEBHOOK_VERIFY_TOKEN',
  // Sign-in and connector OAuth apps
  'GOOGLE_CLIENT_SECRET', 'META_APP_SECRET', 'XERO_CLIENT_SECRET', 'ZOHO_CLIENT_SECRET', 'QUICKBOOKS_CLIENT_SECRET',
  // External model providers
  'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GROQ_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'XAI_API_KEY', 'PERPLEXITY_API_KEY', 'OPENROUTER_API_KEY', 'HUGGINGFACE_API_KEY', 'HF_TOKEN', 'OCR_SPACE_API_KEY', 'OCRSPACE_API_KEY',
];

const MODEL_PROVIDERS = {
  anthropic: ['ANTHROPIC_API_KEY'], openai: ['OPENAI_API_KEY'], groq: ['GROQ_API_KEY'], gemini: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
  xai: ['XAI_API_KEY'], perplexity: ['PERPLEXITY_API_KEY'], openrouter: ['OPENROUTER_API_KEY'], huggingface: ['HUGGINGFACE_API_KEY', 'HF_TOKEN'], ocrspace: ['OCR_SPACE_API_KEY', 'OCRSPACE_API_KEY'],
};

function makeFp(salt) {
  return (v) => {
    if (!v) return null;
    if (!salt) return true; // presence only
    return crypto.createHmac('sha256', salt).update(String(v)).digest('hex').slice(0, 12);
  };
}

function dbFacts(url, fp) {
  if (!url) return null;
  try {
    const u = new URL(url);
    const ref = (u.username.match(/\.([a-z0-9]{20})$/) || u.hostname.match(/(?:^|\.)([a-z0-9]{20})\.supabase\.co$/) || [])[1] || null;
    return {
      host: u.hostname, port: u.port || '5432', database: u.pathname.replace(/^\//, ''),
      user: u.username ? u.username.replace(/\.[a-z0-9]{20}$/, '.<ref>') : null,
      supabaseRef: ref, sslmode: u.searchParams.get('sslmode'), fingerprint: fp(url),
    };
  } catch { return { invalid: true }; }
}
function supabaseRef(url) { try { return (new URL(url).hostname.match(/^([a-z0-9]{20})\.supabase\.co$/) || [])[1] || null; } catch { return null; } }
const on = (v) => String(v || '').toLowerCase() === 'true';

function fingerprint(env = process.env) {
  const fp = makeFp(env.FINGERPRINT_SALT);
  const providersOff = require('../../lib/ai/providerGate').modelProvidersOff(env);
  return {
    environment: env.RAILWAY_ENVIRONMENT_NAME || env.STARLANE_ENV || env.NODE_ENV || null,
    service: env.RAILWAY_SERVICE_NAME || null,
    project: env.RAILWAY_PROJECT_NAME || null,
    node: process.version,
    fingerprints: env.FINGERPRINT_SALT ? 'hmac-sha256, salt held by the founder' : 'presence only (FINGERPRINT_SALT not set)',
    database: dbFacts(env.DATABASE_URL, fp),
    readOnlyDatabase: dbFacts(env.NEON_READONLY_URL, fp),
    supabase: {
      projectRef: supabaseRef(env.SUPABASE_URL),
      serverKeyRole: keyRole(env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_KEY),
      supabaseKeyRole: env.SUPABASE_KEY ? keyRole(env.SUPABASE_KEY) : null,
    },
    storage: {
      mode: env.UPLOAD_STORAGE || null,
      bucket: env.UPLOAD_BUCKET || (env.UPLOAD_STORAGE === 'supabase' ? 'private-uploads' : null),
      projectRef: env.UPLOAD_STORAGE === 'supabase' ? supabaseRef(env.SUPABASE_URL) : null,
    },
    safety: {
      externalMessaging: on(env.FEATURE_EXTERNAL_MESSAGE_SENDING_ENABLED),
      twilioNumberSet: !!env.TWILIO_WHATSAPP_NUMBER,
      interaktConfigured: !!env.INTERAKT_API_KEY,
      watiConfigured: !!env.WATI_TOKEN,
      resendConfigured: !!env.RESEND_API_KEY,
      razorpayLiveKey: /^rzp_live_/.test(env.RAZORPAY_KEY_ID || ''),
      razorpayxLiveKey: /^rzp_live_/.test(env.RAZORPAYX_KEY_ID || ''),
      xlsxImport: on(env.FEATURE_XLSX_IMPORT_ENABLED),
    },
    models: {
      switch: providersOff ? 'off (no request reaches any model provider)' : 'on',
      configured: Object.entries(MODEL_PROVIDERS).filter(([, ks]) => ks.some((k) => env[k])).map(([p]) => p),
      scanProviders: env.SCAN_AI_PROVIDERS || null,
      chatProviderPreferred: env.SCAN_LLM_PROVIDER || null,
      agentPlanner: on(env.FEATURE_AGENT_PLANNER_ENABLED),
      recordEmbeddings: on(env.FEATURE_RECORD_EMBEDDINGS_ENABLED),
      knowledgeEmbeddings: on(env.FEATURE_KNOWLEDGE_EMBEDDINGS_ENABLED),
      dailyTokenBudget: env.AI_DAILY_TOKEN_BUDGET || null,
    },
    secretFingerprints: Object.fromEntries(SECRETS.map((k) => [k, fp(env[k])])),
  };
}

if (require.main === module) console.log(JSON.stringify(fingerprint(), null, 2));
module.exports = { fingerprint, SECRETS };

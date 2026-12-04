#!/usr/bin/env node
'use strict';
// scripts/aegis/env-fingerprint.js: isolation evidence without secrets.
//
// Prints, for the environment it runs in, only facts that are safe to paste
// in a chat: which database host / database / Supabase project it points at,
// which role the Supabase key acts as (from its public claims), whether
// external messaging and production integrations are on, and an 8-hex-digit
// SHA-256 fingerprint of each secret so two environments can be compared
// ("do staging and production share a key?") without revealing any value.
//
//   railway run -e staging    node scripts/aegis/env-fingerprint.js
//   railway run -e production node scripts/aegis/env-fingerprint.js
// Then compare the two outputs. It never prints a secret, a password or a URL
// with credentials, and it connects to nothing.
const crypto = require('crypto');
const { keyRole } = require('../../lib/config/supabaseKeyRole');

const fp = (v) => (v ? crypto.createHash('sha256').update(String(v)).digest('hex').slice(0, 8) : null);
function dbFacts(url) {
  if (!url) return null;
  try {
    const u = new URL(url);
    return { host: u.hostname, port: u.port || '5432', database: u.pathname.replace(/^\//, ''), user: u.username ? u.username.replace(/\.[a-z0-9]{20}$/, '.<ref>') : null, supabaseRef: (u.username.match(/\.([a-z0-9]{20})$/) || u.hostname.match(/(?:^|\.)([a-z0-9]{20})\.supabase\.co$/) || [])[1] || null, fingerprint: fp(url) };
  } catch { return { invalid: true }; }
}
function supabaseRef(url) { try { return (new URL(url).hostname.match(/^([a-z0-9]{20})\.supabase\.co$/) || [])[1] || null; } catch { return null; } }

function fingerprint(env = process.env) {
  const secrets = ['JWT_SECRET', 'OUTBOUND_CREDENTIALS_KEY', 'OUTBOUND_CREDENTIALS_KEY_PREVIOUS', 'BFF_SHARED_SECRET', 'UPLOAD_SIGNING_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_KEY', 'RAZORPAY_KEY_SECRET', 'TWILIO_AUTH_TOKEN', 'METRICS_TOKEN'];
  return {
    environment: env.RAILWAY_ENVIRONMENT_NAME || env.STARLANE_ENV || env.NODE_ENV || null,
    service: env.RAILWAY_SERVICE_NAME || null,
    node: process.version,
    database: dbFacts(env.DATABASE_URL),
    supabase: { projectRef: supabaseRef(env.SUPABASE_URL), serverKeyRole: keyRole(env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_KEY), supabaseKeyRole: env.SUPABASE_KEY ? keyRole(env.SUPABASE_KEY) : null },
    storage: { mode: env.UPLOAD_STORAGE || null, bucket: env.UPLOAD_BUCKET || (env.UPLOAD_STORAGE === 'supabase' ? 'private-uploads' : null) },
    safety: {
      externalMessaging: env.FEATURE_EXTERNAL_MESSAGE_SENDING_ENABLED === 'true',
      twilioNumberSet: !!env.TWILIO_WHATSAPP_NUMBER,
      razorpayLiveKey: /^rzp_live_/.test(env.RAZORPAY_KEY_ID || ''),
      resendConfigured: !!env.RESEND_API_KEY,
    },
    secretFingerprints: Object.fromEntries(secrets.map((k) => [k, fp(env[k])])),
  };
}

if (require.main === module) console.log(JSON.stringify(fingerprint(), null, 2));
module.exports = { fingerprint };

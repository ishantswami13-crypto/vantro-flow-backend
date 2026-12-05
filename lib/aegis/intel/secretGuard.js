'use strict';
// lib/aegis/intel/secretGuard.js — finds and removes credential values from
// anything that leaves the trusted execution boundary: tool results going to
// a model, error messages, logs, audit detail and telemetry.
//
// Two layers, both deterministic:
//   1. Exact values. The broker knows the credential it just used (and the
//      OAuth access token it minted), so it removes that value and its
//      common encodings (base64, base64url, URL-encoded, Basic user:pass and
//      the password half) wherever they appear. This catches a secret with no
//      recognizable shape, which a pattern list never can.
//   2. Shapes. High-precision patterns for credential formats that should
//      never reach a model whoever owns them (private keys, JWTs, cloud and
//      SaaS token prefixes, passwords inside connection strings).
//
// Not a guarantee: a secret transformed in a way not listed here (hashed,
// split, reversed, encrypted by the remote side) is not recognized. The
// broker's first line of defence is that the model never receives a
// credential in the first place; this module is the second.

const MIN_EXACT_LENGTH = 6;
const MAX_DEPTH = 40;

// [kind, regex]. Every regex is global. Kept narrow on purpose: a false
// positive here only hides text from the model, but noisy patterns teach
// people to ignore redaction markers.
const PATTERNS = [
  ['private_key', /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g],
  ['jwt', /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g],
  ['aws_access_key_id', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g],
  ['github_token', /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b|\bgithub_pat_[A-Za-z0-9_]{40,}\b/g],
  ['slack_token', /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/g],
  ['stripe_key', /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g],
  ['razorpay_key', /\brzp_(?:live|test)_[A-Za-z0-9]{10,}\b/g],
  ['google_oauth_token', /\bya29\.[A-Za-z0-9._-]{20,}/g],
  ['google_refresh_token', /\b1\/\/[A-Za-z0-9._-]{20,}/g],
  ['google_api_key', /\bAIza[0-9A-Za-z_-]{35}\b/g],
  ['openai_key', /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}\b/g],
  ['anthropic_key', /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g],
  ['connection_string_password', /\b((?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqps?):\/\/[^:\s/@]+:)[^@\s/]+(@)/gi],
  ['bearer', /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi],
  ['basic_auth_header', /\b(Basic\s+)[A-Za-z0-9+/=]{12,}/g],
  ['secret_assignment', /((?:^|[\s"'{,?&;])(?:access_token|refresh_token|id_token|client_secret|api[_-]?key|apikey|secret[_-]?key|password|passwd|private[_-]?key|session[_-]?secret|signing[_-]?key)["']?\s*[:=]\s*["']?)([^"'&\s,}]{6,})/gi],
];

// Object keys whose values are credentials by name, whatever they contain.
const SECRET_KEY_NAMES = /^(?:access_?token|refresh_?token|id_?token|client_?secret|api_?key|apikey|secret|secret_?key|password|passwd|private_?key|session_?secret|signing_?key|authorization|x-api-key|credentials?|token)$/i;

function marker(kind) { return `[redacted:${kind}]`; }

/**
 * The exact strings to remove for one credential. `secret` may be a string,
 * or the decrypted credential object a connection stores ({ secret },
 * { clientSecret }, { accessToken, refreshToken, ... }).
 */
function knownValues(...secrets) {
  const out = new Set();
  const add = (v) => {
    if (typeof v !== 'string') return;
    const s = v.trim();
    if (s.length < MIN_EXACT_LENGTH) return;
    out.add(s);
    out.add(Buffer.from(s).toString('base64'));
    out.add(Buffer.from(s).toString('base64url'));
    const enc = encodeURIComponent(s);
    if (enc !== s) out.add(enc);
    // Basic credentials: user:password. The password alone is a secret too.
    const i = s.indexOf(':');
    if (i > 0 && i < s.length - 1) {
      const pass = s.slice(i + 1);
      if (pass.length >= MIN_EXACT_LENGTH) { out.add(pass); const pe = encodeURIComponent(pass); if (pe !== pass) out.add(pe); }
    }
  };
  const walk = (v, depth = 0) => {
    if (v == null || depth > 4) return;
    if (typeof v === 'string') return add(v);
    if (Array.isArray(v)) return v.forEach((x) => walk(x, depth + 1));
    if (typeof v === 'object') for (const [k, x] of Object.entries(v)) {
      // Token expiry and type are not secrets.
      if (/^(?:expires?_?(?:at|in)|token_?type|scope|scopes|type)$/i.test(k)) continue;
      walk(x, depth + 1);
    }
  };
  for (const s of secrets) walk(s);
  // Longest first so a value is not partly replaced by a shorter variant.
  return [...out].sort((a, b) => b.length - a.length);
}

function scrubString(s, known, hits) {
  let out = s;
  for (const k of known) {
    if (out.includes(k)) {
      out = out.split(k).join(marker('known_credential'));
      hits.push('known_credential');
    }
  }
  for (const [kind, re] of PATTERNS) {
    re.lastIndex = 0;
    if (!re.test(out)) continue;
    re.lastIndex = 0;
    out = out.replace(re, (...m) => {
      // "password: required" is prose, not a password: an assigned value
      // counts when it has a digit or is long.
      if (kind === 'secret_assignment' && !(/\d/.test(m[2]) || m[2].length >= 16) ) return m[0];
      if (m[0].includes('[redacted:') && kind !== 'private_key') return m[0];
      hits.push(kind);
      // Keep a captured prefix (e.g. "Bearer ", "password=") so the text
      // still reads; replace only the value.
      if (kind === 'connection_string_password') return `${m[1]}${marker(kind)}${m[2]}`;
      if (kind === 'bearer' || kind === 'basic_auth_header') return `${m[1]}${marker(kind)}`;
      if (kind === 'secret_assignment') return `${m[1]}${marker(kind)}`;
      return marker(kind);
    });
  }
  return out;
}

/**
 * A deep copy of `value` with credentials removed.
 * @returns {{ value: any, redactions: number, kinds: string[] }}
 */
function scrub(value, { known = [] } = {}) {
  const hits = [];
  const seen = new WeakSet();
  const walk = (v, depth) => {
    if (depth > MAX_DEPTH) return '[redacted:too_deep]';
    if (typeof v === 'string') return scrubString(v, known, hits);
    if (v == null || typeof v !== 'object') return v;
    if (seen.has(v)) return '[circular]';
    seen.add(v);
    if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1));
    if (Buffer.isBuffer(v)) return '[binary]';
    const o = {};
    for (const [k, x] of Object.entries(v)) {
      const key = scrubString(k, known, hits);
      if (SECRET_KEY_NAMES.test(k) && typeof x === 'string' && x.length >= MIN_EXACT_LENGTH && !/^\[redacted:/.test(x)) {
        hits.push('secret_field'); o[key] = marker('secret_field'); continue;
      }
      o[key] = walk(x, depth + 1);
    }
    return o;
  };
  const out = walk(value, 0);
  return { value: out, redactions: hits.length, kinds: [...new Set(hits)].sort() };
}

/** Text with credentials removed (for error messages and logs). */
function scrubText(text, { known = [] } = {}) {
  return scrub(String(text ?? ''), { known }).value;
}

/**
 * Where known values or credential shapes appear in `value` (serialized).
 * Used by tests and by the leakage gate; returns kinds, never the values.
 */
function findSecrets(value, { known = [] } = {}) {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? null);
  const found = [];
  for (const k of known) if (text.includes(k)) found.push('known_credential');
  for (const [kind, re] of PATTERNS) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      if (m[0].includes('[redacted:')) continue; // already a marker
      if (kind === 'secret_assignment' && !(/\d/.test(m[2]) || m[2].length >= 16)) continue;
      found.push(kind); break;
    }
  }
  return [...new Set(found)];
}

module.exports = { knownValues, scrub, scrubText, findSecrets, PATTERNS, SECRET_KEY_NAMES, MIN_EXACT_LENGTH };

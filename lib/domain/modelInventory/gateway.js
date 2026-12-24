'use strict';
// lib/domain/modelInventory/gateway.js — where a model's calls may be sent,
// and the key its callers use.
//
// The server's operator lists the allowed addresses in MODEL_GATEWAY_ORIGINS
// (comma separated, such as "https://scores.example.com,http://10.0.0.5:8080").
// With none listed, routing is off. Without that list, anyone with an account
// could make this server call any address it can reach.

const crypto = require('crypto');

function allowedOrigins(env = process.env) {
  return new Set(String(env.MODEL_GATEWAY_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean).flatMap((s) => {
    try { const u = new URL(s); return /^https?:$/.test(u.protocol) ? [u.origin] : []; } catch { return []; }
  }));
}

/** { value } or { error } for one address a person typed. */
function gatewayUrl(v, label, origins = allowedOrigins()) {
  if (typeof v !== 'string' || !v.trim()) return { error: `${label} is needed.` };
  let u;
  try { u = new URL(v.trim()); } catch { return { error: `${label} must be a full web address.` }; }
  if (v.length > 2000 || u.username || u.password || u.hash) return { error: `${label} cannot hold a password or a # part.` };
  if (!origins.has(u.origin)) return { error: `${label} must start with an address your Halvor administrator has allowed.` };
  return { value: u.href };
}

const hashKey = (key) => crypto.createHash('sha256').update(String(key)).digest('hex');
function newKey() {
  const key = `hmg_${crypto.randomBytes(32).toString('base64url')}`;
  return { key, hash: hashKey(key), hint: key.slice(-4) };
}
function sameKey(key, hash) {
  const a = Buffer.from(hashKey(key)), b = Buffer.from(String(hash));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = { allowedOrigins, gatewayUrl, newKey, sameKey };

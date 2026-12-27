'use strict';
// lib/domain/modelInventory/gateway.js — where a model's calls may be sent,
// and the key its callers use.
//
// The server's operator lists the allowed addresses in MODEL_GATEWAY_ORIGINS,
// each after the email of the account that owns the lender's inventory (comma
// separated, such as "risk@lender.com=https://scores.example.com"). With none
// listed, routing is off. An address without an email is ignored: every account
// on the server, and every demo, could otherwise reach it.

const crypto = require('crypto');

function entries(env) {
  return String(env.MODEL_GATEWAY_ORIGINS || '').split(',').flatMap((s) => {
    const [, email, address] = s.trim().match(/^([^\s=/]+@[^\s=/]+)\s*=\s*(\S+)$/) || [];
    try { const u = new URL(address); return /^https?:$/.test(u.protocol) ? [{ email: email.toLowerCase(), origin: u.origin }] : []; } catch { return []; }
  });
}

/** Whether any lender on this server may route calls. */
const gatewayOn = (env = process.env) => entries(env).length > 0;

/** The addresses that the inventory owned by this account may use. */
function allowedOrigins(email, env = process.env) {
  const owner = String(email || '').trim().toLowerCase();
  return new Set(entries(env).filter((e) => e.email === owner).map((e) => e.origin));
}

/** { value } or { error } for one address a person typed. */
function gatewayUrl(v, label, origins) {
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

module.exports = { gatewayOn, allowedOrigins, gatewayUrl, newKey, sameKey };

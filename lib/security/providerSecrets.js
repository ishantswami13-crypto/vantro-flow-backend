'use strict';
// lib/security/providerSecrets.js — the per-business messaging and payment
// secrets kept on the `users` row (Twilio auth token, Interakt key, WATI
// token, WhatsApp token, Razorpay key secret).
//
// Project Aegis P0: these were written to the database in plaintext. From
// now on a value is sealed (lib/security/crypto/sealed.js, AES-256-GCM, bound
// to this business and this column) whenever OUTBOUND_CREDENTIALS_KEY is set.
//
// Compatibility, on purpose:
//   - values already stored in plaintext keep working (open() returns them
//     as they are); nothing rewrites existing rows. Re-sealing existing rows
//     is a data migration and needs the founder's approval
//     (scripts/seal-provider-secrets.js does it, dry run by default);
//   - with no key configured, writes stay plaintext as before, unless
//     PROVIDER_SECRETS_REQUIRE_ENCRYPTION=true, which refuses the write.
//     /api/platform/security/posture reports which mode is in force.
// A sealed value that cannot be opened (key missing, tampered, or copied
// from another business) is treated as not set: it is never used, and its
// contents are never logged.

const sealed = require('./crypto/sealed');

const COLUMNS = Object.freeze(['twilio_auth_token', 'interakt_api_key', 'wati_token', 'whatsapp_token', 'razorpay_key_secret']);

function context(userId, column) {
  if (!COLUMNS.includes(column)) throw new Error(`providerSecrets: not a provider secret column: ${column}`);
  if (!userId) throw new Error('providerSecrets: userId required');
  return { purpose: 'provider-secret', tenant: String(userId), field: column };
}

function requireEncryption(env = process.env) {
  return String(env.PROVIDER_SECRETS_REQUIRE_ENCRYPTION || '').toLowerCase() === 'true';
}

/** Mode in force, for the security posture: 'sealed' | 'plaintext' | 'refused'. */
function mode(env = process.env) {
  if (sealed.keyring(env).currentId) return 'sealed';
  return requireEncryption(env) ? 'refused' : 'plaintext';
}

/** The value to store for `column`. Empty stays empty. */
function sealFor(userId, column, value, { env = process.env } = {}) {
  if (value === null || value === undefined || value === '') return value;
  const ctx = context(userId, column);
  if (sealed.keyring(env).currentId) return sealed.seal(String(value), ctx, { env });
  if (requireEncryption(env)) throw Object.assign(new Error('OUTBOUND_CREDENTIALS_KEY is not set, so this secret cannot be stored safely.'), { status: 503, code: 'KEY_UNAVAILABLE' });
  return String(value);
}

/** The usable secret from a stored value, or null. Never throws. */
function openFor(userId, column, stored, { env = process.env, log = console } = {}) {
  if (stored === null || stored === undefined || stored === '') return null;
  if (!sealed.isSealed(stored)) return String(stored); // written before sealing existed
  try {
    return sealed.open(stored, context(userId, column), { env }).plaintext.toString('utf8');
  } catch (err) {
    log.warn?.(`[provider-secrets] a sealed ${column} could not be opened (${err.code || 'error'}); treated as not set`);
    return null;
  }
}

/** A row's secret columns opened in place (other columns untouched). */
function openRow(userId, row, opts) {
  if (!row) return row;
  const out = { ...row };
  for (const c of COLUMNS) if (c in out) out[c] = openFor(userId, c, out[c], opts);
  return out;
}

/** The secret columns of an update object sealed in place. */
function sealUpdates(userId, updates, opts) {
  const out = { ...updates };
  for (const c of COLUMNS) if (c in out) out[c] = sealFor(userId, c, out[c], opts);
  return out;
}

/** WhatsApp provider credentials for sendWhatsApp(), opened. */
function waCreds(userId, row, opts) {
  const r = openRow(userId, row || {}, opts);
  return { interakt_api_key: r.interakt_api_key || null, wati_api_url: row?.wati_api_url || null, wati_token: r.wati_token || null };
}

module.exports = { COLUMNS, sealFor, openFor, openRow, sealUpdates, waCreds, mode, requireEncryption };

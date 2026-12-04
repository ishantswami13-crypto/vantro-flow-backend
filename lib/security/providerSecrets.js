'use strict';
// lib/security/providerSecrets.js — the per-business messaging and payment
// secrets kept on the `users` row (Twilio auth token, Interakt key, WATI
// token, WhatsApp token, Razorpay key secret).
//
// Project Aegis Phase III: fail closed, rolled out expand-and-contract.
//
//   Every write needs a valid credential key (credentialPolicy). Missing or
//   malformed key -> the write is refused with 503 and nothing is stored.
//   There is no plaintext fallback and no switch that enables one.
//
//   PROVIDER_SECRETS_WRITE_FORMAT chooses what a permitted write stores:
//     legacy   Stage A (default). The value is stored as the releases before
//              Aegis store it, so a rollback to any of them still reads it.
//              This release already READS sealed values (stage A = readers).
//     sealed   Stage C. Values are sealed (sl2, AES-256-GCM bound to this
//              business and column). Turn on only once every release you
//              might roll back to is a stage A release or later.
//     anything else: writes are refused (a typo must not pick a format).
//
//   Reads accept both forms always. A sealed value that cannot be opened
//   (key missing, tampered, copied from another business) is treated as not
//   set; it is never used and never logged.
//
// Stage D (re-sealing existing rows) is scripts/seal-provider-secrets.js;
// stage E (verifying no legacy rows remain) is the count-only inventory in
// docs/security/project-aegis/inventory/.

const sealed = require('./crypto/sealed');
const policy = require('./credentialPolicy');

const COLUMNS = Object.freeze(['twilio_auth_token', 'interakt_api_key', 'wati_token', 'whatsapp_token', 'razorpay_key_secret']);
const FORMATS = Object.freeze(['legacy', 'sealed']);

function context(userId, column) {
  if (!COLUMNS.includes(column)) throw new Error(`providerSecrets: not a provider secret column: ${column}`);
  if (!userId) throw new Error('providerSecrets: userId required');
  return { purpose: 'provider-secret', tenant: String(userId), field: column };
}

function writeFormat(env = process.env) {
  const v = String(env.PROVIDER_SECRETS_WRITE_FORMAT || 'legacy').trim().toLowerCase();
  return FORMATS.includes(v) ? v : null;
}

/** What a write would do right now: 'legacy' | 'sealed' | 'refused'. */
function mode(env = process.env) {
  if (!policy.status(env).writable) return 'refused';
  return writeFormat(env) || 'refused';
}

/** The value to store for `column`. Empty stays empty. Throws CredentialStorageUnavailable. */
function sealFor(userId, column, value, { env = process.env, sealImpl = sealed.seal } = {}) {
  if (value === null || value === undefined || value === '') return value;
  const ctx = context(userId, column);
  policy.assertWritable(env);
  const fmt = writeFormat(env);
  if (!fmt) throw new policy.CredentialStorageUnavailable('bad_write_format');
  if (fmt === 'legacy') return String(value);
  try {
    return sealImpl(String(value), ctx, { env });
  } catch {
    // The encryption step itself failed: refuse, never store the input as is.
    throw new policy.CredentialStorageUnavailable('provider_error');
  }
}

/** The usable secret from a stored value, or null. Never throws. */
function openFor(userId, column, stored, { env = process.env, log = console } = {}) {
  if (stored === null || stored === undefined || stored === '') return null;
  if (!sealed.isSealed(stored)) return String(stored); // legacy (stage A) value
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

/**
 * The secret columns of an update object prepared in place. Prepares every
 * column before returning, so a refusal leaves the caller with nothing to
 * write (no partial update).
 */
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

module.exports = { COLUMNS, FORMATS, sealFor, openFor, openRow, sealUpdates, waCreds, mode, writeFormat };

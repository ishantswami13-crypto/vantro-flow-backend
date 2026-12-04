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
//   Every permitted write is sealed (sl2, AES-256-GCM bound to this business
//   and column). Phase IV removed the earlier 'legacy' write format, which
//   stored the value as is: no setting can make this module store plaintext.
//   PROVIDER_SECRETS_WRITE_FORMAT may be unset or 'sealed'; any other value
//   (including the retired 'legacy') refuses writes, so a stale setting fails
//   closed instead of silently picking a format.
//
//   Rollback: the rollback target for this data is any Aegis release (all of
//   them read sealed values). A pre-Aegis release cannot open a sealed value;
//   it would send the ciphertext as the token and the provider rejects it
//   (fails closed, no plaintext). Recovery is redeploying an Aegis release,
//   rehearsed in tests/aegis.rollbackRehearsal.test.mjs.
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
const FORMATS = Object.freeze(['sealed']);

function context(userId, column) {
  if (!COLUMNS.includes(column)) throw new Error(`providerSecrets: not a provider secret column: ${column}`);
  if (!userId) throw new Error('providerSecrets: userId required');
  return { purpose: 'provider-secret', tenant: String(userId), field: column };
}

function writeFormat(env = process.env) {
  const v = String(env.PROVIDER_SECRETS_WRITE_FORMAT || 'sealed').trim().toLowerCase();
  return FORMATS.includes(v) ? v : null;
}

/** What a write would do right now: 'sealed' | 'refused'. */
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
  if (!sealed.isSealed(stored)) return String(stored); // stored before sealing (re-sealed by stage D)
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

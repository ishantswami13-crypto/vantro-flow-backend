'use strict';
// lib/security/credentialPolicy.js — one policy for every stored credential
// (Project Aegis Phase III, P0).
//
//   - The encryption key configuration is parsed in one place, the same way
//     for the v1 credential format (lib/domain/outbound/credentials.js) and
//     the sl2 sealed format (lib/security/crypto/sealed.js).
//   - A credential write is refused when the key is missing or malformed.
//     There is no plaintext fallback anywhere, and no switch that enables one.
//   - The refusal carries a public message that names no configuration and
//     no value; the operator detail goes to the server log only, also
//     without values.
//   - validateAtStartup() reports the configuration once when the server
//     boots (key id only, never key material).

const crypto = require('crypto');

const PUBLIC_MESSAGE = 'Credentials cannot be saved on this server right now. Nothing was changed. Ask your administrator to check the credential encryption setup.';

/**
 * Parses one key value. Accepted, as before Phase III (so keys already in
 * use keep decrypting): 64 hex characters, or base64 that decodes to exactly
 * 32 bytes. `canonical` is false when base64 decoding had to skip characters
 * or padding was unusual; such a key still works but is reported.
 * @returns {{ key: Buffer|null, state: 'missing'|'malformed'|'ok', canonical: boolean }}
 */
function parseKeyValue(raw) {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return { key: null, state: 'missing', canonical: true };
  if (/^[0-9a-f]{64}$/i.test(s)) return { key: Buffer.from(s, 'hex'), state: 'ok', canonical: true };
  let buf = null;
  try { buf = Buffer.from(s, 'base64'); } catch { buf = null; }
  if (!buf || buf.length !== 32) return { key: null, state: 'malformed', canonical: false };
  const norm = (x) => x.replace(/=+$/, '').replace(/-/g, '+').replace(/_/g, '/');
  const canonical = norm(buf.toString('base64')) === norm(s);
  return { key: buf, state: 'ok', canonical };
}

function keyIdOf(key) {
  return crypto.createHmac('sha256', key).update('starlane/aegis/kid/v1').digest().subarray(0, 8).toString('hex');
}

/** Status of the configured keys. Never contains key material. */
function status(env = process.env) {
  const cur = parseKeyValue(env.OUTBOUND_CREDENTIALS_KEY);
  const prev = parseKeyValue(env.OUTBOUND_CREDENTIALS_KEY_PREVIOUS);
  return {
    writable: cur.state === 'ok',
    current: { state: cur.state, canonical: cur.canonical, keyId: cur.key ? keyIdOf(cur.key) : null },
    previous: { state: prev.state, canonical: prev.canonical, keyId: prev.key ? keyIdOf(prev.key) : null },
  };
}

/** The current key (Buffer) or null. */
function currentKey(env = process.env) { return parseKeyValue(env.OUTBOUND_CREDENTIALS_KEY).key; }
/** The previous (decrypt-only) key or null. */
function previousKey(env = process.env) { return parseKeyValue(env.OUTBOUND_CREDENTIALS_KEY_PREVIOUS).key; }

class CredentialStorageUnavailable extends Error {
  constructor(reason) {
    super(PUBLIC_MESSAGE);
    this.name = 'CredentialStorageUnavailable';
    this.status = 503;
    this.code = 'CREDENTIAL_STORAGE_UNAVAILABLE';
    this.reason = reason; // 'missing' | 'malformed' | 'provider_error' — for logs, not for clients
    this.publicMessage = PUBLIC_MESSAGE;
  }
}

/** Throws CredentialStorageUnavailable unless a valid current key is configured. */
function assertWritable(env = process.env) {
  const s = status(env);
  if (!s.writable) throw new CredentialStorageUnavailable(s.current.state);
  return s;
}

/**
 * Logs the configuration once at boot. Returns the status. In production a
 * missing or malformed key is logged as an error: every credential save will
 * be refused until it is fixed (the server still starts, so sign-in and the
 * rest of the product keep working).
 */
function validateAtStartup(env = process.env, log = console, { production = false } = {}) {
  const s = status(env);
  const line = `[SECURITY] Credential encryption: current key ${s.current.state}${s.current.keyId ? ` (id ${s.current.keyId})` : ''}`
    + `${s.current.state === 'ok' && !s.current.canonical ? ', non-canonical encoding' : ''}`
    + `; previous key ${s.previous.state}${s.previous.keyId ? ` (id ${s.previous.keyId})` : ''}.`
    + `${s.writable ? '' : ' Credential saves will be refused.'}`;
  if (!s.writable && production) log.error(line);
  else if (!s.writable || s.previous.state === 'malformed') log.warn(line);
  else log.log(line);
  return s;
}

/** Express helper: answers a refusal without detail; true when handled. */
function respondIfUnavailable(res, err) {
  if (err && err.code === 'CREDENTIAL_STORAGE_UNAVAILABLE') {
    res.status(503).json({ error: PUBLIC_MESSAGE, code: 'CREDENTIAL_STORAGE_UNAVAILABLE' });
    return true;
  }
  return false;
}

module.exports = { parseKeyValue, status, currentKey, previousKey, assertWritable, validateAtStartup, respondIfUnavailable, CredentialStorageUnavailable, PUBLIC_MESSAGE, keyIdOf };

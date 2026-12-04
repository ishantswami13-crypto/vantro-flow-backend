'use strict';
// lib/security/crypto/sealed.js — versioned, context-bound authenticated
// encryption for small secrets at rest (Project Aegis, P2 crypto agility).
//
// What this adds over credentials.js "v1" (AES-256-GCM, no metadata):
//   - a format version, an algorithm identifier and a key identifier travel
//     with the ciphertext, so a future key or algorithm can be introduced
//     without guessing how an old value was written;
//   - the algorithm identifier only selects from an explicit allowlist
//     (ALGORITHMS). An unknown or retired identifier is refused; it never
//     falls back to another algorithm;
//   - the header and a caller-supplied context (purpose, tenant, field,
//     record) are authenticated as GCM additional data, so a value copied to
//     another tenant, another row or another purpose fails to open;
//   - each purpose encrypts under its own subkey derived with HKDF-SHA256
//     (RFC 5869) from the master key, so one key does not directly encrypt
//     every kind of secret;
//   - the key is chosen by key id, never by trying every key.
//
// It does not implement any primitive: AES-256-GCM, HKDF and HMAC come from
// Node's crypto module (OpenSSL). Correctness is checked against published
// vectors (NIST GCM spec test cases, RFC 5869) in sealed.test.mjs, not
// against this module's own output.
//
// Format (ASCII, '.'-separated, base64url without padding):
//   sl2.<kid>.<alg>.<nonce>.<ciphertext>.<tag>
// AAD = "sl2.<kid>.<alg>" || 0x00 || canonical JSON of the context.
//
// Limits (NIST SP 800-38D §8.3): with random 96-bit nonces, at most 2^32
// encryptions per key. Per-purpose subkeys plus rotation keep Starlane far
// below that for credentials; do not use this for bulk data without a
// counter or a fresh data key per object (see docs/security/project-aegis).

const crypto = require('crypto');

const FORMAT = 'sl2';
const ALGORITHMS = Object.freeze({
  A256GCM: { cipher: 'aes-256-gcm', keyBytes: 32, nonceBytes: 12, tagBytes: 16 },
});
const DEFAULT_ALG = 'A256GCM';
const HKDF_SALT = Buffer.from('starlane/aegis/sealed/v2', 'utf8');
const PURPOSES = Object.freeze(['provider-secret', 'connector-secret', 'mfa-secret', 'sso-secret', 'test']);
const CONTEXT_KEYS = ['purpose', 'tenant', 'field', 'record'];

class SealedError extends Error {
  constructor(code, message) { super(message); this.code = code; this.name = 'SealedError'; }
}

const b64u = (buf) => Buffer.from(buf).toString('base64url');
function unb64u(s, what) {
  if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*$/.test(s)) throw new SealedError('MALFORMED', `Sealed value: ${what} is not base64url`);
  return Buffer.from(s, 'base64url');
}

/** Same accepted encodings as credentials.js key(): 64 hex chars, or base64 of exactly 32 bytes. */
function parseKey(raw) {
  if (!raw) return null;
  let buf = null;
  if (/^[0-9a-f]{64}$/i.test(raw)) buf = Buffer.from(raw, 'hex');
  else { try { buf = Buffer.from(raw, 'base64'); } catch { buf = null; } }
  return buf && buf.length === 32 ? buf : null;
}

/** Key id: 8 bytes of HMAC-SHA256(master, label). Identifies a key without revealing it. */
function keyId(master) {
  return crypto.createHmac('sha256', master).update('starlane/aegis/kid/v1').digest().subarray(0, 8).toString('hex');
}

function subkey(master, purpose, keyBytes) {
  return Buffer.from(crypto.hkdfSync('sha256', master, HKDF_SALT, Buffer.from(`purpose:${purpose}`, 'utf8'), keyBytes));
}

/**
 * The keys this process may use. `current` encrypts; `previous` only
 * decrypts (rotation). Read from the environment on each call so a test or a
 * rotation picks up changes; nothing is cached or logged.
 */
function keyring(env = process.env) {
  const current = parseKey(env.OUTBOUND_CREDENTIALS_KEY || '');
  const previous = parseKey(env.OUTBOUND_CREDENTIALS_KEY_PREVIOUS || '');
  const keys = new Map();
  if (current) keys.set(keyId(current), current);
  if (previous && !keys.has(keyId(previous))) keys.set(keyId(previous), previous);
  return { currentId: current ? keyId(current) : null, keys };
}

function canonicalContext(ctx) {
  if (!ctx || typeof ctx !== 'object') throw new SealedError('CONTEXT_REQUIRED', 'Sealed values need a context (purpose and tenant)');
  if (!PURPOSES.includes(ctx.purpose)) throw new SealedError('CONTEXT_REQUIRED', `Unknown sealing purpose: ${String(ctx.purpose).slice(0, 40)}`);
  if (!ctx.tenant) throw new SealedError('CONTEXT_REQUIRED', 'Sealed values must name the tenant they belong to');
  for (const k of Object.keys(ctx)) if (!CONTEXT_KEYS.includes(k)) throw new SealedError('CONTEXT_REQUIRED', `Unknown context field: ${k}`);
  // Fixed key order, strings only: the same context always yields the same bytes.
  return JSON.stringify(CONTEXT_KEYS.map((k) => [k, ctx[k] == null ? null : String(ctx[k])]));
}

function isSealed(value) {
  return typeof value === 'string' && value.startsWith(`${FORMAT}.`);
}

/**
 * Encrypts `plaintext` (string or Buffer) for `context`. Throws
 * KEY_UNAVAILABLE when no current key is configured; never returns plaintext.
 */
function seal(plaintext, context, { env = process.env, alg = DEFAULT_ALG } = {}) {
  const spec = ALGORITHMS[alg];
  if (!spec) throw new SealedError('ALG_REFUSED', `Algorithm not allowed: ${String(alg).slice(0, 20)}`);
  const ctx = canonicalContext(context);
  const ring = keyring(env);
  if (!ring.currentId) throw new SealedError('KEY_UNAVAILABLE', 'OUTBOUND_CREDENTIALS_KEY is not set (32 bytes, hex or base64)');
  const k = subkey(ring.keys.get(ring.currentId), context.purpose, spec.keyBytes);
  const nonce = crypto.randomBytes(spec.nonceBytes);
  const header = `${FORMAT}.${ring.currentId}.${alg}`;
  const c = crypto.createCipheriv(spec.cipher, k, nonce, { authTagLength: spec.tagBytes });
  c.setAAD(Buffer.concat([Buffer.from(header, 'ascii'), Buffer.from([0]), Buffer.from(ctx, 'utf8')]));
  const ct = Buffer.concat([c.update(Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(String(plaintext), 'utf8')), c.final()]);
  return `${header}.${b64u(nonce)}.${b64u(ct)}.${b64u(c.getAuthTag())}`;
}

/** Splits and checks a sealed value's structure without any key. */
function parse(value) {
  if (!isSealed(value)) throw new SealedError('MALFORMED', 'Not a sealed value');
  const parts = value.split('.');
  if (parts.length !== 6) throw new SealedError('MALFORMED', 'Sealed value has the wrong number of parts');
  const [, kid, alg, n, ct, tag] = parts;
  if (!/^[0-9a-f]{16}$/.test(kid)) throw new SealedError('MALFORMED', 'Sealed value has a malformed key id');
  const spec = Object.prototype.hasOwnProperty.call(ALGORITHMS, alg) ? ALGORITHMS[alg] : null;
  if (!spec) throw new SealedError('ALG_REFUSED', `Algorithm not allowed: ${String(alg).slice(0, 20)}`);
  const nonce = unb64u(n, 'nonce');
  const tagBuf = unb64u(tag, 'tag');
  if (nonce.length !== spec.nonceBytes) throw new SealedError('MALFORMED', 'Sealed value has a wrong-length nonce');
  if (tagBuf.length !== spec.tagBytes) throw new SealedError('MALFORMED', 'Sealed value has a wrong-length tag');
  return { kid, alg, spec, nonce, ciphertext: unb64u(ct, 'ciphertext'), tag: tagBuf, header: `${FORMAT}.${kid}.${alg}` };
}

/**
 * Decrypts a sealed value for `context`. Returns { plaintext: Buffer, kid,
 * current } — `current` false means it opened with the previous key and
 * should be re-sealed. Throws SealedError: MALFORMED, ALG_REFUSED,
 * KEY_UNKNOWN (no configured key has that id), AUTH_FAILED (tampered, or a
 * different context: another tenant, field or purpose).
 */
function open(value, context, { env = process.env } = {}) {
  const p = parse(value);
  const ctx = canonicalContext(context);
  const ring = keyring(env);
  const master = ring.keys.get(p.kid);
  if (!master) throw new SealedError('KEY_UNKNOWN', 'The key this value was sealed with is not configured on this server');
  const k = subkey(master, context.purpose, p.spec.keyBytes);
  try {
    const d = crypto.createDecipheriv(p.spec.cipher, k, p.nonce, { authTagLength: p.spec.tagBytes });
    d.setAAD(Buffer.concat([Buffer.from(p.header, 'ascii'), Buffer.from([0]), Buffer.from(ctx, 'utf8')]));
    d.setAuthTag(p.tag);
    const plaintext = Buffer.concat([d.update(p.ciphertext), d.final()]);
    return { plaintext, kid: p.kid, current: p.kid === ring.currentId };
  } catch {
    throw new SealedError('AUTH_FAILED', 'The sealed value did not authenticate (tampered, wrong key, or a different tenant, field or purpose)');
  }
}

/** Metadata only (never key material): for the Security Center / inventory. */
function describe(env = process.env) {
  const ring = keyring(env);
  return {
    format: FORMAT,
    algorithms: Object.keys(ALGORITHMS),
    defaultAlgorithm: DEFAULT_ALG,
    kdf: 'HKDF-SHA256 (RFC 5869), one subkey per purpose',
    purposes: [...PURPOSES],
    currentKeyId: ring.currentId,
    decryptOnlyKeyIds: [...ring.keys.keys()].filter((id) => id !== ring.currentId),
  };
}

module.exports = { seal, open, parse, isSealed, keyring, keyId, describe, SealedError, ALGORITHMS, PURPOSES, FORMAT, _subkey: subkey };

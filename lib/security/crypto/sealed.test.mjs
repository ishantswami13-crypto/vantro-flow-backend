// lib/security/crypto/sealed.test.mjs — Project Aegis P2.
// Correctness is checked against independent published vectors first
// (AES-256-GCM: McGrew & Viega, "The Galois/Counter Mode of Operation",
// test cases 13-16, the vectors NIST's GCM spec reproduces; HKDF-SHA256:
// RFC 5869 Appendix A.1 and A.3), then the envelope's own negative cases.
import { createRequire } from 'module';
import crypto from 'crypto';
const require = createRequire(import.meta.url);
const sealed = require('./sealed.js');

let pass = 0, fail = 0;
const ok = (cond, name) => { if (cond) { pass++; console.log(`PASS ${name}`); } else { fail++; console.log(`FAIL ${name}`); } };
const throwsCode = (fn, code, name) => { try { fn(); ok(false, `${name} (did not throw)`); } catch (e) { ok(e.code === code, `${name} -> ${e.code}`); } };
const H = (s) => Buffer.from(s.replace(/\s+/g, ''), 'hex');

// ── 1. AES-256-GCM known-answer tests (independent vectors) ────────────────
const GCM = [
  { n: 'GCM TC13 (empty P, empty A)', K: '00'.repeat(32), IV: '00'.repeat(12), P: '', A: '', C: '', T: '530f8afbc74536b9a963b4f1c4cb738b' },
  { n: 'GCM TC14 (16 zero bytes)', K: '00'.repeat(32), IV: '00'.repeat(12), P: '00'.repeat(16), A: '', C: 'cea7403d4d606b6e074ec5d3baf39d18', T: 'd0d1c8a799996bf0265b98b5d48ab919' },
  { n: 'GCM TC15 (64 bytes, no AAD)', K: 'feffe9928665731c6d6a8f9467308308feffe9928665731c6d6a8f9467308308', IV: 'cafebabefacedbaddecaf888',
    P: 'd9313225f88406e5a55909c5aff5269a86a7a9531534f7da2e4c303d8a318a721c3c0c95956809532fcf0e2449a6b525b16aedf5aa0de657ba637b391aafd255', A: '',
    C: '522dc1f099567d07f47f37a32a84427d643a8cdcbfe5c0c97598a2bd2555d1aa8cb08e48590dbb3da7b08b1056828838c5f61e6393ba7a0abcc9f662898015ad', T: 'b094dac5d93471bdec1a502270e3cc6c' },
  { n: 'GCM TC16 (60 bytes, 20 bytes AAD)', K: 'feffe9928665731c6d6a8f9467308308feffe9928665731c6d6a8f9467308308', IV: 'cafebabefacedbaddecaf888',
    P: 'd9313225f88406e5a55909c5aff5269a86a7a9531534f7da2e4c303d8a318a721c3c0c95956809532fcf0e2449a6b525b16aedf5aa0de657ba637b39', A: 'feedfacedeadbeeffeedfacedeadbeefabaddad2',
    C: '522dc1f099567d07f47f37a32a84427d643a8cdcbfe5c0c97598a2bd2555d1aa8cb08e48590dbb3da7b08b1056828838c5f61e6393ba7a0abcc9f662', T: '76fc6ece0f4e1768cddf8853bb2d551b' },
];
for (const v of GCM) {
  const c = crypto.createCipheriv('aes-256-gcm', H(v.K), H(v.IV));
  if (v.A) c.setAAD(H(v.A));
  const ct = Buffer.concat([c.update(H(v.P)), c.final()]);
  ok(ct.equals(H(v.C)) && c.getAuthTag().equals(H(v.T)), `${v.n}: encrypt matches published C and T`);
  const d = crypto.createDecipheriv('aes-256-gcm', H(v.K), H(v.IV));
  if (v.A) d.setAAD(H(v.A));
  const badTag = H(v.T); badTag[0] ^= 1;
  d.setAuthTag(badTag);
  d.update(H(v.C));
  let rejected = false; try { d.final(); } catch { rejected = true; }
  ok(rejected, `${v.n}: one flipped tag bit is rejected`);
}

// ── 2. HKDF-SHA256 known-answer tests (RFC 5869) ───────────────────────────
const HKDF = [
  { n: 'RFC 5869 A.1', IKM: '0b'.repeat(22), salt: '000102030405060708090a0b0c', info: 'f0f1f2f3f4f5f6f7f8f9', L: 42,
    OKM: '3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865' },
  { n: 'RFC 5869 A.3 (empty salt and info)', IKM: '0b'.repeat(22), salt: '', info: '', L: 42,
    OKM: '8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d9d201395faa4b61a96c8' },
];
for (const v of HKDF) ok(Buffer.from(crypto.hkdfSync('sha256', H(v.IKM), H(v.salt), H(v.info), v.L)).equals(H(v.OKM)), `${v.n}: OKM matches`);

// ── 3. Envelope behaviour ──────────────────────────────────────────────────
const K1 = crypto.randomBytes(32).toString('hex');
const K2 = crypto.randomBytes(32).toString('base64');
const env1 = { OUTBOUND_CREDENTIALS_KEY: K1 };
const ctxA = { purpose: 'provider-secret', tenant: 'tenant-a', field: 'wati_token' };
const s = sealed.seal('secret-token-123', ctxA, { env: env1 });
ok(/^sl2\.[0-9a-f]{16}\.A256GCM\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$/.test(s), 'format is sl2.<kid>.<alg>.<nonce>.<ct>.<tag>');
ok(!s.includes('secret-token'), 'plaintext does not appear in the sealed value');
ok(sealed.open(s, ctxA, { env: env1 }).plaintext.toString() === 'secret-token-123', 'round trip');
{ const s1 = sealed.seal('x', ctxA, { env: env1 }); const s2b = sealed.seal('x', ctxA, { env: env1 }); ok(s1 !== s2b, 'same input twice gives different ciphertext (fresh nonce)'); }
const nonces = new Set(); for (let i = 0; i < 2000; i++) nonces.add(sealed.parse(sealed.seal('x', ctxA, { env: env1 })).nonce.toString('hex'));
ok(nonces.size === 2000, '2,000 seals, 2,000 distinct nonces');

// Context binding: moving the value is refused.
throwsCode(() => sealed.open(s, { ...ctxA, tenant: 'tenant-b' }, { env: env1 }), 'AUTH_FAILED', 'cross-tenant open refused');
throwsCode(() => sealed.open(s, { ...ctxA, field: 'interakt_api_key' }, { env: env1 }), 'AUTH_FAILED', 'other-field open refused');
throwsCode(() => sealed.open(s, { ...ctxA, purpose: 'mfa-secret' }, { env: env1 }), 'AUTH_FAILED', 'other-purpose open refused');
throwsCode(() => sealed.open(s, { ...ctxA, record: 'r1' }, { env: env1 }), 'AUTH_FAILED', 'added record id refused');

// Tampering with every part.
const parts = s.split('.');
const flip = (str) => { const b = Buffer.from(str, 'base64url'); b[0] ^= 1; return b.toString('base64url'); };
throwsCode(() => sealed.open([...parts.slice(0, 4), flip(parts[4]), parts[5]].join('.'), ctxA, { env: env1 }), 'AUTH_FAILED', 'ciphertext bit flip refused');
throwsCode(() => sealed.open([...parts.slice(0, 5), flip(parts[5])].join('.'), ctxA, { env: env1 }), 'AUTH_FAILED', 'tag bit flip refused');
throwsCode(() => sealed.open([...parts.slice(0, 3), flip(parts[3]), ...parts.slice(4)].join('.'), ctxA, { env: env1 }), 'AUTH_FAILED', 'nonce bit flip refused');
throwsCode(() => sealed.open([parts[0], parts[1], 'A128GCM', ...parts.slice(3)].join('.'), ctxA, { env: env1 }), 'ALG_REFUSED', 'algorithm downgrade to a non-allowlisted id refused');
throwsCode(() => sealed.open([parts[0], parts[1], 'none', ...parts.slice(3)].join('.'), ctxA, { env: env1 }), 'ALG_REFUSED', 'alg "none" refused');
throwsCode(() => sealed.open([parts[0], parts[1], '__proto__', ...parts.slice(3)].join('.'), ctxA, { env: env1 }), 'ALG_REFUSED', 'alg "__proto__" refused (no prototype lookup)');
throwsCode(() => sealed.open([parts[0], '0'.repeat(16), ...parts.slice(2)].join('.'), ctxA, { env: env1 }), 'KEY_UNKNOWN', 'unknown key id refused (no trial decryption)');
throwsCode(() => sealed.open(parts.slice(0, 5).join('.'), ctxA, { env: env1 }), 'MALFORMED', 'truncated value refused');
throwsCode(() => sealed.open([...parts.slice(0, 5), parts[5].slice(0, 10)].join('.'), ctxA, { env: env1 }), 'MALFORMED', 'short tag refused (no truncated-tag acceptance)');
throwsCode(() => sealed.open(s.replace(/^sl2/, 'sl3'), ctxA, { env: env1 }), 'MALFORMED', 'unknown format version refused');
throwsCode(() => sealed.open(s, ctxA, { env: { OUTBOUND_CREDENTIALS_KEY: K2 } }), 'KEY_UNKNOWN', 'wrong key refused');

// Context and key requirements.
throwsCode(() => sealed.seal('x', { purpose: 'provider-secret' }, { env: env1 }), 'CONTEXT_REQUIRED', 'seal without tenant refused');
throwsCode(() => sealed.seal('x', { purpose: 'anything', tenant: 't' }, { env: env1 }), 'CONTEXT_REQUIRED', 'seal with unknown purpose refused');
throwsCode(() => sealed.seal('x', { purpose: 'test', tenant: 't', extra: 1 }, { env: env1 }), 'CONTEXT_REQUIRED', 'unknown context field refused');
throwsCode(() => sealed.seal('x', ctxA, { env: {} }), 'KEY_UNAVAILABLE', 'no key: seal refuses (never plaintext)');
throwsCode(() => sealed.seal('x', ctxA, { env: env1, alg: 'A128GCM' }), 'ALG_REFUSED', 'seal with non-allowlisted algorithm refused');

// Rotation: previous key decrypts and reports not-current; current key writes.
const rotated = { OUTBOUND_CREDENTIALS_KEY: K2, OUTBOUND_CREDENTIALS_KEY_PREVIOUS: K1 };
const o = sealed.open(s, ctxA, { env: rotated });
ok(o.plaintext.toString() === 'secret-token-123' && o.current === false, 'after rotation the old value opens and is marked for re-seal');
const s2 = sealed.seal(o.plaintext, ctxA, { env: rotated });
ok(sealed.open(s2, ctxA, { env: rotated }).current === true, 're-sealed value uses the new key');
throwsCode(() => sealed.open(s, ctxA, { env: { OUTBOUND_CREDENTIALS_KEY: K2 } }), 'KEY_UNKNOWN', 'once the previous key is removed, an un-migrated value is refused, not misread');
ok(sealed.open(s2, ctxA, { env: { OUTBOUND_CREDENTIALS_KEY: K2 } }).plaintext.toString() === 'secret-token-123', 'migrated value still opens with only the new key');

// Per-purpose subkeys differ and key ids reveal nothing obvious.
const m = Buffer.from(K1, 'hex');
ok(!sealed._subkey(m, 'provider-secret', 32).equals(sealed._subkey(m, 'mfa-secret', 32)), 'per-purpose subkeys differ');
ok(!sealed._subkey(m, 'provider-secret', 32).equals(m), 'subkey is not the master key');
const d = sealed.describe(rotated);
ok(d.currentKeyId && d.decryptOnlyKeyIds.length === 1 && !JSON.stringify(d).includes(K1) && !JSON.stringify(d).includes(K2), 'describe() shows key ids, never key material');

// Unicode and binary payloads.
ok(sealed.open(sealed.seal('टोकन-秘密-🔑', ctxA, { env: env1 }), ctxA, { env: env1 }).plaintext.toString() === 'टोकन-秘密-🔑', 'unicode payload round trip');
const bin = crypto.randomBytes(1000);
ok(sealed.open(sealed.seal(bin, ctxA, { env: env1 }), ctxA, { env: env1 }).plaintext.equals(bin), 'binary payload round trip');

console.log(`\nsealed: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);

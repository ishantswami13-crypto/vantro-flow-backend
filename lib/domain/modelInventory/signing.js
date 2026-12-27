'use strict';
// lib/domain/modelInventory/signing.js — signs what Halvor hands out, and checks it.
//
// Each lender has its own two keys. They are worked out from a secret of the
// server and are never stored, so somebody with only the database cannot sign.
// Somebody with the secret as well can: Halvor says so where it shows a result.
//
// The library is loaded when it is first needed, because it is an ES module.

const crypto = require('crypto');
const F = require('./signedFile');

const secrets = () => [...new Set([process.env.SIGNING_SECRET, process.env.JWT_SECRET_CURRENT, process.env.JWT_SECRET].filter(Boolean))];
const seed = (secret, userId, use) => new Uint8Array(crypto.hkdfSync('sha256', secret, String(userId), `halvor files ${use}`, 32));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

let loading = null;
const load = () => (loading ||= Promise.all([import('@noble/post-quantum/ml-dsa.js'), import('@noble/curves/ed25519.js')]).then(([pq, ec]) => ({ ml: pq.ml_dsa65, ed: ec.ed25519 })).catch((err) => { loading = null; throw err; }));
const checks = ({ ml, ed }) => ({
  sha256: (b) => new Uint8Array(crypto.createHash('sha256').update(b).digest()),
  ed25519: (sig, msg, key) => ed.verify(sig, msg, key),
  mldsa65: (sig, msg, key, context) => ml.verify(sig, msg, key, { context }),
});

const kept = new Map();
async function keysOf(userId) {
  const secret = secrets()[0];
  if (!secret) throw new Error('No secret to sign with is set');
  const at = `${userId} ${sha(secret)}`;
  if (kept.has(at)) return kept.get(at);
  const { ml, ed } = await load(), edSecret = seed(secret, userId, 'ed25519'), pq = ml.keygen(seed(secret, userId, 'ml-dsa-65')), edPublic = ed.getPublicKey(edSecret);
  const keys = { edSecret, pqSecret: pq.secretKey, public: { ed25519: F.b64(edPublic), mldsa65: F.b64(pq.publicKey) }, id: F.keyId(checks({ ml, ed }), edPublic, pq.publicKey) };
  if (kept.size > 200) kept.clear();
  kept.set(at, keys);
  return keys;
}

/** The signature of one file. `about`: { lender, what, file, seal, demo? }. The seal ties it to the history of that moment. */
async function sign(userId, bytes, { lender, what, file, seal, demo }) {
  const keys = await keysOf(userId), { ml, ed } = await load();
  const payload = JSON.stringify({ v: 1, lender, what, file, bytes: bytes.length, sha256: sha(bytes), signed_at: new Date().toISOString(), seal: seal ? { line: seal.entries, hash: seal.hash } : null, ...(demo ? { made_up: true } : {}) });
  const msg = F.utf8(payload);
  return {
    payload, keys: keys.public,
    ed25519: F.b64(ed.sign(F.join(F.utf8(F.CONTEXT), msg), keys.edSecret)),
    mldsa65: F.b64(ml.sign(msg, keys.pqSecret, { context: F.utf8(F.CONTEXT), extraEntropy: new Uint8Array(crypto.randomBytes(32)) })),
  };
}

const crypt = async () => checks(await load());
const checkFile = async (bytes, beside) => F.check(await crypt(), new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length), beside);
const readSignature = async (sig) => F.read(await crypt(), sig);
/** The PDF with its signature in it. */
const intoPdf = (pdf, sig) => { const out = F.intoPdf(new Uint8Array(pdf.buffer, pdf.byteOffset, pdf.length), sig); if (!out) throw new Error('This PDF cannot hold a signature'); return Buffer.from(out); };

module.exports = { sign, intoPdf, checkFile, readSignature, keysOf, sha };

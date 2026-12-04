#!/usr/bin/env node
'use strict';
// Project Aegis: third-party post-quantum readiness, measured on the wire.
//
// For each host: ONE ordinary TLS 1.3 handshake to its public HTTPS endpoint
// (no request is sent, no credentials, no scanning), through a loopback relay
// that records the ClientHello this runtime offered and the ServerHello the
// server answered. Key establishment (selected group) and certificate
// authentication (leaf key type) are reported separately.
//
// Classification of key establishment:
//   verified-hybrid     server selected X25519MLKEM768 / SecP256r1MLKEM768 / SecP384r1MLKEM1024
//   classical           server selected a classical group although hybrid was offered
//   not-offered         this runtime did not offer a hybrid group (old OpenSSL)
//   unverified          handshake failed or could not be parsed
// Run from a network path without TLS interception (a TLS-terminating proxy
// would answer instead of the real server). Usage:
//   node scripts/aegis/pq-readiness-probe.js [--json out.json]

const tls = require('tls');
const net = require('net');
const fs = require('fs');

const NAMES = { 0x001d: 'x25519', 0x0017: 'secp256r1', 0x0018: 'secp384r1', 0x0019: 'secp521r1', 0x11ec: 'X25519MLKEM768', 0x11eb: 'SecP256r1MLKEM768', 0x11ed: 'SecP384r1MLKEM1024', 0x6399: 'X25519Kyber768Draft00' };
const HYBRID = new Set(['X25519MLKEM768', 'SecP256r1MLKEM768', 'SecP384r1MLKEM1024']);
const HRR_RANDOM = 'cf21ad74e59a6111be1d8c021e65b891c2a211167abb8c5e079e09e2c8a8339c';

// Public API/web endpoints the product uses or may use. Infrastructure the
// product reaches only privately (Railway internal network, database) is
// reported as infrastructure-controlled in the docs, not probed.
const TARGETS = [
  ['Vercel', 'vercel.com'],
  ['Railway (public edge)', 'railway.com'],
  ['Railway (backend domain)', 'vantro-flow-backend-production.up.railway.app'],
  ['Supabase', 'supabase.com'],
  ['OpenAI', 'api.openai.com'],
  ['Anthropic', 'api.anthropic.com'],
  ['Google (Gemini API)', 'generativelanguage.googleapis.com'],
  ['Microsoft (Graph)', 'graph.microsoft.com'],
  ['Salesforce', 'login.salesforce.com'],
  ['Stripe', 'api.stripe.com'],
  ['Slack', 'slack.com'],
  ['GitHub', 'api.github.com'],
  ['Razorpay', 'api.razorpay.com'],
  ['Twilio', 'api.twilio.com'],
  ['Meta (WhatsApp Cloud API)', 'graph.facebook.com'],
  ['Resend', 'api.resend.com'],
  ['Cloudflare (reference)', 'cloudflare.com'],
];

function exts(buf, off, end) {
  const out = {};
  while (off + 4 <= end) { const t = buf.readUInt16BE(off); const l = buf.readUInt16BE(off + 2); out[t] = buf.subarray(off + 4, off + 4 + l); off += 4 + l; }
  return out;
}

function parseHello(rec) {
  try {
    if (!rec || rec[0] !== 22) return null;
    const hs = rec.subarray(5);
    const type = hs[0];
    let p = 4 + 2;
    const random = hs.subarray(p, p + 32).toString('hex');
    p += 32;
    const sid = hs[p]; p += 1 + sid;
    if (type === 1) {
      const cs = hs.readUInt16BE(p); p += 2 + cs; const cm = hs[p]; p += 1 + cm;
      const el = hs.readUInt16BE(p); p += 2; const e = exts(hs, p, p + el);
      const groups = []; const g = e[10];
      for (let i = 2; g && i < g.length; i += 2) groups.push(NAMES[g.readUInt16BE(i)] || `0x${g.readUInt16BE(i).toString(16)}`);
      const shares = []; const ks = e[51]; let q = 2;
      while (ks && q < ks.length) { const gid = ks.readUInt16BE(q); const l = ks.readUInt16BE(q + 2); shares.push(NAMES[gid] || gid); q += 4 + l; }
      return { type: 'ClientHello', groups, shares };
    }
    if (type === 2) {
      p += 2; p += 1; const el = hs.readUInt16BE(p); p += 2; const e = exts(hs, p, p + el);
      const ks = e[51];
      const gid = ks ? ks.readUInt16BE(0) : null;
      const ver = e[43] ? e[43].readUInt16BE(0) : null;
      return { type: 'ServerHello', helloRetry: random === HRR_RANDOM, group: gid === null ? null : (NAMES[gid] || `0x${gid.toString(16)}`), tls13: ver === 0x0304 };
    }
  } catch { /* unparseable */ }
  return null;
}

function probe(provider, host, timeoutMs = 10000) {
  return new Promise((resolve) => {
    const seen = { client: null, server: [] };
    let clientBuf = Buffer.alloc(0); let serverBuf = Buffer.alloc(0);
    const relay = net.createServer((cs) => {
      const up = net.connect(443, host);
      cs.on('data', (d) => { if (!seen.client) { clientBuf = Buffer.concat([clientBuf, d]); seen.client = parseHello(clientBuf); } up.write(d); });
      up.on('data', (d) => {
        if (seen.server.length < 2 && serverBuf.length < 65536) {
          serverBuf = Buffer.concat([serverBuf, d]);
          // Walk whole records: a HelloRetryRequest is followed by a second ServerHello.
          let off = 0; const found = [];
          while (off + 5 <= serverBuf.length) { const len = serverBuf.readUInt16BE(off + 3); if (off + 5 + len > serverBuf.length) break; const h = parseHello(serverBuf.subarray(off, off + 5 + len)); if (h && h.type === 'ServerHello') found.push(h); off += 5 + len; }
          seen.server = found;
        }
        cs.write(d);
      });
      const end = () => { cs.destroy(); up.destroy(); };
      cs.on('error', end); up.on('error', end); cs.on('close', end); up.on('close', end);
    });
    relay.listen(0, '127.0.0.1', () => {
      const started = Date.now();
      const c = tls.connect({ port: relay.address().port, host: '127.0.0.1', servername: host, minVersion: 'TLSv1.2' }, () => {
        const cert = c.getPeerX509Certificate && c.getPeerX509Certificate();
        const key = cert && cert.publicKey;
        const finalHello = seen.server[seen.server.length - 1] || null;
        const offeredHybrid = !!(seen.client && seen.client.groups.some((g) => HYBRID.has(g)));
        const group = finalHello && finalHello.group;
        const keyEstablishment = !finalHello ? 'unverified' : HYBRID.has(group) ? 'verified-hybrid' : offeredHybrid ? 'classical' : 'not-offered';
        resolve({
          provider, host, protocol: c.getProtocol(), cipher: c.getCipher().standardName || c.getCipher().name,
          selectedGroup: group, helloRetryRequest: seen.server.some((s) => s.helloRetry), keyEstablishment,
          certificateAuthentication: key ? `classical (${key.asymmetricKeyType}${key.asymmetricKeyDetails && key.asymmetricKeyDetails.namedCurve ? ` ${key.asymmetricKeyDetails.namedCurve}` : key.asymmetricKeyDetails && key.asymmetricKeyDetails.modulusLength ? ` ${key.asymmetricKeyDetails.modulusLength}` : ''})` : 'unknown',
          certificateIssuer: cert ? (cert.issuer.match(/O=([^\n]+)/) || [])[1] || null : null,
          ms: Date.now() - started,
        });
        c.destroy(); relay.close();
      });
      c.setTimeout(timeoutMs, () => c.destroy(new Error('timeout')));
      c.on('error', (e) => { relay.close(); resolve({ provider, host, keyEstablishment: 'unverified', error: String(e.code || e.message).slice(0, 80) }); });
    });
  });
}

async function main() {
  const out = { runtime: { node: process.version, openssl: process.versions.openssl, defaultGroups: tls.DEFAULT_ECDH_CURVE }, measuredAt: new Date().toISOString(), results: [] };
  for (const [provider, host] of TARGETS) {
    const r = await probe(provider, host);
    out.results.push(r);
    console.log(`${provider.padEnd(28)} ${host.padEnd(48)} ${String(r.keyEstablishment).padEnd(16)} ${r.selectedGroup || r.error || ''}  auth: ${r.certificateAuthentication || '-'}`);
  }
  const ix = process.argv.indexOf('--json');
  if (ix > 0) fs.writeFileSync(process.argv[ix + 1], JSON.stringify(out, null, 1));
}

if (require.main === module) main();
module.exports = { parseHello, probe, TARGETS };

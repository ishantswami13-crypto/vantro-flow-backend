#!/usr/bin/env node
'use strict';
// Project Aegis benchmarks (development machine, not a capacity guarantee).
//   node scripts/aegis/bench.js > docs/security/project-aegis/evidence/bench.json
// sealed.seal/open per operation, and local TLS 1.3 handshakes (classical
// X25519 vs hybrid X25519MLKEM768 vs SecP384r1MLKEM1024) over loopback.
const crypto = require('crypto');
const tls = require('tls');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sealed = require('../../lib/security/crypto/sealed');

const stats = (xs) => { const s = [...xs].sort((a, b) => a - b); const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))]; return { n: s.length, median_us: +q(0.5).toFixed(1), p95_us: +q(0.95).toFixed(1), p99_us: +q(0.99).toFixed(1) }; };
const time = (fn, n) => { for (let i = 0; i < 200; i++) fn(); const out = []; for (let i = 0; i < n; i++) { const t = process.hrtime.bigint(); fn(); out.push(Number(process.hrtime.bigint() - t) / 1000); } return stats(out); };

async function handshakes(group, n) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-'));
  // A throwaway self-signed P-256 certificate (needs the openssl CLI).
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-keyout', `${dir}/k.pem`, '-out', `${dir}/c.pem`, '-days', '1', '-nodes', '-subj', '/CN=localhost'], { stdio: 'ignore' });
  const key = fs.readFileSync(`${dir}/k.pem`), cert = fs.readFileSync(`${dir}/c.pem`);
  const srv = tls.createServer({ key, cert, ecdhCurve: group }, (s) => s.end());
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  const one = () => new Promise((res, rej) => { const t = process.hrtime.bigint(); const c = tls.connect({ port, host: '127.0.0.1', ca: cert, servername: 'localhost', ecdhCurve: group, session: undefined }, () => { const us = Number(process.hrtime.bigint() - t) / 1000; c.destroy(); res(us); }); c.on('error', rej); });
  for (let i = 0; i < 20; i++) await one();
  const out = []; for (let i = 0; i < n; i++) out.push(await one());
  srv.close(); fs.rmSync(dir, { recursive: true, force: true });
  return stats(out);
}

(async () => {
  const env = { OUTBOUND_CREDENTIALS_KEY: crypto.randomBytes(32).toString('hex') };
  const ctx = { purpose: 'provider-secret', tenant: 'bench', field: 'wati_token' };
  const secret = 'x'.repeat(64);
  const s = sealed.seal(secret, ctx, { env });
  const raw = crypto.randomBytes(32), iv = crypto.randomBytes(12);
  const result = {
    runtime: { node: process.version, openssl: process.versions.openssl, cpu: os.cpus()[0].model, cores: os.cpus().length, platform: `${os.platform()} ${os.release()}` },
    note: 'Development container. Medians and tails in microseconds. Not a production capacity guarantee.',
    sealed_format: {
      seal_64B: time(() => sealed.seal(secret, ctx, { env }), 5000),
      open_64B: time(() => sealed.open(s, ctx, { env }), 5000),
      raw_aes256gcm_encrypt_64B_reference: time(() => { const c = crypto.createCipheriv('aes-256-gcm', raw, iv); c.update(secret); c.final(); c.getAuthTag(); }, 5000),
      size_bytes: { plaintext: secret.length, sealed: s.length, overhead: s.length - secret.length },
    },
    tls13_loopback_full_handshake: {
      X25519: await handshakes('X25519', 300),
      X25519MLKEM768: await handshakes('X25519MLKEM768', 300),
      SecP256r1MLKEM768: await handshakes('SecP256r1MLKEM768', 300),
      SecP384r1MLKEM1024: await handshakes('SecP384r1MLKEM1024', 300),
      key_share_bytes_on_wire: { X25519: { client: 32, server: 32 }, X25519MLKEM768: { client: 1216, server: 1120 }, SecP256r1MLKEM768: { client: 1249, server: 1153 }, SecP384r1MLKEM1024: { client: 1665, server: 1665 } },
    },
  };
  console.log(JSON.stringify(result, null, 2));
})();

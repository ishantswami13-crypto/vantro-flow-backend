#!/usr/bin/env node
'use strict';
// Project Aegis: what this Node.js runtime actually provides, for the
// Node 22 vs 24 comparison. Prints JSON; never reads secrets.
//   node scripts/aegis/runtime-report.js [--server]   (--server: boot server.js, measure start time and memory)
const crypto = require('crypto');
const tls = require('tls');
const { spawn } = require('child_process');

function tryAlg(fn) { try { fn(); return true; } catch { return false; } }

async function serverProbe() {
  const port = 8990;
  const t0 = Date.now();
  const child = spawn(process.execPath, ['server.js'], { env: { ...process.env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = ''; child.stdout.on('data', (d) => { logs += d; }); child.stderr.on('data', (d) => { logs += d; });
  let ready = null;
  while (Date.now() - t0 < 60000) {
    try { const r = await fetch(`http://127.0.0.1:${port}/api/live`); if (r.status) { ready = Date.now() - t0; break; } } catch { /* starting */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  // Warm a little, then read RSS from /proc (Linux).
  for (let i = 0; i < 50; i++) await fetch(`http://127.0.0.1:${port}/api/live`).catch(() => {});
  let rssMb = null;
  try { rssMb = Math.round(Number((require('fs').readFileSync(`/proc/${child.pid}/status`, 'utf8').match(/VmRSS:\s+(\d+)/) || [])[1]) / 1024); } catch { /* not linux */ }
  const lat = [];
  for (let i = 0; i < 200; i++) { const t = process.hrtime.bigint(); await fetch(`http://127.0.0.1:${port}/api/live`).catch(() => {}); lat.push(Number(process.hrtime.bigint() - t) / 1e6); }
  lat.sort((a, b) => a - b);
  child.kill();
  return { readyMs: ready, rssMbAfterWarmup: rssMb, liveP50Ms: +lat[100].toFixed(2), liveP95Ms: +lat[190].toFixed(2), exitedEarly: ready === null ? logs.slice(-500) : undefined };
}

(async () => {
  const native = {};
  for (const m of ['ssh2/lib/protocol/crypto/build/Release/sshcrypto.node', 'cpu-features']) native[m] = tryAlg(() => require(m));
  const out = {
    node: process.version,
    versions: { openssl: process.versions.openssl, v8: process.versions.v8, uv: process.versions.uv, modules: process.versions.modules },
    opensslSource: process.config.variables.node_shared_openssl ? 'shared (system/distribution OpenSSL)' : 'bundled with Node.js',
    tlsDefaults: { minVersion: tls.DEFAULT_MIN_VERSION, maxVersion: tls.DEFAULT_MAX_VERSION, ecdhCurve: tls.DEFAULT_ECDH_CURVE, ciphers: tls.DEFAULT_CIPHERS.split(':').slice(0, 6) },
    hybridGroupAccepted: tryAlg(() => tls.createSecureContext({ ecdhCurve: 'X25519MLKEM768' })),
    cryptoApi: {
      mlKem768: tryAlg(() => crypto.generateKeyPairSync('ml-kem-768')),
      mlDsa65: tryAlg(() => crypto.generateKeyPairSync('ml-dsa-65')),
      aes256gcm: crypto.getCiphers().includes('aes-256-gcm'),
      hkdf: typeof crypto.hkdfSync === 'function',
    },
    nativeModules: native,
    platform: `${process.platform}-${process.arch}`,
  };
  if (process.argv.includes('--server')) out.server = await serverProbe();
  console.log(JSON.stringify(out, null, 1));
})();

// env-fingerprint.js must never print a secret or anything that lets one be
// guessed, must not touch the network or the disk, and compare-fingerprints
// must catch shared databases, projects, storage and keys.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
const require = createRequire(import.meta.url);
const { fingerprint, SECRETS } = require('../scripts/aegis/env-fingerprint.js');
const { compare } = require('../scripts/aegis/compare-fingerprints.js');

const REF_P = 'abcdefghijklmnopqrst'; const REF_S = 'tsrqponmlkjihgfedcba';
const jwtKey = (role, ref) => `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ role, ref })).toString('base64url')}.c2lnbmF0dXJlLXNlY3JldA`;
function env(ref, tag, extra = {}) {
  const e = {
    RAILWAY_ENVIRONMENT_NAME: tag, DATABASE_URL: `postgresql://postgres.${ref}:Sup3rS3cretPw-${tag}@aws-0-ap-south-1.pooler.supabase.com:6543/postgres`,
    SUPABASE_URL: `https://${ref}.supabase.co`, SUPABASE_SERVICE_ROLE_KEY: jwtKey('service_role', ref), UPLOAD_STORAGE: 'supabase',
  };
  for (const k of SECRETS) if (!e[k]) e[k] = `secret-${k}-${tag}-${crypto.randomBytes(6).toString('hex')}`;
  e.DATABASE_URL = `postgresql://postgres.${ref}:Sup3rS3cretPw-${tag}@aws-0-ap-south-1.pooler.supabase.com:6543/postgres`;
  e.NEON_READONLY_URL = `postgresql://ro:R3adOnlyPw-${tag}@ep-x-${tag}.neon.tech/db`;
  return { ...e, ...extra };
}

test('no secret value, password or key fragment appears in the output', () => {
  for (const salt of [undefined, 'founder-local-salt']) {
    const e = env(REF_P, 'production', salt ? { FINGERPRINT_SALT: salt } : {});
    const out = JSON.stringify(fingerprint(e));
    for (const k of SECRETS) {
      const v = String(e[k]);
      assert.ok(!out.includes(v), `${k} printed`);
      // Connection strings: host and database name are printed on purpose; the password is checked below.
      if (!/_URL$/.test(k)) for (const part of v.split(/[.:@/]/).filter((p) => p.length >= 10)) assert.ok(!out.includes(part), `${k} fragment printed`);
    }
    assert.ok(!out.includes('Sup3rS3cretPw') && !out.includes('R3adOnlyPw'), 'database password');
    assert.ok(!out.includes('founder-local-salt'), 'salt printed');
    // The old unkeyed fingerprint (sha256 prefix) must not appear: it allowed offline guessing.
    assert.ok(!out.includes(crypto.createHash('sha256').update(e.JWT_SECRET).digest('hex').slice(0, 8)));
  }
});

test('without a salt, secrets are presence-only; with one, keyed and comparable', () => {
  const e = env(REF_P, 'production');
  assert.equal(fingerprint(e).secretFingerprints.JWT_SECRET, true);
  const a = fingerprint({ ...e, FINGERPRINT_SALT: 's1' }).secretFingerprints.JWT_SECRET;
  const b = fingerprint({ ...e, FINGERPRINT_SALT: 's1' }).secretFingerprints.JWT_SECRET;
  const c = fingerprint({ ...e, FINGERPRINT_SALT: 's2' }).secretFingerprints.JWT_SECRET;
  assert.match(a, /^[0-9a-f]{12}$/); assert.equal(a, b); assert.notEqual(a, c);
});

test('reports roles, projects, storage, messaging and model providers', () => {
  const f = fingerprint(env(REF_P, 'production', { SUPABASE_KEY: jwtKey('anon', REF_P), STARLANE_MODEL_PROVIDERS: 'off', FEATURE_EXTERNAL_MESSAGE_SENDING_ENABLED: 'false' }));
  assert.equal(f.supabase.projectRef, REF_P); assert.equal(f.supabase.serverKeyRole, 'service_role'); assert.equal(f.supabase.supabaseKeyRole, 'anon');
  assert.equal(f.database.supabaseRef, REF_P); assert.equal(f.database.user, 'postgres.<ref>');
  assert.equal(f.storage.projectRef, REF_P); assert.equal(f.safety.externalMessaging, false);
  assert.match(f.models.switch, /^off/); assert.ok(f.models.configured.includes('anthropic'));
});

test('the script makes no network call and writes no file', () => {
  const probe = `
    const net = require('net'), fs = require('fs'), http = require('http'), https = require('https');
    const bad = (w) => () => { throw new Error('side effect: ' + w); };
    net.connect = net.createConnection = bad('net'); http.request = https.request = bad('http');
    globalThis.fetch = bad('fetch');
    for (const f of ['writeFileSync','appendFileSync','writeFile','appendFile','mkdirSync','rmSync','unlinkSync','renameSync']) fs[f] = bad('fs.' + f);
    require('./scripts/aegis/env-fingerprint.js');`;
  const r = spawnSync(process.execPath, ['-e', `${probe}; process.argv[1]='x'`], { env: env(REF_P, 'production', { PATH: process.env.PATH }), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const run = spawnSync(process.execPath, ['scripts/aegis/env-fingerprint.js'], { env: { ...env(REF_P, 'production'), PATH: process.env.PATH }, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  JSON.parse(run.stdout);
});

test('compare: isolated environments pass; shared database, project, storage or key fail', () => {
  const salt = { FINGERPRINT_SALT: 'same' };
  const p = fingerprint(env(REF_P, 'production', salt));
  const s = fingerprint(env(REF_S, 'staging', salt));
  assert.ok(compare(s, p).every((c) => c.ok !== false), JSON.stringify(compare(s, p).filter((c) => c.ok === false)));
  const shared = fingerprint(env(REF_S, 'staging', { ...salt, OUTBOUND_CREDENTIALS_KEY: env(REF_P, 'x').OUTBOUND_CREDENTIALS_KEY }));
  const pe = env(REF_P, 'production', salt); const se = env(REF_S, 'staging', { ...salt, OUTBOUND_CREDENTIALS_KEY: pe.OUTBOUND_CREDENTIALS_KEY, DATABASE_URL: pe.DATABASE_URL, SUPABASE_URL: pe.SUPABASE_URL });
  const fails = compare(fingerprint(se), fingerprint(pe)).filter((c) => c.ok === false).map((c) => c.name);
  for (const n of ['separate database', 'separate Supabase project', 'separate upload storage', 'no secret shared between environments', 'separate encryption and signing keys']) assert.ok(fails.includes(n), `${n} not caught: ${fails}`);
  assert.ok(shared);
  const msg = compare(fingerprint(env(REF_S, 'staging', { ...salt, FEATURE_EXTERNAL_MESSAGE_SENDING_ENABLED: 'true' })), p).find((c) => c.name === 'staging cannot message anyone');
  assert.equal(msg.ok, false);
  const unsalted = compare(fingerprint(env(REF_S, 'staging')), fingerprint(env(REF_P, 'production'))).find((c) => c.name === 'no secret shared between environments');
  assert.equal(unsalted.ok, null, 'presence-only is UNKNOWN, never PASS');
});

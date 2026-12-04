// Project Aegis (Phase IV): rollback rehearsal against the REAL pre-Aegis
// release, with synthetic data and real server processes.
//
//   1. pre-Aegis release (commit 75e1591) stores a secret the old way.
//   2. Aegis release: reads it, and seals every new secret (there is no
//      plaintext write format any more).
//   3. Roll back to the pre-Aegis release: it cannot open a sealed value. It
//      must not turn it into plaintext or rewrite it, and unrelated settings
//      must keep saving. Sends with that one secret fail at the provider
//      (fail closed).
//   4. Recover by redeploying the Aegis release: the sealed value opens again
//      and nothing was lost.
// The pre-Aegis tree is a git worktree created by this test (outside the repo).
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { makeChecker, openPool, seedUser, deleteUsers, startServer } from './helpers/httpHarness.mjs';

const require = createRequire(import.meta.url);
const jwt = require('jsonwebtoken');
const providerSecrets = require('../lib/security/providerSecrets.js');
const sealed = require('../lib/security/crypto/sealed.js');
const { check, done } = makeChecker();

const PRE_AEGIS = '75e1591c5fb27f28d3e672ca90e2bdc232689ea8'; // pre-Aegis release (full sha: shallow CI clones can only fetch by full id)

function preAegisTree() {
  const dir = path.resolve(process.cwd(), '..', `aegis-pre-release-${PRE_AEGIS.slice(0, 7)}`);
  if (!fs.existsSync(path.join(dir, 'server.js'))) {
    try { execFileSync('git', ['cat-file', '-e', `${PRE_AEGIS}^{commit}`], { stdio: 'ignore' }); } catch {
      execFileSync('git', ['fetch', '--quiet', '--depth=1', 'origin', PRE_AEGIS], { stdio: 'ignore' });
    }
    execFileSync('git', ['worktree', 'add', '--force', '--detach', dir, PRE_AEGIS], { stdio: 'ignore' });
  }
  const nm = path.join(dir, 'node_modules');
  if (!fs.existsSync(nm)) fs.symlinkSync(path.resolve('node_modules'), nm, 'dir');
  return dir;
}

async function main() {
  if (!process.env.DATABASE_URL) { console.log('  SKIP needs DATABASE_URL'); return done(); }
  const KEY = crypto.randomBytes(32).toString('hex');
  const pool = openPool();
  const users = [];
  let srv;
  try {
    const oldTree = preAegisTree();
    check('pre-Aegis release checked out', fs.existsSync(path.join(oldTree, 'server.js')) && !fs.existsSync(path.join(oldTree, 'lib/security/providerSecrets.js')));
    const u = await seedUser(pool, 'aegis-rollback'); users.push(u.id);
    const token = jwt.sign({ userId: u.id, email: u.email, iat: Math.floor(Date.now() / 1000) - 60 }, process.env.JWT_SECRET, { expiresIn: '10m' });
    const call = (p, body, method = 'POST') => fetch(srv.base + p, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
    const row = async () => (await pool.query('SELECT business_name, wati_token, interakt_api_key FROM users WHERE id = $1', [u.id])).rows[0];
    const env = { OUTBOUND_CREDENTIALS_KEY: KEY, FEATURE_EXTERNAL_MESSAGE_SENDING_ENABLED: 'false' };

    // 1. Pre-Aegis release.
    srv = await startServer(8951, env, { cwd: oldTree });
    let r = await call('/api/settings/whatsapp', { provider: 'interakt', interakt_api_key: 'ik-from-pre-aegis' });
    check('pre-Aegis: save accepted', r.status === 200, r.status);
    srv.stop();
    check('pre-Aegis stored the old way (the gap Aegis closes)', (await row()).interakt_api_key === 'ik-from-pre-aegis');

    // 2. Aegis release: format unset -> sealed.
    srv = await startServer(8952, env);
    r = await call('/api/settings/whatsapp', { provider: 'wati', wati_api_url: 'https://live-server.wati.io', wati_token: 'wt-from-aegis' });
    check('Aegis: save accepted with no format setting', r.status === 200, r.status);
    r = await call('/api/settings/whatsapp', { provider: 'wati', wati_api_url: 'https://live-server.wati.io', wati_token: 'wt-legacy-try' });
    srv.stop();
    const afterAegis = await row();
    check('Aegis sealed its write (no plaintext)', sealed.isSealed(afterAegis.wati_token) && !afterAegis.wati_token.includes('wt-'));
    check('Aegis left the pre-Aegis value for stage D, untouched', afterAegis.interakt_api_key === 'ik-from-pre-aegis');
    check('Aegis reader opens both', providerSecrets.waCreds(u.id, afterAegis, { env }).wati_token === 'wt-legacy-try' && providerSecrets.waCreds(u.id, afterAegis, { env }).interakt_api_key === 'ik-from-pre-aegis');

    // A stale PROVIDER_SECRETS_WRITE_FORMAT=legacy refuses the write; it never stores plaintext.
    srv = await startServer(8954, { ...env, PROVIDER_SECRETS_WRITE_FORMAT: 'legacy' });
    r = await call('/api/settings/whatsapp', { provider: 'wati', wati_api_url: 'https://live-server.wati.io', wati_token: 'wt-must-not-store' });
    check('stale legacy setting: save refused (503)', r.status === 503, r.status);
    srv.stop();
    check('stale legacy setting: nothing stored', (await row()).wati_token === afterAegis.wati_token);

    // 3. Roll back to pre-Aegis.
    srv = await startServer(8953, env, { cwd: oldTree });
    r = await call('/api/settings', { business_name: 'Rollback Traders' }, 'PATCH');
    check('after rollback: unrelated settings still save', r.status === 200, r.status);
    r = await call('/api/settings', null, 'GET');
    const body = JSON.stringify(await r.json());
    check('after rollback: the secret is not revealed in plaintext', !body.includes('wt-legacy-try'));
    srv.stop();
    const afterRollback = await row();
    check('after rollback: the sealed value is unchanged (not rewritten, not decrypted)', afterRollback.wati_token === afterAegis.wati_token);
    check('after rollback: the business name change landed', afterRollback.business_name === 'Rollback Traders');

    // 4. Recovery: redeploy Aegis.
    srv = await startServer(8955, env);
    r = await call('/api/settings', null, 'GET');
    check('recovery: Aegis serves settings again', r.status === 200, r.status);
    srv.stop();
    check('recovery: the sealed value opens again, nothing lost', providerSecrets.waCreds(u.id, await row(), { env }).wati_token === 'wt-legacy-try');
    check('without the key the sealed value is unusable, never misread', providerSecrets.openFor(u.id, 'wati_token', afterRollback.wati_token, { env: {}, log: { warn() {} } }) === null);
    srv = null;
  } finally {
    if (srv) srv.stop();
    await deleteUsers(pool, users);
    await pool.end();
  }
  done();
}
main().catch((e) => { console.error(e); process.exit(1); });

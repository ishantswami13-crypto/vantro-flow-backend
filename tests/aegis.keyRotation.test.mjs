// Project Aegis IV: credential key rotation covers every encrypted column.
// Seeds a value under the OLD key in each v1 column (MFA, SSO, feeds,
// connectors…), rotates with NEW + PREVIOUS, then drops PREVIOUS and proves
// every value still opens, and that two-step sign-in still verifies. Also
// proves the script refuses to run when the schema has an encrypted column it
// does not know. Local database only.
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import { makeChecker, openPool, seedUser, deleteUsers } from './helpers/httpHarness.mjs';

const require = createRequire(import.meta.url);
const { check, done } = makeChecker();
if (!process.env.DATABASE_URL) { console.log('SKIP needs DATABASE_URL'); process.exit(0); }
require('../lib/db/testDatabaseGuard').assertTestDatabase(process.env.DATABASE_URL);

const OLD = crypto.randomBytes(32).toString('hex');
const NEW = crypto.randomBytes(32).toString('hex');
const saved = { k: process.env.OUTBOUND_CREDENTIALS_KEY, p: process.env.OUTBOUND_CREDENTIALS_KEY_PREVIOUS };
const useKeys = (cur, prev) => { process.env.OUTBOUND_CREDENTIALS_KEY = cur; if (prev) process.env.OUTBOUND_CREDENTIALS_KEY_PREVIOUS = prev; else delete process.env.OUTBOUND_CREDENTIALS_KEY_PREVIOUS; };

const creds = require('../lib/domain/outbound/credentials');
const totp = require('../lib/auth/totp');
const mfa = require('../lib/auth/mfa');
const { rotate, uncoveredColumns, COLUMNS } = require('../scripts/rotate-credentials-key.js');

const pool = openPool();
const users = []; let orgId = null; let feedId = null;
try {
  const need = ['user_mfa', 'platform_sso_connections', 'data_feeds'];
  const have = (await pool.query(`SELECT count(*)::int AS n FROM unnest($1::text[]) t WHERE to_regclass('public.' || t) IS NOT NULL`, [need])).rows[0].n;
  if (have !== need.length) { console.log('SKIP migrations for MFA / SSO / feeds not applied'); process.exit(0); }

  check('the script covers every *_enc column in the schema', (await uncoveredColumns(pool)).length === 0, await uncoveredColumns(pool));
  check('including MFA, SSO and feed secrets', ['user_mfa.secret_enc', 'user_mfa.pending_secret_enc', 'platform_sso_connections.client_secret_enc', 'data_feeds.secret_enc']
    .every((k) => COLUMNS.some((c) => `${c.table}.${c.column}` === k)));

  // Values written under the OLD key, through the real code where it is simple.
  useKeys(OLD);
  const u = await seedUser(pool, 'aegis-rotate'); users.push(u.id);
  const setup = await mfa.beginSetup(pool, u.id, u.email);
  await mfa.confirmSetup(pool, u.id, totp.codeAt(setup.secret, Date.now()));
  await pool.query(`UPDATE user_mfa SET pending_secret_enc = $2 WHERE user_id = $1`, [u.id, creds.encrypt({ secret: 'PENDINGSECRET' })]);
  orgId = crypto.randomUUID();
  await pool.query(`INSERT INTO organizations (id, owner_user_id, display_name) VALUES ($1, $2, 'Rotate Org')`, [orgId, u.id]).catch(() => { orgId = null; });
  if (orgId) await pool.query(`INSERT INTO platform_sso_connections (organization_id, issuer, client_secret_enc) VALUES ($1, 'https://idp.test.invalid', $2)`, [orgId, creds.encrypt({ clientSecret: 'sso-secret' })]);
  feedId = (await pool.query(`INSERT INTO data_feeds (user_id, name, kind, source_type, mapping, secret_enc) VALUES ($1, 'Rotate feed', 'orders', 'push', '{}'::jsonb, $2) RETURNING id`, [u.id, creds.encrypt({ signingSecret: 'feed-secret' })])).rows[0].id;
  check('seeded MFA, SSO and feed secrets under the old key', !!feedId && (orgId !== null));

  // Old script behaviour: these columns were not touched, so dropping PREVIOUS stranded them.
  useKeys(NEW, OLD);
  const dry = await rotate(pool, { apply: false });
  const row = (t, c) => dry.report.find((r) => r.table === t && r.column === c) || {};
  check('dry run finds the MFA secret on the previous key', row('user_mfa', 'secret_enc').previous >= 1, row('user_mfa', 'secret_enc'));
  check('dry run finds the SSO and feed secrets on the previous key', row('platform_sso_connections', 'client_secret_enc').previous >= 1 && row('data_feeds', 'secret_enc').previous >= 1);
  check('dry run is not safe to finish and wrote nothing', dry.safeToRemovePreviousKey === false && dry.report.every((r) => !r.reencrypted));

  const applied = await rotate(pool, { apply: true });
  check('apply re-encrypts everything on the previous key', applied.report.every((r) => (r.previous || 0) === (r.reencrypted || 0)), applied.report.filter((r) => r.previous));
  const again = await rotate(pool, { apply: false });
  check('a second dry run reports it safe to remove the previous key', again.safeToRemovePreviousKey === true && again.previousRemaining === 0, again.previousRemaining);

  // Remove PREVIOUS: everything still opens with the new key alone.
  useKeys(NEW);
  const m = (await pool.query('SELECT secret_enc, pending_secret_enc FROM user_mfa WHERE user_id = $1', [u.id])).rows[0];
  check('MFA secret opens with the new key alone', creds.decrypt(m.secret_enc)?.secret === setup.secret);
  check('pending MFA secret opens with the new key alone', creds.decrypt(m.pending_secret_enc)?.secret === 'PENDINGSECRET');
  let verified = false; try { await mfa.verify(pool, u.id, totp.codeAt(setup.secret, Date.now() + 30_000)); verified = true; } catch { /* stays false */ }
  check('two-step sign-in still verifies after the old key is gone', verified);
  const sso = (await pool.query('SELECT client_secret_enc FROM platform_sso_connections WHERE organization_id = $1', [orgId])).rows[0];
  check('SSO client secret opens with the new key alone', creds.decrypt(sso.client_secret_enc)?.clientSecret === 'sso-secret');
  const feed = (await pool.query('SELECT secret_enc FROM data_feeds WHERE id = $1', [feedId])).rows[0];
  check('feed secret opens with the new key alone', creds.decrypt(feed.secret_enc)?.signingSecret === 'feed-secret');
  check('the old key alone no longer opens them (really rotated)', (useKeys(OLD), creds.decrypt(feed.secret_enc)) === null);

  // An encrypted column the script does not know stops it before any write.
  useKeys(NEW, OLD);
  await pool.query('CREATE TABLE IF NOT EXISTS aegis_rotation_probe (id int PRIMARY KEY, token_enc text)');
  let refused = null; try { await rotate(pool, { apply: true }); } catch (e) { refused = e.message; }
  check('an uncovered encrypted column makes the script refuse to run', /aegis_rotation_probe\.token_enc/.test(refused || ''), refused);
} finally {
  await pool.query('DROP TABLE IF EXISTS aegis_rotation_probe').catch(() => {});
  if (feedId) await pool.query('DELETE FROM data_feeds WHERE id = $1', [feedId]).catch(() => {});
  if (orgId) { await pool.query('DELETE FROM platform_sso_connections WHERE organization_id = $1', [orgId]).catch(() => {}); await pool.query('DELETE FROM organizations WHERE id = $1', [orgId]).catch(() => {}); }
  await deleteUsers(pool, users);
  await pool.end();
  if (saved.k === undefined) delete process.env.OUTBOUND_CREDENTIALS_KEY; else process.env.OUTBOUND_CREDENTIALS_KEY = saved.k;
  if (saved.p === undefined) delete process.env.OUTBOUND_CREDENTIALS_KEY_PREVIOUS; else process.env.OUTBOUND_CREDENTIALS_KEY_PREVIOUS = saved.p;
}
done();

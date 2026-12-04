// scripts/check-production-env.js: fails closed, never prints values.
import { spawnSync } from 'node:child_process';
import { makeChecker } from './helpers/httpHarness.mjs';
const { check, done } = makeChecker();

const secret = 'S3CR3T-' + 'x'.repeat(40);
const good = {
  STARLANE_ENV: 'production', JWT_SECRET: secret, DATABASE_URL: `postgres://u:${secret}@db.abc.supabase.co:5432/postgres`,
  SUPABASE_URL: 'https://abc.supabase.co', SUPABASE_SERVICE_ROLE_KEY: `${secret}-srk`, PUBLIC_APP_URL: 'https://vantro-flow-frontend.vercel.app',
  PUBLIC_API_URL: 'https://api.starlane.test', ADMIN_EMAILS: 'ops@starlane.test', RESEND_API_KEY: `re_${secret}`,
  ACCESS_EMAIL_FROM: 'Starlane <access@starlane.test>', ACCESS_IP_SALT: `${secret}-salt`, ACTION_APPROVAL_SECRET: `${secret}-a`, PUBLIC_LINK_SECRET: `${secret}-b`,
  OUTBOUND_CREDENTIALS_KEY: 'ab'.repeat(32),
};
const run = (extra) => spawnSync(process.execPath, ['scripts/check-production-env.js'], { env: { PATH: process.env.PATH, ...extra }, encoding: 'utf8' });

const empty = run({ STARLANE_ENV: 'production' });
check('empty production env fails (exit 1)', empty.status === 1);
const ok = run(good);
check('complete production env passes (exit 0)', ok.status === 0, ok.stdout.split('\n').filter((l) => l.includes('FAIL')));
check('no secret value appears in output', !ok.stdout.includes('S3CR3T') && !empty.stdout.includes('S3CR3T'));
check('missing credential key fails production', run({ ...good, OUTBOUND_CREDENTIALS_KEY: '' }).status === 1);
check('malformed credential key fails production', run({ ...good, OUTBOUND_CREDENTIALS_KEY: 'abc' }).status === 1);
check('malformed previous key fails production', run({ ...good, OUTBOUND_CREDENTIALS_KEY_PREVIOUS: 'abc' }).status === 1);
{
  const jwtLike = (role) => `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ iss: 'supabase', role })).toString('base64url')}.S3CR3Tsig`;
  const anonOnly = run({ ...good, SUPABASE_SERVICE_ROLE_KEY: '', SUPABASE_KEY: jwtLike('anon') });
  check('a public anon key as the server key fails production', anonOnly.status === 1 && /public anon key/.test(anonOnly.stdout));
  check('a publishable (new format) key as the server key fails production', run({ ...good, SUPABASE_SERVICE_ROLE_KEY: '', SUPABASE_KEY: 'sb_publishable_S3CR3T' }).status === 1);
  const both = run({ ...good, SUPABASE_SERVICE_ROLE_KEY: jwtLike('service_role'), SUPABASE_KEY: jwtLike('anon') });
  check('the service-role key wins over an anon SUPABASE_KEY', both.status === 0 && /service_role key/.test(both.stdout), both.stdout.split('\n').filter((l) => /SUPABASE|FAIL/.test(l)));
  check('key values never printed', !anonOnly.stdout.includes('S3CR3T') && !both.stdout.includes('S3CR3T'));
  const models = run({ ...good, ANTHROPIC_API_KEY: 'sk-ant-S3CR3T', GROQ_API_KEY: 'gsk_S3CR3T' });
  check('model provider keys without the off switch are a visible warning', /WARN.*STARLANE_MODEL_PROVIDERS.*ANTHROPIC_API_KEY, GROQ_API_KEY/.test(models.stdout) && !models.stdout.includes('S3CR3T'), models.stdout.split('\n').filter((l) => /MODEL/.test(l)));
  const modelsOff = run({ ...good, ANTHROPIC_API_KEY: 'sk-ant-S3CR3T', STARLANE_MODEL_PROVIDERS: 'off' });
  check('the off switch is reported OK', /OK.*STARLANE_MODEL_PROVIDERS.*off/.test(modelsOff.stdout));
}
check('unknown provider-secret write format fails', run({ ...good, PROVIDER_SECRETS_WRITE_FORMAT: 'plaintext' }).status === 1);
check('retired legacy (plaintext) write format fails', run({ ...good, PROVIDER_SECRETS_WRITE_FORMAT: 'legacy' }).status === 1);
check('the credential key value is never printed', !run(good).stdout.includes('ab'.repeat(32)));
check('OTP bypass flag fails production', run({ ...good, OTP_VERIFICATION_DISABLED: 'true' }).status === 1);
check('demo reset flag fails production', run({ ...good, DEMO_RESET_ENABLED: 'true' }).status === 1);
check('short JWT secret fails', run({ ...good, JWT_SECRET: 'short' }).status === 1);
check('http public URL fails production', run({ ...good, PUBLIC_API_URL: 'http://api.starlane.test' }).status === 1);
check('frontend origin not allowed by CORS fails', run({ ...good, PUBLIC_APP_URL: 'https://evil.example.org' }).status === 1);
check('secret-looking NEXT_PUBLIC var fails with --frontend',
  spawnSync(process.execPath, ['scripts/check-production-env.js', '--frontend'], { env: { PATH: process.env.PATH, ...good, NEXT_PUBLIC_API_URL: 'https://api.starlane.test', NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY: 'x' }, encoding: 'utf8' }).status === 1);
const { deploymentEnv } = await import('../lib/config/deployEnv.js').then((m) => m.default || m);
check('deployEnv: Railway staging is not production', deploymentEnv({ RAILWAY_ENVIRONMENT_NAME: 'staging', NODE_ENV: 'production' }) === 'staging');
check('deployEnv: explicit STARLANE_ENV wins', deploymentEnv({ STARLANE_ENV: 'staging', RAILWAY_ENVIRONMENT_NAME: 'production' }) === 'staging');
done();

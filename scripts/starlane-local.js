#!/usr/bin/env node
// Company intelligence, LOCAL ONLY (Prometheus IV founder journey). Serves the
// real /api/platform router (organizations, Agent Studio, executions, the
// intelligence workspace) against a LOCAL Postgres, with a local sign-in stub
// and the labelled deterministic planner as the only "model". Synthetic data
// only; nothing leaves the machine.
//
//   DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/starlane_test node scripts/migrate.js
//   DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/starlane_test node scripts/starlane-local.js
//   cd ../vantro-flow-frontend && NEXT_PUBLIC_API_URL=http://127.0.0.1:4200 npm run dev
//   then open http://localhost:3000/company-intelligence (the script prints how to sign in)
//
// Refuses to run with NODE_ENV=production or a non-loopback DATABASE_URL, and
// binds only to the loopback address.

if (process.env.NODE_ENV === 'production') { console.error('starlane-local refuses to run in production'); process.exit(2); }
const dbUrl = process.env.DATABASE_URL || '';
let dbHost = '';
try { dbHost = new URL(dbUrl).hostname; } catch { /* invalid */ }
if (!['127.0.0.1', 'localhost', '::1'].includes(dbHost)) { console.error('starlane-local only runs against a local Postgres (DATABASE_URL host must be 127.0.0.1 or localhost)'); process.exit(2); }
process.env.FEATURE_ENTERPRISE_INTELLIGENCE_AGENTS_ENABLED = 'true';
process.env.PGSSLMODE = process.env.PGSSLMODE || 'disable';

const crypto = require('crypto');
const express = require('express');
const { Pool } = require('pg');
const { platformRouter } = require('../lib/routes/platform');
const engine = require('../lib/platform/engine');
const { withDeterministicPlanner } = require('../lib/intelligence/plannerRouter');

const PORT = Number(process.env.STARLANE_LOCAL_PORT || 4200);
const TOKEN = process.env.STARLANE_LOCAL_TOKEN || crypto.randomBytes(18).toString('hex');
const EMAIL = 'founder@local.starlane.invalid';
const pool = new Pool({ connectionString: dbUrl, ssl: false });
const router = withDeterministicPlanner(null); // no model key here: the planner is the only engine, and says so
const deps = { router };

(async () => {
  const u = await pool.query(`INSERT INTO users (id, email, password_hash, business_name, created_at) VALUES (gen_random_uuid(), $1, 'local-only', 'Veyra Motion Controls (synthetic)', NOW())
                              ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email RETURNING id`, [EMAIL]);
  const userId = u.rows[0].id;
  const app = express();
  app.use((req, res, next) => {
    const origin = req.headers.origin || '';
    if (/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-CSRF-Token, X-Starlane-Org, Idempotency-Key');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    }
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });
  app.use(express.json({ limit: '1mb' }));
  // Local sign-in stub: one random token per start, one local user. Not the product's auth.
  const auth = (req, res, next) => {
    if ((req.headers.authorization || '') !== `Bearer ${TOKEN}`) return res.status(401).json({ error: 'Sign in with the token printed by starlane-local' });
    req.user = { userId, id: userId, email: EMAIL };
    next();
  };
  app.get('/api/auth/me', auth, (req, res) => res.json({ user: { id: userId, email: EMAIL, name: 'Founder (local)', business_name: 'Veyra Motion Controls (synthetic)', plan: 'local' } }));
  const drainSoon = () => setTimeout(() => engine.drain(pool, deps).catch((e) => console.error('[engine]', e.message)), 50);
  app.use('/api/platform', platformRouter({ pool, authMiddleware: auth, router, onExecutionQueued: drainSoon }));
  app.listen(PORT, '127.0.0.1', () => {
    console.log(`Starlane local platform API on http://127.0.0.1:${PORT} (synthetic data only, local Postgres, no model)`);
    console.log('In the browser console on http://localhost:3000, sign in with:');
    console.log(`  localStorage.setItem('vantro_token', '${TOKEN}'); document.cookie = 'vantro_token=${TOKEN}; path=/'; location.href = '/company-intelligence';`);
  });
})().catch((e) => { console.error(e.message); process.exit(1); });

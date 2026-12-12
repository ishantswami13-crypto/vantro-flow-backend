#!/usr/bin/env node
// Founder Intelligence Lab, LOCAL ONLY. Serves the same lab router the real
// backend mounts (lib/routes/intelligenceLab.js) on 127.0.0.1, with a local
// sign-in stub, so the lab page can be used without Railway, Supabase or any
// production credential. Synthetic companies only.
//
//   node scripts/intelligence-lab-local.js            # http://127.0.0.1:4100
//   cd ../vantro-flow-frontend && NEXT_PUBLIC_API_URL=http://127.0.0.1:4100 npm run dev
//   then open http://localhost:3000/lab/intelligence (the script prints how to sign in)
//
// Refuses to run with NODE_ENV=production, and binds only to the loopback address.

if (process.env.NODE_ENV === 'production') { console.error('intelligence-lab-local refuses to run in production'); process.exit(2); }
process.env.FEATURE_ENTERPRISE_INTELLIGENCE_LAB_ENABLED = 'true';
const crypto = require('crypto');
const express = require('express');
const { intelligenceLabRouter } = require('../lib/routes/intelligenceLab');

const PORT = Number(process.env.LAB_PORT || 4100);
const TOKEN = process.env.LAB_TOKEN || crypto.randomBytes(18).toString('hex');
const app = express();
app.use((req, res, next) => {
  const origin = req.headers.origin || '';
  if (/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-CSRF-Token');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
// Local sign-in stub: one random token per start, one local user. Not the product's auth.
const auth = (req, res, next) => {
  const h = req.headers.authorization || '';
  if (h !== `Bearer ${TOKEN}`) return res.status(401).json({ error: 'Sign in with the token printed by intelligence-lab-local' });
  req.user = { userId: 'founder-local' };
  next();
};
app.get('/api/auth/me', auth, (req, res) => res.json({ user: { id: 'founder-local', name: 'Founder (local lab)', plan: 'lab' } }));
app.use('/api/intelligence-lab', intelligenceLabRouter({ authMiddleware: auth }));
app.listen(PORT, '127.0.0.1', () => {
  console.log(`Intelligence lab API on http://127.0.0.1:${PORT} (synthetic data only)`);
  console.log('In the browser console on http://localhost:3000, sign in for the lab with:');
  console.log(`  localStorage.setItem('vantro_token', '${TOKEN}'); document.cookie = 'vantro_token=${TOKEN}; path=/'; location.href = '/lab/intelligence';`);
});

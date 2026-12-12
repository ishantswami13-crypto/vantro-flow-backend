// Ascension: intelligence changes are budgeted per organization (each change
// writes a full immutable version). Pure: a stub pool, no database.
import { createRequire } from 'node:module';
import { makeChecker } from './helpers/httpHarness.mjs';
const require = createRequire(import.meta.url);
const { check, done } = makeChecker();
process.env.INTELLIGENCE_MUTATIONS_PER_5MIN = '2';
const express = require('express');
const { intelligenceRouter } = require('../lib/routes/platformIntelligence');

const pool = { query: async () => { throw new Error('stub pool'); }, connect: async () => { throw new Error('stub pool'); } };
const app = express();
app.use(express.json());
app.use((req, res, next) => { req.user = { id: 'u1' }; req.org = { id: req.get('x-org'), role: 'owner' }; next(); });
app.use('/i', intelligenceRouter({ pool, flags: () => true }));
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}/i`;
const post = (org, path, body = {}) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-org': org }, body: JSON.stringify(body) }).then((r) => r.status);
try {
  const a = [await post('org-a', '/events', { event: 'x' }), await post('org-a', '/knowledge', { kind: 'NOTE', text: 'abc' }), await post('org-a', '/events', { event: 'x' })];
  check('the third change in the window is refused with 429', a[0] !== 429 && a[1] !== 429 && a[2] === 429, a);
  check('another organization has its own budget', (await post('org-b', '/events', { event: 'x' })) !== 429);
  check('/call is not counted as a change', (await post('org-a', '/call', { tool: 'x' })) !== 429);
  const g = await fetch(base + '/versions', { headers: { 'x-org': 'org-a' } }).then((r) => r.status);
  check('reads are not counted', g !== 429, g);
} finally { server.close(); }
done();

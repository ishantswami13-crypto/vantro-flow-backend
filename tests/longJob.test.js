// FILE: tests/longJob.test.js — work that outlasts one request.
// Run: node --test tests/longJob.test.js   (no database needed)
const test = require('node:test');
const assert = require('node:assert/strict');
const { longJobs } = require('../lib/http/longJob');

const call = async (h, user, params = {}) => { const out = { status(c) { out.code = c; return out; }, json(b) { out.body = b; return out; }, code: 200 }; await h({ user, params }, out); return [out.code, out.body]; };
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

test('quick work answers at once; slow work gives a ticket that only its owner can use, once', async () => {
  const J = longJobs({ who: (r) => r.user, waitMs: 30 });
  assert.deepEqual(await call(J.start(async (_q, res) => res.status(201).json({ ok: 1 })), 'a'), [201, { ok: 1 }]);
  const slow = J.start(async (_q, res) => { await sleep(100); res.status(201).json({ ok: 2 }); });
  const [code, body] = await call(slow, 'a');
  assert.equal(code, 202);
  assert.equal((await call(slow, 'a'))[0], 409, 'one at a time');
  assert.equal((await call(J.read, 'b', { id: body.job }))[0], 404);
  assert.equal((await call(J.read, 'a', { id: body.job }))[0], 202);
  await sleep(80);
  assert.deepEqual(await call(J.read, 'a', { id: body.job }), [201, { ok: 2 }]);
  assert.equal((await call(J.read, 'a', { id: body.job }))[0], 404);
});

test('a crash becomes a plain sentence, and the person can start again', async (t) => {
  t.mock.method(console, 'error', () => {});
  const J = longJobs({ who: (r) => r.user, waitMs: 30 });
  const bad = J.start(async () => { throw new Error('secret detail'); });
  assert.deepEqual(await call(bad, 'a'), [500, { error: 'Something went wrong. Try again.' }]);
  assert.equal((await call(bad, 'a'))[0], 500);
});

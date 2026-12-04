// STARLANE_MODEL_PROVIDERS=off must stop every request to an external model
// provider, from every AI feature, before it leaves the process; and the
// deterministic product must keep working. A control run with the switch
// unset proves the same requests DO try to reach providers, so the "nothing
// was sent" result is not vacuous. Provider keys are fake and every provider
// request is answered locally (tests/helpers/providerRecorder.cjs): nothing
// is sent to any provider in either run.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { openPool, seedUser, deleteUsers, startServer } from './helpers/httpHarness.mjs';

const require = createRequire(import.meta.url);
const gate = require('../lib/ai/providerGate');

test('every known provider host is recognised; ordinary services are not', () => {
  for (const h of gate.PROVIDER_HOSTS) assert.equal(gate.isProviderRequest(`https://${h}/v1/x?key=k`), true, h);
  assert.equal(gate.isProviderRequest(new URL('https://api.openai.com/v1/embeddings')), true);
  assert.equal(gate.isProviderRequest({ url: 'https://api.anthropic.com/v1/messages' }), true);
  assert.equal(gate.isProviderRequest('https://eu.api.openai.com/v1'), true, 'subdomain');
  for (const u of ['https://abc.supabase.co/rest/v1', 'https://api.razorpay.com/v1', 'https://api.resend.com', 'http://127.0.0.1:3001/x', '/relative', 'not a url'])
    assert.equal(gate.isProviderRequest(u), false, u);
  assert.equal(gate.isProviderRequest('http://127.0.0.1:9/v1', { GROQ_BASE_URL: 'http://127.0.0.1:9/v1' }), true, 'a base-URL override counts');
});

test('the switch: off blocks without calling the network; unset passes through', async () => {
  const env = {};
  let reached = 0;
  const saved = globalThis.fetch;
  globalThis.fetch = async () => { reached++; return new Response('ok'); };
  try {
    gate.installProviderGate({ env, logger: { warn() {} } });
    assert.equal((await fetch('https://api.groq.com/openai/v1/chat/completions')).status, 200);
    assert.equal(reached, 1, 'unset: today\'s behaviour');
    for (const v of ['off', 'OFF', 'false', '0', 'disabled']) {
      env.STARLANE_MODEL_PROVIDERS = v;
      await assert.rejects(fetch('https://generativelanguage.googleapis.com/v1beta/models/m:generateContent', { method: 'POST', body: 'customer data' }), (e) => e.code === 'MODEL_PROVIDERS_DISABLED' && e.host === 'generativelanguage.googleapis.com');
    }
    assert.equal(reached, 1, 'nothing reached the network while off');
    assert.equal((await fetch('https://abc.supabase.co/rest/v1/x')).status, 200, 'non-provider traffic unaffected');
  } finally { globalThis.fetch = saved; }
});

test('model router and embeddings report no provider while off', () => {
  const { configuredProviders } = require('../lib/ai/modelRouter');
  const keys = { GROQ_API_KEY: 'gsk_test_1', GEMINI_API_KEY: 'g_test_1', ANTHROPIC_API_KEY: 'sk-ant-test', OPENAI_API_KEY: 'sk-test' };
  if (typeof configuredProviders === 'function') {
    assert.ok(configuredProviders(keys).length >= 3);
    assert.deepEqual(configuredProviders({ ...keys, STARLANE_MODEL_PROVIDERS: 'off' }), []);
  }
  const rec = require('../lib/domain/retrieval/embeddings');
  const kn = require('../lib/platform/embeddings');
  const on = { ...keys, FEATURE_RECORD_EMBEDDINGS_ENABLED: 'true', FEATURE_KNOWLEDGE_EMBEDDINGS_ENABLED: 'true' };
  assert.equal(rec.current({ ...on, STARLANE_MODEL_PROVIDERS: 'off' }).embedder, null);
  assert.equal(kn.current({ ...on, STARLANE_MODEL_PROVIDERS: 'off' }).embedder, null);
});

const FAKE_KEYS = {
  GROQ_API_KEY: 'gsk_test_not_a_real_key', GEMINI_API_KEY: 'gemini_test_not_real', ANTHROPIC_API_KEY: 'sk-ant-test-not-real',
  OPENAI_API_KEY: 'sk-test-not-real', OPENROUTER_API_KEY: 'or-test-not-real', HUGGINGFACE_API_KEY: 'hf_test_not_real', OCR_SPACE_API_KEY: 'ocr_test_not_real',
  FEATURE_RECORD_EMBEDDINGS_ENABLED: 'true', FEATURE_KNOWLEDGE_EMBEDDINGS_ENABLED: 'true', FEATURE_EXTERNAL_MESSAGE_SENDING_ENABLED: 'false',
};
// A 1x1 PNG.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

async function exercise(base, token) {
  const call = (method, p, body) => fetch(`${base}${p}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
  return {
    message: await call('POST', '/api/generate-message', { customer_name: 'Synthetic Traders', amount: 1000, days_overdue: 9 }),
    chat: await call('POST', '/api/ai-chat', { messages: [{ role: 'user', content: 'Who owes me the most?' }] }),
    scan: await call('POST', '/api/scan-document', { image_base64: PNG, mimeType: 'image/png', scan_type: 'invoice' }),
    script: await call('POST', '/api/ai/call-script', { customer_name: 'Synthetic Traders', invoice_amount: 1000, days_overdue: 9 }),
    invoices: await call('GET', '/api/today/summary'),
  };
}

test('end to end: with the switch off no AI feature reaches a provider; unset, the same calls do', { skip: !process.env.DATABASE_URL && 'needs DATABASE_URL', timeout: 240000 }, async () => {
  const pool = openPool();
  const u = await seedUser(pool, 'aigate');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aigate-'));
  const preload = path.resolve('tests/helpers/providerRecorder.cjs');
  const runs = {};
  try {
    for (const [name, extra, port] of [['control', {}, 4871], ['off', { STARLANE_MODEL_PROVIDERS: 'off' }, 4872]]) {
      const file = path.join(dir, `${name}.log`);
      fs.writeFileSync(file, '');
      const srv = await startServer(port, { ...FAKE_KEYS, ...extra, PROVIDER_RECORD_FILE: file, NODE_OPTIONS: `--require ${preload}` });
      try { runs[name] = { res: await exercise(srv.base, u.token), hosts: fs.readFileSync(file, 'utf8').split('\n').filter(Boolean), logs: srv.logs() }; }
      finally { srv.stop(); }
    }
    console.log('# control reached:', [...new Set(runs.control.hosts)].join(','), '| off reached:', runs.off.hosts.length, '| off statuses:', Object.entries(runs.off.res).map(([k, v]) => `${k}=${v.status}`).join(' '));
    assert.ok(runs.control.hosts.length >= 3, `control run must try providers: ${runs.control.hosts}`);
    assert.ok(runs.control.hosts.includes('api.groq.com'));
    assert.deepEqual(runs.off.hosts, [], 'with the switch off nothing reached a provider');
    assert.equal(runs.off.res.invoices.status, 200, 'deterministic product keeps working');
    for (const k of ['message', 'chat', 'scan', 'script']) assert.ok(runs.off.res[k].status >= 400 || runs.off.res[k].body?.fallback || runs.off.res[k].body, `${k} answered`);
    assert.doesNotMatch(runs.off.logs, /not_a_real|not-real|not_real/, 'no provider key in logs');
  } finally {
    await deleteUsers(pool, [u.id]);
    await pool.end();
  }
});

// Provider usage shapes and cost: thinking billed as output, unknown never zero.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { normalizeUsage, costOf, totalCost, priceTable } = require('./usage');

test('Gemini usageMetadata: thoughts are separate from the answer and cached tokens are split out', () => {
  assert.deepEqual(
    normalizeUsage({ promptTokenCount: 1200, cachedContentTokenCount: 200, candidatesTokenCount: 80, thoughtsTokenCount: 400, totalTokenCount: 1680 }),
    { input: 1000, cachedInput: 200, output: 80, thinking: 400, reported: true },
  );
});

test('OpenAI chat completions: reasoning tokens are inside completion_tokens', () => {
  assert.deepEqual(
    normalizeUsage({ prompt_tokens: 500, completion_tokens: 300, prompt_tokens_details: { cached_tokens: 100 }, completion_tokens_details: { reasoning_tokens: 200 } }),
    { input: 400, cachedInput: 100, output: 100, thinking: 200, reported: true },
  );
});

test('Responses API and Anthropic shapes', () => {
  assert.deepEqual(normalizeUsage({ input_tokens: 50, output_tokens: 20, output_tokens_details: { reasoning_tokens: 5 } }), { input: 50, cachedInput: 0, output: 15, thinking: 5, reported: true });
  assert.deepEqual(normalizeUsage({ input_tokens: 50, cache_read_input_tokens: 30, cache_creation_input_tokens: 10, output_tokens: 20 }), { input: 60, cachedInput: 30, output: 20, thinking: 0, reported: true });
});

test('no usage block is "not reported", not zero', () => {
  for (const raw of [null, undefined, {}, { foo: 1 }]) assert.equal(normalizeUsage(raw).reported, false);
  const c = costOf('gemini', 'gemini-3.1-flash-lite', null);
  assert.equal(c.known, false);
  assert.equal(c.usd, null);
});

test('gemini-3.1-flash-lite priced at the published list price, thinking at the output rate', () => {
  const c = costOf('gemini', 'gemini-3.1-flash-lite', { promptTokenCount: 1_000_000, candidatesTokenCount: 500_000, thoughtsTokenCount: 500_000 });
  assert.equal(c.known, true);
  assert.equal(c.usd, 0.25 + 1.5);
  const cached = costOf('gemini', 'models/gemini-3.1-flash-lite', { promptTokenCount: 1_000_000, cachedContentTokenCount: 1_000_000, candidatesTokenCount: 0 });
  assert.equal(cached.usd, 0.025);
});

test('a model with no price is unknown with a reason; AI_MODEL_PRICES adds one', () => {
  const c = costOf('gemini', 'gemini-9-ultra', { promptTokenCount: 10, candidatesTokenCount: 1 });
  assert.equal(c.known, false);
  assert.match(c.reason, /No price is on record for gemini\/gemini-9-ultra/);
  const env = { AI_MODEL_PRICES: JSON.stringify({ 'gemini/gemini-9-ultra': { input: 2, output: 10 } }) };
  assert.equal(costOf('gemini', 'gemini-9-ultra', { promptTokenCount: 1e6, candidatesTokenCount: 1e5 }, { env }).usd, 3);
});

test('bad AI_MODEL_PRICES entries are ignored, never priced at 0', () => {
  const t = priceTable({ AI_MODEL_PRICES: '{"x/y":{"input":-1,"output":2},"bad key":{"input":1,"output":1},"a/b":{"input":"abc","output":1}}' });
  assert.equal(t['x/y'], undefined);
  assert.equal(t['a/b'], undefined);
  assert.equal(priceTable({ AI_MODEL_PRICES: 'not json' })['gemini/gemini-3.1-flash-lite'].input, 0.25);
});

test('a total is known only when every part is known', () => {
  const known = { provider: 'gemini', model: 'gemini-3.1-flash-lite', usage: { promptTokenCount: 1e6, candidatesTokenCount: 0 } };
  assert.deepEqual(totalCost([known]), { known: true, usd: 0.25 });
  const t = totalCost([known, { provider: 'groq', model: 'openai/gpt-oss-120b', usage: { prompt_tokens: 5, completion_tokens: 5 } }]);
  assert.equal(t.known, false);
  assert.equal(t.usd, null);
  assert.equal(totalCost([]).known, false);
});

'use strict';
// Preloaded (node --require) into a server under test: records every fetch()
// that reaches a model-provider host and answers it locally with a 503, so no
// test request ever leaves the machine. The provider gate is installed later
// by server.js, on top of this, so a call the gate blocks is never recorded.
const fs = require('fs');
const { isProviderRequest } = require('../../lib/ai/providerGate');
const file = process.env.PROVIDER_RECORD_FILE;
const original = globalThis.fetch;
globalThis.fetch = function recordingFetch(input, init) {
  if (isProviderRequest(input)) {
    const host = new URL(typeof input === 'string' ? input : (input.url || String(input))).hostname;
    if (file) fs.appendFileSync(file, `${host}\n`);
    return Promise.resolve(new Response(JSON.stringify({ error: { message: 'recorded by test, not sent' } }), { status: 503, headers: { 'content-type': 'application/json' } }));
  }
  return original(input, init);
};

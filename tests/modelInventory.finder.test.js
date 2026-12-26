// FILE: tests/modelInventory.finder.test.js
// The AI finder: what the script finds in made-up code and logs, what it must
// never do or repeat, and how its result becomes drafts to confirm.
//
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.finder.test.js
// The HTTP part skips (never passes silently) without a database.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawnSync } = require('node:child_process');
const { readResult, draft } = require('../lib/domain/modelInventory/finder/readResult');

const SCRIPT = path.join(__dirname, '../lib/domain/modelInventory/finder/ai_finder.py');
const SAMPLE = path.join(__dirname, 'fixtures/ai-finder');
const PY = process.platform === 'win32' ? 'python' : 'python3';
const folder = (t) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ai-finder-'))); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const write = (root, files) => { for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), text); } };
const python = (args) => spawnSync(PY, args, { encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
function run(out, args) {
  const r = python([SCRIPT, ...args, '--out', out]);
  assert.equal(r.status, 0, r.stderr);
  const raw = fs.readFileSync(path.join(out, 'ai-finder-result.json'));
  return { raw, json: JSON.parse(raw), csv: fs.readFileSync(path.join(out, 'ai-finder-result.csv'), 'utf8'), screen: r.stdout };
}
const names = (json, sure) => json.found.filter((f) => f.sure === sure).map((f) => f.name).sort();
const get = (json, name) => json.found.find((f) => f.name === name) || assert.fail(`not found: ${name}`);

test('the sample lender: what is found, how sure, and where', (t) => {
  const { json, raw } = run(folder(t), ['--code', path.join(SAMPLE, 'code'), '--logs', path.join(SAMPLE, 'logs')]);
  assert.deepEqual(names(json, 'Likely'), ['AI agent in code/voicebot (LangGraph)', 'Azure OpenAI in code/voicebot', 'Azure OpenAI, called from your network', 'Cohere, called from your network', 'ElevenLabs in code/voicebot',
    'ElevenLabs, called from your network', 'Model code in code/scorecards (SAS modelling procedure)', 'Sarvam AI in code/voicebot', 'early_warning, model file in code/risk', 'pd_scorecard, model file in code/risk']);
  assert.deepEqual(names(json, 'Possible'), ['Anthropic Claude in code/website', 'ChatGPT, opened from your network', 'HyperVerge in code/kyc', 'OpenAI in code/kyc', 'holidays, model file in code/risk']);

  const azure = get(json, 'Azure OpenAI in code/voicebot');
  assert.deepEqual([azure.type, azure.provider, azure.models, azure.evidence[0].where], ['Generative AI', 'Azure OpenAI', ['gpt-4o-mini'], 'code/voicebot/agent.py:4']);
  assert.equal(get(json, 'AI agent in code/voicebot (LangGraph)').type, 'Agentic AI');
  assert.equal(get(json, 'pd_scorecard, model file in code/risk').evidence.length, 2, 'two versions are one model');
  assert.equal(get(json, 'pd_scorecard, model file in code/risk').provider, null, 'a library is not a vendor');
  const cohere = get(json, 'Cohere, called from your network');
  assert.equal(cohere.why, '3 log lines from 2025-12-07 to 2025-12-09.');
  assert.deepEqual(cohere.evidence.slice(1).map((e) => e.where), ['machine 10.20.9.88', 'machine 10.20.9.90']);
  assert.match(get(json, 'ChatGPT, opened from your network').why, /All were blocked/);
  assert.ok(get(json, 'Azure OpenAI, called from your network').why.includes(azure.id));

  assert.ok(!json.found.some((f) => f.service === 'Mistral'), 'a search for a name is not a call');
  assert.ok(json.problems.some((p) => /only addresses/.test(p) && p.includes('addresses-only.txt')), 'a log that cannot show AI is said, not passed over');
  assert.ok(json.cannot.some((c) => /bureau/.test(c)) && json.cannot.some((c) => /software you buy/.test(c)) && json.cannot.some((c) => /spreadsheets/.test(c)));
  assert.equal(readResult(raw).found.length, json.found.length);
});

test('IDs stay the same from one run to the next', (t) => {
  const a = run(folder(t), ['--code', path.join(SAMPLE, 'code')]), b = run(folder(t), ['--code', path.join(SAMPLE, 'code') + path.sep, '--logs', path.join(SAMPLE, 'logs')]);
  const later = new Set(b.json.found.map((f) => f.id));
  assert.ok(a.json.found.every((f) => later.has(f.id)));
  assert.equal(later.size, b.json.found.length);
});

test('keys, customer details and whole lines never reach the result', (t) => {
  const root = folder(t), out = folder(t);
  // Put together here, so that no scanner takes this file for a leak.
  const key = ['sk', 'proj', 'Zx81QmP0aa77Lk22Vb93Nc5512TyUu'].join('-'), phone = '98' + '76543210', pan = 'ABCDE' + '1234F', mail = 'asha.rao@example.com';
  write(root, {
    'bot/.env': `OPENAI_API_KEY=${key}\nOPENAI_MODEL=gpt-4o\n`,
    'bot/main.py': `import openai\nopenai.OpenAI(api_key="${key}")  # for ${mail}, PAN ${pan}\n`,
    [`letters/${phone}/${mail}/run.py`]: 'import anthropic\n',
    [`letters/loan ${pan}.pkl`]: 'sklearn',
    'work/look.ipynb': JSON.stringify({ cells: [{ cell_type: 'code', source: ['import xgboost as xgb\n', 'xgb.train({}, d)'], outputs: [{ text: [`Asha Rao ${phone} api.cohere.com`] }] }, { cell_type: 'markdown', source: ['api.mistral.ai'] }] }),
    'data/borrowers.csv': `name,phone\nAsha Rao,${phone},api.cohere.com\n`,
    'proxy.txt': `2026-12-01 10:00:00 10.1.2.3 ${mail} GET https://api.openai.com/v1/chat?customer=${phone}&token=${key} 200\n2026-12-01 10:00:01 49.36.10.20 user GET https://acme-secret-project.openai.azure.com/ 200\n`,
  });
  const { json, csv, raw, screen } = run(out, ['--code', root, '--logs', path.join(root, 'proxy.txt')]);
  for (const secret of [key, phone, pan, mail, 'Asha', '49.36.10.20', 'acme-secret']) for (const [what, text] of Object.entries({ json: raw.toString(), csv, screen })) assert.ok(!text.includes(secret), `${secret} in ${what}`);
  assert.ok(!json.found.some((f) => f.service === 'Cohere' || f.service === 'Mistral'), 'results and notes in a notebook, and data files, are not read');
  assert.ok(json.found.some((f) => f.name.startsWith('Model code in ') && f.sure === 'Likely'));
  assert.ok(json.found.some((f) => f.models.includes('gpt-4o')));
});

test('it only reads, writes two files, and has no way to a network', (t) => {
  const out = folder(t), root = folder(t);
  fs.cpSync(path.join(SAMPLE, 'code'), path.join(root, 'code'), { recursive: true });
  const src = fs.readFileSync(SCRIPT, 'utf8');
  const imported = [...src.matchAll(/^\s*(?:import|from)\s+(\w+)/gm)].map((m) => m[1]).sort();
  assert.deepEqual(imported, ['argparse', 'csv', 'datetime', 'gzip', 'hashlib', 'io', 'json', 'os', 're', 'sys']);
  // Python reports every file it opens, and every connection or program it would start.
  const watch = `
import sys, runpy
log = []
def hook(e, a):
    if e == "open" and (isinstance(a[1], str) and set(a[1]) & set("wax+") or (isinstance(a[2], int) and a[2] & 3)): log.append("write " + str(a[0]))
    elif e.split(".")[0] in ("socket", "subprocess", "urllib", "pickle", "ctypes") or e in ("os.system", "os.exec", "os.remove", "os.rename", "os.mkdir", "os.chmod"): log.append(e)
sys.addaudithook(hook)
sys.argv = ["ai_finder.py"] + sys.argv[1:]
try: runpy.run_path(${JSON.stringify(SCRIPT)}, run_name="__main__")
except SystemExit as x: code = x.code
print("CODE", code, "LOG", sorted(set(log)), file=sys.stderr)`;
  const r = python(['-c', watch, '--code', path.join(root, 'code'), '--logs', path.join(SAMPLE, 'logs'), '--out', out]);
  assert.equal(r.stderr.trim(), `CODE 0 LOG ['write ${out}/ai-finder-result.csv', 'write ${out}/ai-finder-result.json']`);
  assert.deepEqual(fs.readdirSync(out).sort(), ['ai-finder-result.csv', 'ai-finder-result.json']);
  const inside = python([SCRIPT, '--code', root, '--out', path.join(root, 'code')]);
  assert.equal(inside.status, 2);
  assert.match(inside.stderr, /outside/);
  assert.equal(python([SCRIPT]).status, 2);
});

test('other people\'s code, links, packed logs and odd files', (t) => {
  const root = folder(t), out = folder(t);
  write(root, {
    'app/package.json': '{ "dependencies": { "openai": "^5" } }', 'app/node_modules/x/index.js': 'require("cohere-ai")', 'app/index.js': "// import Groq from 'groq-sdk'\nimport OpenAI from 'openai';\n",
    'app/big.json': `{"x":"${'a'.repeat(2.1 * 1024 * 1024)}"}`, 'app/broken.ipynb': '{', 'app/tests/fake.py': 'import mistralai\n', 'app/=cmd.py': 'import groq\n',
    'net/App.csproj': '<PackageReference Include="Microsoft.SemanticKernel" Version="1.0" />', 'net/Bot.cs': 'using Microsoft.SemanticKernel;', 'jav/pom.xml': '<artifactId>spring-ai-openai</artifactId>', 'jav/A.java': 'import dev.langchain4j.model.openai.OpenAiChatModel;',
    'go/go.mod': 'module x\nrequire github.com/sashabaranov/go-openai v1.0.0', 'sql/m.sql': '-- CREATE MODEL old\nCREATE OR REPLACE MODEL risk.pd OPTIONS(model_type="logistic_reg") AS SELECT 1',
  });
  fs.symlinkSync(SAMPLE, path.join(root, 'app', 'linked'));
  fs.writeFileSync(path.join(root, 'fw.gz'), zlib.gzipSync('date=2026-12-02 srcip=10.9.9.9 hostname="bedrock-runtime.ap-south-1.amazonaws.com" action="passthrough"\ndate=2026-12-03 srcip=10.9.9.9 hostname="asia-south1-aiplatform.googleapis.com" action="blocked"\ndate=2026-12-03 srcip=10.9.9.9 hostname="notapi.openai.com.example.org" action="accept"\n'));
  fs.writeFileSync(path.join(root, 'wide.csv'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('1.1.1.1,api.groq.com,Allowed\r\n', 'utf16le')]));
  fs.writeFileSync(path.join(root, 'old.zip'), 'PK\u0003\u0004');
  const { json, csv } = run(out, ['--code', root, ...['fw.gz', 'wide.csv', 'old.zip'].flatMap((f) => ['--logs', path.join(root, f)])]);
  const services = new Set(json.found.map((f) => f.service));
  for (const s of ['OpenAI', 'Semantic Kernel', 'LangChain', 'Amazon Bedrock', 'Google Vertex AI', 'AI inside the database', 'Groq']) assert.ok(services.has(s), s);
  for (const s of ['Cohere', 'LangGraph']) assert.ok(!services.has(s), s);
  assert.equal(json.found.find((f) => f.service === 'Mistral').sure, 'Possible', 'seen only in tests');
  assert.equal(json.found.find((f) => f.service === 'Google Vertex AI').sure, 'Possible', 'blocked');
  assert.deepEqual(json.looked_at.folders_not_read, { node_modules: 1 });
  assert.equal(json.looked_at.too_large, 1);
  assert.ok(json.looked_at.links_not_followed >= 1 && json.looked_at.could_not_read >= 2);
  assert.ok(json.problems.some((p) => /unpack it first: old\.zip/.test(p)));
  assert.ok(!/(^|,)"?[=+@-]/m.test(csv.replace(/^\ufeff/, '')), 'no cell that Excel would run');
});

const good = () => ({ tool: 'halvor-ai-finder', format: 1, made_on: '2026-12-26', found: [{ id: 'AI-0123456789', name: 'OpenAI in bot', type: 'Generative AI', service: 'OpenAI', provider: 'OpenAI', models: ['gpt-4o'], system: 'bot', sure: 'Likely', why: 'x', evidence: [{ where: 'bot/a.py:1', what: 'code uses OpenAI' }], more: 0 }] });
const buf = (o) => Buffer.from(JSON.stringify(o));
test('a result is checked, and gives a draft and no more', () => {
  const row = good().found[0];
  for (const bad of [Buffer.from('x'), Buffer.from('null'), buf({}), buf({ ...good(), format: 2 }), buf({ ...good(), found: [{ ...row, id: 'M-001' }] }), buf({ ...good(), found: [row, row] }), buf({ ...good(), found: [{ ...row, name: ' ' }] }), buf({ ...good(), found: Array(2001).fill(row) })]) assert.ok(readResult(bad).error);
  const r = readResult(buf({ ...good(), found: [{ ...row, name: 'a\u0000b\u202e' + 'c'.repeat(500), type: 'Magic', sure: 'Certain', status: 'Live', owner: 'me', evidence: [{ where: 1 }, null], more: -1 }] }));
  assert.deepEqual([r.found[0].name.length, r.found[0].type, r.found[0].sure, r.found[0].evidence, r.found[0].more], [200, null, 'Possible', [], 0]);
  assert.deepEqual(draft(readResult(buf(good())).found[0]), { model_ref: 'AI-0123456789', name: 'OpenAI in bot', kind: 'Unsure', status: 'To confirm', model_type: 'Generative AI', vendor: 'OpenAI, gpt-4o' });
});

const ready = !!process.env.DATABASE_URL && !!process.env.JWT_SECRET;
test('over HTTP: download the script, look, pick, and never overwrite', { skip: ready ? false : 'needs DATABASE_URL and JWT_SECRET' }, async (t) => {
  const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');
  const { getPool } = require('../lib/db/pg');
  assert.equal((await dbReady()).ok, true);
  const pool = getPool(), srv = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true' });
  const a = await createTenant(pool, 'fia'), b = await createTenant(pool, 'fib');
  const as = (u) => async (method, url, body) => {
    const form = body instanceof FormData;
    const res = await fetch(`${srv.base}/api/model-inventory${url}`, { method, headers: { Authorization: `Bearer ${tokenFor(u)}`, ...(form ? {} : { 'Content-Type': 'application/json' }) }, body: form ? body : body && JSON.stringify(body) });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* a file */ }
    return { status: res.status, body: json, text };
  };
  const A = as(a), B = as(b);
  const send = (who, raw, picks) => { const f = new FormData(); f.set('file', new Blob([raw]), 'ai-finder-result.json'); if (picks) f.set('picks', typeof picks === 'string' ? picks : JSON.stringify(picks)); return who('POST', '/finder', f); };
  try {
    assert.equal((await fetch(`${srv.base}/api/model-inventory/finder/script`)).status, 401);
    assert.equal((await A('GET', '/finder/script')).text, fs.readFileSync(SCRIPT, 'utf8'));
    const { raw, json } = run(folder(t), ['--code', path.join(SAMPLE, 'code')]);
    const seen = await send(A, raw);
    assert.deepEqual([seen.status, seen.body.found.length, seen.body.found.every((f) => !f.model_id && !f.removed_before)], [200, json.found.length, true]);
    assert.equal((await A('GET', '')).body.models.length, 0, 'looking saves nothing');

    const [one, two] = json.found;
    for (const bad of ['[]', 'x', '["AI-0000000000"]', JSON.stringify([one.id, one.id])]) assert.equal((await send(A, raw, bad)).status, 400, bad);
    assert.equal((await send(A, Buffer.from('{}'))).status, 400);
    const add = await send(A, raw, [one.id, two.id]);
    assert.deepEqual([add.status, add.body], [201, { added: 2, already: 0 }]);
    const m = (await A('GET', '')).body.models.find((x) => x.model_ref === one.id);
    assert.deepEqual([m.name, m.status, m.kind, m.tier, m.owner], [one.name, 'To confirm', 'Unsure', 'Not scored', null]);
    const line = (await A('GET', `/models/${m.id}`)).body.events[0];
    assert.deepEqual([line.kind, line.detail.from, line.detail.evidence], ['added', 'AI finder', one.evidence]);

    // A person confirms it and gives it a name. The next scan leaves that alone.
    await A('PATCH', `/models/${m.id}`, { name: 'Reminder bot', status: 'Live', kind: 'Model' });
    assert.deepEqual((await send(A, raw, [one.id])).body, { added: 0, already: 1 });
    const kept = (await A('GET', `/models/${m.id}`)).body.model;
    assert.deepEqual([kept.name, kept.status, kept.kind], ['Reminder bot', 'Live', 'Model']);

    // One that was deleted as wrong is offered again, and says so.
    const wrong = (await A('GET', '')).body.models.find((x) => x.model_ref === two.id);
    assert.equal((await A('DELETE', `/models/${wrong.id}`)).status, 200);
    const again = (await send(A, raw)).body.found;
    assert.deepEqual([again.find((f) => f.id === two.id).removed_before, again.find((f) => f.id === one.id).model_id], [true, m.id]);

    assert.ok((await send(B, raw)).body.found.every((f) => !f.model_id && !f.removed_before), 'another company sees nothing of it');
    // Two people add the same line together: it is added once.
    const both = await Promise.all([send(B, raw, [one.id]), send(B, raw, [one.id])]);
    assert.deepEqual(both.map((r) => r.body.added).sort(), [0, 1]);
    assert.deepEqual((await A('GET', '/trust')).body.problems, []);
  } finally {
    await srv.stop(); await deleteTenant(pool, a.id); await deleteTenant(pool, b.id);
  }
});

// Titan: the bridge serves the business state chosen by the harness (PHASE),
// not the task number an agent writes. Same change for every system.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function ask(dir, n, q) {
  fs.writeFileSync(path.join(dir, 'q', `${String(n).padStart(2, '0')}.json`), JSON.stringify(q));
  const out = path.join(dir, 'q', `${String(n).padStart(2, '0')}.out.json`);
  for (let i = 0; i < 300 && !fs.existsSync(out); i++) await sleep(50);
  return fs.readFileSync(out, 'utf8').replace(/"audit_ref":"[^"]*"/g, '"audit_ref":"-"');
}
const results = {};
for (const sys of ['A', 'B', 'C']) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `bridge-${sys}-`));
  const p = spawn(process.execPath, ['bench/prometheus/bridge.js', `--system=${sys}`, `--dir=${dir}`], { stdio: 'ignore' });
  for (let i = 0; i < 400 && !fs.existsSync(path.join(dir, 'READY')); i++) await sleep(50);
  const tools = JSON.parse(fs.readFileSync(path.join(dir, 'READY'), 'utf8')).tools;
  const q = sys === 'A' ? { tool: 'list_tables', args: {} } : { tool: sys === 'B' ? 'enterprise_describe' : 'enterprise_context_packet', args: sys === 'B' ? {} : { task: 'supplier_delay_impact' } };
  const before7 = await ask(dir, 1, { task: 7, ...q }); // agent claims task 7 too early
  const before1 = await ask(dir, 2, { task: 1, ...q });
  fs.writeFileSync(path.join(dir, 'PHASE'), '7');
  const after1 = await ask(dir, 3, { task: 1, ...q }); // agent forgets to tag task 7
  fs.writeFileSync(path.join(dir, 'STOP'), '1'); p.kill();
  const log = fs.readFileSync(path.join(dir, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.strictEqual(before7, before1, `${sys}: an early "task 7" tag does not reveal the change`);
  assert.deepStrictEqual(log.map((l) => l.phase), ['0', '0', '7'], `${sys}: phase recorded per call`);
  assert.notStrictEqual(after1, before1, `${sys}: after the harness switches phase, the same call sees the newer export`);
  results[sys] = { tool: q.tool, changed_after_phase: true };
}
console.log(JSON.stringify(results));
console.log('bridge phase: tag-independence checks passed for A, B, C');

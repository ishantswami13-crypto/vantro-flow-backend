#!/usr/bin/env node
// FILE: bench/prometheus/bridge.js
// Operation Nexus: lets an AGENT (a real model in a separate session) use the
// frozen-set systems of experiment.js through a file queue, so the same model
// can be compared on System A (read-only SQL over the raw exports), B (Starlane
// primitives) and C (Starlane context packets). The bridge decides nothing:
// it executes the call it is given and logs size and time.
//
//   node bench/prometheus/bridge.js --system=A|B|C --dir=/tmp/benchrun/A [--size=1k]
//   request  <dir>/q/NN.json      {task: 1..7, tool, args}  |  {task, list: true}
//   response <dir>/q/NN.out.json
//   log      <dir>/calls.jsonl    (one line per call: task, tool, chars, ms, ok)
//
// Task 7 (a newer supply export) is served from the revised exports once the
// harness switches PHASE (see below); before Titan the agent's own task tag
// chose the snapshot, which let one agent never see the change. Synthetic frozen data only.
const fs = require('fs');
const path = require('path');
const { loadFrozen, revision, systemA, systemB } = require('./experiment');

const arg = (k, d) => { const a = process.argv.find((x) => x.startsWith(`--${k}=`)); return a ? a.split('=')[1] : d; };
const COMPACT = process.argv.includes('--compact'); // Titan: lossless compact results (lib/intelligence/compact.js)
const SYS = arg('system'); const DIR = arg('dir'); const SIZE = arg('size', '1k');
if (!['A', 'B', 'C'].includes(SYS) || !DIR) { console.error('usage: --system=A|B|C --dir=...'); process.exit(2); }
const { e } = loadFrozen(SIZE);
const rev = revision(e);
const C_TOOLS = new Set(['enterprise_context_packet', 'enterprise_get_evidence', 'read_notes']);
const mk = (snapshot) => {
  const s = SYS === 'A' ? systemA(e, snapshot) : systemB(e, snapshot);
  if (SYS !== 'C') return s;
  return { tools: s.tools.filter((t) => C_TOOLS.has(t.name)), exec: (n, a) => (C_TOOLS.has(n) ? s.exec(n, a) : { ok: false, error: 'unknown tool' }) };
};
const sys0 = mk(null); const sys7 = mk(rev.snapshot);
fs.mkdirSync(path.join(DIR, 'q'), { recursive: true });
fs.writeFileSync(path.join(DIR, 'READY'), JSON.stringify({ system: SYS, tools: sys0.tools.map((t) => t.name) }));
for (;;) {
  for (const f of fs.readdirSync(path.join(DIR, 'q')).filter((x) => /^\d+\.json$/.test(x)).sort()) {
    const out = path.join(DIR, 'q', f.replace('.json', '.out.json'));
    if (fs.existsSync(out)) continue;
    let q; try { q = JSON.parse(fs.readFileSync(path.join(DIR, 'q', f), 'utf8')); } catch { fs.writeFileSync(out, JSON.stringify({ ok: false, error: 'request is not valid JSON' })); continue; }
    // Titan methodology fix: the business state is chosen by the HARNESS, not
    // by the agent. Until the orchestrator writes <dir>/PHASE = "7" (after the
    // agent has submitted tasks 1-6), every call sees the original exports;
    // afterwards every call sees the newer export, whatever task number the
    // agent writes. All three systems receive the same change at the same
    // point. The agent's task field is kept for logging only.
    // The switch also happens automatically, for every system alike, once the
    // agent has written its answers to tasks 1-6 (answers-1-6.json).
    const phase = fs.existsSync(path.join(DIR, 'PHASE')) ? fs.readFileSync(path.join(DIR, 'PHASE'), 'utf8').trim() : fs.existsSync(path.join(DIR, 'answers-1-6.json')) ? '7' : '0';
    const s = phase === '7' ? sys7 : sys0;
    const t0 = Date.now();
    let r;
    try { r = q.list ? { ok: true, tools: s.tools } : s.exec(String(q.tool), q.args || {}); } catch (err) { r = { ok: false, error: String(err.message).slice(0, 200) }; }
    const body = JSON.stringify(COMPACT && r && r.ok !== false && !q.list ? require('../../lib/intelligence/compact').compact(r) : r);
    fs.writeFileSync(out, body);
    fs.appendFileSync(path.join(DIR, 'calls.jsonl'), `${JSON.stringify({ n: f, task: q.task, phase, tool: q.list ? '(list)' : q.tool, chars: body.length, ms: Date.now() - t0, ok: r.ok !== false })}\n`);
  }
  fs.existsSync(path.join(DIR, 'STOP')) && process.exit(0);
  require('child_process').execSync('sleep 0.1');
}

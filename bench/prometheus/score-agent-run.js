#!/usr/bin/env node
// Scores an agent session run through bridge.js against the frozen truth,
// with the same score() and untraceable() rules as experiment.js.
//   node bench/prometheus/score-agent-run.js /tmp/benchrun/A [/tmp/benchrun/B ...]
const fs = require('fs');
const path = require('path');
const { loadFrozen, revision, tasksFor, score } = require('./experiment');
const { e, truth } = loadFrozen('1k');
const tasks = tasksFor(e, truth, revision(e));
const allNames = [...new Set(e.truth.canonical.orders.map((o) => o.customer))];
const amounts = (text) => (String(text).match(/\d[\d,]*(?:\.\d{1,2})?/g) || []).map((s) => Number(s.replace(/,/g, ''))).filter((n) => Number.isFinite(n));
const out = {};
for (const dir of process.argv.slice(2)) {
  const ans = JSON.parse(fs.readFileSync(path.join(dir, 'answers.json'), 'utf8'));
  const calls = fs.readFileSync(path.join(dir, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const toolText = fs.readdirSync(path.join(dir, 'q')).filter((f) => f.endsWith('.out.json')).map((f) => fs.readFileSync(path.join(dir, 'q', f), 'utf8')).join('\n');
  const seen = new Set(amounts(toolText).map((n) => n.toFixed(2)));
  const per = tasks.map((t) => {
    const a = ans[String(t.id)] || '';
    const s = score(t, a, allNames);
    s.untraced_amounts = amounts(a).filter((n) => n >= 1000 && !seen.has(n.toFixed(2)) && !(n >= 1900 && n <= 2100 && Number.isInteger(n))).length;
    return s;
  });
  out[path.basename(dir)] = { correct: per.filter((p) => p.correct).length, of: per.length, calls: calls.length, result_chars: calls.reduce((x, c) => x + c.chars, 0), per_task: per };
}
console.log(JSON.stringify(out, null, 1));

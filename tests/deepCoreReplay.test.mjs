// Supplier-delay replay on a customer's own exports (scripts/deep-core/replay.js):
// questions first, answers kept between runs, then the same answer the
// Kestrel demo gives. SYNTHETIC files only; pure, no network.
// Run: node tests/deepCoreReplay.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { replay } = require('../scripts/deep-core/replay');

const ROOT = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
const KESTREL = path.join(ROOT, 'bench/deep-core/datasets/kestrel-cells');
let passed = 0;
function check(name, fn) { fn(); passed += 1; console.log(`ok ${name}`); }

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-'));
for (const f of fs.readdirSync(KESTREL).filter((x) => x.endsWith('.csv'))) fs.copyFileSync(path.join(KESTREL, f), path.join(dir, f));
const man = JSON.parse(fs.readFileSync(path.join(KESTREL, 'manifest.json'), 'utf8'));
const args = [dir, '--as-of', '2026-12-10', '--currency', 'TWD', '--delay', 'PO-26-2611=2027-01-15', '--build', 'CELL-MT6=21', '--build', 'CELL-CL3=14', '--build', 'STN-VIS=7'];

try {
  check('first run asks, writes questions.md and an answers template, runs nothing', () => {
    const r = replay(args);
    assert.equal(r.status, 'QUESTIONS');
    assert.equal(r.exitCode, 2);
    assert.ok(r.questions.length >= 1);
    const t = JSON.parse(fs.readFileSync(r.answersFile, 'utf8'));
    for (const q of r.questions) assert.equal(t.answers[q.id].decision, '', 'no answer is pre-filled');
    assert.ok(fs.existsSync(path.join(dir, 'starlane-replay/questions.md')));
    assert.ok(!fs.existsSync(path.join(dir, 'starlane-replay/replay-summary.md')));
  });
  check('a blank or unknown decision is not taken as an answer', () => {
    const f = path.join(dir, 'starlane-replay/answers.json');
    const t = JSON.parse(fs.readFileSync(f, 'utf8'));
    const first = Object.keys(t.answers)[0];
    t.answers[first].decision = 'yes please';
    fs.writeFileSync(f, JSON.stringify(t));
    assert.equal(replay(args).status, 'QUESTIONS');
  });
  check('answered: same at-risk orders and value as the Kestrel demo (NT$10,210,000)', () => {
    const f = path.join(dir, 'starlane-replay/answers.json');
    const t = JSON.parse(fs.readFileSync(f, 'utf8'));
    for (const id of Object.keys(t.answers)) t.answers[id].decision = (man.answers[id] || { decision: 'CONFIRM' }).decision;
    fs.writeFileSync(f, JSON.stringify(t));
    const r = replay(args);
    assert.equal(r.status, 'DONE', r.error || '');
    const fnd = r.result.findings.find((x) => x.type === 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY');
    assert.deepEqual([...fnd.affected.orders].sort(), ['SO-26-7001', 'SO-26-7002']);
    assert.equal(fnd.money.amount, 10210000);
    const md = fs.readFileSync(path.join(dir, 'starlane-replay/replay-summary.md'), 'utf8');
    assert.match(md, /TWD 10,210,000/);
    assert.match(md, /PLACEHOLDER/, 'default contract terms are labelled');
    assert.match(md, /0 messages sent/);
  });
  check('a PO that is not in the file is an error, never a silent no-op', () => {
    const r = replay([...args.slice(0, 5), '--delay', 'PO-NOPE=2027-01-15']);
    assert.equal(r.status, 'ERROR');
    assert.match(r.error, /PO-NOPE/);
  });
  check('a later export works the same as a stated delay', () => {
    const r = replay([dir, '--as-of', '2026-12-10', '--currency', 'TWD', '--later', path.join(KESTREL, 'later/3-kestrel-open-po.csv'), '--later-day', '2026-12-11', '--build', 'CELL-MT6=21', '--build', 'CELL-CL3=14', '--build', 'STN-VIS=7']);
    assert.equal(r.status, 'DONE');
    assert.equal(r.result.findings.find((x) => x.type === 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY').money.amount, 10210000);
  });
  check('bad arguments are refused with a usage message', () => {
    assert.throws(() => replay([dir, '--delay', 'X=2027-01-01']), /--as-of/);
    assert.throws(() => replay([dir, '--as-of', '2026-12-10']), /what changed/);
    assert.throws(() => replay([dir, '--as-of', '2026-12-10', '--delay', 'X=15/01/2027']), /PO=YYYY-MM-DD/);
  });
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log(`\n${passed} passed`);

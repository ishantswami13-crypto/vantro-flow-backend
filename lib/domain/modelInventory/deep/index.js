'use strict';
// lib/domain/modelInventory/deep/index.js — the deep tests by name, and a
// way to run one without holding up the server: in a thread of its own, with a
// time limit, and never more than two at once.

const path = require('path');
const { Worker } = require('worker_threads');

const TESTS = {
  replay: { title: 'Score replay', asks: 'Does the live system give the score that the approved scorecard gives?', paragraphs: '29, 35 and 40', file: 'replay.js', single: 'live' },
  'weak-spots': { title: 'Weak spots', asks: 'Where did the bad loans come from, and which groups do worse than their score says?', paragraphs: '16, 29, 36 and 49(6)', file: 'weakSpots.js', single: 'live' },
  retest: { title: 'Same cases, sent again', asks: 'Did the model change between two runs of the same cases?', paragraphs: '43, 46 and 47', file: 'retest.js', single: null },
  provisions: { title: 'Defaults against provisions', asks: 'Were defaults higher than the PD used for provisions?', paragraphs: '14, 16, 29 and 36', file: 'provisions.js', single: 'grades' },
  answers: { title: 'Marked answers', asks: 'How many answers of a chat tool were wrong or made up, when a person marked them?', paragraphs: '29, 43 and 49(2)', file: 'answers.js', single: 'live' },
  values: { title: 'Values against the truth', asks: 'How far are values that a model estimates or reads from the true ones: a house price, the purity of gold, an income, a line of a bank statement?', paragraphs: '29, 36 and 43', file: 'values.js', single: 'live' },
};
const LIMIT_MS = 120_000, MOST = 2;
let running = 0;

/** Buffers in the order they were chosen → what the module takes. */
const filesFor = (kind, buffers) => (TESTS[kind].single ? { [TESTS[kind].single]: buffers[0] } : { runs: buffers });

/** action: look, run or affected. Always resolves; { error, busy? } when it cannot be done. */
function work(kind, action, buffers, options) {
  if (running >= MOST) return Promise.resolve({ error: 'Two tests are running already. Try again in a minute.', busy: true });
  running++;
  return new Promise((resolve) => {
    let done = false;
    const w = new Worker(path.join(__dirname, 'worker.js'), { workerData: { file: TESTS[kind].file, action, files: filesFor(kind, buffers), options }, env: {}, resourceLimits: { maxOldGenerationSizeMb: 1536 } });
    const end = (out) => { if (done) return; done = true; running--; clearTimeout(timer); w.terminate(); resolve(out); };
    const timer = setTimeout(() => end({ error: 'This test took longer than 2 minutes and was stopped. Use fewer rows or fewer columns.' }), LIMIT_MS);
    w.once('message', end);
    // Nothing from the file may reach the log, so only the kind of error is written.
    w.once('error', (e) => { console.error('[deep-test]', kind, action, e.code || e.name); end({ error: e.code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'The file is too large for this server. Split it by period.' : 'This test could not read the file. Check the columns you chose.' }); });
    w.once('exit', () => end({ error: 'This test stopped before it was done. Try again.' }));
  });
}
const findingsOf = (kind, test, model) => require(`./${TESTS[kind].file}`).findings(test, model);

module.exports = { TESTS, work, findingsOf };

'use strict';
// lib/domain/modelInventory/switchPlan.js — the switch-off plan: for every live
// model, who may stop it, the steps, what takes over and whether anyone has
// tried. RBI guidance, paragraphs 41, 50(ii) and 56(ii). Halvor keeps the plan
// and the record. The lender's own team turns the model off. Pure functions.

const { openPdf, day, INK, SOFT, BLOOD, BAD, L } = require('./pdfKit');
const { isLive } = require('./logic');

const ORDER = { High: 0, Medium: 1, Low: 2 };
const MAX_STEPS = 20;

/** The typed steps, one on a line. A number that was typed in front goes, since the list has its own. */
const readSteps = (text) => String(text || '').split('\n').map((s) => s.trim().replace(/^\d{1,2}[.)]\s+/, '')).filter(Boolean);

/**
 * One row per live model, the highest risk first.
 * `last`: Map of model id to its latest switch-off test { result, on, minutes }.
 */
function planRows(models, last) {
  return models.filter((m) => m.kind !== 'Rule' && isLive(m)).map((m) => {
    const c = m.claims?.switch_off || null, d = c?.detail || {}, steps = readSteps(d.steps), test = last.get(m.id) || null;
    const late = m.attention.includes('Switch-off test overdue');
    return {
      id: m.id, name: m.name, model_ref: m.model_ref, tier: m.tier, off: !!m.switch,
      who: m.switch_off_by || null, stand_in: d.stand_in || null, reach: d.reach || null, takes_over: m.fallback || null, run_by: m.claims?.fallback?.detail?.run_by || null,
      steps, target_minutes: d.target_minutes ? Number(d.target_minutes) : null, back_on: d.back_on || null,
      written: c && { by: c.said_by, at: c.created_at }, test, late,
      open: [!m.switch_off_by && 'Nobody is named to switch it off', m.switch_off_by && !d.stand_in && 'Nobody stands in when that person is away', !m.fallback && 'What takes over is not written down', !steps.length && 'The steps are not written down',
        !test ? 'Never tried' : test.result !== 'Pass' ? 'The last test was not passed' : late && 'The next test is overdue'].filter(Boolean),
    };
  }).sort((a, b) => (ORDER[a.tier] ?? 3) - (ORDER[b.tier] ?? 3) || a.model_ref.localeCompare(b.model_ref));
}

const counts = (rows) => ({
  live: rows.length, named: rows.filter((r) => r.who).length, takes_over: rows.filter((r) => r.takes_over).length,
  steps: rows.filter((r) => r.steps.length).length, passed: rows.filter((r) => r.test?.result === 'Pass' && !r.late).length,
});

const WORD = { Pass: 'Passed', Partly: 'Partly passed', Fail: 'Not passed' };
const tested = (r) => (r.test ? `${WORD[r.test.result]}, ${day(r.test.on)}${r.test.minutes === null ? '' : `, ${r.test.minutes} min`}${r.late ? '. The next one is overdue' : ''}` : 'Never tried');

function planPdf({ organisation, today, rows, demo }) {
  const { at, write, para, h2, table, finish } = openPdf({ title: `Switch-off plan, ${organisation}`, organisation });
  write(organisation, L, at.y, { size: 10, color: SOFT }); at.y += 24;
  para('Switch-off plan', { f: 'serif', size: 32, color: BLOOD, after: 4 });
  para(`For each live model: who may stop it, what takes over, and whether anyone has tried. As of ${day(today)}.${demo ? ' This lender is made up.' : ''}`, { color: SOFT, size: 10, after: 14 });
  const red = (missing) => (missing ? BAD : INK);
  table([
    { h: 'Model', w: 2.6, f: 'bold', get: (r) => `${r.name}\n${r.model_ref}, ${r.tier}` },
    { h: 'Who may stop it', w: 2, get: (r) => (r.who ? `${r.who}${r.stand_in ? `, or ${r.stand_in}` : '. No stand-in named'}` : 'Nobody named'), color: (r) => red(!r.who) },
    { h: 'What takes over', w: 2.6, get: (r) => r.takes_over || 'Not written down', color: (r) => red(!r.takes_over) },
    { h: 'Target', w: 0.9, get: (r) => (r.target_minutes ? `${r.target_minutes} min` : 'None') },
    { h: 'Last test', w: 2, get: tested, color: (r) => red(r.test?.result !== 'Pass' || r.late) },
  ], rows, 'No model is live yet.');
  if (rows.length) h2('The steps', 'Written so that someone on duty who has never done it can follow them at night.');
  for (const r of rows) {
    para(`${r.name} (${r.model_ref})`, { f: 'bold', size: 10, after: 3 });
    if (!r.steps.length) para('The steps are not written down.', { color: BAD, after: 12 });
    r.steps.forEach((s, i) => para(`${i + 1}.  ${s}`, { after: i === r.steps.length - 1 ? 4 : 2 }));
    if (r.steps.length) para([r.reach && `To reach them: ${r.reach.replace(/[.\s]+$/, '')}.`, r.run_by && `Work by hand is run by: ${r.run_by}.`, r.back_on && `To start it again: ${r.back_on}`].filter(Boolean).join(' ') || ' ', { size: 8.5, color: SOFT, after: 12 });
  }
  para('The switches are in your own systems, and your own people use them. Halvor keeps this plan and the record of each test. It does not turn a model off by itself. The RBI guidance gives no number of minutes or months, so the targets are yours.', { size: 8.5, color: SOFT });
  return finish(`${organisation}. Switch-off plan of ${day(today)}. Prepared in Halvor.`);
}

module.exports = { readSteps, planRows, counts, planPdf, MAX_STEPS };

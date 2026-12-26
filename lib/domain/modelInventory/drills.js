'use strict';
// lib/domain/modelInventory/drills.js — a switch-off drill: start the clock,
// write down what happens, stop it, answer three questions. Paragraph 50(ii)
// of the RBI guidance asks for the switch-off to be tested. Halvor times and
// records; the people in the room switch the model off. Pure functions.

const PLACES = ['Test system', 'Live system'];
const STEPS = ['Note', 'Stopped', 'Finished', 'Cancelled'];

const minutesBetween = (a, b) => Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 6000) / 10);

/**
 * Pass: it stopped, nothing calls it, the fallback worked, and it was in time.
 * Fail: it did not stop. Partly: anything in between. The target is the
 * lender's own; the RBI gives none.
 */
function resultOf({ stopped, nothing_calls: quiet, fallback_worked: fallback }, minutes, target) {
  if (!stopped) return 'Fail';
  return quiet && fallback && (!target || minutes <= target) ? 'Pass' : 'Partly';
}

/** One drill with its steps in time order → the same, with where it stands. */
function settle(row) {
  const steps = row.steps || [], find = (k) => steps.find((s) => s.kind === k) || null;
  const stop = find('Stopped'), end = find('Finished'), off = find('Cancelled');
  return {
    ...row, steps: steps.map((s) => ({ ...s, minute: minutesBetween(row.created_at, s.created_at) })),
    state: off ? 'Cancelled' : end ? 'Finished' : stop ? 'Stopped' : 'Running',
    stopped_at: stop?.created_at || null, minutes: stop ? minutesBetween(row.created_at, stop.created_at) : null, result: end?.result || null,
  };
}

/** What the switch-off test that follows from a drill says about how it was run. */
const howOf = (d) => `A drill timed in Halvor, on the ${d.place.toLowerCase()}.${d.target_minutes ? ` Target: ${d.target_minutes} min.` : ''}`;

module.exports = { PLACES, STEPS, minutesBetween, resultOf, settle, howOf };

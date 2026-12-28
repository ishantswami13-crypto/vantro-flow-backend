'use strict';
// lib/domain/modelInventory/limitDecisions.js — what the company decided about
// a limit that is passed, and whether that decision still stands today. Halvor
// never decides that a limit may be passed. Pure functions.

const { day } = require('./pdfKit');

const DECISIONS = ['Bring it back', 'Accept it until then'];
const pct = (v) => `${Math.round(v * 1000) / 10}%`;
const end = (t) => (/[.!?]$/.test(String(t).trim()) ? String(t).trim() : `${String(t).trim()}.`);

/** Each limit with its newest decision. `rows` come newest first. state: Stands, Late (its day has passed) or Worse (the share has grown since). */
function withDecisions(limits, rows, today) {
  return limits.map((l) => {
    const d = l.over && rows.find((r) => r.limit_key === l.key && (r.vendor || null) === (l.vendor || null));
    if (!d) return l;
    return { ...l, decision: { ...d, state: d.due_on < today ? 'Late' : l.now > d.was_now + 1e-9 ? 'Worse' : 'Stands' } };
  });
}
/** A passed limit that somebody still has to decide about. */
const undecided = (l) => l.over && l.decision?.state !== 'Stands';

/** The decision in words, for a report. */
function sayDecision(l) {
  const d = l.decision;
  if (!d) return 'No decision about this is on record.';
  return `${d.decision === DECISIONS[0] ? 'To be brought back under the limit' : 'Accepted for now'}, by ${day(d.due_on)}. ${end(d.plan)} ${d.owner} answers for it. Decided by ${d.decided_by} on ${day(d.decided_on)}${d.minute_no ? `, minute ${d.minute_no}` : ''}.${d.state === 'Late' ? ' That day has passed, and it is still over the limit.' : d.state === 'Worse' ? ` It was ${pct(d.was_now)} then, and has grown to ${pct(l.now)}.` : ''}`;
}

module.exports = { DECISIONS, withDecisions, undecided, sayDecision };

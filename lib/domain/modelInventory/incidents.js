'use strict';
// lib/domain/modelInventory/incidents.js — what went wrong with a model, from
// the day it was noticed to the day it was closed. The RBI guidance asks for a
// review of incidents and near misses (paragraphs 56 to 59) and for a way to
// handle complaints about models (paragraph 24). Pure functions.

const { day } = require('./pdfKit');

const KINDS = ['Stopped working', 'Wrong results', 'Misuse or attack', 'Customer complaint', 'Near miss'];
const STEPS = ['Update', 'Escalated', 'Stopped', 'Closed', 'Money', 'Answered', 'Ombudsman', 'Mistake'];
/** What the customer was told, and what the Ombudsman said, in one word each. */
const REPLIES = ['Agreed in full', 'Agreed in part', 'Not agreed'], RULINGS = ['Still waiting', 'We answered them', 'For the customer', 'For us', 'Settled between us'];
/** These can still be added when an incident is closed: the loss and the answer to the customer often come later. */
const AFTER = ['Money', 'Answered', 'Ombudsman', 'Mistake'];
const LOSS_TYPES = ['Fraud from inside', 'Fraud from outside', 'Employment and safety at work', 'Clients, products and business practice', 'Damage to property', 'Systems that failed', 'Execution, delivery and process'];
const rupees = (n) => `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
// Where a finding that follows from one says it came from.
const SOURCE = { 'Customer complaint': 'Complaint', 'Near miss': 'Near miss' };
const sourceOf = (kind) => SOURCE[kind] || 'Incident';

/** One incident with its steps in time order → the same, with where it stands now. */
function settle(row) {
  const steps = row.steps || [], stopped = steps.find((s) => s.kind === 'Stopped') || null, closed = steps.find((s) => s.kind === 'Closed') || null, mistake = steps.find((s) => s.kind === 'Mistake') || null;
  // The newest figure counts: each one is the whole loss so far, not one more part of it.
  const money = steps.filter((s) => s.kind === 'Money'), amount = (k) => money.at(-1)?.[k] ?? null, latest = (k) => money.filter((s) => s[k] !== null && s[k] !== undefined).at(-1)?.[k] ?? null, replies = steps.filter((s) => s.kind === 'Answered'), answered = replies[0] || null;
  // News without a case number or a date does not take back the ones that were given before.
  const cases = steps.filter((s) => s.kind === 'Ombudsman'), last = cases.at(-1), open = last && (last.outcome || 'Still waiting') === 'Still waiting';
  const ombudsman = last ? { ...last, reference: last.reference || cases.filter((s) => s.reference).at(-1)?.reference || null, due_on: last.due_on || (open ? cases.slice(cases.findLastIndex((s) => s.outcome && s.outcome !== 'Still waiting') + 1).filter((s) => s.due_on).at(-1)?.due_on : null) || null } : null;
  const counted = [row, ...steps].filter((x) => x.customers !== null && x.customers !== undefined);
  // How serious it is may change while it goes on. The first answer stays in view.
  const graded = steps.filter((s) => s.severity), severity = graded.at(-1)?.severity || row.severity;
  return { ...row, severity, severity_first: severity === row.severity ? null : row.severity, escalated: steps.filter((s) => s.kind === 'Escalated'), steps, mistake, loss: amount('loss'), recovered: amount('recovered'), loss_type: latest('loss_type'), risk_ref: latest('risk_ref'), from_insurer: amount('from_insurer'), answered_on: answered?.step_on || null, answer: replies.at(-1)?.note || null, reply: replies.at(-1)?.outcome || null, replies: replies.length, ombudsman, last_answered_on: replies.at(-1)?.step_on || null, state: mistake ? 'Mistake' : closed ? 'Closed' : stopped ? 'Stopped' : 'Open', stopped_on: stopped?.step_on || null, closed_on: closed?.step_on || null, customers_now: counted.length ? counted[counted.length - 1].customers : null };
}

const people = (n) => (n === null ? 'Customers affected: not known.' : n === 0 ? 'No customer was affected.' : `${n.toLocaleString('en-IN')} ${n === 1 ? 'customer' : 'customers'} affected.`);

/** What happened and what came of it, in words for a report. */
function inWords(i) {
  if (i.mistake) return `Entered by mistake, and not counted. ${i.mistake.done_by} said why on ${day(i.mistake.step_on)}: ${i.mistake.note}`;
  const c = i.steps.find((s) => s.kind === 'Closed');
  const was = Math.max(-1, ...[i, ...i.steps].map((x) => x.customers ?? -1)), more = i.customers_now !== null && was > i.customers_now ? ` It was ${was.toLocaleString('en-IN')} before.` : '';
  const graded = i.severity_first ? ` First written down as ${i.severity_first}, now ${i.severity}.` : '', told = (i.escalated || []).map((s) => ` ${s.told} was told on ${day(s.step_on)}${s.step_at ? ` at ${s.step_at}` : ''}.`).join('');
  const cost = i.loss === null || i.loss === undefined ? '' : ` Loss: ${rupees(i.loss)}${i.recovered ? `, of which ${rupees(i.recovered)} came back${i.from_insurer ? ` (${rupees(i.from_insurer)} from the insurer)` : ''}` : ''}${i.loss_type ? ` (${i.loss_type.toLowerCase()})` : ''}.${i.risk_ref ? ` In the operational risk register: ${i.risk_ref}.` : ''}`;
  const reply = i.kind !== 'Customer complaint' ? '' : `${i.complaint_no ? ` Complaint ${i.complaint_no}.` : ''}${i.answered_on ? ` The customer was answered on ${day(i.answered_on)}${i.replies > 1 ? `, and ${i.replies} times in all. The last answer` : ''}${i.reply ? ` (${i.reply.toLowerCase()})` : ''}: ${i.answer}` : i.reply_due_on ? ` An answer is due by ${day(i.reply_due_on)}.` : ''}${i.ombudsman ? ` With the Ombudsman${i.ombudsman.reference ? `, case ${i.ombudsman.reference}` : ''}: ${(i.ombudsman.outcome || 'still waiting').toLowerCase()}. ${i.ombudsman.note}` : ''}`;
  return `${i.model_version ? `Version ${i.model_version} was in use. ` : ''}${people(i.customers_now)}${more}${graded}${told}${cost}${reply}${c ? ` Cause: ${c.cause} Put right: ${c.put_right}` : i.state === 'Stopped' ? ' It has stopped, and the cause is not written down yet.' : ' Still going on.'}`;
}

/** Every incident that is not closed, the High ones first, then the oldest. */
const RANK = { High: 0, Medium: 1, Low: 2 };
const openIncidents = (models) => models.flatMap((m) => (m.life?.incidents || []).filter((x) => x.state !== 'Closed' && x.state !== 'Mistake').map((x) => ({ m, x })))
  .sort((a, b) => (RANK[a.x.severity] ?? 3) - (RANK[b.x.severity] ?? 3) || a.x.noticed_on.localeCompare(b.x.noticed_on));
/** One of them in a few words, for a front page. */
function sayOpen(m, x, today) {
  const days = Math.round((Date.parse(today) - Date.parse(x.noticed_on)) / 86400000), c = x.customers_now;
  return `${m.name}, ${x.severity || 'no severity given'}, ${x.kind.toLowerCase()}, ${c === null ? 'customers affected not known' : c === 0 ? 'no customer affected' : `${c.toLocaleString('en-IN')} ${c === 1 ? 'customer' : 'customers'} affected`}, open for ${days} ${days === 1 ? 'day' : 'days'}`;
}

module.exports = { REPLIES, RULINGS, AFTER, LOSS_TYPES, rupees, KINDS, STEPS, sourceOf, settle, inWords, openIncidents, sayOpen };

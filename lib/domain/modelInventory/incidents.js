'use strict';
// lib/domain/modelInventory/incidents.js — what went wrong with a model, from
// the day it was noticed to the day it was closed. The RBI guidance asks for a
// review of incidents and near misses (paragraphs 56 to 59) and for a way to
// handle complaints about models (paragraph 24). Pure functions.

const KINDS = ['Stopped working', 'Wrong results', 'Misuse or attack', 'Customer complaint', 'Near miss'];
const STEPS = ['Update', 'Stopped', 'Closed'];
// Where a finding that follows from one says it came from.
const SOURCE = { 'Customer complaint': 'Complaint', 'Near miss': 'Near miss' };
const sourceOf = (kind) => SOURCE[kind] || 'Incident';

/** One incident with its steps in time order → the same, with where it stands now. */
function settle(row) {
  const steps = row.steps || [], stopped = steps.find((s) => s.kind === 'Stopped') || null, closed = steps.find((s) => s.kind === 'Closed') || null;
  const counted = [row, ...steps].filter((x) => x.customers !== null && x.customers !== undefined);
  return { ...row, steps, state: closed ? 'Closed' : stopped ? 'Stopped' : 'Open', stopped_on: stopped?.step_on || null, closed_on: closed?.step_on || null, customers_now: counted.length ? counted[counted.length - 1].customers : null };
}

const people = (n) => (n === null ? 'Customers affected: not known.' : n === 0 ? 'No customer was affected.' : `${n.toLocaleString('en-IN')} ${n === 1 ? 'customer' : 'customers'} affected.`);

/** What happened and what came of it, in words for a report. */
function inWords(i) {
  const c = i.steps.find((s) => s.kind === 'Closed');
  const was = Math.max(-1, ...[i, ...i.steps].map((x) => x.customers ?? -1)), more = i.customers_now !== null && was > i.customers_now ? ` It was ${was.toLocaleString('en-IN')} before.` : '';
  return `${people(i.customers_now)}${more}${c ? ` Cause: ${c.cause} Put right: ${c.put_right}` : i.state === 'Stopped' ? ' It has stopped, and the cause is not written down yet.' : ' Still going on.'}`;
}

/** Every incident that is not closed, the High ones first, then the oldest. */
const RANK = { High: 0, Medium: 1, Low: 2 };
const openIncidents = (models) => models.flatMap((m) => (m.life?.incidents || []).filter((x) => x.state !== 'Closed').map((x) => ({ m, x })))
  .sort((a, b) => (RANK[a.x.severity] ?? 3) - (RANK[b.x.severity] ?? 3) || a.x.noticed_on.localeCompare(b.x.noticed_on));
/** One of them in a few words, for a front page. */
function sayOpen(m, x, today) {
  const days = Math.round((Date.parse(today) - Date.parse(x.noticed_on)) / 86400000), c = x.customers_now;
  return `${m.name}, ${x.severity || 'no severity given'}, ${x.kind.toLowerCase()}, ${c === null ? 'customers affected not known' : c === 0 ? 'no customer affected' : `${c.toLocaleString('en-IN')} ${c === 1 ? 'customer' : 'customers'} affected`}, open for ${days} ${days === 1 ? 'day' : 'days'}`;
}

module.exports = { KINDS, STEPS, sourceOf, settle, inWords, openIncidents, sayOpen };

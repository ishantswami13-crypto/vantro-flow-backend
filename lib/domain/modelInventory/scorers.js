'use strict';
// lib/domain/modelInventory/scorers.js — whose sign-ins stand behind the scores
// a model has now. Saving the same points again makes nobody the scorer, so the
// person who chose them cannot pass that on and then approve their own work.

const { FACTORS } = require('./catalog');

const ALL = FACTORS.map((f) => f.name);
/** The points one line of history set. A line that does not say counts for all of them. */
function touched({ detail }) {
  if (Array.isArray(detail?.points)) return detail.points.map(([name]) => name);
  const [was, now] = detail?.changes?.scores || [];
  return Array.isArray(was) && Array.isArray(now) ? ALL.filter((_, i) => was[i] !== now[i]) : ALL;
}
const scoring = (e) => e.kind === 'scored' || (e.kind === 'imported' && (!e.detail?.changes || 'scores' in e.detail.changes));

/** Scoring lines of one model in time order → the accounts behind its points, each once. null where a line has no account. */
function scorersOf(events) {
  const by = new Map();
  for (const e of events) if (scoring(e)) for (const name of touched(e)) by.set(name, e.account_email || null);
  return [...new Set(by.values())];
}

const same = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
/** Is `account` one of them? null when nobody matches but the record does not name everyone. */
const among = (accounts, account) => (!account || !accounts.length ? null : accounts.some((x) => same(x, account)) ? true : accounts.some((x) => !x) ? null : false);

module.exports = { scorersOf, among };

'use strict';
// lib/domain/modelInventory/inspector.js — what an inspector will ask about,
// found in the record itself: approvals with one sign-in behind them, times the
// two-person rule was off, dates typed long after the day, files taken back,
// and records closed the day they were opened. None of these is a fault by
// itself. Halvor lists them so that the lender has an answer ready. Pure functions.

const { day } = require('./pdfKit');
const { todayIST } = require('./logic');
const { scorersOf, among } = require('./scorers');

const LATE_DAYS = 30;
const on = (at) => (at ? todayIST(new Date(at)) : null);
const ms = (at) => new Date(at).getTime();
const clock = (at) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(at));
const apart = (date, at) => Math.round((Date.parse(on(at)) - Date.parse(date)) / 864e5);
const same = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

/** The sign-ins that gave the scores a decision was about. Empty when the history does not say. */
const scorersAt = (decision, events) => scorersOf(events.filter((e) => e.model_id === decision.model_id && ms(e.created_at) <= ms(decision.created_at)));
/** One approval of a tier: did two sign-ins stand behind it? Decided from the sign-ins, never from how the rule is set now. */
function tierApproval(decision, events) {
  if (decision.action === 'Imported') return 'file';
  const same = among(scorersAt(decision, events), decision.account_email);
  return same === null ? 'unknown' : same ? 'same' : 'two';
}

/** When a second person did not have to approve: [{ from, to }]. No `from`: since the inventory was started. No `to`: still so. */
function ruleOff(events, now) {
  const out = [];
  let open = { from: null, to: null };
  for (const e of events) {
    if (e.kind !== 'team') continue;
    if (e.detail?.did === 'second person rule on' && open) { out.push({ ...open, to: e.created_at, by: e.account_email }); open = null; }
    if (e.detail?.did === 'second person rule off' && !open) open = { from: e.created_at, to: null, by: e.account_email };
  }
  // The rule was set where the history does not reach, so nothing is claimed about before.
  if (open && !(now && !open.from)) out.push(open);
  return out;
}
const sayOff = ({ from, to }) => (!from && !to ? 'The rule was never on.' : !from ? `Off from the start until ${day(on(to))}.` : !to ? `Off since ${day(on(from))}, ${clock(from)}.`
  : on(from) === on(to) ? `Off on ${day(on(from))}, from ${clock(from)} to ${clock(to)}.` : `Off from ${day(on(from))}, ${clock(from)}, to ${day(on(to))}, ${clock(to)}.`);

/**
 * models: computed models with life, claims and go_live. events, approvals (all
 * of mi_go_live), decisions, withdrawals and tests: rows in time order.
 * → { items: [{ key, title, rows: [{ text, who, on, model }] }], total, tiers, live, off }
 */
function inspector({ models, events = [], approvals = [], decisions = [], withdrawals = [], tests = [], twoPeople = false }) {
  const by = new Map(models.map((m) => [m.id, m])), ref = (m) => (m ? { id: m.id, name: m.name, model_ref: m.model_ref } : null);
  const groups = new Map(), put = (key, title, rows) => groups.set(key, { key, title, rows });
  const row = (m, text, who, at) => ({ model: ref(m), text, who: who || null, on: at || null });
  const life = (key) => models.flatMap((m) => (m.life?.[key] || []).map((x) => ({ m, x })));

  // Approvals with one sign-in behind them.
  const one = [], live = [], late = [];
  for (const d of decisions) if (by.has(d.model_id) && tierApproval(d, events) === 'same') one.push(row(by.get(d.model_id), `${d.tier_after} tier approved by ${d.decided_by}, from a sign-in that gave the scores.`, d.account_email, d.decided_on || on(d.created_at)));
  const asked = new Map(), openThen = [];
  for (const a of approvals) {
    const m = by.get(a.model_id), ask = asked.get(a.model_id);
    if (a.step === 'Asked') asked.set(a.model_id, { askers: [...(ask?.askers || []), a.account_email || null] });
    else if (a.step !== 'Approved') asked.delete(a.model_id);
    if (a.step !== 'Approved' || !m) continue;
    asked.delete(a.model_id);
    const now = m.go_live?.approval, current = !!now && ms(now.created_at) === ms(a.created_at);
    const why = !ask ? 'with no request from anyone else' : among(ask.askers, a.account_email) ? 'from a sign-in that asked for it' : current && now.same_person === true ? 'from a sign-in that also scored it' : null;
    if (why) {
      one.push(row(m, `Approved to go ${a.to_status.toLowerCase()} by ${a.done_by}, ${why}.`, a.account_email, on(a.created_at)));
      if (current) live.push(m.id);
    }
    const met = a.record?.committee_on;
    if (met && apart(met, a.created_at) > LATE_DAYS) late.push(row(m, `${a.record.committee || 'The committee'} decided on ${day(met)}, but the approval was typed in on ${day(on(a.created_at))}, ${apart(met, a.created_at)} days later.`, a.account_email, on(a.created_at)));
    if (a.still_open?.length) openThen.push(row(m, `Approved to go ${a.to_status.toLowerCase()} by ${a.done_by} while this was open: ${a.still_open.join('; ')}.`, a.account_email, on(a.created_at)));
  }
  for (const { m, x } of life('changes')) if ((x.status === 'Approved' || x.status === 'Made') && same(x.account_email, x.decided_account)) one.push(row(m, `Change approved by ${x.decided_by}, from the sign-in that asked for it: ${x.what}`, x.decided_account, x.decided_on));
  put('one_person', 'Approvals with one sign-in behind them', one);
  put('own_validation', 'Validations called independent, typed in from the sign-in that scored the model', life('validations').filter(({ m, x }) => x.independent && x.created_at && among(scorersAt({ model_id: m.id, created_at: x.created_at }, events), x.account_email))
    .map(({ m, x }) => row(m, `Validation finished on ${day(x.finished_on)} by ${x.validator}.`, x.account_email, on(x.created_at))));

  // Before anything was approved, it made no difference that the rule was not on yet.
  const first = [...decisions, ...approvals.filter((a) => a.step === 'Approved')].map((x) => ms(x.created_at)).sort((a, b) => a - b)[0];
  const off = ruleOff(events, twoPeople).filter((p) => p.from || first < (p.to ? ms(p.to) : Infinity));
  put('rule_off', 'Times when a second person did not have to approve', off.map((p) => ({ model: null, text: sayOff(p), who: p.by || null, on: on(p.from || p.to) })));

  // Dates that somebody typed more than 30 days after the day itself.
  const typed = (m, what, date, at, who) => { if (m && date && at && apart(date, at) > LATE_DAYS) late.push(row(m, `${what} on ${day(date)}, but typed in on ${day(on(at))}, ${apart(date, at)} days later.`, who, on(at))); };
  for (const { m, x } of life('validations')) { typed(m, 'Validation finished', x.finished_on, x.created_at, x.account_email); typed(m, 'Validation reported', x.reported_on, x.reported_at, x.reported_account); }
  for (const { m, x } of life('findings')) typed(m, `Finding raised ("${x.title}")`, x.raised_on, x.created_at, x.account_email);
  for (const { m, x } of life('incidents')) typed(m, `Incident noticed ("${x.title}")`, x.noticed_on, x.created_at, x.account_email);
  for (const t of tests) typed(by.get(t.model_id), 'Switch-off test', t.tested_on, t.created_at);
  for (const m of models) typed(m, 'Fallback tried', m.claims?.fallback?.detail?.tried_on, m.claims?.fallback?.created_at, m.claims?.fallback?.account_email);
  for (const d of decisions) typed(by.get(d.model_id), 'Tier approved', d.decided_on, d.created_at, d.account_email);
  for (const e of events) {
    if (e.kind === 'changed' && e.detail?.changes?.last_validated_on) typed(by.get(e.model_id), 'Last validated', e.detail.changes.last_validated_on[1], e.created_at, e.account_email);
    if (e.kind === 'change' && e.detail?.step === 'Made') typed(by.get(e.model_id), 'Change made', by.get(e.model_id)?.life?.changes?.find((c) => c.id === e.detail.change_id)?.made_on, e.created_at, e.account_email);
  }
  put('old_dates', `Dates typed in more than ${LATE_DAYS} days after the day itself`, late);

  put('taken_back', 'Proof files taken back', withdrawals.map((w) => row(by.get(w.model_id), `${w.file_name}, taken back by ${w.taken_by}: ${w.reason}`, w.account_email, on(w.created_at))));

  put('changed', 'Models changed since they were approved', models.flatMap((m) => (m.go_live?.changed || []).map((c) => row(m, `${c.label}: ${c.from || 'empty'} became ${c.to || 'empty'}, after the approval of ${day(on(m.go_live.approval?.created_at))}.`))));
  put('open_points', 'Approvals given with points still open', openThen);

  const quick = [];
  for (const { m, x } of life('findings')) if (x.closed_on && x.status !== 'Open' && x.created_at && on(x.created_at) === x.closed_on) quick.push(row(m, `Finding, ${x.severity}: ${x.title}. ${x.status} the day it was written down.`, x.closed_account, x.closed_on));
  for (const { m, x } of life('incidents')) { const c = x.steps?.find((s) => s.kind === 'Closed'); if (c?.created_at && x.created_at && on(c.created_at) === on(x.created_at)) quick.push(row(m, `Incident: ${x.title}. Closed the day it was written down.`, c.account_email, on(c.created_at))); }
  put('same_day', 'Records closed the day they were written down', quick);
  const edits = events.filter((e) => e.kind === 'finding_edited'), everHigh = new Set(edits.filter((e) => e.detail?.fields?.severity?.includes('High')).map((e) => e.detail.finding_id));
  const RANK = { Low: 1, Medium: 2, High: 3 };
  put('softened', 'Findings reworded, made less serious or given more time', edits.flatMap((e) => {
    const { severity: s, due_on: d, title: t } = e.detail?.fields || {}, m = by.get(e.model_id), said = [s && RANK[s[1]] < RANK[s[0]] && `from ${s[0]} to ${s[1]}`, d && d[0] && (!d[1] || d[1] > d[0]) && (d[1] ? `due ${day(d[1])} instead of ${day(d[0])}` : `no due date instead of ${day(d[0])}`), t && t[0] !== t[1] && `it said "${t[0]}" before`].filter(Boolean);
    return m && said.length ? [row(m, `${e.detail.title}: ${said.join(', ')}. ${e.detail.by ? `${e.detail.by}: ${e.detail.why}` : s || d ? 'No reason on record.' : ''}`, e.account_email, on(e.created_at))] : [];
  }));
  put('accepted', 'High findings accepted as a risk', life('findings').filter(({ x }) => x.status === 'Risk accepted' && (x.severity === 'High' || everHigh.has(x.id))).map(({ m, x }) => row(m, `${x.title}.${x.severity === 'High' ? '' : ` It was High before, and ${x.severity} when it was accepted.`} Accepted by ${x.closed_by}: ${x.closing_note}`, x.closed_account, x.closed_on)));

  const items = [...groups.values()].filter((g) => g.rows.length);
  // The approvals that count today, for the line on risk tiers.
  const tiers = { same: [], unknown: [], file: [], two: [] };
  for (const m of models) if (m.kind !== 'Rule' && m.status !== 'Decommissioned' && m.tier_approved && m.decision) tiers[tierApproval({ ...m.decision, model_id: m.id }, events)].push(m.id);
  return { items, total: items.reduce((n, g) => n + g.rows.length, 0), tiers, live, off: off.map((p) => ({ from: on(p.from), to: on(p.to), text: sayOff(p) })) };
}

const NONE = 'Nothing. No approval has only one sign-in behind it, the two-person rule was not turned off, and no date, file or closed record in Halvor stands out.';

module.exports = { LATE_DAYS, NONE, tierApproval, ruleOff, sayOff, inspector };

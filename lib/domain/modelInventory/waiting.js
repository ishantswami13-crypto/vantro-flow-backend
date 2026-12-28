'use strict';
// lib/domain/modelInventory/waiting.js — what waits for the person signed in,
// from what is already on record: what to decide, what to do, by when, and the
// place in Halvor to do it. Nothing is filled in for this. Pure functions.

const { replyDays, plusDays } = require('./lifecycle');
const { todayIST, reviews, isLive } = require('./logic');
const { FIELDS } = require('./catalog');
const { allows } = require('./access');
const { day } = require('./pdfKit');
const { undecided, sayDecision } = require('./limitDecisions');

const AHEAD = 30;
// A model that was put on the list this many days ago is new here. What was never done for it is work, and not late yet.
const NEW_HERE = 30;
const LABEL = new Map(FIELDS.map((f) => [f.key, f.label]));
const TIER = { High: 0, Medium: 1, Low: 2 };
const plus = (iso, n) => new Date(Date.parse(iso) + n * 864e5).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
const on = (at) => (at ? todayIST(new Date(at)) : null);
const end = (t) => { const x = String(t || '').trim(); return !x || /[.!?]$/.test(x) ? x : `${x}.`; };
const cut = (t, n = 160) => { const x = String(t || '').replace(/\s+/g, ' ').trim(); return x.length > n ? `${x.slice(0, n).trimEnd()}…` : x; };

/** "Asha Rao, Head of credit" and "asha  rao" are one name. */
const plain = (v) => String(v || '').split(/[,(]/)[0].trim().toLowerCase().replace(/\s+/g, ' ');
/** The names of the person signed in: as typed in Halvor, and as their email address spells it. */
function namesOf({ email, names = [] }) {
  const local = String(email || '').split('@')[0].replace(/[._-]+/g, ' ').replace(/\d+/g, '').trim();
  return new Set([...names, local.includes(' ') ? local : null, email].map(plain).filter(Boolean));
}

const DATED = { Validation: ['Validate it', 'validation'], 'Tier review': ['Review its risk tier', 'tier'], 'Switch-off test': ['Test that it can be switched off', 'switch'], Finding: ['Put a finding right', 'validation'], 'Vendor contract ends': ['Renew the vendor contract, or write down the new one', 'proof'], 'Performance check': ['Check its results again', 'performance'], 'RBI requirement': ['Meet an RBI requirement', null],
  Training: ['Train the people who use it again', 'proof'], 'Exit plan review': ['Review the plan for leaving the vendor', 'proof'], 'Agent access review': ['Review what this agent can reach', 'proof'] };
const HREF = (m, at) => `/models/${m.id}${{ live: '#mi-live-h', tier: '#mi-tier-h', record: '#mi-rec-h' }[at] || `?tab=${at}`}`;

/**
 * Every open decision and task in the inventory, whoever it is for.
 * need: the level that may do it. hold: the accounts that may not, because of
 * the two-person rule ('*' when nobody may before someone else asks).
 */
function rowsOf({ limits = [], problems = [], models, gaps, today, twoPeople = false, scorers = new Map(), fullReviews = [], policy = null, fromLists = [] }) {
  const out = [], soon = plus(today, AHEAD);
  const add = (kind, m, x) => {
    const since = x.since || null;
    out.push({
      key: `${kind}-${m?.id || x.id || ''}-${x.id || ''}`, kind, group: 'do', need: 'Editor', why: null, asked_by: null, account: null, due_on: null, named: [], hold: [], ...x, since, days: since ? Math.max(0, daysBetween(since, today)) : null,
      late: !!x.late || (!!x.due_on && x.due_on < today), model: m ? { id: m.id, name: m.name, model_ref: m.model_ref, tier: m.tier, approved: !!m.tier_approved } : null, href: x.href || HREF(m, x.at),
    });
  };
  const newHere = (m) => !!m?.created_at && daysBetween(on(m.created_at), today) < NEW_HERE;
  const decide = (kind, m, x) => add(kind, m, { group: 'decide', need: 'Approver', named: [m?.approver, m?.owner], ...x });

  for (const m of models) {
    if (m.status === 'Decommissioned') continue;
    const has = (p) => m.attention.includes(p), life = m.life || {}, go = m.go_live || {}, ask = go.ask, sig = m.signals;
    if (ask) decide('go_live', m, { what: `Decide if it can go ${ask.to_status.toLowerCase()}${ask.ends_on ? ` until ${day(ask.ends_on)}` : ''}`, why: ask.reason, asked_by: ask.done_by, account: ask.account_email, since: on(ask.created_at), at: 'live', hold: twoPeople ? (ask.askers || [ask.account_email]).map((x) => x || '*') : [] });
    else if (has('Live without approval') || has('Changed since approval')) {
      const changed = !has('Live without approval');
      // With the two-person rule nobody can approve before someone has asked, and an Editor may ask.
      decide('live', m, { ...(twoPeople && { need: 'Editor' }), what: `${changed ? 'It changed after it was approved.' : 'It is live, and nobody approved that.'} ${twoPeople ? 'Ask for approval' : 'Approve it'}, or take it out of use`, since: changed ? null : on(m.created_at), at: 'live', late: !changed && !newHere(m) });
    } else if (m.status === 'To confirm') decide('confirm', m, { what: m.kind === 'Rule' ? 'Say if this rule is in use' : 'Say if it is in use', since: on(m.created_at), href: '/models/in-use' });
    if (has('Tier not approved by the risk team')) {
      const s = scorers.get(m.id);
      decide('tier', m, { what: `Approve or change its risk tier. It scores ${m.calc.score} of 100, which gives ${m.calc.tier}`, asked_by: m.scored_by, account: s?.[0] || null, since: m.scored_on, at: 'tier', hold: twoPeople ? (s?.length ? s.map((x) => x || '*') : ['*']) : [] });
    }
    // What a newer list says, brought by an Editor who may not change it alone.
    for (const p of problems.filter((x) => x.model_id === m.id)) add('problem', m, { id: p.id, what: `Answer a problem that a user reported: ${cut(p.what)}`, asked_by: p.reported_by, account: p.account_email, since: on(p.created_at), at: 'incidents', named: [m.owner] });
    const said = fromLists.filter((s) => s.model_id === m.id);
    if (said.length) decide('list', m, { what: `Decide on what a newer list says: ${said.map((s) => `${LABEL.get(s.payload.field) || s.payload.field} ${/_on$/.test(s.payload.field) ? day(s.payload.value) : s.payload.value}`).join('; ')}`, why: said[0].source.quote || null, asked_by: said[0].source.account_email || said[0].made_by, account: said[0].source.account_email || null, since: on(said[0].created_at), at: 'record' });
    for (const c of life.changes || []) {
      if (c.status === 'Asked') decide('change', m, { id: c.id, what: `Approve or refuse a ${c.size.toLowerCase()} change${c.already_on ? `, already made on ${day(c.already_on)}` : ''}: ${cut(c.what)}`, why: c.why, asked_by: c.asked_by, account: c.account_email || null, since: c.asked_on, at: 'changes', hold: twoPeople ? [c.account_email] : [] });
      // A refusal is news for a month. After that it is only history.
      if (c.status === 'Refused' && c.decided_on >= plus(today, -AHEAD)) add('refused', m, { id: c.id, what: `A change was refused: ${cut(c.what)}`, why: c.decision_reason, asked_by: c.decided_by, since: c.decided_on, at: 'changes', named: [c.asked_by, m.owner] });
    }
    for (const i of life.incidents || []) {
      const due = i.kind !== 'Customer complaint' || i.state === 'Mistake' || i.answered_on ? null : i.reply_due_on || plusDays(i.noticed_on, replyDays(m));
      if (due) add('answer', m, { id: i.id, what: `Answer the customer${i.complaint_no ? `, complaint ${i.complaint_no}` : ''}: ${cut(i.title)}`, asked_by: i.reported_by, since: i.noticed_on, due_on: due, at: 'incidents', named: [m.owner] });
      if (i.ombudsman?.due_on && (i.ombudsman.outcome || 'Still waiting') === 'Still waiting' && i.state !== 'Mistake') add('answer', m, { id: i.id, what: `Answer the Ombudsman${i.ombudsman.reference ? `, case ${i.ombudsman.reference}` : ''}: ${cut(i.title)}`, asked_by: i.ombudsman.done_by, since: i.ombudsman.step_on, due_on: i.ombudsman.due_on, at: 'incidents', named: [m.owner] });
      if (i.state === 'Stopped') decide('incident', m, { id: i.id, what: `Close the incident with its cause: ${cut(i.title)}`, asked_by: i.reported_by, account: i.account_email || null, since: i.stopped_on, at: 'incidents', named: [i.followed_by, m.approver, m.owner], hold: twoPeople ? [i.account_email] : [] });
      if (i.state === 'Open') add('incident', m, { id: i.id, what: `${i.severity ? `${i.severity} incident` : 'Incident'}, open for ${daysBetween(i.noticed_on, today)} ${daysBetween(i.noticed_on, today) === 1 ? 'day' : 'days'}: ${cut(i.title)}. ${i.customers_now ? `${i.customers_now.toLocaleString('en-IN')} ${i.customers_now === 1 ? 'customer' : 'customers'} affected. ` : ''}${i.severity === 'High' && !i.escalated?.length ? 'Nobody higher is written down as told. ' : ''}Is it contained?`, asked_by: i.reported_by, since: i.noticed_on, at: 'incidents', named: i.followed_by ? [i.followed_by] : [m.owner] });
    }
    for (const u of sig?.unreported || []) { const v = (life.validations || []).find((x) => x.id === u.id); decide('report', m, { id: u.id, what: `Report the validation of ${day(u.finished_on)} to the committee`, asked_by: v?.validator || null, since: u.finished_on, due_on: u.due_on, at: 'validation' }); }
    if (m.status === 'Live with exception' && (!m.exception_ends_on || m.exception_ends_on <= soon) && m.kind !== 'Rule') decide('exception', m, { what: !m.exception_ends_on ? 'Set an end date for its exception, or take it out of use' : 'Decide what follows when its exception ends', why: go.approval?.reason || null, asked_by: go.approval?.done_by || null, since: on(go.approval?.created_at), due_on: m.exception_ends_on || null, at: 'live' });
    if (isLive(m) && go.approval?.committee_missing) decide('committee', m, { what: `Write down what the committee decided. ${go.approval.done_by} approved it before the committee met`, why: go.approval.record?.needs_committee || null, since: on(go.approval.created_at), at: 'live' });
    if (go.refused) add('refused', m, { what: `${go.refused.committee_refused ? 'The committee did not agree to it being live' : 'Going live was refused'}${isLive(m) ? '. It is still live, so take it out of use' : ''}`, why: go.refused.reason, asked_by: go.refused.done_by, since: on(go.refused.created_at), at: 'live', named: [m.owner] });
    if (m.missing.length) add('missing', m, { what: `Fill in ${m.missing.length === 1 ? 'what is missing' : `${m.missing.length} missing fields`}: ${cut(m.missing.join(', '))}`, at: 'record', named: [m.owner] });
  }

  const byId = new Map(models.map((m) => [m.id, m])), used = new Map();
  for (const r of reviews(models, gaps, today)) {
    if (!DATED[r.what] || !(r.state === 'Never done' || (r.due_on && r.due_on <= soon))) continue;
    const m = byId.get(r.model_id) || null, [plainly, at] = DATED[r.what], what = r.what === 'Validation' && !r.who ? 'Find somebody independent to validate it' : plainly, title = r.what === 'Finding' ? r.name.slice(m.name.length + 2) : null;
    // Two findings with one title are two lines, so each is taken once.
    const f = title && (m.life?.findings || []).find((x) => x.title === title && x.status === 'Open' && x.due_on === r.due_on && !used.has(x.id));
    if (f) used.set(f.id, true);
    add(r.gap_key ? 'gap' : r.what === 'Finding' ? 'finding' : 'review', m, {
      id: r.gap_key || f?.id || r.what, what: title ? `${what}: ${cut(title)}` : r.gap_key ? `${r.name.split(':')[0]}: ${cut(r.name.slice(r.name.indexOf(':') + 2))}` : `${what}${r.not_passed ? `, after putting right what failed. The test on ${day(r.due_on)} was not passed: ${r.not_passed}` : r.state === 'Never done' ? '. That was never done' : ''}`,
      asked_by: f?.raised_by || null, since: f?.raised_on || null, due_on: r.not_passed ? null : r.due_on, late: !!r.not_passed || (r.state === 'Never done' && !newHere(m)), at, named: [r.who, ...(r.gap_key ? [] : [m.owner])], ...(r.gap_key && { href: `/models/gaps#${r.gap_key}` }),
    });
  }
  for (const r of fullReviews) {
    const href = `/models/full-review?id=${r.id}`;
    if (r.stage === 'Checking') decide('full_review', null, { id: r.id, what: `Check the full review of ${r.company}, then close it or send it back`, asked_by: r.lead, due_on: r.due_on, named: [], href });
    if (r.stage === 'Open' && r.sent_back) add('refused', null, { id: r.id, what: `The full review of ${r.company} was sent back`, why: r.sent_back, due_on: r.due_on, named: [r.lead], href });
  }
  for (const l of limits.filter(undecided)) decide('limit', null, { id: l.key, what: `Decide what is done about a limit that is passed: ${l.name.charAt(0).toLowerCase()}${l.name.slice(1)}${l.vendor ? ` (${l.vendor})` : ''}`, why: `${l.count} of ${l.of}, and the limit is ${Math.round(l.limit * 1000) / 10}%. ${sayDecision(l)}`, due_on: l.decision?.due_on || null, named: [], href: '/models#mi-limits-h' });
  if (policy?.review_due) decide('policy', null, { id: 'review', need: 'Admin', what: 'Take the model risk policy to the Board for its review', why: `Version ${policy.version} was approved on ${day(policy.approved_on)}`, due_on: policy.review_on, named: [], href: '/models/settings#policy' });
  if (policy?.differs.length) decide('policy', null, { id: 'differs', need: 'Admin', what: 'Your policy and the settings in Halvor are not the same. Decide which one is right', why: policy.differs.slice(0, 2).join(' '), named: [], href: '/models/settings#policy' });
  return out.sort(order);
}

/** What is late or due soonest first, then the riskiest model, then what has waited longest. */
function order(a, b) {
  return b.late - a.late || (a.due_on || '9999').localeCompare(b.due_on || '9999') || (TIER[a.model?.tier] ?? 3) - (TIER[b.model?.tier] ?? 3) || (b.days ?? -1) - (a.days ?? -1) || a.what.localeCompare(b.what);
}

/**
 * The same rows, seen by one person. An Approver or Admin decides, and also
 * does what is in their own name. An Editor keeps the record. With nobody else
 * in the team, everything is theirs.
 */
function waiting(facts, { access, email = null, names = [], alone = false }) {
  const me = namesOf({ email, names }), own = (v) => !!plain(v) && me.has(plain(v));
  const yours = [], others = [], held = [];
  for (const { hold, named, ...r } of rowsOf(facts)) {
    const row = { ...r, mine: named.some(own) }, may = allows(access, r.need);
    if (may && r.group === 'decide' && hold.some((x) => x === '*' || (x && x === email))) held.push(row);
    else if (may && (r.group === 'decide' || row.mine || alone || (access === 'Editor' && r.kind !== 'missing'))) yours.push(row);
    else others.push(row);
  }
  yours.sort((a, b) => b.mine - a.mine);
  const lines = held.map((r) => `${r.model ? `${r.model.name} (${r.model.model_ref})` : r.what}${r.asked_by ? `, ${r.kind === 'tier' ? 'scored' : r.kind === 'incident' ? 'written down' : 'asked for'} by ${r.asked_by}` : ''}`);
  return {
    yours, others,
    held: held.length ? `${held.length === 1 ? 'One decision is' : `${held.length} decisions are`} left out under your two-person rule: ${lines.slice(0, 5).join('; ')}${lines.length > 5 ? `; and ${lines.length - 5} more` : ''}. Someone else has to decide.` : null,
  };
}

module.exports = { AHEAD, rowsOf, waiting, namesOf, end, cut };

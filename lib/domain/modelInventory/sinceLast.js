'use strict';
// lib/domain/modelInventory/sinceLast.js — "Since the last meeting": two pages
// for a Board that last met on a given day. First what went wrong, what was
// loosened, what was decided and what is still not done, then the numbers. All
// of it comes from the kept record. It never says if any of it was right.

const { openPdf, day, INK, SOFT, BLOOD, BAD, L } = require('./pdfKit');
const { isLive, whatFailed, todayIST } = require('./logic');
const { inWords } = require('./incidents');

const cut = (t, max) => { const x = String(t || '').replace(/\s+/g, ' ').trim(); return x.length > max ? `${x.slice(0, max).trimEnd()}…` : x; };
const end = (t) => { const x = String(t || '').trim(); return !x || /[.!?…]$/.test(x) ? x : `${x}.`; };
const on = (at) => (at ? todayIST(new Date(at)) : null);
// Points that somebody has to work off. Missing fields and the like are counted, and not repeated here.
const WORK = ['Not fit for use, but live', 'Incident not closed', 'Last switch-off test not passed', 'Exception has ended', 'Validation missing', 'Validation overdue', 'Finding overdue', 'Validation not reported in time', 'Live without approval', 'Tier not approved by the risk team',
  'Switch-off never passed', 'Switch-off test overdue', 'Nobody named to switch it off', 'No fallback', 'Customers not told it is AI', 'Vendor contract gap', 'Tier review overdue'];
// From "What an inspector will ask about": the lists that say a check became easier to pass, and what each line is called here.
const LOOSER = { settings: 'Settings changed', lowered: 'Lower risk tier', removed: 'Removed or lowered', softened: 'Finding changed', rule_off: 'Second person not needed' };
const MOST = { wrong: 9, looser: 8, decided: 9, undone: 9 };
const RANK = { High: 0, Medium: 1, Low: 2 };

/**
 * before, after: computed models at the end of each day. items: the inspector's
 * lists. approvals: rows of mi_go_live. decisions: tier decisions. policies:
 * newest first. → { wrong, looser, decided, undone }, each a list of
 * { what, model, text, on, who }, worst or latest first.
 */
function since({ from, to, before, after, items = [], approvals = [], decisions = [], policies = [], tests = [] }) {
  const old = new Map(before.map((m) => [m.id, m])), now = new Map(after.map((m) => [m.id, m])), within = (d) => !!d && d > from && d <= to;
  const ref = (m) => (m ? { name: m.name, model_ref: m.model_ref } : null), row = (what, m, text, at, who = null, worst = 1) => ({ what, model: ref(m), text: end(text), on: at || null, who, worst });
  const each = (key) => after.filter((m) => m.kind !== 'Rule').flatMap((m) => { const had = new Map((old.get(m.id)?.life?.[key] || []).map((x) => [x.id, x])); return (m.life?.[key] || []).map((x) => ({ m, x, was: had.get(x.id) || null })); });
  const wrong = [], decided = [];

  for (const { m, x, was } of each('incidents')) {
    if (x.state === 'Mistake') { if (was && was.state !== 'Mistake') decided.push(row('Incident entered by mistake', m, `${end(cut(x.title, 90))} ${inWords(x)}`, x.mistake.step_on, x.mistake.done_by)); }
    else if (!was) wrong.push(row(`${x.severity || ''} incident`.trim(), m, `${end(cut(x.title, 120))} ${inWords(x)}`, x.noticed_on, x.reported_by, RANK[x.severity] ?? 1));
    else if (x.state === 'Closed' && was.state !== 'Closed') decided.push(row('Incident closed', m, `${end(cut(x.title, 90))} ${inWords(x)}`, x.closed_on));
  }
  for (const { m, x, was } of each('validations')) {
    if (!was && x.outcome === 'Not fit for use') wrong.push(row('Not fit for use', m, `A validation by ${x.validator} found it not fit for use${isLive(m) ? ', and it is live' : ''}. ${cut(x.summary, 160)}`, x.finished_on, x.validator, 0));
    else if (!was) decided.push(row('Validated', m, `${x.outcome}, by ${x.validator}${x.independent ? '' : ', who is not independent'}`, x.finished_on, x.validator));
  }
  for (const { m, x, was } of each('findings')) {
    if (!was && x.status === 'Open' && x.severity !== 'Low') wrong.push(row(`${x.severity} finding`, m, `${end(cut(x.title, 140))} ${x.due_on ? `Due on ${day(x.due_on)}.` : 'No due date.'}`, x.raised_on, x.raised_by, RANK[x.severity]));
    if (x.status !== 'Open' && (!was || was.status === 'Open')) decided.push(row(x.status === 'Risk accepted' || /accept/i.test(x.status) ? 'Risk accepted' : 'Finding closed', m, `${end(cut(x.title, 110))} ${cut(x.closing_note, 140)}`, x.closed_on, x.closed_by));
  }
  for (const [key, title] of [['checks', 'Performance check'], ['fairness', 'Equal treatment'], ['challenges', 'Second score'], ['overrides', 'Decisions against the model']]) for (const { m, x, was } of each(key)) if (!was && x.state === 'Over' && !x.is_reference) wrong.push(row(title, m, cut(x.result.reasons.join(' '), 220), on(x.created_at), x.run_by));
  for (const t of tests) if (within(on(t.created_at)) && t.result !== 'Pass' && now.has(t.model_id)) { const later = tests.find((y) => y.model_id === t.model_id && y.result === 'Pass' && y.tested_on >= t.tested_on && y.created_at > t.created_at); wrong.push(row('Switch-off test not passed', now.get(t.model_id), `On ${day(t.tested_on)}, ${whatFailed(t)}. ${later ? `A test on ${day(later.tested_on)} passed` : 'No later test passed'}`, t.tested_on, t.tested_by, later ? 1 : 0)); }
  for (const m of after) if (m.switch && !m.switch.drill && !old.get(m.id)?.switch) wrong.push(row('Switched off', m, cut(m.switch.reason, 180) || 'No reason on record', m.switch.on, m.switch.by));

  const looser = items.filter((g) => LOOSER[g.key]).flatMap((g) => g.rows.filter((r) => within(r.on) && r.easier !== false).map((r) => ({ what: LOOSER[g.key], model: r.model && { name: r.model.name, model_ref: r.model.model_ref }, text: cut(r.text, 260), on: r.on, who: r.who, worst: g.key === 'settings' ? 0 : 1 })));

  for (const p of policies) if (within(on(p.created_at))) decided.push(row('Policy', null, `Version ${p.version} of the model risk policy, approved on ${day(p.approved_on)} by ${p.approved_by}, minute ${p.minute_no}`, p.approved_on, p.added_by, 0));
  for (const a of approvals) if (within(on(a.created_at)) && (a.step === 'Approved' || a.step === 'Refused')) {
    const m = now.get(a.model_id) || old.get(a.model_id);
    if (m) decided.push(row(a.step === 'Approved' ? 'Approved to go live' : 'Refused to go live', m, `${a.step === 'Approved' ? `${a.to_status}${a.ends_on ? ` until ${day(a.ends_on)}` : ''}, by ${a.committee || a.done_by}` : `By ${a.done_by}`}. ${cut(a.reason, 140)}${a.still_open?.length ? ` Open that day: ${cut(a.still_open.join('; '), 140)}` : ''}`, on(a.created_at), a.done_by, 0));
  }
  for (const d of decisions) if (within(on(d.created_at)) && d.action !== 'Imported' && now.has(d.model_id)) decided.push(row('Risk tier', now.get(d.model_id), `${d.tier_after}${d.tier_after === d.calc_tier ? ', as the score gives' : `, where the score gives ${d.calc_tier}`}, by ${d.decided_by}`, d.decided_on, d.decided_by));
  for (const { m, x, was } of each('changes')) if (['Approved', 'Made', 'Refused'].includes(x.status) && (!was || was.status === 'Asked')) decided.push(row(x.status === 'Refused' ? 'Change refused' : 'Change approved', m, cut(x.what, 160), x.decided_on, x.decided_by));

  // What was open on the first day and is still open: the promises that were not kept.
  const undone = WORK.map((point) => ({ point, list: after.filter((m) => m.attention.includes(point) && old.get(m.id)?.attention.includes(point)) })).filter((x) => x.list.length)
    .map(({ point, list }) => ({ what: point, model: null, text: `${list.slice(0, 6).map((m) => `${m.name} (${m.model_ref})`).join('; ')}${list.length > 6 ? `; and ${list.length - 6} more` : ''}`, n: list.length, on: null, who: null }));
  const order = (a, b) => a.worst - b.worst || (b.on || '').localeCompare(a.on || '');
  return { wrong: wrong.sort(order), looser: looser.sort(order), decided: decided.sort(order), undone };
}

/** The days a committee may have met, newest first, from what is on record: { on, what }. */
function meetings({ approvals = [], validations = [], policies = [], reports = [] }, today) {
  const by = new Map(), add = (d, what) => { if (d && d < today && !by.has(d)) by.set(d, what); };
  for (const a of approvals) add(a.committee_on, `${a.committee || 'A committee'} decided on a model`);
  for (const p of policies) add(p.approved_on, `${p.approved_by} approved the policy`);
  for (const v of validations) add(v.reported_on, `A validation was reported to ${v.reported_to}`);
  for (const r of reports) add(on(r), 'The Board report was made');
  return [...by].map(([d, what]) => ({ on: d, what })).sort((a, b) => b.on.localeCompare(a.on)).slice(0, 12);
}

const EMPTY = { wrong: 'Nothing on record went wrong in this time.', looser: 'No limit, tier, finding or rule was made easier in this time.', decided: 'No decision is on record in this time.', undone: 'Nothing that was open on the first day is still open.' };

/** data: { organisation, from, to, first, lists, totals, preparedBy, seal, demo } → Promise<Buffer> */
function sinceReport(data) {
  for (let less = 0; ; less++) { const page = lay(data, Object.fromEntries(Object.entries(MOST).map(([k, v]) => [k, Math.max(3, v - less)]))); if (page.count <= 2 || less >= 6) return page.finish(); }
}
function lay({ organisation, from, to, met, first, lists, totals, preparedBy, seal, demo }, most) {
  const title = met ? 'Since the last meeting' : `Since ${day(from)}`;
  const { doc, at, write, para, h2, table, finish } = openPdf({ title: `${title}, ${organisation}`, organisation });
  write(organisation, L, at.y, { size: 10, color: SOFT }); at.y += 24;
  para(title, { f: 'serif', size: 30, color: BLOOD, after: 4 });
  para(`Model risk, from the end of ${day(from)} to ${day(to)}. What was recorded in that time.${demo ? ' This lender is made up.' : ''}`, { color: SOFT, size: 10, after: 6 });
  const blind = !!first && from < first;
  if (blind) para(`The record in Halvor starts on ${day(first)}, after the first date. So this cannot say what was already open before.`, { color: BAD });
  para(`Problems: ${lists.wrong.length}. Rules loosened: ${lists.looser.length}. Decisions: ${lists.decided.length}. ${blind ? 'What was open before is not known.' : `Types of problem still open: ${lists.undone.length}.`}`, { f: 'bold', size: 10, after: 4 });
  const name = (r) => (r.model ? `${cut(r.model.name, 60)}\n${r.model.model_ref}` : 'Whole company');
  const show = (key, heading, sub, bad) => {
    h2(heading, sub);
    if (!lists[key].length) { para(key === 'undone' && blind ? 'Not known. The record starts after the first date.' : EMPTY[key], { color: SOFT }); return; }
    table(key === 'undone' ? [{ h: 'Point', w: 2.4, f: 'bold', get: (r) => r.what }, { h: 'Models', w: 0.8, align: 'right', get: (r) => r.n, color: () => BAD }, { h: 'Which', w: 6, get: (r) => r.text }]
      : [{ h: 'What', w: 1.5, f: 'bold', get: (r) => r.what, color: () => (bad ? BAD : INK) }, { h: 'Model', w: 1.9, get: name }, { h: 'What the record says', w: 4.8, get: (r) => r.text }, { h: 'Day', w: 1.1, get: (r) => day(r.on) || '-' }], lists[key].slice(0, most[key]));
    if (lists[key].length > most[key]) { at.y -= 6; para(`${lists[key].length - most[key]} more. All of them are under "What changed" in Halvor.`, { size: 8.5, color: SOFT }); }
  };
  show('wrong', 'What went wrong', null, true);
  show('looser', 'What was made easier', 'Limits, risk tiers, findings and rules. Each can be right. The Board should know of it.', true);
  show('undone', met ? 'Still open since the last meeting' : 'Still open since then', 'Open on the first day, and open today.', true);
  show('decided', 'What was decided', null, false);
  h2('In numbers', undefined, 235);
  const colour = (r) => (!r.better || r.now === r.was ? INK : (r.now - r.was) * r.better > 0 ? '#2F5D3A' : BAD);
  table([{ h: 'What we count', w: 5, get: (r) => r.measure }, { h: day(from), w: 1.3, align: 'right', get: (r) => r.was }, { h: day(to), w: 1.3, align: 'right', f: 'bold', get: (r) => r.now, color: colour }], totals, '');
  para(`Halvor lists what is on record and does not judge it.${seal ? ` Record seal, line ${seal.entries}: ${seal.hash}` : ''}`, { size: 7.5, color: SOFT });
  return { count: doc.bufferedPageRange().count, finish: () => finish(`${organisation}. ${met ? 'Since the last meeting' : 'What changed'}, ${day(from)} to ${day(to)}${preparedBy ? `, printed from the account ${preparedBy}` : ''}.`) };
}

module.exports = { since, meetings, sinceReport };

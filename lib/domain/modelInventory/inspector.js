'use strict';
// lib/domain/modelInventory/inspector.js — what an inspector will ask about,
// found in the record itself: approvals with one sign-in behind them, times the
// two-person rule was off, dates typed long after the day, files taken back,
// and records closed the day they were opened. None of these is a fault by
// itself. Halvor lists them so that the lender has an answer ready. Pure functions.

const { day } = require('./pdfKit');
const { todayIST, isLive, dateOnly, whatFailed } = require('./logic');
const { filesOf } = require('./proof');
const { scorersOf, among } = require('./scorers');
const { TESTS: DEEP } = require('./deep');

const LATE_DAYS = 30, RANK = { Low: 1, Medium: 2, High: 3 };
// From this many models in one step, an inspector asks whether anybody looked at each of them.
const TOGETHER = 5;
// A switch-off that took less than this was a click, or a model that was never really running there.
const QUICK_MINUTES = 1;
/** Every number that differs between two saved settings, in words. */
function settingsDiff(before, after, path = []) {
  const out = [];
  for (const k of new Set([...Object.keys(before || {}), ...Object.keys(after || {})])) {
    const a = before?.[k], b = after?.[k], here = [...path, k];
    if ((a && typeof a === 'object') || (b && typeof b === 'object')) out.push(...settingsDiff(a, b, here));
    else if (a !== b) out.push(`${sayPath(here)}: ${sayValue(here, a)} became ${sayValue(here, b)}`);
  }
  return out;
}
const WHAT = { cutoffs: (t) => `${t} starts at`, weights: (g) => `Weight of ${g.toLowerCase()}`, months: (t, k) => `${t}, months until the next ${{ validate: 'validation', switchOff: 'switch-off test', check: 'performance check' }[k] || k}`, limits: (k) => `Limit for ${{ overdueValidation: 'late validations', exceptions: 'exceptions', oneVendor: 'one vendor', outside: 'models outside their performance limits', incidents: 'serious or repeated incidents' }[k] || k}`, alwaysHigh: (k) => `Always High when it ${{ decidesAndHarms: 'decides and can harm a customer', bigMoneyRegulated: 'moves big money for a regulated duty' }[k] || k}` };
WHAT.meanings = (name) => `What "${name}" means here`;
const sayPath = ([group, ...rest]) => (WHAT[group] ? WHAT[group](...rest.map(String)) : [group, ...rest].join(', '));
const sayValue = ([group], v) => (v === undefined || v === null ? 'nothing' : typeof v === 'boolean' ? (v ? 'yes' : 'no') : (group === 'weights' || group === 'limits') && typeof v === 'number' ? `${Math.round(v * 1000) / 10}%` : String(v));
/** Whether a change of the settings asked for less. False only where every number that changed became stricter. */
function easier(before, after) {
  const said = [], up = (a, b) => { if (a === undefined && typeof b === 'number') said.push(false); if (typeof a === 'number' && typeof b === 'number' && a !== b) said.push(b > a); };
  for (const k of new Set([...Object.keys(before?.limits || {}), ...Object.keys(after?.limits || {})])) up(before?.limits?.[k], after?.limits?.[k]);
  for (const t of Object.keys(after?.cutoffs || {})) up(before?.cutoffs?.[t], after.cutoffs[t]);
  for (const t of Object.keys(after?.months || {})) for (const k of Object.keys(after.months[t])) up(before?.months?.[t]?.[k], after.months[t][k]);
  for (const k of Object.keys(after?.alwaysHigh || {})) if (before?.alwaysHigh && before.alwaysHigh[k] !== after.alwaysHigh[k]) said.push(!after.alwaysHigh[k]);
  // A weight moves some models up and others down, so nobody can call it stricter.
  for (const g of Object.keys(after?.weights || {})) if (before?.weights && before.weights[g] !== after.weights[g]) said.push(true);
  return !said.length || said.includes(true);
}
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
function inspector({ models, events = [], approvals = [], decisions = [], withdrawals = [], tests = [], drills = [], deep = [], twoPeople = false }) {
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
    const wrote = (m.life?.validations || []).filter((v) => v.independent && v.created_at && ms(v.created_at) <= ms(a.created_at) && same(v.account_email, a.account_email));
    if (wrote.length && !why) one.push(row(m, `Approved to go ${a.to_status.toLowerCase()} by ${a.done_by}, from the sign-in that wrote down the independent validation of ${day(wrote[0].finished_on)}.`, a.account_email, on(a.created_at)));
    const met = a.record?.committee_on;
    if (met && apart(met, a.created_at) > LATE_DAYS) late.push(row(m, `${a.record.committee || 'The committee'} decided on ${day(met)}, but the approval was typed in on ${day(on(a.created_at))}, ${apart(met, a.created_at)} days later.`, a.account_email, on(a.created_at)));
    if (a.still_open?.length) openThen.push(row(m, `Approved to go ${a.to_status.toLowerCase()} by ${a.done_by} while this was open: ${a.still_open.join('; ')}.`, a.account_email, on(a.created_at)));
  }
  for (const { m, x } of life('changes')) if ((x.status === 'Approved' || x.status === 'Made') && same(x.account_email, x.decided_account)) one.push(row(m, `Change approved by ${x.decided_by}, from the sign-in that asked for it: ${x.what}`, x.decided_account, x.decided_on));
  // Problems that the same sign-in wrote down and closed.
  for (const e of events) {
    const m = by.get(e.model_id), d = e.detail || {};
    if (!m) continue;
    if (e.kind === 'finding_status' && d.now !== 'Open') { const f = (m.life?.findings || []).find((x) => x.id === d.finding_id); if (f && same(f.account_email, e.account_email)) one.push(row(m, `Finding ${String(d.now).toLowerCase()} by the sign-in that wrote it down: ${f.title}`, e.account_email, on(e.created_at))); }
  }
  for (const { m, x } of life('incidents')) { const c = x.steps?.find((s) => s.kind === 'Closed'); if (c && same(x.account_email, c.account_email)) one.push(row(m, `Incident closed by the sign-in that wrote it down: ${x.title}`, c.account_email, c.step_on)); }
  put('one_person', 'Approvals with one sign-in behind them', one);
  // A tier below the score, or below the one that stood before, takes checks away from a model.
  put('lowered', 'Risk tiers set lower than the score, or lower than before', decisions.filter((d) => by.has(d.model_id) && d.action !== 'Imported' && (RANK[d.tier_after] < RANK[d.calc_tier] || RANK[d.tier_after] < RANK[d.tier_before]))
    .map((d) => row(by.get(d.model_id), `${RANK[d.tier_after] < RANK[d.calc_tier] ? `The score gives ${d.calc_tier}, and it was set to ${d.tier_after}` : `${d.tier_before} became ${d.tier_after} after new scores`}, by ${d.decided_by}. ${d.reason || 'No reason on record.'}`, d.account_email, on(d.created_at))));
  // What takes a model out of every other list of this page: gone, called a fixed rule, or scored lower before anybody approved the first score.
  const was = (e) => decisions.some((d) => d.model_id === e.model_id && ms(d.created_at) <= ms(e.created_at)) || events.some((x) => x.kind === 'scored' && x.model_id === e.model_id && ms(x.created_at) <= ms(e.created_at));
  const tierThen = (e) => decisions.filter((d) => d.model_id === e.model_id && ms(d.created_at) <= ms(e.created_at)).at(-1)?.tier_after || events.filter((x) => x.kind === 'scored' && x.model_id === e.model_id && ms(x.created_at) <= ms(e.created_at)).at(-1)?.detail?.now?.tier || null;
  put('removed', 'Entries deleted, called a fixed rule, or scored lower', events.flatMap((e) => {
    const m = by.get(e.model_id), d = e.detail || {}, at = on(e.created_at);
    if (e.kind === 'deleted' && d.kind !== 'Rule' && (/^Live/.test(d.status) || was(e))) return [row(null, `${d.name} was deleted. It was ${d.status.toLowerCase()}${tierThen(e) ? `, and its risk was ${tierThen(e)}` : ', and not scored'}.`, e.account_email, at)];
    const to = d.changes?.kind;
    if (m && to?.[1] === 'Rule' && to[0] !== 'Rule' && (was(e) || isLive(m))) return [row(m, `It was ${to[0] === 'Model' ? 'a model' : 'not decided yet'}${tierThen(e) ? ` with a ${tierThen(e)} risk` : ''}, and is now called a fixed rule, so no tier, validation or approval is asked for. ${m.kind_reason || 'No reason on record.'}`, e.account_email, at)];
    // A lower tier that was approved after a higher approved one is in the list above.
    if (m && e.kind === 'scored' && RANK[d.now?.tier] < RANK[d.was?.tier] && !decisions.some((x) => x.model_id === m.id && ms(x.created_at) > ms(e.created_at) && RANK[x.tier_after] < RANK[x.tier_before])) return [row(m, `The answers gave ${d.was.tier}. New answers by ${d.by} gave ${d.now.tier}${d.points?.length ? `, with ${d.points.length} of 11 changed` : ''}.`, e.account_email, at)];
    return [];
  }));
  // A test that is run again until it passes, or measured against a friendlier sample, looks clean on every other page.
  const LISTS = { checks: () => 'Performance check', fairness: (x) => `Equal treatment by ${x.attribute}`, challenges: (x) => `Against a second score, ${x.other}`, overrides: () => 'Decisions against the model' }, used = new Map();
  for (const e of events) if (e.kind === 'validated') for (const r of e.detail?.runs || []) used.set(`${e.model_id} ${r.id}`, e.detail.on);
  const failed = [], tell = (m, title, runs) => runs.forEach((x, i) => {
    if (x.state !== 'Over') return;
    const later = runs.slice(i + 1).filter((y) => y.state !== 'Over').at(-1), told = used.get(`${m.id} ${x.id}`);
    failed.push(row(m, `${title}, ${x.label}: ${x.says || 'outside its limits'}.${later ? ` It was run again as "${later.label}", and that run was not.` : ''}${told ? ` It belongs to the validation of ${day(told)}.` : ' It belongs to no validation.'}`, x.account_email, on(x.created_at)));
  });
  const inOrder = (l) => [...l].sort((a, b) => ms(a.created_at) - ms(b.created_at));
  // The test itself holds only the name that was typed. The sign-in is in the history.
  const wrote = (t) => events.find((e) => e.kind === 'switch_test' && e.model_id === t.model_id && ms(e.created_at) === ms(t.created_at))?.account_email || null;
  for (const m of models) {
    for (const [key, title] of Object.entries(LISTS)) {
      const sorts = new Map();
      for (const x of inOrder(m.life?.[key] || [])) if (!x.is_reference) sorts.set(title(x), [...(sorts.get(title(x)) || []), x]);
      for (const [t, runs] of sorts) tell(m, t, runs);
    }
    const refs = inOrder((m.life?.checks || []).filter((c) => c.is_reference));
    refs.forEach((r, i) => {
      const before = refs[i - 1], over = before && inOrder(m.life.checks).filter((c) => c.reference_id === before.id && c.state === 'Over').at(-1);
      if (over) failed.push(row(m, `A new reference sample, ${r.label}, took the place of ${before.label} after the check ${over.label} was outside its limits.${m.life.checks.some((c) => !c.is_reference && c.state === 'Over' && c.file_sha256 && c.file_sha256 === r.file_sha256) ? ' It is the same file as the one that failed.' : ''}${r.result.replaces?.why ? ` The reason given: ${r.result.replaces.why}` : ''}`, r.account_email, on(r.created_at)));
    });
    for (const kind of Object.keys(DEEP)) tell(m, DEEP[kind].title, deep.filter((x) => x.model_id === m.id && x.kind === kind).map((x) => ({ ...x, says: (x.headline || 'something was found').replace(/\.$/, '') })));
    const tried = tests.filter((t) => t.model_id === m.id && t.result).sort((a, b) => a.tested_on.localeCompare(b.tested_on) || ms(a.created_at) - ms(b.created_at));
    tried.forEach((t, i) => { if (t.result === 'Pass') return; const later = tried.slice(i + 1).find((x) => x.result === 'Pass'); failed.push(row(m, `Switch-off test on ${day(t.tested_on)}, by ${t.tested_by}: ${t.result === 'Partly' ? 'partly passed' : 'not passed'}, ${whatFailed(t)}.${later ? ` A test on ${day(later.tested_on)}, by ${later.tested_by}, passed.` : ' No later test passed.'}`, wrote(t), on(t.created_at))); });
  }
  put('failed_runs', 'Tests that found something, and what came after', failed);
  put('own_validation', 'Validations called independent, typed in from the sign-in that scored the model', life('validations').filter(({ m, x }) => x.independent && x.created_at && among(scorersAt({ model_id: m.id, created_at: x.created_at }, events), x.account_email))
    .map(({ m, x }) => row(m, `Validation finished on ${day(x.finished_on)} by ${x.validator}.`, x.account_email, on(x.created_at))));

  // A date, and the word independent, are only as good as what is behind them.
  put('date_only', 'Live models with a validation date and no validation behind it', models.filter((m) => m.kind !== 'Rule' && isLive(m) && dateOnly(m)).map((m) => row(m, `Last validated on ${day(m.last_validated_on)}${m.validator ? `, with ${m.validator} as the validator` : ''}. Somebody typed that in. No validation of that day is on record.`)));
  put('no_report', 'Validations called independent, with no report attached', life('validations').filter(({ m, x }) => x.independent && !filesOf(m, 'validation', x.id).length).map(({ m, x }) => row(m, `Finished on ${day(x.finished_on)} by ${x.validator}: ${x.outcome.toLowerCase()}. The name is as typed.`, x.account_email, x.created_at ? on(x.created_at) : x.finished_on)));
  const rules = events.filter((e) => e.kind === 'settings').map((e) => ({ e, said: settingsDiff(e.detail?.before, e.detail?.after) })).filter((r) => r.said.length);
  put('settings', 'Tiers, intervals and limits changed in Settings', rules.map(({ e, said }) => ({ model: null, text: `${said.join('; ')}.${e.detail?.why ? ` Reason: ${String(e.detail.why).trim().replace(/[^.!?]$/, '$&.')}` : ''}`, who: e.account_email || null, on: on(e.created_at), easier: easier(e.detail?.before, e.detail?.after) })));

  // Before anything was approved, it made no difference that the rule was not on yet.
  const first = [...decisions, ...approvals.filter((a) => a.step === 'Approved')].map((x) => ms(x.created_at)).sort((a, b) => a - b)[0];
  const off = ruleOff(events, twoPeople).filter((p) => p.from || first < (p.to ? ms(p.to) : Infinity));
  put('rule_off', 'Times when a second person did not have to approve', off.map((p) => ({ model: null, text: sayOff(p), who: p.by || null, on: on(p.from || p.to) })));

  // Dates that somebody typed more than 30 days after the day itself.
  const typed = (m, what, date, at, who) => { if (m && date && at && apart(date, at) > LATE_DAYS) late.push(row(m, `${what} on ${day(date)}, but typed in on ${day(on(at))}, ${apart(date, at)} days later.`, who, on(at))); };
  for (const { m, x } of life('validations')) { typed(m, 'Validation finished', x.finished_on, x.created_at, x.account_email); typed(m, 'Validation reported', x.reported_on, x.reported_at, x.reported_account); }
  for (const { m, x } of life('findings')) typed(m, `Finding raised ("${x.title}")`, x.raised_on, x.created_at, x.account_email);
  for (const { m, x } of life('incidents')) if (x.state !== 'Mistake') typed(m, `Incident noticed ("${x.title}")`, x.noticed_on, x.created_at, x.account_email);
  for (const t of tests) typed(by.get(t.model_id), 'Switch-off test', t.tested_on, t.created_at, wrote(t));
  for (const m of models) typed(m, 'Fallback tried', m.claims?.fallback?.detail?.tried_on, m.claims?.fallback?.created_at, m.claims?.fallback?.account_email);
  for (const d of decisions) typed(by.get(d.model_id), 'Tier approved', d.decided_on, d.created_at, d.account_email);
  for (const e of events) {
    if (e.kind === 'changed' && e.detail?.changes?.last_validated_on) typed(by.get(e.model_id), 'Last validated', e.detail.changes.last_validated_on[1], e.created_at, e.account_email);
    if (e.kind === 'change' && e.detail?.step === 'Made') typed(by.get(e.model_id), 'Change made', by.get(e.model_id)?.life?.changes?.find((c) => c.id === e.detail.change_id)?.made_on, e.created_at, e.account_email);
  }
  put('old_dates', `Dates typed in more than ${LATE_DAYS} days after the day itself`, late);

  put('drills', 'Drills that prove little', drills.filter((d) => by.has(d.model_id) && d.result === 'Pass').flatMap((d) => {
    const m = by.get(d.model_id), minutes = d.stopped_at ? (ms(d.stopped_at) - ms(d.created_at)) / 6e4 : null;
    const said = [minutes !== null && minutes < QUICK_MINUTES && 'it was over in less than a minute', same(d.started_account, d.checked_account) && 'the sign-in that started it also checked it', d.place === 'Test system' && 'it ran on the test system', !filesOf(m, 'drill', d.id).length && 'no file is attached'].filter(Boolean);
    // One of these alone is normal. Two or more leave little behind the word "passed".
    return said.length > 1 ? [row(m, `Passed on ${day(on(d.created_at))}, checked by ${d.done_by}, but ${said.length > 2 ? `${said.slice(0, -1).join(', ')} and ${said.at(-1)}` : said.join(' and ')}.`, d.checked_account, on(d.created_at))] : [];
  }));
  put('taken_back', 'Proof files taken back', withdrawals.map((w) => row(by.get(w.model_id), `${w.file_name}, taken back by ${w.taken_by}: ${w.reason}`, w.account_email, on(w.created_at))));

  put('changed', 'Models changed since they were approved', models.flatMap((m) => (m.go_live?.changed || []).map((c) => row(m, `${c.label}: ${c.from || 'empty'} became ${c.to || 'empty'}, after the approval of ${day(on(m.go_live.approval?.created_at))}.`))));
  put('open_points', 'Approvals given with points still open', openThen);
  // One save writes one time on every row, so a decision for many models at once can always be told from many decisions.
  const acts = new Map();
  for (const [list, what] of [[decisions.filter((d) => d.action !== 'Imported'), () => 'Risk tiers'], [approvals.filter((a) => a.step === 'Approved'), (a) => `Going ${a.to_status.toLowerCase()}`]]) {
    for (const x of list) { const m = by.get(x.model_id), k = `${what(x)} ${x.account_email} ${ms(x.created_at)}`; if (!m) continue; if (!acts.has(k)) acts.set(k, { x, what: what(x), who: x.decided_by || x.done_by, models: [] }); acts.get(k).models.push(m); }
  }
  put('together', `Decisions made for ${TOGETHER} or more models in one step`, [...acts.values()].filter((g) => g.models.length >= TOGETHER).map(({ x, what, who, models: these }) => {
    const high = these.filter((m) => m.tier === 'High').length;
    return { model: null, text: `${what}: ${these.length} models approved by ${who} in one step${high ? `, ${high} of them High risk now` : ''}. Be ready to show that each one was looked at.`, who: x.account_email || null, on: on(x.created_at) };
  }));

  const quick = [];
  for (const { m, x } of life('findings')) if (x.closed_on && x.status !== 'Open' && x.created_at && on(x.created_at) === x.closed_on) quick.push(row(m, `Finding, ${x.severity}: ${x.title}. ${x.status} the day it was written down.`, x.closed_account, x.closed_on));
  for (const { m, x } of life('incidents')) { const c = x.steps?.find((s) => s.kind === 'Closed'); if (c?.created_at && x.created_at && on(c.created_at) === on(x.created_at)) quick.push(row(m, `Incident: ${x.title}. Closed the day it was written down.`, c.account_email, on(c.created_at))); }
  put('same_day', 'Records closed the day they were written down', quick);
  const edits = events.filter((e) => e.kind === 'finding_edited'), everHigh = new Set(edits.filter((e) => e.detail?.fields?.severity?.includes('High')).map((e) => e.detail.finding_id));
  put('softened', 'Findings reworded, made less serious, given more time or left without an owner', edits.flatMap((e) => {
    const { severity: s, due_on: d, title: t, detail: w, owner: o } = e.detail?.fields || {}, m = by.get(e.model_id), said = [s && RANK[s[1]] < RANK[s[0]] && `from ${s[0]} to ${s[1]}`, d && d[0] && (!d[1] || d[1] > d[0]) && (d[1] ? `due ${day(d[1])} instead of ${day(d[0])}` : `no due date instead of ${day(d[0])}`), t && t[0] !== t[1] && `it said "${t[0]}" before`, w && w[0] && w[0] !== w[1] && `its details said "${w[0].length > 160 ? `${w[0].slice(0, 160).trimEnd()}…` : w[0]}" before`, o && o[0] && !o[1] && `no owner, it was with ${o[0]} before`].filter(Boolean);
    return m && said.length ? [row(m, `${e.detail.title}: ${said.join(', ')}. ${e.detail.by ? `${e.detail.by}: ${e.detail.why}` : s || d || t || w || o ? 'No reason on record.' : ''}`, e.account_email, on(e.created_at))] : [];
  }));
  put('fewer_customers', 'Incidents where the number of customers was lowered', life('incidents').flatMap(({ m, x }) => {
    let was = x.customers ?? null; const out = [];
    for (const s of x.steps || []) { if (s.customers === null || s.customers === undefined) continue; if (was !== null && s.customers < was) out.push(row(m, `${x.title}: ${was.toLocaleString('en-IN')} customers affected became ${s.customers.toLocaleString('en-IN')}.${s.note ? ` ${s.note}` : ''}`, s.account_email, on(s.created_at))); was = s.customers; }
    return out;
  }));
  put('accepted', 'High findings accepted as a risk', life('findings').filter(({ x }) => x.status === 'Risk accepted' && (x.severity === 'High' || everHigh.has(x.id))).map(({ m, x }) => row(m, `${x.title}.${x.severity === 'High' ? '' : ` It was High before, and ${x.severity} when it was accepted.`} Accepted by ${x.closed_by}: ${x.closing_note}`, x.closed_account, x.closed_on)));

  const items = [...groups.values()].filter((g) => g.rows.length);
  // The approvals that count today, for the line on risk tiers.
  const tiers = { same: [], unknown: [], file: [], two: [] };
  for (const m of models) if (m.kind !== 'Rule' && m.status !== 'Decommissioned' && m.tier_approved && m.decision) tiers[tierApproval({ ...m.decision, model_id: m.id }, events)].push(m.id);
  return { items, total: items.reduce((n, g) => n + g.rows.length, 0), tiers, live, off: off.map((p) => ({ from: on(p.from), to: on(p.to), text: sayOff(p) })) };
}

const NONE = 'Nothing. No approval has only one sign-in behind it, the two-person rule was not turned off, and no date, file or closed record in Halvor stands out.';

module.exports = { easier, settingsDiff, LATE_DAYS, NONE, tierApproval, ruleOff, sayOff, inspector };

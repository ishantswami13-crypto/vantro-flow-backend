'use strict';
// lib/domain/modelInventory/logic.js — what the inventory works out by itself:
// score, tier, due dates, missing fields, points to fix and the summary. Pure
// functions, no database. Same rules as the formulas in
// model-inventory-template.xlsx, with three deliberate differences:
//   - a rescored model keeps the higher of its last approved tier and its new
//     score until a person approves, so a rescore can never quietly lower it;
//   - the limits count models only. The workbook also counts live fixed rules,
//     which makes the overdue share look smaller than it is;
//   - "Not public" counts as not known everywhere, not only in the missing list.

const { FACTORS, DEFAULT_SETTINGS, MISSING, CHECKS, GAPS, TIERS, STATUS, TYPES, FIELDS } = require('./catalog');

const { signals } = require('./lifecycle');

const RANK = { Low: 1, Medium: 2, High: 3 };
const ROUTES = ['Senior management committee', 'Authority the committee delegates to', 'Whoever approves the rule', 'Score it first'];
/** An AI that acts or uses other systems by itself is an agent, whatever type it was given. */
const actsAlone = (m) => m.model_type === 'Agentic AI' || m.acts_alone === 'Yes';
const isLive = (m) => m.status === 'Live' || m.status === 'Live with exception';
/** Names for a table: where two models share one, the ID and what else sets them apart come with it. */
function nameIn(models) {
  const seen = new Map();
  for (const m of models) { const k = m.name.trim().toLowerCase(); seen.set(k, (seen.get(k) || 0) + 1); }
  return (m) => (seen.get(m.name.trim().toLowerCase()) > 1 ? `${m.name} (${[m.model_ref, [m.business_area, m.vendor].find((x) => x && x !== 'Not public')].filter(Boolean).join(', ')})` : m.name);
}
const same = (a, b) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

/** Today's date in India, as YYYY-MM-DD. */
function todayIST(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** Excel's EDATE: the same day n months on, or the last day of that month. */
function addMonths(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1 + n + 1, 0));
  return new Date(Date.UTC(last.getUTCFullYear(), last.getUTCMonth(), Math.min(d, last.getUTCDate()))).toISOString().slice(0, 10);
}

function calcScore(scores, settings = DEFAULT_SETTINGS) {
  if (!Array.isArray(scores) || scores.length !== FACTORS.length || scores.some((s) => ![1, 2, 3].includes(s))) return null;
  const groups = {};
  for (const g of ['Materiality', 'Complexity', 'Other']) {
    const v = scores.filter((_, i) => FACTORS[i].group === g);
    groups[g] = v.reduce((a, b) => a + b, 0) / v.length;
  }
  const w = settings.weights;
  const avg = groups.Materiality * w.Materiality + groups.Complexity * w.Complexity + groups.Other * w.Other;
  const score = Math.round(((avg - 1) / 2) * 100 + 1e-9);
  // Role in the decision + effect on customers; money at stake + regulatory weight.
  let forced = null;
  if (settings.alwaysHigh.decidesAndHarms && scores[0] === 3 && scores[2] === 3) forced = 'It decides, and it can seriously harm a customer.';
  else if (settings.alwaysHigh.bigMoneyRegulated && scores[1] === 3 && scores[8] === 3) forced = 'It moves big money for a regulated duty.';
  const byScore = score >= settings.cutoffs.High ? 'High' : score >= settings.cutoffs.Medium ? 'Medium' : 'Low';
  return { score, groups, tier: forced ? 'High' : byScore, forced: forced && byScore !== 'High' ? forced : null };
}

/**
 * The tier that counts, and whether a person has approved it. `decision` is
 * the latest line in mi_tier_decisions for this model, or null.
 */
function tierOf(model, decision, settings) {
  if (model.kind === 'Rule') return { tier: 'Not needed', approved: true, calc: null, decision: null };
  const calc = calcScore(model.scores, settings);
  if (!calc) return { tier: 'Not scored', approved: false, calc: null, decision: decision || null };
  const current = !!decision && decision.calc_tier === calc.tier && decision.decided_on >= (model.scored_on || '')
    && decision.scores.length === model.scores.length && decision.scores.every((s, i) => s === model.scores[i]);
  if (current) return { tier: decision.tier_after, approved: true, calc, decision };
  const tier = decision && RANK[decision.tier_after] > RANK[calc.tier] ? decision.tier_after : calc.tier;
  return { tier, approved: false, calc, decision: decision || null };
}

// The fields that say what a model is and what it may be used for, not who looks
// after it. An approval is about these, so it is kept with them.
const WHAT = ['name', 'version', 'kind', 'model_type', 'intended_use', 'business_area', 'source', 'vendor'];
const whatIs = (model) => Object.fromEntries(WHAT.map((k) => [k, model[k] || null]));
/** What differs now from the `record` kept with an approval or a request. An old line has none, so it claims nothing. */
const changedSince = (record, model) => WHAT.filter((k) => record && k in record && (record[k] || null) !== (model[k] || null))
  .map((k) => ({ field: k, label: FIELDS.find((f) => f.key === k).label, from: record[k] || null, to: model[k] || null }));

/** What happened since the tier was decided that could change it, in words. */
function tierReasons(model, decision, life, sig) {
  const on = decision.decided_on, after = (d) => !!d && d > on, out = [];
  // A check of older data, or an incident noticed that same day, is still news when it was written down after the approval.
  const late = (x) => !!x?.created_at && !!decision.created_at && Date.parse(x.created_at) > Date.parse(decision.created_at);
  // An older decision did not keep what it was about, so it claims nothing.
  for (const c of changedSince(decision.about, model).filter((x) => ['intended_use', 'business_area', 'model_type', 'source'].includes(x.field))) out.push(`${c.label} changed`);
  const big = (life?.changes || []).find((c) => c.status === 'Made' && c.size === 'Big' && after(c.made_on));
  if (big) out.push(`A big change was made on ${sayDay(big.made_on)}`);
  const bad = (life?.incidents || []).find((i) => i.state !== 'Mistake' && i.severity === 'High' && (after(i.noticed_on) || late(i)));
  if (bad) out.push(`A High incident was noticed on ${sayDay(bad.noticed_on)}`);
  if (sig?.check?.state === 'Over' && (after(sig.check.data_to) || late(sig.check))) out.push('Its performance went outside its limits');
  return out;
}
const sayDay = (iso) => iso.split('-').reverse().join('/');

/** Everything the grey columns of the workbook show, for one model. */
function computeModel(model, { decision = null, lastPass = null, lastTest = null, switched = null, life = null, goLive, settings = DEFAULT_SETTINGS, today = todayIST() } = {}) {
  const blank = (k) => !model[k] || model[k] === 'Not public';
  const t = tierOf(model, decision, settings);
  const sig = life ? signals(life, model, today, addMonths) : null;
  const rule = model.kind === 'Rule';
  const gone = model.status === 'Decommissioned';
  const live = isLive(model);
  const ai = !!model.model_type && model.model_type !== 'Statistical';
  // Without a tier, the longest interval of all counts: later than that is late whatever the tier turns out to be.
  const months = settings.months[t.tier], slowest = Object.fromEntries(['validate', 'check'].map((k) => [k, Math.max(...Object.values(settings.months).map((x) => x[k]))]));
  // A date that has not come yet says nothing about a validation.
  const ahead = !!model.last_validated_on && model.last_validated_on > today;
  const nextValidation = model.last_validated_on && !ahead && !rule && !gone ? addMonths(model.last_validated_on, (months || slowest).validate) : null;
  // A test that did not pass after the last one that did leaves no date to wait for: it is due now.
  const failed = !!lastTest && lastTest.result !== 'Pass';
  const nextCheck = sig?.check && live && !rule ? addMonths(sig.check.data_to, (months || slowest).check) : null;
  const nextSwitchTest = lastPass && !failed && months && !gone ? addMonths(lastPass, months.switchOff) : null;
  const tierReviewDue = !rule && model.scores && model.scored_on ? addMonths(model.scored_on, 12) : null;

  let route;
  if (gone) route = 'No longer in use';
  else if (rule) route = 'Whoever approves the rule';
  else if (t.tier === 'High' || model.model_type === 'Generative AI' || actsAlone(model) || model.status === 'Live with exception') route = 'Senior management committee';
  else route = t.tier === 'Not scored' ? 'Score it first' : 'Authority the committee delegates to';

  const early = model.status === 'Proposed' || model.status === 'In validation';
  const lack = {
    'Model or rule': blank('kind'), 'Why decided': blank('kind_reason'), 'Intended use': blank('intended_use'), 'Type of model': blank('model_type'),
    Owner: blank('owner'), Developer: blank('developer'), Validator: blank('validator'), Approver: blank('approver'),
    'Risk tier': t.tier === 'Not scored', 'Date commissioned': !early && blank('commissioned_on'), 'Next review date': !early && !gone && !nextValidation,
    'Takes input from': blank('inputs_from'), 'Feeds into': blank('feeds_into'), 'Past findings': blank('past_findings') && !sig?.any,
  };
  const forRule = new Set(['Model or rule', 'Why decided', 'Intended use', 'Owner', 'Approver']);
  const missing = MISSING.filter((k) => lack[k] && (!rule || forRule.has(k)));

  // Only a live model runs on its approval, and a fixed rule needs none.
  // The tier was decided on what was known then. What came later is a reason to look again before the year is over.
  const again = !rule && t.approved && decision ? tierReasons(model, decision, life, sig) : [];
  const changed = live && !rule && goLive?.approval ? changedSince(goLive.approval.record, model) : [];
  const hit = {
    // Only where the approvals were read. Left out, nothing is claimed either way.
    'Live without approval': live && !!goLive && goLive.approval?.to_status !== model.status,
    'Changed since approval': changed.length > 0,
    'Waiting for approval to go live': !!goLive?.ask,
    'Tier not approved by the risk team': t.tier !== 'Not scored' && !t.approved,
    'Validator is not independent': !blank('validator') && (same(model.validator, model.owner) || same(model.validator, model.developer)),
    'Validation missing': live && !model.last_validated_on,
    'Validation date is in the future': !gone && ahead,
    'Validation overdue': live && !!nextValidation && nextValidation < today,
    'Tier review overdue': !!tierReviewDue && tierReviewDue < today,
    'No fallback': live && blank('fallback'),
    'Nobody named to switch it off': live && ai && blank('switch_off_by'),
    'Switch-off never passed': live && ai && !lastPass,
    'Last switch-off test not passed': live && failed,
    'Switch-off test overdue': live && ai && !!nextSwitchTest && nextSwitchTest < today,
    'Customers not told it is AI': live && ai && model.customer_facing === 'Yes' && model.customers_told !== 'Yes',
    'Vendor contract gap': live && (model.source === 'Vendor' || model.source === 'In-house on a vendor model') && (model.vendor_contract !== 'Yes' || !!model.vendor_refused?.length || (model.claims?.contract?.detail?.ends_on || today) < today),
    'Exception has no end date': model.status === 'Live with exception' && !model.exception_ends_on,
    'Exception has ended': model.status === 'Live with exception' && !!model.exception_ends_on && model.exception_ends_on < today,
    'Still to decide if it is a model': model.kind === 'Unsure',
    'Switch-off not confirmed': !!switched && !switched.confirmed,
    'Finding overdue': !!sig?.overdue,
    'Validation not reported in time': !!sig?.lateReport,
    'Not fit for use, but live': live && !switched && sig?.outcome === 'Not fit for use',
    'Not validated since a big change': live && !!sig?.bigChangeOpen,
    // A big change that waits for its validation says the same with more detail.
    'This version was not validated': live && !!sig?.otherVersion && !sig.bigChangeOpen,
    'Change waiting for approval': !!sig?.waiting,
    'Performance outside its limits': live && sig?.check?.state === 'Over',
    'Incident not closed': !!sig?.incidents,
    'Performance check overdue': !!nextCheck && nextCheck < today,
    'Performance to watch': live && sig?.check?.state === 'Watch',
    'Risk tier to look at again': again.length > 0,
    'Change made before it was approved': !!sig?.madeFirst,
    'Customer not answered in time': !!sig?.unanswered,
    'Takes a result from a retired model': live && !!model.fed_by_retired?.length,
    'One group treated much worse': live && !!sig?.fairness.some((f) => f.state === 'Over'),
  };
  // One that is out of use has one open point at most: why it went, and until when its record is kept (paragraphs 22 and 42).
  const attention = rule ? [] : gone ? (goLive && !model.builtin && !model.claims?.retired ? ['Retired, and not written down why'] : []) : CHECKS.filter((k) => hit[k]);

  return {
    tier: t.tier, tier_approved: t.approved, calc: t.calc, decision: t.decision, route,
    next_validation_on: nextValidation, last_switch_test_on: lastPass, last_switch_test: lastTest, /** It passed, and no later test did not. */ switch_proved: !!lastPass && !failed, next_switch_test_on: nextSwitchTest, tier_review_due: tierReviewDue, next_check_on: nextCheck, tier_again: again,
    missing, attention, switch: switched, signals: sig,
    ...(goLive && { go_live: { ...goLive, ask: goLive.ask && { ...goLive.ask, changed: changedSince(goLive.ask.record, model) }, changed } }),
  };
}

// A model that was never validated is worse than one that is late, so all count against the limit.
const VALIDATION_LATE = ['Validation missing', 'Validation date is in the future', 'Validation overdue'];

/** What went wrong in a switch-off test that did not pass, in words: "it did not stop". */
function whatFailed(t) {
  const said = [t.stopped === false && 'it did not stop', t.nothing_calls === false && 'something still called it', t.fallback_worked === false && 'the fallback did not work'].filter(Boolean);
  return said.length ? said.join(', ').replace(/, ([^,]*)$/, ' and $1') : t.result === 'Partly' ? 'only part of it worked' : 'nobody wrote down what went wrong';
}

/** The date of the last validation was only typed in: no validation on record finished on that day or later. */
const dateOnly = (m) => !!m.last_validated_on && !(m.life?.validations || []).some((v) => v.finished_on >= m.last_validated_on);

const plain = (s) => ` ${String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
/** Whether "Takes input from" names this company, or one of the models it supplies. Two words of a model's name are enough: "bureau score" for "Credit bureau score". */
/** "Credit bureau score" is also called "bureau score". Only a name that ends in what a model gives: "bank statement" alone is data. */
const shortNames = (name) => { const w = plain(name).trim().split(' '); return /^(scores?|scorecards?|models?|ratings?|grades?|estimates?|flags?|results?|predictions?|forecasts?|index|segments?)$/.test(w.at(-1)) ? w.slice(1, -1).map((_, i) => ` ${w.slice(i + 1).join(' ')} `) : []; };
function takesFrom(m, company, supplied) {
  const items = m.inputs_from && m.inputs_from !== 'Not public' ? m.inputs_from.split(/[,;\n]/).map(plain).filter((x) => x.trim()) : [];
  const has = (x, w) => plain(w).trim().length > 2 && x.includes(plain(w));
  return items.some((x) => company.some((c) => has(x, c)) || supplied.some((s) => s.id !== m.id && (has(x, s.name) || has(x, s.model_ref) || shortNames(s.name).some((w) => x.includes(w)))));
}
/** The live models that take a result from a company without being bought from it. */
const fedBy = (live, mine, company) => live.filter((m) => !mine.includes(m) && takesFrom(m, company, mine));

/** The other companies whose services it runs on or sends customer data to. "Zylo's own servers" are not ours. */
function outsideServices(m) {
  const named = [m.claims?.built_on?.detail?.service, m.claims?.data_place?.detail?.service].filter((s) => s && !/\b(our own|our (servers?|computers?|data cent(re|er)s?|machines?|office)|on premises?|on prem|in house|none|not known|no service)\b|^ (own|local) (servers?|computers?|machines?) /.test(plain(s)));
  return named.filter((s, i) => named.findIndex((x) => plain(x) === plain(s)) === i);
}
/** A company's name without what only says its legal form or that it is a service: "Zylo Analytics Pvt Ltd" and "Zylo Analytics cloud" are one. */
const bareName = (s) => plain(plain(s).replace(/ (private|pvt|limited|ltd|llp|inc|corp|corporation|plc|gmbh|company|co|cloud|servers?|hosting|api|service|services|platform)(?= )/g, '').replace(/ (private|pvt|limited|ltd|llp|inc|corp|corporation|plc|gmbh|company|co|cloud|servers?|hosting|api|service|services|platform)(?= )/g, ''));

/** Totals over computed models ({ ...model, ...computeModel() }). */
function summarise(models, settings = DEFAULT_SETTINGS) {
  const tiers = [...TIERS, 'Not scored'];
  const table = (keys, field, list) => keys.map((k) => {
    const rows = list.filter((m) => m[field] === k);
    const by = Object.fromEntries(tiers.map((t) => [t, rows.filter((m) => m.tier === t).length]));
    return { name: k, ...by, total: tiers.reduce((a, t) => a + by[t], 0) };
  });
  const tally = (keys, field) => Object.fromEntries(keys.map((k) => [k, models.filter((m) => m[field].includes(k)).length]));
  const notRule = models.filter((m) => m.kind !== 'Rule');
  const live = notRule.filter(isLive);
  const share = (n) => (live.length ? n / live.length : 0);
  const vendors = new Map();
  // `provider` is the company that several spellings were joined under.
  for (const m of live) if (m.vendor && m.vendor !== 'Not public') { const v = m.provider || m.vendor.trim(), k = v.toLowerCase(), x = vendors.get(k) || { name: v, mine: [] }; x.mine.push(m); vendors.set(k, x); }
  // A company also carries the models that run on its service, whoever built them.
  for (const m of live) for (const runs of outsideServices(m)) {
    const own = plain(runs), bare = bareName(runs.split(/[,;(\n]/)[0]), names = (x) => [x.name, ...x.mine.map((y) => y.vendor)].filter((n) => plain(n).trim().length > 2), all = [...vendors.values()];
    // The first word alone is enough where only one company here starts with it.
    const starts = bare.trim().length > 3 ? all.filter((x) => names(x).some((n) => bareName(n).startsWith(bare) || (bareName(n).trim().length > 3 && bare.startsWith(bareName(n))))) : [];
    const v = all.find((x) => names(x).some((n) => own.includes(plain(n)))) || (starts.length === 1 ? starts[0] : null) || { name: runs.split(/[,;(\n]/)[0].trim().slice(0, 100), mine: [] };
    if (!v.mine.includes(m)) { v.mine.push(m); v.runs = (v.runs || 0) + 1; }
    vendors.set(v.name.toLowerCase(), v);
  }
  for (const v of vendors.values()) { v.fed = fedBy(live, v.mine, [v.name, ...v.mine.map((m) => m.vendor)]).length; v.n = v.mine.length + v.fed; }
  const top = [...vendors.values()].sort((a, b) => b.n - a.n)[0] || null;
  const dated = live.filter((m) => m.last_validated_on && !VALIDATION_LATE.some((k) => m.attention.includes(k)) && m.life && dateOnly(m)).length;
  // What happened in the last 12 months: one serious incident, or a second one of any size.
  const since = addMonths(settings.today || todayIST(), -12), hurt = (m) => { const l = (m.life?.incidents || []).filter((i) => i.state !== 'Mistake' && i.noticed_on >= since); return l.length > 1 || l.some((i) => i.severity === 'High'); };
  const limit = (key, name, n, extra) => ({ key, name, count: n, of: live.length, now: share(n), limit: settings.limits[key], ...(settings.by_policy?.[key] !== undefined && { in_settings: settings.by_policy[key] }), over: share(n) > settings.limits[key] + 1e-9, ...(settings.unset?.includes(key) && { starting: true }), ...extra });
  return {
    entries: models.length,
    models: notRule.filter((m) => m.status !== 'Decommissioned').length,
    rules: models.length - notRule.length,
    live: live.length,
    byTier: Object.fromEntries(tiers.map((t) => [t, notRule.filter((m) => m.status !== 'Decommissioned' && m.tier === t).length])),
    byStatus: table(STATUS, 'status', notRule),
    byType: table(TYPES, 'model_type', notRule.filter((m) => m.status !== 'Decommissioned')),
    routes: Object.fromEntries(ROUTES.map((r) => [r, models.filter((m) => m.route === r).length])),
    withMissing: models.filter((m) => m.missing.length).length,
    missingFields: models.reduce((a, m) => a + m.missing.length, 0),
    withAttention: models.filter((m) => m.attention.length).length,
    missing: tally(MISSING, 'missing'),
    attention: tally(CHECKS, 'attention'),
    limits: [
      limit('overdueValidation', 'Live models with validation missing or overdue', live.filter((m) => VALIDATION_LATE.some((k) => m.attention.includes(k))).length, dated ? { note: `${dated} more ${dated === 1 ? 'has' : 'have'} only a date, with no report in Halvor` } : {}),
      limit('exceptions', 'Live models running with an exception', live.filter((m) => m.status === 'Live with exception').length),
      limit('oneVendor', 'Live models that rely on one vendor', top ? top.n : 0, { vendor: top ? top.name : null, ...((top?.fed || top?.runs) && { note: [top.runs && `${top.runs} of them ${top.runs === 1 ? 'runs' : 'run'} on its service`, top.fed && `${top.fed} of them ${top.fed === 1 ? 'takes' : 'take'} a result from it as an input`].filter(Boolean).join('. ') }) }),
      limit('outside', 'Live models outside their performance limits', live.filter((m) => m.attention.includes('Performance outside its limits')).length),
      limit('incidents', 'Live models with a serious or a repeated incident in 12 months', live.filter(hurt).length),
    ],
    facts: {
      vendorModels: models.filter((m) => m.source === 'Vendor' || m.source === 'In-house on a vendor model').length,
      undecided: models.filter((m) => m.kind === 'Unsure' || !m.kind).length,
      entries: models.length,
      withMissing: models.filter((m) => m.missing.length).length,
      exceptions: live.filter((m) => m.status === 'Live with exception').length,
      committeeModels: models.filter((m) => m.route === ROUTES[0]).length,
      liveAgents: live.filter(actsAlone).length,
    },
  };
}

/** Whether the reason for "Not applicable" is one: at least 15 characters, and mostly words. */
const saysWhy = (t) => { const s = (t || '').trim(); return s.length >= 15 && (s.match(/[\p{L}\p{N}]/gu) || []).length >= 10; };

/** The gap tracker: each requirement, the lender's answer, and what the inventory shows. */
function computeGaps(rows, models, summary, today = todayIST()) {
  const by = new Map(rows.map((r) => [r.gap_key, r]));
  return GAPS.map((g) => {
    const a = by.get(g.key) || {};
    const status = a.status || 'Not started';
    let check;
    if (status === 'Not applicable') check = saysWhy(a.missing) ? 'Not applicable' : 'Say why';
    else if (status === 'Done') check = a.evidence ? 'Done' : 'No evidence';
    else if (!a.owner) check = 'No owner';
    else if (!a.due_on) check = 'No due date';
    else check = a.due_on < today ? 'Overdue' : 'On time';
    let live = null;
    if (g.live) {
      const L = g.live;
      if (L.fact) live = { count: summary.facts[L.fact], bad: !!L.bad, filter: L.filter || null };
      else if (L.missing) live = { count: models.filter((m) => m.status !== 'Decommissioned' && m.missing.includes(L.missing)).length, bad: true, filter: { missing: L.missing } };
      else {
        const checks = [].concat(L.check);
        live = { count: models.filter((m) => checks.some((c) => m.attention.includes(c))).length, bad: true, filter: { attention: checks.join(',') } };
      }
      live.text = live.count === 1 ? L.one || L.text : L.text;
    }
    return { key: g.key, area: g.area, paragraph: g.paragraph, ask: g.ask, status, owner: a.owner || null, due_on: a.due_on || null, missing: a.missing || null, evidence: a.evidence || null, noted: a.noted || {}, check, live, ...(a.policy === undefined ? {} : { policy: a.policy }) };
  });
}

/**
 * Every review with a date, and every one that was never done: the list a risk
 * team works through. Soonest first, with never done at the top.
 */
function reviews(models, gaps, today = todayIST()) {
  const out = [];
  const days = (iso) => Math.round((Date.parse(iso) - Date.parse(today)) / 864e5);
  const add = (what, due, who, on) => out.push({ what, due_on: due || null, days: due ? days(due) : null, state: !due ? (on.no_date ? 'No date' : 'Never done') : due < today ? 'Overdue' : 'Due', who: who || null, ...on });
  for (const m of models) {
    if (m.kind === 'Rule' || m.status === 'Decommissioned') continue;
    const on = { model_id: m.id, model_ref: m.model_ref, name: m.name, tier: m.tier, gap_key: null };
    if (m.next_validation_on) add('Validation', m.next_validation_on, m.validator, on);
    else if (m.attention.includes('Validation missing')) add('Validation', null, m.validator, on);
    if (m.tier_review_due) add('Tier review', m.tier_review_due, m.owner, on);
    if (m.next_switch_test_on) add('Switch-off test', m.next_switch_test_on, m.switch_off_by || m.owner, on);
    else if (m.attention.includes('Last switch-off test not passed')) add('Switch-off test', m.last_switch_test.on, m.switch_off_by || m.owner, { ...on, not_passed: whatFailed(m.last_switch_test) });
    else if (m.attention.includes('Switch-off never passed')) add('Switch-off test', null, m.switch_off_by || m.owner, on);
    if (m.status === 'Live with exception' && m.exception_ends_on) add('Exception ends', m.exception_ends_on, m.owner, on);
    if (m.next_check_on) add('Performance check', m.next_check_on, m.owner, on);
    const contract = isLive(m) && (m.source === 'Vendor' || m.source === 'In-house on a vendor model') ? m.claims?.contract?.detail?.ends_on : null;
    if (contract) add('Vendor contract ends', contract, m.owner, on);
    if (isLive(m)) for (const [claim, field, what] of [['exit_plan', 'review_on', 'Exit plan review'], ['training', 'next_due', 'Training'], ['agent', 'next_review', 'Agent access review']]) {
      const at = m.claims?.[claim]?.detail?.[field];
      if (at && (claim !== 'agent' || actsAlone(m))) add(what, at, claim === 'exit_plan' ? m.claims.exit_plan.detail.owner : m.owner, on);
    }
    for (const u of m.signals?.unreported || []) add('Report to committee', u.due_on, m.validator, on);
    for (const f of m.signals?.findings || []) add('Finding', f.due_on, f.owner, { ...on, name: `${m.name}: ${f.title}`, no_date: true });
  }
  const policy = gaps.find((g) => g.key === 'policy')?.policy;
  if (policy?.review_on) add('Policy review', policy.review_on, policy.approved_by, { model_id: null, model_ref: null, name: `Model risk policy, version ${policy.version}`, tier: null, gap_key: 'policy' });
  for (const g of gaps) {
    if (!g.due_on || !isOpen(g)) continue;
    add('RBI requirement', g.due_on, g.owner, { model_id: null, model_ref: null, name: `${paragraphs(g.paragraph)}: ${g.ask}`, tier: null, gap_key: g.key });
  }
  const rank = (r) => RANK[r.tier] || 0;
  return out.sort((a, b) => (a.due_on || '').localeCompare(b.due_on || '') || rank(b) - rank(a) || a.name.localeCompare(b.name));
}

/** "Paragraph 12", and "Paragraphs 12, 13". */
const paragraphs = (p) => `Paragraph${/[,-]|\b(and|to)\b/.test(p) ? 's' : ''} ${p}`;

/** Whether a requirement still needs work: by the record where it was read, else by what a person set. */
const isOpen = (g) => (g.state ? g.state === 'Open' : g.check !== 'Done' && g.check !== 'Not applicable');

/** The one count of the RBI requirements. done = shown by the record + written evidence. */
function gapTotals(gaps, today = todayIST()) {
  const open = gaps.filter(isOpen), na = gaps.filter((g) => !isOpen(g) && g.check === 'Not applicable');
  return {
    total: gaps.length, open: open.length,
    done: gaps.length - open.length - na.length,
    shown: gaps.filter((g) => g.state === 'Shown').length,
    written: gaps.filter((g) => g.state === 'Written').length,
    notApplicable: na.length,
    clashes: gaps.filter((g) => g.clash).length,
    overdue: open.filter((g) => g.due_on && g.due_on < today).length,
    noOwner: open.filter((g) => !g.owner).length,
    noDueDate: open.filter((g) => !g.due_on).length,
  };
}

/** The live models that name a retired one in "Takes input from": Map of id to the names of those retired models. */
function fedByRetired(models) {
  const gone = models.filter((m) => m.status === 'Decommissioned'), out = new Map();
  if (gone.length) for (const m of models) {
    if (!isLive(m)) continue;
    // Another model of the same name may have taken its place.
    const from = gone.filter((g) => takesFrom(m, [], [g]) && !models.some((x) => x !== g && x.status !== 'Decommissioned' && plain(x.name) === plain(g.name)));
    if (from.length) out.set(m.id, from.map((g) => g.name));
  }
  return out;
}

module.exports = { outsideServices, fedByRetired, tierReasons, whatFailed, nameIn, todayIST, addMonths, calcScore, tierOf, computeModel, summarise, computeGaps, saysWhy, gapTotals, isOpen, VALIDATION_LATE, dateOnly, paragraphs, reviews, fedBy, actsAlone, isLive, whatIs, changedSince, ROUTES, RANK };

'use strict';
// lib/domain/modelInventory/evidence.js — for each RBI requirement in the gap
// tracker: what Halvor has on record, what is still open and in which models.
//
// Three honest states. "Shown" means the record itself shows it, with nothing
// open. An empty list shows nothing: "0 of 0 live models" is not proof, and a
// date that someone typed is not a validation. "Written" means a person marked it done and wrote the evidence, but
// Halvor holds nothing that proves it. Everything else is "Open".

const { GAPS, TYPES } = require('./catalog');
const { isLive, computeGaps } = require('./logic');
const { backed } = require('./proof');

const n = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const AI_TYPES = TYPES.filter((t) => t !== 'Statistical');

/** `proof`: requirement key → { items, files } that stand behind it, for the report. */
function evidence({ gaps, models, summary, vendors = [], twoPeople = false, today, proof = null }) {
  const real = models.filter((m) => m.kind !== 'Rule'), live = real.filter(isLive), inUse = real.filter((m) => m.status !== 'Decommissioned');
  const vendor = live.filter((m) => m.source === 'Vendor' || m.source === 'In-house on a vendor model'), ai = live.filter((m) => AI_TYPES.includes(m.model_type));
  const has = (point) => (m) => m.attention.includes(point);
  const life = (key) => real.flatMap((m) => (m.life?.[key] || []).map((x) => ({ m, x })));
  const vals = life('validations'), finds = life('findings'), changes = life('changes'), checked = live.filter((m) => m.signals?.check);
  // Those that can refuse credit, set a price or start recovery, by the lender's own scores.
  const hurts = live.filter((m) => m.scores && m.scores[0] >= 2 && m.scores[2] === 3), tested = live.filter((m) => m.signals?.fairness?.length), used = vendors.filter((v) => v.live), sent = (k) => used.filter((v) => v.items[k]?.status === 'Received').length;
  const of = (list, all) => `${list.length} of ${all.length}`;
  const open = (text, list) => (list.length ? [{ text, models: list.map((m) => ({ id: m.id, name: m.name, model_ref: m.model_ref })) }] : []);
  const point = (name, text = name) => open(text, real.filter(has(name)));

  const latest = (m) => m.life?.validations?.[0] || null;
  // A yes counts as shown only with what stands behind it: clauses, the words, who runs the fallback.
  const bare = (list, claim, lacks) => { const m = list.filter((x) => !backed(x, claim)); return m.length ? [`${n(m.length, 'live model')} ${m.length === 1 ? 'has' : 'have'} ${lacks}.`] : []; };
  const filed = (about) => { const c = real.flatMap((m) => (m.proofs || []).filter((p) => p.about === about && !p.taken_back)); return c.length ? [`${n(c.length, 'proof file')} attached.`] : []; };
  const signed = (list, about) => { const w = list.filter(({ m, x }) => (m.proofs || []).some((p) => p.about === about && p.ref_id === x.id && !p.taken_back)).length; return w; };
  const dated = live.filter((m) => !latest(m) && m.last_validated_on && m.last_validated_on <= today);
  // Lines that count live models say so plainly when there is none.
  const ofLive = (line) => [live.length ? line() : 'No model is live yet.'];

  // { lines: what is on record, open: what is not right, proves: the record alone can show this one }
  const by = {
    responsibility: () => ({ lines: vendor.length ? [`${n(vendor.length, 'live vendor model')} in the inventory, ${vendor.filter((m) => m.owner).length} with a named owner in your company.`] : [], open: open('Vendor model with no owner', vendor.filter((m) => !m.owner)) }),
    model_or_rule: () => ({ proves: true, lines: [`${n(real.filter((m) => m.kind === 'Model').length, 'model')} and ${n(models.length - real.length, 'fixed rule')}, with the reason written for ${models.filter((m) => m.kind_reason).length} of ${models.length}.`], open: [...open('Not decided yet', real.filter((m) => m.kind !== 'Model')), ...open('No reason written', models.filter((m) => m.kind && m.kind !== 'Unsure' && !m.kind_reason))] }),
    full_list: () => ({ lines: [`${n(models.length, 'entry', 'entries')}: ${live.length} live, ${n(real.filter((m) => m.status === 'Decommissioned').length, 'retired model')} kept.`], open: [] }),
    fields: () => ({ proves: true, lines: [`${of(models.filter((m) => !m.missing.length), models)} entries have every field.`], open: open('Fields missing', models.filter((m) => m.missing.length)) }),
    tiering: () => ({ proves: inUse.length > 0, lines: [`High ${summary.byTier.High}, Medium ${summary.byTier.Medium}, Low ${summary.byTier.Low}. ${of(inUse.filter((m) => m.tier_approved), inUse)} tiers approved by a named person${twoPeople ? ', who cannot be the one who scored it' : ''}.`], open: [...open('No tier', inUse.filter((m) => !m.tier)), ...open('Tier not approved', inUse.filter((m) => m.tier && !m.tier_approved))] }),
    tier_review: () => ({ proves: inUse.length > 0, lines: [`${of(inUse.filter((m) => m.tier_review_due && m.tier_review_due >= today), inUse)} models have a tier review within the last year.`], open: [...point('Tier review overdue'), ...open('Never reviewed', inUse.filter((m) => !m.tier_review_due))] }),
    independent: () => ({ proves: live.length > 0 && live.every((m) => latest(m)?.independent), lines: vals.length ? [`${of(vals.filter(({ x }) => x.independent), vals)} validations on record were done by someone independent.`] : [], open: [...point('Validator is not independent'), ...open('Last validation was not independent', live.filter((m) => latest(m)?.independent === false)), ...open('No validator named', live.filter((m) => !m.validator))] }),
    validate: () => ({ proves: live.length > 0 && !dated.length, lines: [...ofLive(() => `${of(live.filter((m) => !has('Validation missing')(m) && !has('Validation overdue')(m)), live)} live models have a validation that is in date.`), ...(dated.length ? [`For ${n(dated.length, 'live model')} only a date was typed in. The validation itself is not on record.`] : []), ...(vals.length ? [`${of(vals.filter((v) => signed([v], 'validation')), vals)} validations have a file attached.`] : [])], open: [...point('Validation missing'), ...point('Validation date is in the future'), ...point('Validation overdue'), ...point('Not fit for use, but live')] }),
    findings: () => ({ lines: vals.length || finds.length ? [`${n(vals.length, 'validation')} on record, ${vals.filter(({ x }) => x.reported_on).length} reported to a committee.`, `${n(finds.length, 'finding')}: ${finds.filter(({ x }) => x.status === 'Open').length} open, ${finds.filter(({ x }) => x.status === 'Fixed').length} fixed, ${finds.filter(({ x }) => x.status === 'Risk accepted').length} accepted as a risk.`, ...filed('finding')] : [], open: [...point('Validation not reported in time'), ...point('Finding overdue')] }),
    monitor: () => ({ lines: checked.length ? [`${of(checked, live)} live models have a performance check on record.`] : [], open: open('No performance check on record', live.filter((m) => !m.signals?.check)) }),
    drift: () => ({ lines: checked.length ? [`Last checks: ${checked.filter((m) => m.signals.check.state === 'Within').length} within limits, ${checked.filter((m) => m.signals.check.state === 'Watch').length} to watch, ${checked.filter((m) => m.signals.check.state === 'Over').length} outside.`] : [], open: point('Performance outside its limits') }),
    changes: () => ({ lines: changes.length ? [`${n(changes.length, 'change')} on record: ${['Asked', 'Approved', 'Made', 'Refused', 'Dropped'].map((s) => [s, changes.filter(({ x }) => x.status === s).length]).filter(([, c]) => c).map(([s, c]) => `${c} ${s.toLowerCase()}`).join(', ')}.`] : [], open: [...point('Not validated since a big change'), ...point('Change waiting for approval')] }),
    fallbacks: () => ({ proves: live.length > 0 && live.every((m) => backed(m, 'fallback')), lines: [...ofLive(() => `${of(live.filter((m) => m.fallback), live)} live models say what takes over.`), ...bare(live, 'fallback', 'nothing on who runs the fallback by hand, or when it was last tried')], open: point('No fallback') }),
    go_live: () => { const a = live.filter((m) => m.go_live?.approval); return { lines: a.length ? [`${of(a, live)} live models were approved in Halvor by a named person before or while in use.`] : [], open: [] }; },
    senior_committee: () => ({ lines: [...(summary.facts.committeeModels ? [`${n(summary.facts.committeeModels, 'model')} must go to the committee.`] : []), ...(live.some((m) => m.go_live?.approval) ? [`${of(live.filter((m) => m.go_live?.approval), live)} live models have an approval on record, with who gave it.`] : [])], open: [...point('Live without approval'), ...point('Exception has no end date'), ...point('Exception has ended')] }),
    contracts: () => ({ proves: vendor.length > 0 && vendor.every((m) => backed(m, 'contract')), lines: vendor.length ? [`${of(vendor.filter((m) => !has('Vendor contract gap')(m)), vendor)} live vendor models have a contract that covers documents, audit and exit.`, ...bare(vendor, 'contract', 'no clause numbers on record'), ...filed('contract')] : [], open: point('Vendor contract gap') }),
    concentration: () => { const l = summary.limits.find((x) => x.key === 'oneVendor'); return { lines: l?.count && l.vendor ? [`Most used vendor: ${l.vendor}, ${n(l.count, 'live model')} of ${l.of}. Your limit is ${Math.round(l.limit * 100)}%.`] : [], open: [] }; },
    black_box: () => ({ lines: [...(vendor.some((m) => m.signals?.challenge) ? [`${of(vendor.filter((m) => m.signals?.challenge), vendor)} live vendor models were tested against a second score on your own loans.`] : []), ...(used.some((v) => v.id) ? [`Of ${n(used.length, 'vendor')} behind live models, ${sent('validation')} sent a validation and ${sent('results')} sent results on customers like yours.`] : [])], open: [] }),
    people: () => {
      const seen = live.filter((m) => m.signals?.overrides), wrong = life('incidents').filter(({ x }) => x.kind !== 'Customer complaint'), told = finds.filter(({ x }) => x.source === 'Incident' || x.source === 'Near miss');
      return { lines: [
        ...(seen.length ? [`Decisions against the model were counted and reviewed for ${n(seen.length, 'live model')}.`] : []),
        ...(wrong.length ? [`${n(wrong.length, 'incident or near miss', 'incidents and near misses')} on record, ${wrong.filter(({ x }) => x.state === 'Closed').length} closed with a cause.`] : []),
        ...(told.length ? [`${n(told.length, 'finding')} came from an incident or a near miss.`] : []),
      ], open: point('Incident not closed') };
    },
    no_harm: () => { const c = life('incidents').filter(({ x }) => x.kind === 'Customer complaint'); return { lines: c.length ? [`${n(c.length, 'customer complaint')} about a model on record, ${c.filter(({ x }) => x.state === 'Closed').length} closed with what was put right.`] : [], open: [] }; },
    bias: () => ({ lines: tested.length ? [`${n(tested.length, 'live model')} tested for unequal treatment of customer groups: ${[...new Set(tested.flatMap((m) => m.signals.fairness.map((f) => f.attribute)))].slice(0, 8).join(', ')}.`] : [], open: [...point('One group approved much less often'), ...open('Can harm a customer, and has no test for unequal treatment', hurts.filter((m) => !m.signals?.fairness?.length))] }),
    ai_types: () => ({ lines: AI_TYPES.map((t) => [t, live.filter((m) => m.model_type === t).length]).filter(([, c]) => c).map(([t, c]) => `${t}: ${n(c, 'live model')}.`), open: open('No type set', inUse.filter((m) => !m.model_type)) }),
    stress: () => ({ lines: ai.length ? [`${of(ai.filter((m) => m.last_switch_test_on), ai)} live AI models have passed a switch-off test.`] : [], open: [...point('Switch-off never passed'), ...point('Switch-off test overdue')] }),
    agents: () => ({ lines: [`${n(live.filter((m) => m.model_type === 'Agentic AI').length, 'live AI agent')} in the inventory.`], open: [] }),
    tell_customers: () => { const t = ai.filter((m) => m.customer_facing === 'Yes'); return { proves: t.length > 0 && t.every((m) => backed(m, 'notice')), lines: t.length ? [`${of(t.filter((m) => m.customers_told === 'Yes'), t)} live AI models that customers use say so, and offer a person.`, ...bare(t, 'notice', 'neither the words customers see nor how they reach a person on record'), ...filed('notice')] : [], open: point('Customers not told it is AI') }; },
    switch_off: () => ({ proves: ai.length > 0, lines: ai.length ? [`${of(ai.filter((m) => m.switch_off_by), ai)} live AI models name who can switch them off.`] : [], open: point('Nobody named to switch it off') }),
  };

  const rows = gaps.map((g) => {
    const f = models.length && by[g.key] ? by[g.key]() : { lines: [], open: [] };
    const written = g.status === 'Done' && !!g.evidence;
    const state = g.status === 'Not applicable' && g.missing ? 'Not applicable' : f.open.length ? 'Open' : f.proves ? 'Shown' : written ? 'Written' : 'Open';
    return { key: g.key, area: g.area, paragraph: g.paragraph, ask: g.ask, state, status: g.status, owner: g.owner, due_on: g.due_on, evidence: g.evidence, missing: g.missing, lines: f.lines, open: f.open, clash: g.status === 'Done' && f.open.length > 0, proof: proof ? proof(g.key) : null };
  });
  const count = (s) => rows.filter((r) => r.state === s).length;
  const touched = new Map();
  for (const r of rows) if (r.state !== 'Not applicable') for (const o of r.open) for (const m of o.models) { if (!touched.has(m.id)) touched.set(m.id, { ...m, points: [] }); touched.get(m.id).points.push({ text: o.text, paragraph: r.paragraph }); }
  const rank = new Map(models.map((m) => [m.id, { High: 0, Medium: 1, Low: 2 }[m.tier] ?? 3]));
  return {
    rows, counts: { shown: count('Shown'), written: count('Written'), open: count('Open'), na: count('Not applicable'), total: rows.length }, clashes: rows.filter((r) => r.clash).length,
    byModel: [...touched.values()].sort((a, b) => rank.get(a.id) - rank.get(b.id) || b.points.length - a.points.length || a.name.localeCompare(b.name)),
  };
}

/**
 * The gap tracker as every screen and report counts it. Each requirement
 * carries the state from the record, so a line marked Done that the record
 * contradicts, or that has no evidence, is not counted as done anywhere.
 */
function trackedGaps(rows, models, summary, today) {
  const gaps = computeGaps(rows, models, summary, today);
  const by = new Map(evidence({ gaps, models, summary, today }).rows.map((r) => [r.key, r]));
  return gaps.map((g) => { const r = by.get(g.key); return { ...g, state: r.state, clash: r.clash, check: r.clash && g.check === 'Done' ? 'Points still open' : g.check }; });
}

module.exports = { evidence, trackedGaps, AREAS: [...new Set(GAPS.map((g) => g.area))] };

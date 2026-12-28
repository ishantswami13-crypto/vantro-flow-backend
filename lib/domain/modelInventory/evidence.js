'use strict';
// lib/domain/modelInventory/evidence.js — for each RBI requirement in the gap
// tracker: what Halvor has on record, what is still open and in which models.
//
// Three honest states. "Shown" means the record itself shows it, with nothing
// open. An empty list shows nothing: "0 of 0 live models" is not proof, and a
// date that someone typed is not a validation. What people typed counts as shown
// only with a file behind it, or a passed switch-off test. "Written" means a
// person wrote it down, and nothing more. Everything else is "Open".

const { GAPS, TYPES } = require('./catalog');
const { isLive, actsAlone, computeGaps, saysWhy, dateOnly } = require('./logic');
const { contractEnded, CLAUSES, clausesOf, backed, claimOf, filesOf, canRefuse, olderVersion, EXPLAIN } = require('./proof');
const { rupees } = require('./incidents');
const { pointsList, mayAct, needsFairness, isAi, bought } = require('./points');
const { policyEvidence } = require('./policy');

const n = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const AI_TYPES = TYPES.filter((t) => t !== 'Statistical');
const names = (list) => list.slice(0, 5).map((m) => m.name).join(', ') + (list.length > 5 ? ` and ${list.length - 5} more` : '');
/** "1 of 3 live models has" or "2 of 3 live models have". */
const part = (list, all, what, one, many) => `${list.length} of ${all.length} ${what}${all.length === 1 ? '' : 's'} ${list.length === 1 ? one : many}`;

const agent = actsAlone, told = (m) => isAi(m) && m.customer_facing === 'Yes';
// Which models a requirement is about. While one of them is in use, "Not applicable" cannot be true.
const ABOUT = { contracts: bought, concentration: bought, ai_types: isAi, explain: (m) => isAi(m) || canRefuse(m), bias: needsFairness, drift: isAi, stress: isAi, protect: isAi, switch_off: isAi, agents: agent, tell_customers: told };
// Which entries marked "To confirm" a line about live models may be leaving out. An answer that is not given counts as a maybe.
const every = () => true, maybeBought = (m) => bought(m) || !m.source, maybeAi = (m) => isAi(m) || !m.model_type;
const MAYBE = { responsibility: maybeBought, contracts: maybeBought, concentration: maybeBought, black_box: maybeBought, independent: every, validate: every, monitor: every, drift: every, fallbacks: every, go_live: every, senior_committee: every, people: every,
  bias: (m) => needsFairness(m) || !m.model_type, explain: (m) => maybeAi(m) || canRefuse(m), ai_types: maybeAi, stress: maybeAi, switch_off: maybeAi, agents: (m) => agent(m) || !m.model_type || mayAct(m), tell_customers: (m) => maybeAi(m) && m.customer_facing !== 'No' && m.customer_facing !== 'Not applicable' };
// What is already on record for a model that is not live. The lines about live models leave it out, so it is said on its own.
const claimed = (k) => (m) => !!claimOf(m, k);
const EARLY = { contracts: ['Contract clauses', claimed('contract')], fallbacks: ['A fallback and who runs it', claimed('fallback')], tell_customers: ['What customers are told', claimed('notice')], agents: ['What the agent may do', claimed('agent')], explain: ['Reasons for a refusal', claimed('reasons')],
  stress: ['A stress test or a passed switch-off test', (m) => !!m.switch_proved || !!claimOf(m, 'stress')], switch_off: ['Who can switch it off', (m) => isAi(m) && !!m.switch_off_by && m.switch_off_by !== 'Not public'], monitor: ['A performance check', (m) => !!m.signals?.check], bias: ['A test for unequal treatment', (m) => !!m.signals?.fairness?.length], black_box: ['A test against a second score', (m) => !!m.signals?.challenge] };

/** `proof`: requirement key → { items, files } that stand behind it, for the report. */
function evidence({ gaps, models, summary, vendors = [], inspector = null, today, proof = null, marked = [] }) {
  const real = models.filter((m) => m.kind !== 'Rule'), live = real.filter(isLive), inUse = real.filter((m) => m.status !== 'Decommissioned');
  const vendor = live.filter(bought), ai = live.filter((m) => AI_TYPES.includes(m.model_type)), unsure = inUse.filter((m) => m.status === 'To confirm');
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
  const hasFile = (m, about, ref) => filesOf(m, about, ref).length > 0, lastFiled = (m) => !!latest(m) && hasFile(m, 'validation', latest(m).id);
  const noFile = (list, has, lacks) => (list.length ? [`${n(list.length, 'live model')} ${list.length === 1 ? 'has' : 'have'} ${has}, but no ${lacks}.`] : []);
  const signed = (list, about) => { const w = list.filter(({ m, x }) => (m.proofs || []).some((p) => p.about === about && p.ref_id === x.id && !p.taken_back)).length; return w; };
  const dated = live.filter((m) => dateOnly(m) && m.last_validated_on <= today);
  // Lines that count live models say so plainly when there is none.
  const ofLive = (line) => [live.length ? line() : 'No model is live yet.'];

  // Whether two people stood behind an approval follows from the sign-ins on record, not from how the rule is set today.
  const which = (ids) => names(models.filter((m) => ids.includes(m.id))), offTimes = inspector?.off || [];
  const approvals = () => (!inspector ? [] : [
    ...(inspector.tiers.same.length ? [`${n(inspector.tiers.same.length, 'tier was', 'tiers were')} approved by the same sign-in that gave the scores: ${which(inspector.tiers.same)}.`] : inspector.tiers.two.length ? ['No tier was approved by the sign-in that gave the scores.'] : []),
    ...(inspector.tiers.file.length ? [`${n(inspector.tiers.file.length, 'approval')} came from an imported file: ${which(inspector.tiers.file)}.`] : []),
    ...(inspector.tiers.unknown.length ? [`For ${n(inspector.tiers.unknown.length, 'tier')}, the history does not say which sign-in gave the scores: ${which(inspector.tiers.unknown)}.`] : []),
    ...(offTimes.length ? [`Rule that a second person must approve: ${offTimes.map((p) => p.text).join(' ')}`] : []),
  ]);
  const alone = (list) => { const l = list.filter((m) => inspector?.live.includes(m.id)); return l.length ? [`Only one sign-in stands behind the approval of ${names(l)}.`] : []; };

  // { lines: what is on record, open: what is not right, typed: people wrote all of it down, proves: the record alone can show this one }
  const by = {
    responsibility: () => ({ lines: vendor.length ? [`${n(vendor.length, 'live vendor model')} in the inventory, ${vendor.filter((m) => m.owner).length} with a named owner in your company.`] : [], open: open('Vendor model with no owner', vendor.filter((m) => !m.owner)) }),
    model_or_rule: () => ({ proves: true, lines: [`${n(real.filter((m) => m.kind === 'Model').length, 'entry', 'entries')} called a model, ${n(models.length - real.length, 'fixed rule')}${real.some((m) => m.kind !== 'Model') ? ` and ${real.filter((m) => m.kind !== 'Model').length} not decided yet` : ''}, with the reason written for ${models.filter((m) => m.kind_reason).length} of ${models.length}.`], open: [...open('Not decided yet', real.filter((m) => m.kind !== 'Model')), ...open('No reason written', models.filter((m) => m.kind && m.kind !== 'Unsure' && !m.kind_reason))] }),
    full_list: () => ({ lines: [`${n(models.length, 'entry', 'entries')}: ${live.length} live, ${n(real.filter((m) => m.status === 'Decommissioned').length, 'retired model')} kept.`], open: [] }),
    fields: () => ({ proves: true, lines: [`${models.filter((m) => !m.missing.length).length} of ${n(models.length, 'entry', 'entries')}, fixed rules and retired models included, ${models.filter((m) => !m.missing.length).length === 1 ? 'has' : 'have'} every field.`], open: open('Fields missing', models.filter((m) => m.missing.length)) }),
    tiering: () => ({ proves: inUse.length > 0, lines: [`High ${summary.byTier.High}, Medium ${summary.byTier.Medium}, Low ${summary.byTier.Low}. ${of(inUse.filter((m) => m.tier_approved), inUse)} tiers approved by a named person.`, ...approvals()], open: [...open('No tier', inUse.filter((m) => m.tier === 'Not scored')), ...open('Tier not approved', inUse.filter((m) => m.tier !== 'Not scored' && !m.tier_approved))] }),
    // Halvor sees the review, not the meeting. So the record alone never shows this one: the lender writes down the meeting and its minute.
    tier_review: () => ({ lines: [`${of(inUse.filter((m) => m.tier_review_due && m.tier_review_due >= today), inUse)} models have a tier review within the last year. Halvor cannot see whether the results went to the committee: write the meeting and its minute as your evidence.`], open: [...point('Tier review overdue'), ...open('Tier not approved', inUse.filter((m) => m.tier !== 'Not scored' && !m.tier_approved)), ...open('Never reviewed', inUse.filter((m) => !m.tier_review_due))] }),
    independent: () => ({ typed: live.length > 0 && live.every((m) => latest(m)?.independent), proves: live.every(lastFiled), lines: vals.length ? [`${of(vals.filter(({ x }) => x.independent), vals)} validations on record are called independent. ${vals.some(({ x }) => x.independent) ? `${of(vals.filter((v) => v.x.independent && signed([v], 'validation')), vals.filter(({ x }) => x.independent))} of these ${vals.filter(({ x }) => x.independent).length === 1 ? 'has' : 'have'} the report attached. Without it, the name and the word "independent" are what somebody typed.` : ''}`.trim()] : [], open: [...point('Validator is not independent'), ...open('Last validation was not independent', live.filter((m) => latest(m)?.independent === false)), ...open('No validator named', live.filter((m) => !m.validator))] }),
    validate: () => ({ typed: live.length > 0 && live.every(latest), proves: live.every(lastFiled), lines: [...ofLive(() => `${of(live.filter((m) => !has('Validation missing')(m) && !has('Validation overdue')(m)), live)} live models have a validation date that is in time.`), ...(dated.length ? [`For ${n(dated.length, 'live model')} only a date was typed in. The validation itself is not on record.`] : []), ...(vals.length ? [`${of(vals.filter((v) => signed([v], 'validation')), vals)} validations have a file attached.`] : [])], open: [...point('Validation missing'), ...open('Only a date, with no validation on record', dated), ...point('Validation date is in the future'), ...point('Validation overdue'), ...point('Not fit for use, but live')] }),
    findings: () => ({ lines: vals.length || finds.length ? [`${n(vals.length, 'validation')} on record, ${vals.filter(({ x }) => x.reported_on).length} reported to a committee.`, `${n(finds.length, 'finding')}: ${finds.filter(({ x }) => x.status === 'Open').length} open, ${finds.filter(({ x }) => x.status === 'Fixed').length} fixed, ${finds.filter(({ x }) => x.status === 'Risk accepted').length} accepted as a risk.`, ...filed('finding')] : [], open: [...point('Validation not reported in time'), ...point('Finding overdue')] }),
    monitor: () => ({ lines: checked.length ? [`${of(checked, live)} live models have a performance check on record.`] : [], open: open('No performance check on record', live.filter((m) => !m.signals?.check)) }),
    drift: () => { const talks = live.filter((m) => m.model_type === 'Generative AI' || agent(m)), answers = new Map(marked.map((x) => [x.model_id, x])); return { lines: [...(checked.length ? [`Last checks: ${checked.filter((m) => m.signals.check.state === 'Within').length} within limits, ${checked.filter((m) => m.signals.check.state === 'Watch').length} to watch, ${checked.filter((m) => m.signals.check.state === 'Over').length} outside.`] : []), ...(talks.length ? [`${of(talks.filter((m) => answers.has(m.id)), talks)} live chat tools or agents have answers that a person marked as right, wrong or made up.${talks.filter((m) => answers.has(m.id)).map((m) => ` ${m.name}: ${answers.get(m.id).headline}`).join('')}`] : [])], open: [...point('Performance outside its limits'), ...open('Too many wrong or made-up answers', talks.filter((m) => answers.get(m.id)?.state === 'Over'))] }; },
    changes: () => ({ lines: changes.length ? [`${n(changes.length, 'change')} on record: ${['Asked', 'Approved', 'Made', 'Refused', 'Dropped'].map((s) => [s, changes.filter(({ x }) => x.status === s).length]).filter(([, c]) => c).map(([s, c]) => `${c} ${s.toLowerCase()}`).join(', ')}.`] : [], open: [...point('Not validated since a big change'), ...point('This version was not validated'), ...point('Change waiting for approval')] }),
    fallbacks: () => ({ typed: live.length > 0 && live.every((m) => backed(m, 'fallback')), proves: live.every((m) => m.switch_proved), lines: [...ofLive(() => `${part(live.filter((m) => m.fallback), live, 'live model', 'says', 'say')} what takes over.`), ...noFile(live.filter((m) => backed(m, 'fallback') && !m.switch_proved), 'a fallback written down', 'passed switch-off test that shows it works'), ...bare(live, 'fallback', 'nothing on who runs the fallback by hand, or when it was last tried')], open: point('No fallback') }),
    go_live: () => { const a = live.filter((m) => m.go_live?.approval); return { lines: a.length ? [`${part(a, live, 'live model', 'was', 'were')} approved in Halvor by a named person before or while in use.`, ...alone(a)] : [], open: [] }; },
    senior_committee: () => ({ lines: [...(summary.facts.committeeModels ? [`${n(summary.facts.committeeModels, 'model')} must go to the committee.`] : []), ...(live.some((m) => m.go_live?.approval) ? [`${part(live.filter((m) => m.go_live?.approval), live, 'live model', 'has', 'have')} an approval on record, with who gave it.`, ...alone(live)] : [])], open: [...point('Live without approval'), ...point('Changed since approval'), ...point('Exception has no end date'), ...point('Exception has ended')] }),
    contracts: () => { const ended = (m) => contractEnded(claimOf(m, 'contract')?.detail, today), weighed = vendor.filter((m) => { const d = claimOf(m, 'contract')?.detail; return !!d?.mitigants && clausesOf(d).length < CLAUSES.length; }); return { typed: vendor.length > 0 && vendor.every((m) => backed(m, 'contract')), proves: vendor.every((m) => hasFile(m, 'contract')), lines: vendor.length ? [`For ${vendor.filter((m) => !has('Vendor contract gap')(m)).length} of ${n(vendor.length, 'live vendor model')}, the record says that the contract covers documents, audit, continuity and exit.`, ...noFile(vendor.filter((m) => backed(m, 'contract') && !hasFile(m, 'contract')), 'clauses written down', 'contract file'), ...bare(vendor.filter((m) => !ended(m)), 'contract', 'not every clause number on record'), ...(weighed.length ? [`For ${n(weighed.length, 'of these', 'of these')}, the risk of what the vendor does not give is written down with what is done about it, as paragraph 45 asks: ${names(weighed)}.`] : []), ...filed('contract')] : [], open: [...open('Vendor contract gap', vendor.filter((m) => has('Vendor contract gap')(m) && !ended(m))), ...open('Vendor contract has ended', vendor.filter(ended))] }; },
    concentration: () => { const l = summary.limits.find((x) => x.key === 'oneVendor'); return { lines: l?.count && l.vendor ? [`Most used vendor: ${l.vendor}, ${n(l.count, 'live model')} of ${l.of}${l.note ? `, and ${l.note}` : ''}. Your limit is ${Math.round(l.limit * 100)}%.`] : [], open: [] }; },
    black_box: () => ({ lines: [...(vendor.some((m) => m.signals?.challenge) ? [`${of(vendor.filter((m) => m.signals?.challenge), vendor)} live vendor models were tested against a second score on your own loans.`] : []), ...(used.some((v) => v.id) ? [`Of ${n(used.length, 'vendor')} behind live models, ${sent('validation')} sent a validation and ${sent('results')} sent results on customers like yours.`] : [])], open: [] }),
    people: () => {
      const seen = live.filter((m) => m.signals?.overrides), wrong = life('incidents').filter(({ x }) => x.state !== 'Mistake' && x.kind !== 'Customer complaint'), told = finds.filter(({ x }) => x.source === 'Incident' || x.source === 'Near miss');
      return { lines: [
        ...(seen.length ? [`Decisions against the model were counted and reviewed for ${n(seen.length, 'live model')}.`] : []),
        ...(wrong.length ? [`${n(wrong.length, 'incident or near miss', 'incidents and near misses')} on record, ${wrong.filter(({ x }) => x.state === 'Closed').length} closed with a cause.${wrong.some(({ x }) => x.loss) ? ` The losses written down come to ${rupees(wrong.reduce((s, { x }) => s + Number(x.loss || 0), 0))}, of which ${rupees(wrong.reduce((s, { x }) => s + Number(x.recovered || 0), 0))} came back.` : ''}`] : []),
        ...(told.length ? [`${n(told.length, 'finding')} came from an incident or a near miss.`] : []),
      ], open: point('Incident not closed') };
    },
    no_harm: () => { const c = life('incidents').filter(({ x }) => x.state !== 'Mistake' && x.kind === 'Customer complaint'); return { lines: c.length ? [`${n(c.length, 'customer complaint')} about a model on record, ${c.filter(({ x }) => x.state === 'Closed').length} closed with what was put right, ${c.filter(({ x }) => x.answered_on).length} with the answer to the customer.`] : [], open: [] }; },
    bias: () => ({ lines: tested.length ? [`${n(tested.length, 'live model')} tested for unequal treatment of customer groups: ${[...new Set(tested.flatMap((m) => m.signals.fairness.map((f) => f.attribute)))].slice(0, 8).join(', ')}.`] : [], open: [...point('One group approved much less often'), ...open('No test for unfair treatment of customer groups', live.filter((m) => needsFairness(m) && !m.signals?.fairness?.length))] }),
    ai_types: () => ({ lines: AI_TYPES.map((t) => [t, live.filter((m) => m.model_type === t).length]).filter(([, c]) => c).map(([t, c]) => `${t}: ${n(c, 'live model')}.`), open: open('No type set', inUse.filter((m) => m.missing.includes('Type of model'))) }),
    // Paragraph 50 asks for both: tests under stress, and tests of the way out.
    stress: () => ({ lines: ai.length ? [`${part(ai.filter((m) => claimOf(m, 'stress') && !olderVersion(m, 'stress')), ai, 'live AI model', 'has', 'have')} a test with wrong, extreme or hostile input on record${ai.some((m) => backed(m, 'stress')) ? `, and ${ai.filter((m) => backed(m, 'stress')).length} held up` : ''}.`, ...(marked.length ? [`${n(ai.filter((m) => marked.some((x) => x.model_id === m.id)).length, 'live AI model')} had its answers marked by a person, trick questions included if they were in the file.`] : []), `${part(ai.filter((m) => m.switch_proved), ai, 'live AI model', 'has', 'have')} passed a switch-off test.`, ...filed('stress')] : [], open: [...open('No test with wrong, extreme or hostile input', ai.filter((m) => !claimOf(m, 'stress') || olderVersion(m, 'stress'))), ...open('Did not hold up in that test', ai.filter((m) => claimOf(m, 'stress') && !olderVersion(m, 'stress') && !backed(m, 'stress'))), ...point('Switch-off never passed'), ...point('Last switch-off test not passed'), ...point('Switch-off test overdue')] }),
    agents: () => { const a = live.filter(agent), full = a.filter((m) => backed(m, 'agent', today)), tried = (m) => !!m.switch_proved || (m.proofs || []).some((p) => p.about === 'agent' && !p.taken_back); return { proves: a.length > 0 && a.every((m) => full.includes(m) && tried(m)), lines: [`${n(a.length, 'live AI agent')} in the inventory${a.length ? `, ${full.length} with complete limits on record: what it may do, what it can reach, who allowed it and the next review` : ''}.`, ...(full.some((m) => !tried(m)) ? [`${n(full.filter((m) => !tried(m)).length, 'agent')} with limits ${full.filter((m) => !tried(m)).length === 1 ? 'has' : 'have'} no file and no passed drill.`] : []), ...filed('agent')], open: open('Review of what the agent may do is overdue', a.filter((m) => { const on = m.claims?.agent?.detail.next_review; return !!on && on < today; })) }; },
    explain: () => { const r = hurts.filter((m) => backed(m, 'reasons', today)), far = ai.filter((m) => backed(m, 'explain')), less = far.filter((m) => { const d = claimOf(m, 'explain').detail; return EXPLAIN.indexOf(d.reached) > EXPLAIN.indexOf(d.needed); }); return { lines: [...(ai.length ? [`${part(far, ai, 'live AI model', 'has', 'have')} written down how far a result can be explained, and how far its use needs.${less.length ? ` ${n(less.length, 'model')} can explain less than that, with controls instead: ${names(less)}.` : ''}`] : []), ...(hurts.length ? [`${of(r, hurts)} live models that can refuse or harm a customer have their reasons on record, in the words a customer sees.`, ...filed('reasons')] : [])], open: [...open('Reasons written for another version', hurts.filter((m) => olderVersion(m, 'reasons'))), ...open('Not written down how far a result can be explained', ai.filter((m) => !backed(m, 'explain')))] }; },
    tell_customers: () => { const t = ai.filter((m) => m.customer_facing === 'Yes'); return { typed: t.length > 0 && t.every((m) => backed(m, 'notice')), proves: t.every((m) => hasFile(m, 'notice')), lines: t.length ? [`For ${t.filter((m) => m.customers_told === 'Yes').length} of ${n(t.length, 'live AI model')} that customers deal with, the record says that they are told it is AI and offered a person.`, ...noFile(t.filter((m) => backed(m, 'notice') && !hasFile(m, 'notice')), 'the words written down', 'file that shows them'), ...bare(t, 'notice', 'neither the words customers see nor how they reach a person on record'), ...filed('notice')] : [], open: point('Customers not told it is AI') }; },
    switch_off: () => ({ typed: ai.length > 0 && ai.every((m) => m.switch_off_by), proves: ai.every((m) => m.switch_proved), lines: ai.length ? [`${ai.filter((m) => m.switch_off_by).length} of ${n(ai.length, 'live AI model')} with a name for who can switch it off, ${ai.filter((m) => m.switch_proved).length} with a passed switch-off test.`] : [], open: point('Nobody named to switch it off') }),
    // Read with the rows of the tracker. Left out, nothing is claimed either way.
    policy: () => { const p = gaps.find((g) => g.key === 'policy').policy; return p === undefined ? { lines: [], open: [] } : policyEvidence(p); },
  };

  const rows = gaps.map((g) => {
    const f = (models.length || g.key === 'policy') && by[g.key] ? by[g.key]() : { lines: [], open: [] };
    const waiting = MAYBE[g.key] ? unsure.filter(MAYBE[g.key]) : [], early = EARLY[g.key] ? inUse.filter((m) => !isLive(m) && EARLY[g.key][1](m)) : [], back = proof ? proof(g.key) : null;
    const lines = [...f.lines, ...(early.length ? [`${EARLY[g.key][0]}: on record for ${n(early.length, 'model')} not marked live: ${names(early)}.`] : []),
      ...(waiting.length ? [`${n(waiting.length, 'entry is', 'entries are')} not confirmed as live or not, and ${waiting.length === 1 ? 'is' : 'are'} not counted as live here: ${names(waiting)}.`] : [])];
    if (!lines.length && back?.items.length) lines.push(`${n(back.items.length, 'line')} on record. See the end of this report.`);
    if (back?.files.length) lines.push(`${n(back.files.length, 'proof file')} attached to this requirement.`);
    // "Not applicable" holds only with a reason, and only while no model in use is what the requirement is about.
    const na = g.status === 'Not applicable' && saysWhy(g.missing), under = na && ABOUT[g.key] ? inUse.filter(ABOUT[g.key]) : [];
    const against = na && (f.open.length > 0 || under.length > 0), opens = against && !f.open.length ? open('In use, so this requirement applies', under) : f.open;
    if (against) lines.push(`Marked not applicable, but the record shows models that it applies to. The reason given: ${g.missing}`);
    const written = (g.status === 'Done' && !!g.evidence) || !!f.typed, proves = f.proves && f.typed !== false && !waiting.length;
    const state = na && !against ? 'Not applicable' : opens.length ? 'Open' : proves ? 'Shown' : written ? 'Written' : 'Open';
    return { key: g.key, area: g.area, paragraph: g.paragraph, ask: g.ask, state, status: g.status, owner: g.owner, due_on: g.due_on, evidence: g.evidence, missing: g.missing, noted: g.noted, lines, open: opens, unconfirmed: waiting.length, clash: against || (g.status === 'Done' && opens.length > 0), against, proof: back };
  });
  const count = (s) => rows.filter((r) => r.state === s).length;
  // The same list as on "Each model", so that the screen and the report never name different points for a model.
  const byModel = pointsList(models).filter((m) => m.missing).map((m) => ({ id: m.id, name: m.name, model_ref: m.model_ref, points: m.points.flatMap((p) => p.missing.map((x) => ({ text: x.text, paragraph: p.paragraph }))) }));
  const rank = new Map(models.map((m) => [m.id, { High: 0, Medium: 1, Low: 2 }[m.tier] ?? 3]));
  return {
    rows, counts: { shown: count('Shown'), written: count('Written'), open: count('Open'), na: count('Not applicable'), total: rows.length }, clashes: rows.filter((r) => r.clash).length,
    unconfirmed: unsure.length, inspector: inspector?.items || [],
    byModel: byModel.sort((a, b) => rank.get(a.id) - rank.get(b.id) || b.points.length - a.points.length || a.name.localeCompare(b.name)),
  };
}

/**
 * The gap tracker as every screen and report counts it. Each requirement
 * carries the state from the record, so a line marked Done that the record
 * contradicts, or that has no evidence, is not counted as done anywhere.
 */
function trackedGaps(rows, models, summary, today, more = {}) {
  const gaps = computeGaps(rows, models, summary, today);
  const by = new Map(evidence({ ...more, gaps, models, summary, today }).rows.map((r) => [r.key, r]));
  return gaps.map((g) => { const r = by.get(g.key); return { ...g, state: r.state, clash: r.clash, against: r.against, lines: r.lines, unconfirmed: r.unconfirmed, check: r.clash && (g.check === 'Done' || g.check === 'Not applicable') ? 'Points still open' : g.check }; });
}

// Both counts appear beside each other in reports for people who know neither.
const TWO_COUNTS = "The full review is a person's judgement on the day it was made, and the RBI check counts what the record shows today, so the two do not give the same numbers.";

module.exports = { evidence, trackedGaps, TWO_COUNTS, AREAS: [...new Set(GAPS.map((g) => g.area))] };

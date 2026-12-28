'use strict';
// lib/domain/modelInventory/partnerSummary.js — how a lender manages its
// models, for an investor or a lending partner to read. Numbers only: it names
// no model, person or vendor, and it says what it does not show.

const { openPdf, day, INK, SOFT, WASH, BLOOD, BAD, L, W } = require('./pdfKit');
const { RBI } = require('./catalog');
const { TWO_COUNTS } = require('./evidence');
const { isLive, VALIDATION_LATE, addMonths } = require('./logic');

const AI = (m) => !!m.model_type && m.model_type !== 'Statistical';

/** The products and partners that a model works for, one by one. */
const forWhat = (m) => String(m.used_for || '').split(/[,;\n]/).map((x) => x.trim()).filter((x) => x && x !== 'Not public');

/** The lines of the page: { measure, now, of, good }. Open to a test without a PDF. */
function measures(models) {
  const real = models.filter((m) => m.kind !== 'Rule'), live = real.filter(isLive), inUse = real.filter((m) => m.status !== 'Decommissioned');
  const vendor = live.filter((m) => m.source === 'Vendor' || m.source === 'In-house on a vendor model'), ai = live.filter(AI), talks = ai.filter((m) => m.customer_facing === 'Yes');
  const not = (...points) => (m) => !points.some((p) => m.attention.includes(p));
  const row = (measure, list, ok) => ({ measure, now: list.filter(ok).length, of: list.length });
  return [
    row('Models on the list with a named owner', inUse, (m) => m.owner && m.owner !== 'Not public'),
    row('Models on the list with a risk tier that a named person approved', inUse, (m) => m.tier_approved),
    row('Live models with a validation that is in date', live, not(...VALIDATION_LATE)),
    row('Live models that a named person approved, as they are now', live, not('Live without approval', 'Changed since approval')),
    row('Exceptions that are still in time', live.filter((m) => m.status === 'Live with exception'), not('Exception has ended', 'Exception has no end date')),
    row('Live models with a performance check on record', live, (m) => m.signals?.check),
    row('Of those, inside their limits at the last check', live.filter((m) => m.signals?.check), not('Performance outside its limits')),
    row('Live models with a plan for when they are switched off', live, not('No fallback')),
    row('Live AI models that passed a switch-off test that is in date', ai, (m) => m.switch_proved && not('Switch-off test overdue')(m)),
    row('Live models tested for unequal treatment of customer groups', live, (m) => m.signals?.fairness?.length),
    row('Of those, without one group that does much worse', live.filter((m) => m.signals?.fairness?.length), not('One group treated much worse')),
    row('Live AI models that tell customers they are AI', talks, (m) => m.customers_told === 'Yes'),
    row('Live vendor models whose contract covers documents, audit and exit', vendor, not('Vendor contract gap')),
  ].filter((r) => r.of);
}

const n = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
/** What the measures leave out, each [text, is it a problem]. A model that was switched off takes its incidents with it nowhere: they stay for a year. */
function besides({ models, all = models, summary, policy, today, usedFor }) {
  const out = [], year = addMonths(today, -12), real = models.filter((m) => m.kind !== 'Rule');
  const gone = real.filter((m) => m.status === 'Decommissioned' && (!m.decommissioned_on || m.decommissioned_on >= year)), seen = [...real.filter((m) => m.status !== 'Decommissioned'), ...gone];
  const wrong = seen.flatMap((m) => (m.life?.incidents || []).filter((i) => i.state !== 'Mistake')), bad = wrong.filter((i) => i.state !== 'Closed'), high = bad.filter((i) => i.severity === 'High').length;
  // A serious one stays in view for a year after it was closed.
  const over = wrong.filter((i) => i.state === 'Closed' && i.severity === 'High' && i.noticed_on >= year).length;
  if (wrong.length) out.push([`What went wrong: ${n(wrong.length, 'incident or near miss', 'incidents and near misses')} on record, ${bad.length} not closed${high ? `, ${high} of them serious` : ''}.${over ? ` ${over} more ${over === 1 ? 'serious one was' : 'serious ones were'} noticed in the last 12 months and ${over === 1 ? 'is' : 'are'} closed.` : ''}`, bad.length > 0]);
  if (gone.length) { const own = gone.flatMap((m) => (m.life?.incidents || []).filter((i) => i.state !== 'Closed' && i.state !== 'Mistake')).length, left = gone.reduce((a, m) => a + (m.life?.findings || []).filter((f) => f.status === 'Open').length, 0); out.push([`${n(gone.length, 'model')} taken out of use in the last 12 months${own || left ? `, with ${[own && n(own, 'incident not closed', 'incidents not closed'), left && n(left, 'open finding')].filter(Boolean).join(' and ')}` : ''}.`, !!(own || left)]); }
  const unscored = real.filter((m) => m.status !== 'Decommissioned' && m.tier === 'Not scored').length;
  if (unscored) out.push([`${n(unscored, 'model')} on the list ${unscored === 1 ? 'has' : 'have'} no risk tier yet, so the number of high-risk models may be higher.`, true]);
  if (usedFor) {
    const blank = all.filter((m) => m.kind !== 'Rule' && isLive(m) && !forWhat(m).length).length;
    if (blank) out.push([`${n(blank, 'live model')} of the company ${blank === 1 ? 'does' : 'do'} not say what ${blank === 1 ? 'it is' : 'they are'} used for, so ${blank === 1 ? 'it is' : 'they are'} not counted here. ${blank === 1 ? 'It' : 'They'} may touch ${usedFor} too.`, true]);
  } else {
    const over = (summary.limits || []).filter((l) => l.over).length;
    if (over) out.push([`${n(over, 'risk limit')} of the company ${over === 1 ? 'is' : 'are'} passed today.`, true]);
    if (policy !== undefined) out.push([policy ? `The Board approved the model risk policy, version ${policy.version}, on ${day(policy.approved_on)}.` : 'No model risk policy approved by the Board is on record.', !policy]);
  }
  return out;
}

function partnerSummary({ organisation, today, models: all, summary, evidence, policy = null, final, seal, demo, usedFor = null, earlier = null }) {
  const models = usedFor ? all.filter((m) => forWhat(m).some((x) => x.toLowerCase() === usedFor.toLowerCase())) : all;
  const { doc, at, write, para, h2, table, finish } = openPdf({ title: `Model risk summary, ${organisation}`, organisation });
  write(organisation, L, at.y, { size: 10, color: SOFT }); at.y += 24;
  para('Model risk summary', { f: 'serif', size: 32, color: BLOOD, after: 4 });
  para(`For investors and lending partners. As of ${day(today)}.${usedFor ? ` Only the models used for ${usedFor}.` : ''}${demo ? ' This lender is made up.' : ''}`, { color: SOFT, size: 10, after: 18 });
  const c = evidence.counts, live = models.filter((m) => m.kind !== 'Rule' && isLive(m)), open = live.reduce((a, m) => a + (m.signals?.open || 0), 0), late = live.reduce((a, m) => a + (m.signals?.overdue || 0), 0);
  [[usedFor ? live.length : summary.live, 'Live models'], [usedFor ? models.filter((m) => m.kind !== 'Rule' && m.status !== 'Decommissioned' && m.tier === 'High').length : summary.byTier.High, 'High-risk models on the list'], [live.filter(AI).length, 'Live models that use AI'], [open, late ? `Open findings, ${late} overdue` : 'Open findings']].forEach(([n, label], i) => {
    const tw = (W - 30) / 4, tx = L + i * (tw + 10);
    doc.roundedRect(tx, at.y, tw, 66, 5).fill(WASH);
    write(String(n), tx + 12, at.y + 10, { f: 'serif', size: 25, width: tw - 24 });
    write(label, tx + 12, at.y + 43, { size: 8, color: SOFT, width: tw - 16 });
  });
  at.y += 82;
  const then = new Map(earlier ? measures(usedFor ? earlier.models.filter((m) => forWhat(m).some((x) => x.toLowerCase() === usedFor.toLowerCase())) : earlier.models).map((r) => [r.measure, r]) : []);
  h2('How models are controlled', earlier ? `Next to how it stood on ${day(earlier.on)}${earlier.start ? ', the day after the first line was written in Halvor' : ', 12 months ago'}.` : undefined);
  table([{ h: 'What we measure', w: 6, get: (r) => r.measure }, ...(earlier ? [{ h: day(earlier.on), w: 1.6, align: 'right', color: () => SOFT, get: (r) => { const x = then.get(r.measure); return x ? `${x.now} of ${x.of}` : 'none'; } }] : []), { h: 'Now', w: 1.3, f: 'bold', align: 'right', get: (r) => `${r.now} of ${r.of}`, color: (r) => (r.now < r.of ? BAD : INK) }], measures(models), 'No model is live yet.');
  for (const [text, bad] of besides({ models, all, summary, policy, today, usedFor })) para(text, { color: bad ? BAD : INK });
  h2("Against the RBI's model risk guidance", `${RBI.title}, ${day(RBI.date)}. ${c.total} requirements, counted in our own way.${usedFor ? ' This part is about the whole company.' : ''}`);
  table([{ h: 'Where it stands', w: 6, get: (r) => r[0] }, { h: 'Requirements', w: 1.3, f: 'bold', align: 'right', get: (r) => r[1] }], [
    ['Shown by the records', c.shown], ['Written down as done by the company, without a record in Halvor', c.written], ['Open', c.open], ['Not applicable', c.na],
  ]);
  if (final) {
    const n = final.counts;
    h2('Last full review');
    para(`Finished on ${day(final.on)}. Of ${n.total} requirements, ${n.Met} were met, ${n['Partly met']} partly met, ${n['Not met']} not met and ${n['Not applicable']} did not apply. ${final.second ? 'A second sign-in checked the result.' : 'No second person checked the result.'} ${TWO_COUNTS}`);
  }
  h2('How to read this', undefined, 130);
  para(`The numbers come from the records that ${organisation} keeps in Halvor. They show what is on record, not whether a model is right. Nobody outside the company checked them for this page.`);
  para('Names of models, people and vendors are left out on purpose. Ask the company if you need them.');
  para('The RBI has not reviewed or approved this summary. It is not an audit opinion and not legal advice.');
  if (seal) para(`Record seal, line ${seal.entries}: ${seal.hash}`, { size: 7.5, color: SOFT });
  return finish(`${organisation}. Model risk summary of ${day(today)}. Prepared in Halvor.`);
}

module.exports = { partnerSummary, measures, besides, forWhat };

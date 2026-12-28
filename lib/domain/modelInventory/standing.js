'use strict';
// lib/domain/modelInventory/standing.js — "Where we stand": one page for the
// managing director. What is in use, what nobody has checked yet, and the next
// five steps. It never calls the lender compliant, and says what it cannot tell.

const { openPdf, day, INK, SOFT, BLOOD, BAD, L, W } = require('./pdfKit');
const { whatFailed, gapTotals, dateOnly, addMonths, VALIDATION_LATE } = require('./logic');
const { SHOWN } = require('./nextSteps');
const { openIncidents, sayOpen } = require('./incidents');

const n = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const pct = (x) => `${Math.round(x * 100)}%`;
const cut = (t, max) => (t.length > max ? `${t.slice(0, max).trimEnd()}…` : t);

/** The facts in sentences, each [text, is it a problem]. Open to a test without a PDF. */
function facts({ models, summary, gaps, policy, today, requests, settingsSaved = true }) {
  const t = gapTotals(gaps, today), out = [], ask = models.filter((m) => m.status === 'To confirm').length, scored = summary.models - summary.byTier['Not scored'];
  if (!summary.entries) return [['Nothing is listed yet, so nothing can be said about model risk.', true]];
  out.push([`${n(summary.models, 'model')} on the list${summary.rules ? `, and ${n(summary.rules, 'fixed rule')}` : ''}. ${summary.live ? `${summary.live} ${summary.live === 1 ? 'is' : 'are'} in use.` : 'None is confirmed as in use.'}${ask ? ` For ${ask} nobody has said yet.` : ''}`, !!ask]);
  const own = models.filter((m) => m.kind !== 'Rule' && m.status !== 'Decommissioned' && m.tier === 'Not scored' && m.claimed_tier === 'High').length;
  out.push([scored ? `Risk is scored for ${scored} of ${summary.models}: ${summary.byTier.High} High, ${summary.byTier.Medium} Medium, ${summary.byTier.Low} Low.${own ? ` ${own} more ${own === 1 ? 'is' : 'are'} High in our own list and not scored yet.` : ''}` : `No model is scored for risk yet.${own ? ` ${own} ${own === 1 ? 'is' : 'are'} High in our own list.` : ''}`, scored < summary.models]);
  if (summary.live) {
    const never = summary.attention['Validation missing'], late = summary.attention['Validation overdue'], dated = models.filter((m) => m.kind !== 'Rule' && /^Live/.test(m.status) && dateOnly(m) && !m.attention.some((k) => VALIDATION_LATE.includes(k))).length;
    out.push([!never && !late && !dated ? 'Every model in use has a validation on record that is not overdue.' : `Of the ${summary.live} in use: ${[never && `${never} never validated`, late && `${late} overdue`, dated && `${dated} more with a date that is in time, but no validation in Halvor behind it`].filter(Boolean).join(', ')}.`, !!(never || late)]);
    const alone = summary.attention['Live without approval'];
    if (alone) out.push([`${n(alone, 'model')} in use without an approval on record.`, true]);
    const running = models.filter((m) => m.kind !== 'Rule' && m.status === 'Live with exception'), ended = running.filter((m) => m.exception_ends_on && m.exception_ends_on < today).length, open = running.filter((m) => !m.exception_ends_on).length, next = running.map((m) => m.exception_ends_on).filter((d) => d && d >= today).sort(), soon = next.filter((d) => d <= addMonths(today, 1)).length;
    if (running.length) out.push([`${n(running.length, 'model')} ${running.length === 1 ? 'runs' : 'run'} under an exception.${[ended && ` For ${ended} the end date has passed.`, open && ` ${open} ${open === 1 ? 'has' : 'have'} no end date.`, next.length && ` The next one ends on ${day(next[0])}${soon > 1 ? `, ${soon} within a month` : ''}.`].filter(Boolean).join('')}`, !!(ended || open || soon)]);
    const over = summary.limits.filter((l) => l.over), byPolicy = over.some((l) => l.in_settings !== undefined);
    if (over.length) out.push([`Over ${byPolicy ? 'the limits of our policy' : settingsSaved ? 'our own limits' : 'the starting limits, which nobody here has confirmed yet'}: ${over.map((l) => `${l.name.charAt(0).toLowerCase()}${l.name.slice(1)}${l.vendor ? ` (${l.vendor})` : ''}, ${pct(l.now)} against ${pct(l.limit)}`).join('; ')}.`, true]);
  }
  const going = openIncidents(models);
  if (going.length) out.push([`${n(going.length, 'incident')} not closed: ${going.slice(0, 3).map(({ m, x }) => sayOpen(m, x, today)).join('; ')}${going.length > 3 ? `; and ${going.length - 3} more` : ''}.`, true]);
  const found = models.flatMap((m) => (m.signals?.findings || []).map((f) => ({ m, f }))), high = found.filter(({ f }) => f.severity === 'High'), late = found.filter(({ f }) => f.due_on && f.due_on < today).length;
  if (found.length) out.push([`${n(found.length, 'finding')} open${high.length ? `, ${high.length} High: ${high.slice(0, 3).map(({ m, f }) => `${f.title} (${m.name})`).join('; ')}${high.length > 3 ? `; and ${high.length - 3} more` : ''}` : ', none of them High'}.${late ? ` ${late} ${late === 1 ? 'is' : 'are'} past the date given.` : ''}`, high.length > 0 || late > 0]);
  // The two results that hurt customers or the book, by name: the page is often all that the managing director reads.
  const worse = models.filter((m) => m.attention.includes('Performance outside its limits')), unfair = models.filter((m) => m.attention.includes('One group approved much less often'));
  const say = (list, why) => `${list.slice(0, 3).map((m) => { const w = why(m); return `${m.name}${w ? ` (${w})` : ''}`; }).join('; ')}${list.length > 3 ? `; and ${list.length - 3} more` : ''}`;
  if (worse.length) out.push([`Outside ${worse.length === 1 ? 'its' : 'their'} performance limits at the last check: ${say(worse, (m) => cut(String(m.life?.checks?.find((c) => !c.is_reference)?.result.reasons[0] || '').replace(/[.\s]+$/, ''), 130))}.`, true]);
  if (unfair.length) out.push([`One group of customers does much worse with ${say(unfair, (m) => (m.signals?.fairness || []).filter((f) => f.state === 'Over').map((f) => f.attribute.toLowerCase()).join(', '))}.`, true]);
  const unsafe = models.filter((m) => m.attention.includes('Last switch-off test not passed'));
  if (unsafe.length) out.push([`The last switch-off test was not passed for ${unsafe.slice(0, 4).map((m) => `${m.name} (${whatFailed(m.last_switch_test)})`).join(', ')}${unsafe.length > 4 ? ` and ${unsafe.length - 4} more` : ''}.`, true]);
  out.push([policy ? `Model risk policy: version ${policy.version}, approved on ${day(policy.approved_on)} by ${policy.approved_by}, minute ${policy.minute_no}.${policy.files ? '' : ' The signed copy is not attached.'}${policy.differs?.length ? ` ${n(policy.differs.length, 'number')} in Settings ${policy.differs.length === 1 ? 'is' : 'are'} not what the policy says.` : ''}` : 'No Board-approved model risk policy is on record.', !policy || !policy.files || !!policy.differs?.length]);
  const met = t.shown + t.written;
  out.push([!met ? `RBI guidance: none of the ${t.total} requirements is met on record yet.${t.noOwner ? ` ${t.noOwner} have no owner.` : ''}${t.noDueDate ? ` ${t.noDueDate} have no date.` : ''}` : `RBI guidance: ${t.total} requirements. ${t.shown ? `${t.shown} ${t.shown === 1 ? 'is' : 'are'}` : 'None is'} proved by records in Halvor. ${t.written} ${t.written === 1 ? 'is' : 'are'} our own statement, without proof here. ${t.open} ${t.open === 1 ? 'is' : 'are'} open.${t.notApplicable ? ` ${t.notApplicable} ${t.notApplicable === 1 ? 'does' : 'do'} not apply.` : ''}`, t.open > 0]);
  if (requests) out.push([`${n(requests, 'decision')} ${requests === 1 ? 'waits' : 'wait'} in the whole company, whoever has to take ${requests === 1 ? 'it' : 'them'}. The paper "Decisions for this meeting" lists ${requests === 1 ? 'it' : 'them'}.`, true]);
  return out;
}

/** data: { organisation, preparedBy, demo, today, steps, ...facts } → Promise<Buffer> */
function standingPaper(data) {
  const { organisation, preparedBy, demo, today, steps } = data;
  const { doc, at, height, write, para, h2, table, finish } = openPdf({ title: `Where we stand on model risk, ${organisation}`, organisation });
  write(organisation, L, at.y, { size: 10, color: SOFT }); at.y += 24;
  para('Where we stand on model risk', { f: 'serif', size: 30, color: BLOOD, after: 4 });
  para(`From the record on ${day(today)}.${demo ? ' This lender is made up.' : ''}`, { color: SOFT, size: 10, after: 10 });
  h2('Today');
  const line = (t) => { const h = height(t, 'sans', 10, W - 16); write(t, L + 16, at.y, { size: 10, width: W - 16 }); at.y += h + 6; };
  // A dot marks what is still open, so the page also reads in black and white.
  for (const [text, bad] of facts(data)) { doc.circle(L + 3, at.y + 6.5, 2).lineWidth(0.8); if (bad) doc.fill(BAD); else doc.stroke(SOFT); line(text); }
  para('A filled dot means that something is still open.', { size: 8.5, color: SOFT });
  h2(steps.length ? `The next ${steps.length === 1 ? 'step' : `${Math.min(SHOWN, steps.length)} steps`}` : 'Next steps', steps.length > SHOWN ? `${steps.length - SHOWN} more come after these.` : null);
  table([
    { h: '', w: 0.4, f: 'bold', get: (s) => s.no }, { h: 'What', w: 3, f: 'bold', get: (s) => s.what }, { h: 'Why', w: 3.4, get: (s) => s.why },
    { h: 'Which', w: 2.4, get: (s) => (s.models.length ? `${cut(s.models.map((m) => m.name).join('; '), 130)}${s.more ? `; and ${s.more} more` : ''}` : 'The whole company') },
    { h: 'Who', w: 1.6, get: (s) => s.who || 'To be named', color: (s) => (s.who ? INK : BAD) }, { h: 'By when', w: 1.7, get: (s) => (s.due ? `${day(s.due)}${s.due < today ? ', passed' : ''}${s.due_from === 'gap' ? '\n(our date for this RBI point)' : ''}` : 'No date set'), color: (s) => (!s.due || s.due < today ? BAD : INK) },
  ], steps.slice(0, SHOWN).map((s, i) => ({ ...s, no: i + 1 })), 'Nothing is open today that Halvor can see.');
  para('Halvor lists what is on record. It does not check a model by itself, and this page does not say that we meet the RBI guidance.', { size: 8.5, color: SOFT });
  return finish(`${organisation}. Where we stand, ${day(today)}${preparedBy ? `, printed from the account ${preparedBy}` : ''}.`);
}

module.exports = { facts, standingPaper };

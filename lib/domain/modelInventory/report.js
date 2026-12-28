'use strict';
// lib/domain/modelInventory/report.js — the Board report as a PDF.

const { OTHER_RULES, RBI, TIERS, CHECKS } = require('./catalog');
const { whatFailed, reviews, isOpen, isLive, todayIST, dateOnly } = require('./logic');
const { filesOf, openFindings } = require('./proof');
const { AREAS } = require('./evidence');
const { undecided, sayDecision } = require('./limitDecisions');
const { inWords, openIncidents, sayOpen, rupees } = require('./incidents');
const { ONLY_GIVEN } = require('./performance');
const { otherTests } = require('./lifecycle');
const { openPdf, day, signed, INK, SOFT, WASH, BLOOD, BAD, L, W } = require('./pdfKit');

const TIER_INK = { High: '#7A1626', Medium: '#8A5A12', Low: '#3E6447', 'Not scored': SOFT };
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const on = (at) => day(todayIST(new Date(at)));
const pct = (v) => `${Math.round(v * 1000) / 10}%`;

const RANK = { Low: 1, Medium: 2, High: 3 }, MOST_JUDGED = 40, cutTo = (t, max) => (t.length > max ? `${t.slice(0, max).trimEnd()}…` : t);
// The parts of "What an inspector will ask about" that change how far the rest of this report can be trusted.
const JUDGED = [
  ['removed', 'entry deleted, called a fixed rule or scored lower', 'entries deleted, called a fixed rule or scored lower', 'Removed or lowered'], ['failed_runs', 'test that found something', 'tests that found something', 'Test that found something'],
  ['lowered', 'risk tier set lower', 'risk tiers set lower', 'Lower risk tier'], ['softened', 'finding changed after it was raised', 'findings changed after they were raised', 'Finding changed'],
  ['one_person', 'approval with one sign-in behind it', 'approvals with one sign-in behind them', 'One sign-in'], ['own_validation', 'validation typed in by the person who scored the model', 'validations typed in by the person who scored the model', 'Validation by the scorer'],
  ['settings', 'time that tiers, intervals or limits were changed in Settings', 'times that tiers, intervals or limits were changed in Settings', 'Settings changed'],
  ['no_report', 'independent validation without a report', 'independent validations without a report', 'No report attached'], ['old_dates', 'date typed in long after the day', 'dates typed in long after the day', 'Typed in late'],
];
const REPEATS = new Set(['one_person', 'own_validation', 'no_report', 'old_dates']);
/** data: { organisation, today, models, summary, gaps, gapTotals, settings, decisions, preparedBy } → Promise<Buffer> */
function boardReport(data) {
  const { organisation, today, summary, gaps, gapTotals, unconfirmed = 0, settings, decisions, preparedBy } = data;
  // The highest risk first. A model not scored here goes by the tier in the lender's own list.
  const rank = (m) => ({ High: 0, Medium: 1, Low: 2 }[m.tier] ?? ({ High: 3, Medium: 4, Low: 5 }[m.claimed_tier] ?? 6)) + (m.status === 'Decommissioned' ? 10 : 0);
  const models = [...data.models].sort((a, b) => rank(a) - rank(b));
  const coming = reviews(models, gaps, today).filter((r) => r.state === 'Due' && r.days <= 90);
  const off = models.filter((m) => m.switch);
  // This file breaks the pages itself. A bottom margin would make PDFKit add a blank page for each footer.
  const { doc, at, height, write, room, para, h2, table, finish } = openPdf({ title: `Model risk report, ${organisation}`, organisation });

  const active = models.filter((m) => m.kind !== 'Rule' && m.status !== 'Decommissioned');
  const over = summary.limits.filter((l) => l.over);
  const unapproved = active.filter((m) => m.attention.includes('Tier not approved by the risk team'));

  // First page
  write(organisation, L, at.y, { size: 10, color: SOFT }); at.y += 24;
  write('Model risk report', L, at.y, { f: 'serif', size: 32, color: BLOOD }); at.y += 42;
  para(`For the Board committee. Position on ${day(today)}.`, { size: 10.5, color: SOFT, after: 18 });

  const tiles = [[summary.models, summary.models === 1 ? 'Model in the inventory' : 'Models in the inventory'], [summary.byTier.High, 'High risk'], [summary.withAttention, 'With points to fix'], [gapTotals.open, `of ${gapTotals.total} RBI requirements open`]];
  const tw = (W - 30) / 4;
  tiles.forEach(([n, label], i) => {
    const tx = L + i * (tw + 10);
    doc.roundedRect(tx, at.y, tw, 66, 5).fill(WASH);
    write(String(n), tx + 12, at.y + 10, { f: 'serif', size: 25, width: tw - 24 });
    write(label, tx + 12, at.y + 43, { size: 8, color: SOFT, width: tw - 16 });
  });
  at.y += 82;

  h2('What the committee should know');
  const points = [];
  if (data.policy !== undefined) points.push(data.policy ? `Your model risk policy: version ${data.policy.version}, approved on ${day(data.policy.approved_on)} by ${data.policy.approved_by}, minute ${data.policy.minute_no}.${data.policy.files ? '' : ' The signed copy is not attached.'}${data.policy.review_due ? ' Its review is due.' : ''}` : 'No model risk policy that the Board approved is on record.');
  if (!summary.entries) points.push('The inventory is empty, so this report cannot say anything about model risk yet.');
  const mine = data.settingsSaved !== false;
  for (const l of over) points.push(`Over ${l.in_settings !== undefined ? 'the limit in your policy' : mine ? 'your limit' : 'the starting limit'}: ${l.name.toLowerCase()}${l.vendor ? ` (${l.vendor})` : ''}. Now ${pct(l.now)}, limit ${pct(l.limit)}.${l.in_settings !== undefined ? ` Settings says ${pct(l.in_settings)}, and the stricter of the two counts here.` : ''}${l.note ? ` ${l.note}.` : ''}`);
  if (data.policy?.differs?.length) points.push(`What Settings says is not what the Board approved: ${data.policy.differs.slice(0, 4).map((t) => t.replace(/\.$/, '')).join('; ')}${data.policy.differs.length > 4 ? `; and ${data.policy.differs.length - 4} more` : ''}. Tiers and dates in this report follow Settings.`);
  if (!mine) points.push('Nobody has confirmed the limits, weights and intervals in Settings yet. The ones used here are Halvor\'s starting values, not a decision of this company.');
  if (unapproved.length) points.push(`${plural(unapproved.length, 'risk tier')} not yet approved by the risk team.`);
  if (summary.byTier['Not scored']) points.push(`${plural(summary.byTier['Not scored'], 'model')} not scored, so ${summary.byTier['Not scored'] === 1 ? 'its' : 'their'} risk is not known.`);
  // What the lender's own list called these models, so that "not scored here" never reads as "not risky".
  const ownHigh = active.filter((m) => m.tier === 'Not scored' && m.claimed_tier === 'High').length;
  if (ownHigh) points.push(`${ownHigh} of the models not scored here ${ownHigh === 1 ? 'is' : 'are'} High in your own list. Until ${ownHigh === 1 ? 'it is' : 'they are'} scored, the number of High risk models above is too low.`);
  if (summary.attention['Validation date is in the future']) points.push(`${plural(summary.attention['Validation date is in the future'], 'model')} with a validation date that has not come yet, so it is not counted as validated.`);
  if (gapTotals.clashes) points.push(`${plural(gapTotals.clashes, 'RBI requirement')} marked done although the record still shows something open. ${gapTotals.clashes === 1 ? 'It counts' : 'They count'} as open.`);
  if (summary.attention['Validation missing']) points.push(`${plural(summary.attention['Validation missing'], 'live model')} never validated.`);
  const noReport = models.filter((m) => m.kind !== 'Rule' && m.status !== 'Decommissioned' && m.last_validated_on <= today && dateOnly(m));
  if (noReport.length) points.push(`${plural(noReport.length, 'model')} with only a date for the last validation. Who did it and what they found is not in Halvor.`);
  const high = models.flatMap((m) => (m.signals?.findings || []).filter((f) => f.severity === 'High').map((f) => ({ m, f })));
  if (high.length) points.push(`${plural(high.length, 'High finding')} open: ${high.slice(0, 3).map(({ m, f }) => `${f.title} (${m.name})`).join('; ')}${high.length > 3 ? `; and ${high.length - 3} more` : ''}.`);
  const going = openIncidents(models);
  if (going.length) points.push(`${plural(going.length, 'incident')} not closed: ${going.slice(0, 3).map(({ m, x }) => sayOpen(m, x, today)).join('; ')}${going.length > 3 ? `; and ${going.length - 3} more` : ''}.`);
  const unsafe = models.filter((m) => m.attention.includes('Last switch-off test not passed'));
  if (unsafe.length) points.push(`The last switch-off test was not passed: ${unsafe.slice(0, 4).map((m) => `${m.name}, ${day(m.last_switch_test.on)}, ${whatFailed(m.last_switch_test)}`).join('; ')}${unsafe.length > 4 ? `; and ${unsafe.length - 4} more` : ''}.`);
  if (summary.attention['Switch-off never passed']) points.push(`${plural(summary.attention['Switch-off never passed'], 'live AI model')} never passed a switch-off test.`);
  if (summary.withMissing) points.push(`${plural(summary.withMissing, 'entry', 'entries')} with missing fields, so the picture is not complete.`);
  const changed = models.filter((m) => m.go_live?.changed?.length), alone = models.filter((m) => isLive(m) && m.go_live?.approval?.same_person);
  if (summary.attention['Live without approval']) points.push(`${plural(summary.attention['Live without approval'], 'live model')} with no approval on record.`);
  if (changed.length) points.push(`${plural(changed.length, 'live model')} changed since approval: ${changed.slice(0, 5).map((m) => m.name).join(', ')}${changed.length > 5 ? ` and ${changed.length - 5} more` : ''}.`);
  const unheard = models.filter((m) => isLive(m) && m.go_live?.approval?.committee_missing);
  if (unheard.length) points.push(`${plural(unheard.length, 'live model')} ${unheard.length === 1 ? 'needs' : 'need'} a committee decision that is not on record: ${unheard.slice(0, 5).map((m) => m.name).join(', ')}${unheard.length > 5 ? ` and ${unheard.length - 5} more` : ''}.`);
  if (alone.length) points.push(`For ${plural(alone.length, 'live model')}, the sign-in that approved it also scored it or asked for the approval.`);
  const seen = new Map((data.inspector?.items || []).map((g) => [g.key, g.rows]));
  const lower = models.filter((m) => m.kind !== 'Rule' && m.status !== 'Decommissioned' && m.tier_approved && m.decision && RANK[m.decision.tier_after] < RANK[m.decision.calc_tier]);
  if (lower.length) points.push(`${plural(lower.length, 'model')} ${lower.length === 1 ? 'carries' : 'carry'} a lower tier than the score gives: ${lower.slice(0, 4).map((m) => `${m.name} (score ${m.decision.calc_tier}, set to ${m.decision.tier_after} by ${m.decision.decided_by})`).join('; ')}${lower.length > 4 ? `; and ${lower.length - 4} more` : ''}.`);
  const judged = JUDGED.filter(([key]) => key !== 'lowered').map(([key, one, more]) => [seen.get(key)?.length || 0, one, more]).filter(([n]) => n);
  if (judged.length) points.push(`Look at these before relying on this record: ${judged.map(([n, one, more]) => `${n} ${n === 1 ? one : more}`).join('; ')}. They are listed under "Changes to judgement".`);
  if (unconfirmed) points.push(`${plural(unconfirmed, 'entry', 'entries')} not confirmed as live or not, so the lines about live models leave ${unconfirmed === 1 ? 'it' : 'them'} out.`);
  points.push(`RBI guidance, ${gapTotals.total} requirements: ${gapTotals.shown} shown by the record, ${gapTotals.written} with only our own statement and no proof, ${gapTotals.open} open, ${gapTotals.notApplicable} not applicable.${gapTotals.noOwner ? ` ${gapTotals.noOwner} of the open ones ${gapTotals.noOwner === 1 ? 'has' : 'have'} no owner.` : ''}${gapTotals.overdue ? ` ${gapTotals.overdue} ${gapTotals.overdue === 1 ? 'is' : 'are'} overdue.` : ''}`);
  for (const p of points) {
    const h = height(p, 'sans', 9.5, W - 14); room(h);
    doc.circle(L + 3, at.y + 6, 1.5).fill(BLOOD); write(p, L + 14, at.y, { size: 9.5, width: W - 14 }); at.y += h + 5;
  }

  h2(mine ? 'Your limits' : 'Limits, not confirmed yet', `${mine ? 'Set by you in Settings.' : 'Halvor\'s starting values. Nobody here has confirmed them in Settings.'}${summary.limits.some((l) => l.in_settings !== undefined) ? ' Where your policy is stricter, the policy counts.' : ''} The share is of live models.`);
  table([
    { h: 'Limit', w: 5, get: (l) => l.name + (l.vendor ? ` (now: ${l.vendor})` : '') + (l.note ? `\n${l.note}` : '') },
    { h: 'Models', w: 1.5, get: (l) => `${l.count} of ${l.of}` }, { h: 'Now', w: 1, get: (l) => (l.of ? pct(l.now) : '-') }, { h: 'Limit', w: 1.6, get: (l) => (l.in_settings === undefined ? pct(l.limit) : `${pct(l.limit)} in your policy\n${pct(l.in_settings)} in Settings`) + (l.starting && mine ? '\nHalvor\'s starting value' : '') },
    { h: 'Result', w: 1.2, f: 'bold', get: (l) => (!l.of ? 'Not measured' : l.over ? 'Over' : 'Within'), color: (l) => (l.over ? BAD : INK) },
  ], summary.limits);
  for (const l of summary.limits.filter((x) => x.over)) para(`${l.name}: ${sayDecision(l)}`, { size: 9, color: undecided(l) ? BAD : INK });
  if (!summary.live) para('No model is confirmed as live yet, so none of these can be measured.', { size: 8.5, color: SOFT });

  // Who let each model run, until when and with what open: the committee signs for these.
  const running = models.filter((m) => m.kind !== 'Rule' && isLive(m)), given = running.filter((m) => m.go_live?.approval);
  const exceptions = running.filter((m) => m.status === 'Live with exception');
  if (exceptions.length) {
    h2('Exceptions', 'Models that are live although something is still open. An exception that has ended and still runs needs a decision.');
    table([
      { h: 'Model', w: 2.4, get: (m) => `${m.name}\n${m.model_ref}, ${m.tier}` },
      { h: 'Until', w: 1.3, get: (m) => (!m.exception_ends_on ? 'No end date' : m.exception_ends_on < today ? `Ended ${day(m.exception_ends_on)}, still running` : day(m.exception_ends_on)), color: (m) => (m.exception_ends_on && m.exception_ends_on >= today ? INK : BAD) },
      { h: 'Why', w: 3, get: (m) => m.go_live?.approval?.reason || 'No approval on record', color: (m) => (m.go_live?.approval ? INK : BAD) },
      { h: 'Controls until then', w: 3, get: (m) => m.go_live?.approval?.record?.controls || 'Not on record', color: (m) => (m.go_live?.approval?.record?.controls ? INK : BAD) },
    ], exceptions);
  }
  if (running.length) {
    h2('Approved to go live', `${given.length} of ${plural(running.length, 'live model')} ${given.length === 1 ? 'has' : 'have'} an approval on record.`);
    table([
      { h: 'Model', w: 2.3, get: (m) => `${m.name}\n${m.model_ref}, ${m.tier}` },
      { h: 'Approved', w: 1.6, get: (m) => { const a = m.go_live?.approval; return a ? `${a.to_status}${a.ends_on ? ` until ${day(a.ends_on)}` : ''}\n${on(a.created_at)}` : 'Not approved'; }, color: (m) => (m.go_live?.approval ? INK : BAD) },
      { h: 'Who', w: 2.4, get: (m) => { const a = m.go_live?.approval; return a ? [signed(a.done_by, a.account_email), a.record?.committee && `Decided by ${a.record.committee}${a.record.committee_on ? `, ${day(a.record.committee_on)}` : ''}${a.record.committee_minute ? `, minute ${a.record.committee_minute}` : ''}`, a.committee_added && `That was after the approval, and was added on ${on(a.committee_added.created_at)}`, a.committee_missing && (a.record.committee_later ? 'The committee has not decided yet' : 'The committee decision is not on record'), a.same_person && 'The same sign-in scored it or asked for it'].filter(Boolean).join('\n') : m.go_live?.refused?.committee_refused ? m.go_live.refused.reason : '-'; }, color: (m) => (m.go_live?.approval?.committee_missing || m.go_live?.approval?.same_person || m.go_live?.refused?.committee_refused ? BAD : INK) },
      { h: 'Open that day', w: 2.4, get: (m) => m.go_live?.approval?.still_open?.join('; ') || (m.go_live?.approval ? 'Nothing' : '-') },
      { h: 'Changed since', w: 1.7, get: (m) => (m.go_live?.changed || []).map((c) => c.label).join('; ') || (m.go_live?.approval?.record ? 'No' : '-'), color: (m) => (m.go_live?.changed?.length ? BAD : INK) },
      { h: 'Files', w: 0.7, align: 'right', get: (m) => filesOf(m, 'go_live').length || '-' },
    ], running);
  }

  const retired = models.filter((m) => m.kind !== 'Rule' && m.status === 'Decommissioned').length;
  h2('Models by risk tier and status', `Fixed rules are not counted here.${retired ? ` ${plural(retired, 'retired model')} ${retired === 1 ? 'is' : 'are'} listed below, but not in the ${summary.models} on the first page.` : ''}`, 200);
  const counts = [...TIERS, 'Not scored'].map((t) => ({ h: t, w: 1, align: 'right', get: (r) => r[t] || '-' }));
  table([{ h: 'Status', w: 3, get: (r) => r.name }, ...counts, { h: 'Total', w: 1, align: 'right', f: 'bold', get: (r) => r.total || '-' }], summary.byStatus.filter((r) => r.total), 'No models yet.');

  h2('High-risk models', 'Each one, who answers for it, and when it was last checked.');
  table([
    { h: 'Model', w: 3, get: (m) => `${m.name}\n${m.model_ref}, ${m.status}` },
    { h: 'Owner', w: 1.6, get: (m) => m.owner || 'Not named' },
    { h: 'Tier approved by', w: 1.8, get: (m) => (m.tier_approved ? `${signed(m.decision.decided_by, m.decision.account_email)}\n${day(m.decision.decided_on)}` : 'Not approved'), color: (m) => (m.tier_approved ? INK : BAD) },
    { h: 'Last validated', w: 1.4, get: (m) => (!m.last_validated_on ? 'No record' : m.last_validated_on > today ? `${day(m.last_validated_on)}, not a true date` : `${day(m.last_validated_on)}${dateOnly(m) ? '\ndate only, no validation on record' : ''}`), color: (m) => (m.last_validated_on && m.last_validated_on <= today ? INK : BAD) },
    { h: 'Next due', w: 1.4, get: (m) => day(m.next_validation_on) || '-', color: (m) => (m.next_validation_on && m.next_validation_on < today ? BAD : INK) },
    { h: 'Points to fix', w: 3, get: (m) => m.attention.join('; ') || 'None' },
  ], active.filter((m) => m.tier === 'High'), 'No model is High today.');

  h2('Tier decisions in the last 12 months', 'Every approval and change, who made it and why. The name is as typed. The sign-in is the account it was typed from.');
  table([
    { h: 'Date', w: 1.3, get: (d) => day(d.decided_on) },
    { h: 'Model', w: 2.6, get: (d) => `${d.name}\n${d.model_ref}` },
    { h: 'Decision', w: 2.2, get: (d) => (d.action === 'Changed' ? `Changed from ${d.calc_tier} to ${d.tier_after}` : `${d.action === 'Imported' ? 'From the workbook:' : 'Approved'} ${d.tier_after}`), color: (d) => (d.action === 'Changed' ? BAD : INK) },
    { h: 'Who', w: 2.4, get: (d) => signed(d.decided_by, d.account_email) },
    { h: 'Why', w: 3.6, get: (d) => d.reason },
  ], decisions, 'No tier decisions in this period.');

  if (data.inspector) {
    // Of the kinds that repeat the same sentence for each model, one row names the models. The evidence report has each of them.
    const said = JUDGED.flatMap(([key, , , what]) => {
      const list = (seen.get(key) || []).map((r) => ({ ...r, what }));
      if (!REPEATS.has(key) || list.length < 3) return list;
      const names = [...new Set(list.map((r) => (r.model ? r.model.name : 'The whole company')))], who = [...new Set(list.map((r) => r.who).filter(Boolean))];
      return [{ what, many: `${names.slice(0, 8).join('; ')}${names.length > 8 ? `; and ${names.length - 8} more` : ''}`, text: `${list.length} times. The latest: ${[...list].sort((a, b) => (b.on || '').localeCompare(a.on || ''))[0].text}`, who: who.slice(0, 3).join(', ') || null, on: list.map((r) => r.on).filter(Boolean).sort().at(-1) }];
    });
    h2('Changes to judgement', 'Where a person decided against a score, changed what a finding says, or typed something in long after the day. Each can be right. The committee should know of it.');
    table([
      { h: 'What', w: 1.8, get: (r) => r.what }, { h: 'Model', w: 2, get: (r) => r.many || (r.model ? `${r.model.name}\n${r.model.model_ref}` : 'The whole company') }, { h: 'What happened', w: 4.4, get: (r) => cutTo(r.text, 420) },
      { h: 'Sign-in, and day', w: 2.2, get: (r) => `${r.who || 'Not on record'}\n${day(r.on)}` },
    ], said.slice(0, MOST_JUDGED), 'None on record.');
    if (said.length > MOST_JUDGED) para(`${said.length - MOST_JUDGED} more are in the RBI evidence report.`, { size: 8.5, color: SOFT });
  }

  h2('Points to fix', 'What the inventory shows today, and in which models.');
  table([
    { h: 'Point', w: 3, get: (r) => r.k }, { h: 'Models', w: 1, align: 'right', f: 'bold', get: (r) => r.list.length },
    { h: 'Which', w: 5, get: (r) => r.list.slice(0, 12).map((m) => `${m.name} (${m.model_ref})`).join('; ') + (r.list.length > 12 ? `; and ${r.list.length - 12} more` : '') },
  ], CHECKS.map((k) => ({ k, list: models.filter((m) => m.attention.includes(k)) })).filter((r) => r.list.length), !summary.entries ? 'The inventory is empty.' : unconfirmed ? `Nothing found yet. Most checks are about live models, and ${unconfirmed === 1 ? 'one entry is' : `${unconfirmed} entries are`} not confirmed as live or not.` : 'Nothing to fix.');

  if (off.length) {
    h2('Switched off now', 'Switched off in Halvor. "Confirmed" means a person checked that the model had stopped.');
    table([
      { h: 'Model', w: 3, get: (m) => `${m.name}\n${m.model_ref}` }, { h: 'Since', w: 1.3, get: (m) => day(m.switch.on) }, { h: 'By', w: 1.8, get: (m) => signed(m.switch.by, m.switch.account) },
      { h: 'Why', w: 3.4, get: (m) => m.switch.reason }, { h: 'Confirmed', w: 1.8, get: (m) => (m.switch.confirmed ? signed(m.switch.confirmed.by, m.switch.confirmed.account) : 'Not yet'), color: (m) => (m.switch.confirmed ? INK : BAD) },
    ], off);
  }

  const lived = models.filter((m) => m.life);
  const each = (key) => lived.flatMap((m) => m.life[key].map((x) => ({ m, x })));
  const yearAgo = `${Number(today.slice(0, 4)) - 1}${today.slice(4)}`;
  const vals = each('validations').filter(({ x }) => x.finished_on > yearAgo || !x.reported_on).sort((a, b) => b.x.finished_on.localeCompare(a.x.finished_on));
  if (vals.length) {
    h2('Validations', 'Those of the last 12 months, and any not yet reported. The guidance asks for a report within three months of finishing.');
    table([
      { h: 'Finished', w: 1.3, get: ({ x }) => day(x.finished_on) }, { h: 'Model', w: 2.6, get: ({ m }) => `${m.name}\n${m.model_ref}` }, { h: 'Outcome', w: 1.8, get: ({ x }) => x.outcome, color: ({ x }) => (x.outcome === 'Not fit for use' ? BAD : INK) },
      { h: 'Validator', w: 2, get: ({ m, x }) => `${x.validator}${x.independent ? '' : ', not independent'}\n${filesOf(m, 'validation', x.id).length ? 'Report attached' : 'No report attached'}${x.account_email ? `\nRecorded from: ${x.account_email}` : ''}` }, { h: 'Reported', w: 2, get: ({ x }) => (x.reported_on ? `${x.reported_to}\n${day(x.reported_on)}${x.reported_account ? `\nRecorded from: ${x.reported_account}` : ''}` : 'Not yet'), color: ({ x }) => (x.reported_on ? INK : BAD) },
    ], vals);
  }
  // What a finding said and how serious it was at first, so that a softened one does not read as a small one.
  const before = data.findingsBefore || new Map();
  const sev = (x) => { const w = before.get(x.id)?.severity; return w && RANK[w] > RANK[x.severity] ? `${x.severity}, was ${w}` : x.severity; };
  const finds = each('findings').filter(({ x }) => x.status === 'Open').sort((a, b) => (a.x.due_on || '').localeCompare(b.x.due_on || ''));
  if (finds.length) {
    h2('Open findings');
    table([
      { h: 'Finding', w: 3.6, get: ({ m, x }) => `${x.title}${before.get(x.id)?.title ? `\nIt said "${before.get(x.id).title}" before.` : ''}\n${m.name} (${m.model_ref})` }, { h: 'Severity', w: 1.1, get: ({ x }) => sev(x), color: ({ x }) => (x.severity === 'High' ? BAD : INK) }, { h: 'From', w: 1.6, get: ({ x }) => x.source },
      { h: 'Owner', w: 1.8, get: ({ x }) => x.owner || 'Not named', color: ({ x }) => (x.owner ? INK : BAD) }, { h: 'Due', w: 1.3, get: ({ x }) => day(x.due_on) || 'Not set', color: ({ x }) => (x.due_on && x.due_on >= today ? INK : BAD) },
    ], finds);
  }
  const ago = new Date(Date.parse(today) - 90 * 864e5).toISOString().slice(0, 10);
  const shut = each('findings').filter(({ x }) => x.status !== 'Open' && x.closed_on >= ago).sort((a, b) => b.x.closed_on.localeCompare(a.x.closed_on));
  if (shut.length) {
    h2('Findings closed in the last 90 days', 'Who closed each one, how, and the proof behind it.');
    table([
      { h: 'Finding', w: 3, get: ({ m, x }) => `${x.title}${before.get(x.id)?.title ? `\nIt said "${before.get(x.id).title}" before.` : ''}\n${m.name} (${m.model_ref})` }, { h: 'From', w: 1.2, get: ({ x }) => x.source }, { h: 'Severity', w: 1, get: ({ x }) => sev(x), color: ({ x }) => (sev(x) !== 'Medium' && sev(x) !== 'Low' ? BAD : INK) },
      { h: 'Closed', w: 2.2, get: ({ x }) => `${x.status}, ${day(x.closed_on)}\n${signed(x.closed_by, x.closed_account)}` }, { h: 'How', w: 2.8, get: ({ x }) => x.closing_note || 'Not written down' },
      { h: 'Proof', w: 1.8, get: ({ m, x }) => filesOf(m, 'finding', x.id).map((f) => f.file_name).join('\n') || 'No file', color: ({ m, x }) => (filesOf(m, 'finding', x.id).length || x.severity !== 'High' ? INK : BAD) },
    ], shut);
  }
  const wrong = each('incidents').filter(({ x }) => !['Closed', 'Mistake'].includes(x.state) || x.noticed_on > yearAgo).sort((a, b) => b.x.noticed_on.localeCompare(a.x.noticed_on));
  if (wrong.length) {
    h2('Incidents and near misses', 'Those of the last 12 months, and any that are not closed.');
    table([
      { h: 'Happened, noticed', w: 1.5, get: ({ x }) => `${day(x.happened_on)}\n${day(x.noticed_on)}` }, { h: 'What happened', w: 3, get: ({ m, x }) => `${x.title}\n${m.name} (${m.model_ref})` }, { h: 'Severity', w: 1, get: ({ x }) => x.severity, color: ({ x }) => (x.severity === 'High' ? BAD : INK) },
      { h: 'What came of it', w: 4.4, get: ({ x }) => { const t = inWords(x); return t.length > 600 ? `${t.slice(0, 600).trimEnd()}…` : t; }, color: ({ x }) => (x.state === 'Closed' || x.state === 'Mistake' ? INK : BAD) },
    ], wrong);
    const cost = wrong.filter(({ x }) => x.state !== 'Mistake' && x.loss !== null && x.loss !== undefined);
    if (cost.length) para(`Losses written down for ${cost.length} of them: ${rupees(cost.reduce((s, { x }) => s + Number(x.loss), 0))}, of which ${rupees(cost.reduce((s, { x }) => s + Number(x.recovered || 0), 0))} came back.`, { size: 8.5 });
  }
  const accepted = each('findings').filter(({ x }) => x.status === 'Risk accepted' && x.closed_on > yearAgo);
  if (accepted.length) {
    h2('Risks accepted in the last 12 months');
    table([{ h: 'Finding', w: 3.4, get: ({ m, x }) => `${x.title}\n${m.name} (${m.model_ref})` }, { h: 'Accepted by', w: 2, get: ({ x }) => `${signed(x.closed_by, x.closed_account)}\n${day(x.closed_on)}` }, { h: 'Why', w: 3.6, get: ({ x }) => x.closing_note }], accepted);
  }
  const made = each('changes').filter(({ x }) => x.status === 'Asked' || x.status === 'Approved' || (x.made_on && x.made_on > yearAgo)).sort((a, b) => b.x.asked_on.localeCompare(a.x.asked_on));
  if (made.length) {
    h2('Changes to models', 'Made in the last 12 months, or still open.');
    table([
      { h: 'Model', w: 2.4, get: ({ m }) => `${m.name}\n${m.model_ref}` }, { h: 'Change', w: 3.4, get: ({ x }) => x.what }, { h: 'Size', w: 0.8, get: ({ x }) => x.size },
      { h: 'Now', w: 1.8, get: ({ x }) => `${x.status === 'Asked' ? 'Waiting for approval' : x.status === 'Made' ? `Made ${day(x.made_on)}` : x.status}${x.already_on ? `\nMade on ${day(x.already_on)}, before it was approved` : ''}`, color: ({ x }) => (x.status === 'Asked' || x.already_on ? BAD : INK) }, { h: 'Decided by', w: 1.8, get: ({ x }) => (x.decided_by ? signed(x.decided_by, x.decided_account) : '-') },
    ], made);
  }
  const perf = lived.map((m) => ({ m, x: m.life.checks.find((c) => !c.is_reference) })).filter((r) => r.x);
  if (perf.length) {
    h2('Performance checks', 'The latest for each model. PSI shows how far the scores moved from the reference, Gini how well the score tells good from bad. "Gini then" is the Gini of the reference.');
    const f = (v) => (v === null || v === undefined ? '-' : v.toFixed(2));
    table([
      { h: 'Model', w: 3, get: ({ m }) => `${m.name}\n${m.model_ref}` }, { h: 'Data up to', w: 1.4, get: ({ x }) => day(x.data_to) }, { h: 'PSI', w: 1, get: ({ x }) => `${f(x.result.psi)}${x.limits?.psiOver ? `\nlimit ${x.limits.psiOver}` : ''}` }, { h: 'Gini', w: 1, get: ({ x }) => `${f(x.result.gini)}${x.limits?.giniDrop ? `\nmay fall ${x.limits.giniDrop}` : ''}` }, { h: 'Gini then', w: 0.9, get: ({ m, x }) => f(m.life.checks.find((c) => c.id === x.reference_id)?.result.gini) },
      { h: 'Result', w: 1.6, f: 'bold', get: ({ x }) => ({ Over: 'Outside limits', Watch: 'Watch', Within: 'Within limits' })[x.state], color: ({ x }) => (x.state === 'Over' ? BAD : INK) }, { h: 'Why', w: 3.6, get: ({ x }) => cutTo(x.result.reasons.join(' '), 900) || 'Nothing passed a limit' },
    ], perf);
    if (perf.some(({ x }) => x.result.gini !== null)) para(ONLY_GIVEN, { size: 8.5, color: SOFT });
  }
  const more = lived.flatMap((m) => otherTests(m.life).map((t) => ({ m, t })));
  if (more.length) {
    h2('Other tests of models', 'The latest of each kind for each model: equal treatment of customer groups, a second score on the same loans, and decisions that people made against the model.');
    table([
      { h: 'Model', w: 2.4, get: ({ m }) => `${m.name}\n${m.model_ref}` }, { h: 'Test', w: 2, get: ({ t }) => t.what }, { h: 'Data up to', w: 1.3, get: ({ t }) => day(t.data_to) }, { h: 'Result', w: 4.6, get: ({ t }) => t.text, color: ({ t }) => (t.state === 'Over' ? BAD : INK) },
    ], more);
    para('A gap between groups shows where to look. It does not prove that a model is unfair.', { size: 8.5, color: SOFT });
  }

  h2('Reviews due in the next 90 days', 'Overdue ones are in the points to fix above.');
  table([
    { h: 'Due', w: 1.3, get: (r) => day(r.due_on) }, { h: 'Review', w: 1.7, get: (r) => r.what }, { h: 'Of', w: 5, get: (r) => (r.model_ref ? `${r.name} (${r.model_ref})` : r.name) },
    { h: 'Who', w: 2, get: (r) => r.who || 'Not named', color: (r) => (r.who ? INK : BAD) },
  ], coming, 'No review falls due in the next 90 days.');

  // One page: what the record holds in each area, then only the lines somebody has started on.
  const n = (area, state) => gaps.filter((g) => g.area === area && (g.state || 'Open') === state).length || '-';
  h2('RBI guidance, by area', `${gapTotals.open} open, ${gapTotals.done} shown or written, ${gapTotals.notApplicable} not applicable, out of ${gapTotals.total}. "Shown" means the record in Halvor shows it. "Written" means a person wrote it down, and nothing more. The RBI evidence report has every line and what is on record for it.`);
  table([
    { h: 'Area', w: 4, get: (x) => x }, { h: 'Shown', w: 1, align: 'right', get: (x) => n(x, 'Shown') }, { h: 'Written', w: 1, align: 'right', get: (x) => n(x, 'Written') },
    { h: 'Open', w: 1, align: 'right', f: 'bold', get: (x) => n(x, 'Open') }, { h: 'Not applicable', w: 1.3, align: 'right', get: (x) => n(x, 'Not applicable') },
  ], AREAS);

  const open = gaps.filter(isOpen), begun = open.filter((g) => g.owner || g.due_on || g.evidence || g.clash || g.status !== 'Not started');
  h2('RBI guidance: open and in hand', `Open requirements that have an owner, a date or evidence.${open.length > begun.length ? ` ${open.length - begun.length === 1 ? 'One more has' : `${open.length - begun.length} more have`} none of these yet.` : ''} The due dates are your own: the guidance gives no start date.`);
  table([
    { h: 'Paragraph', w: 1.2, get: (g) => g.paragraph }, { h: 'What the guidance asks, in our words', w: 3.6, get: (g) => g.ask },
    { h: 'On record', w: 3, get: (g) => (g.lines || []).slice(0, 2).join(' ') || (g.evidence ? `Written by you: ${g.evidence}` : 'Nothing in Halvor') },
    { h: 'Status', w: 1.5, get: (g) => (g.status === 'Done' ? `Marked done, but ${g.clash ? 'points are open' : 'no evidence'}` : g.status === 'Not applicable' ? `Marked not applicable, ${g.against ? 'but it applies' : 'with no reason'}` : g.status), color: (g) => (g.status === 'Done' || g.status === 'Not applicable' ? BAD : INK) },
    { h: 'Owner and date', w: 1.7, get: (g) => `${g.owner || 'No owner'}\n${day(g.due_on) || 'No date'}`, color: (g) => (g.owner && g.due_on && g.due_on >= today ? INK : BAD) },
  ], begun, open.length ? 'Nobody has started on the open requirements yet.' : 'Nothing is open.');

  h2('The full inventory', 'Every entry, rules and retired models included.');
  table([
    { h: 'ID', w: 1.1, get: (m) => m.model_ref }, { h: 'Name', w: 3.2, get: (m) => m.name }, { h: 'Type', w: 1.8, get: (m) => (m.kind === 'Rule' ? 'Fixed rule' : m.model_type || 'Not set') },
    { h: 'Status', w: 2, get: (m) => m.status }, { h: 'Tier', w: 1.4, f: 'bold', get: (m) => m.tier + (m.tier === 'Not scored' || m.tier === 'Not needed' || m.tier_approved ? '' : '\nnot approved'), color: (m) => TIER_INK[m.tier] || INK },
    { h: 'Owner', w: 1.8, get: (m) => m.owner || 'Not named' }, { h: 'Missing', w: 1, align: 'right', get: (m) => m.missing.length || '-' },
  ], models, 'No entries yet.');

  h2('How the tiers are worked out');
  const s = settings, w = s.weights;
  para(`Each model is scored 1, 2 or 3 on eleven points in three groups: materiality (${pct(w.Materiality)}), complexity (${pct(w.Complexity)}) and other factors (${pct(w.Other)}). The result runs from 0 to 100. High starts at ${s.cutoffs.High} and Medium at ${s.cutoffs.Medium}.`
    + (s.alwaysHigh.decidesAndHarms ? ' A model that decides and can seriously harm a customer is always High.' : '') + (s.alwaysHigh.bigMoneyRegulated ? ' So is one that moves big money for a regulated duty.' : '')
    + ' A person then approves the tier or changes it, with a reason. If a model is scored again, the higher tier counts until someone approves the new one.');
  para(`Validation is due every ${TIERS.map((t) => `${s.months[t].validate} months for ${t}`).join(', ')}. The results of a live model are checked again every ${TIERS.map((t) => `${s.months[t].check} months for ${t}`).join(', ')}.${s.unset?.includes('check') ? ' Those last months are Halvor\'s starting values, and nobody here has confirmed them.' : ''}`);
  para('The guidance names the factors to consider. It does not give a scale, weights, cut-offs or months, so ' + (mine ? 'these are your own settings.' : 'these are Halvor\'s starting values until someone here confirms them in Settings.'));
  if (data.seal) {
    h2('Seal of the record', 'Each line of history carries the fingerprint of the line before it. To check later that nothing up to this report was changed, type this seal in Halvor under Record check.', 110);
    para(`${data.seal.entries} lines`, { size: 9, after: 2 });
    para(data.seal.hash, { size: 9 });
  }
  para(`The guidance: RBI, ${RBI.title}, ${day(RBI.date)}. This report lists what was recorded in Halvor. It does not validate any model, it is not legal advice, and it does not by itself make a lender compliant. ${OTHER_RULES}`, { color: SOFT, size: 8.5 });

  return finish(`${organisation}. Position on ${day(today)}. Prepared in Halvor${preparedBy ? ` from the account ${preparedBy}` : ''}.`);
}

module.exports = { boardReport };

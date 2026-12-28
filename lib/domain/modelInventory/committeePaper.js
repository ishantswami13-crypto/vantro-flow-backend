'use strict';
// lib/domain/modelInventory/committeePaper.js — one model as a paper for the
// people who approve it: what they are asked to decide, what stands in the way,
// the facts behind it, and a blank decision to sign. It never recommends.

const { openPdf, day, signed, INK, SOFT, WASH, BLOOD, BAD, L, W } = require('./pdfKit');
const { FACTORS } = require('./catalog');
const { isLive, todayIST } = require('./logic');
const { openFindings, openIfLive } = require('./proof');
const { inWords } = require('./incidents');
const { otherTests } = require('./lifecycle');

const known = (v) => (v && v !== 'Not public' ? v : null);
const lower = (s) => s.charAt(0).toLowerCase() + s.slice(1);
const end = (t) => (/[.!?]$/.test(String(t).trim()) ? String(t).trim() : `${String(t).trim()}.`);
const cut = (s, n) => (s.length > n ? `${s.slice(0, n).trimEnd()}…` : s);

/** What this model needs decided today, from its record. Open to a test without a PDF. */
function asks(m) {
  const out = [], last = m.life.validations[0], early = m.status === 'Proposed' || m.status === 'In validation';
  // A request on record is the decision itself, so it comes first and in its own terms.
  const ask = m.go_live?.ask, asked = ask && `${ask.done_by} asked for it on ${day(todayIST(new Date(ask.created_at)))}: ${end(cut(ask.reason || 'no reason given', 400))}`;
  if (ask) out.push(ask.to_status === 'Live' ? `Approve or refuse that it goes live. ${asked}` : `Approve or refuse that it goes live with an exception${ask.ends_on ? ` until ${day(ask.ends_on)}` : ', with no end date asked for'}. ${asked} Controls until then: ${end(cut(ask.record?.controls || 'none written down', 400))}`);
  else if (early) out.push(!last ? 'Approve it for live use. No validation is on record yet, and the RBI guidance asks for one before a model goes live.' : `Approve it for live use. Its last validation, of ${day(last.finished_on)}, found it ${lower(last.outcome)}.`);
  if (m.go_live?.approval?.committee_missing) out.push(`Confirm or refuse what ${m.go_live.approval.done_by} approved before the committee met: ${lower(m.go_live.approval.to_status)}, on ${day(todayIST(new Date(m.go_live.approval.created_at)))}. ${end(cut(m.go_live.approval.reason || 'No reason given', 400))}`);
  if (m.status === 'Live with exception') out.push(`Approve or end the exception it runs under. ${m.exception_ends_on ? `It is set to end on ${day(m.exception_ends_on)}.` : 'No end date is set.'}`);
  if (m.attention.includes('Not fit for use, but live')) out.push('Decide whether it stays in use. Its last validation found it not fit for use.');
  if (m.switch && !m.switch.drill) out.push(`Decide whether it may be used again. ${m.switch.by} switched it off.`);
  if (m.calc && !m.tier_approved) out.push(`Approve or change its risk tier. The score is ${m.calc.score} of 100, which gives ${m.calc.tier}.`);
  for (const c of m.life.changes.filter((x) => x.status === 'Asked')) out.push(`Approve or refuse a ${c.size.toLowerCase()} change, asked for by ${c.asked_by} on ${day(c.asked_on)}: ${cut(c.what, 400)}`);
  for (const u of m.signals?.unreported || []) out.push(`Note the result of the validation finished on ${day(u.finished_on)}. It is due before the committee, or its delegate, by ${day(u.due_on)}.`);
  return out;
}

/** data: { organisation, today, preparedBy, model, seal, demo } */
function committeePaper({ organisation, today, preparedBy, model: m, settings, seal, demo }) {
  const { doc, at, write, room, para, h2, table, finish } = openPdf({ title: `Approval paper, ${m.name}`, organisation });
  const pair = (rows) => table([{ h: 'On record', w: 2.2, get: (r) => r[0] }, { h: '', w: 5, get: (r) => r[1] || 'Not recorded', color: (r) => (!r[1] || r[2] ? BAD : INK) }], rows, 'Nothing recorded.');
  write(organisation, L, at.y, { size: 10, color: SOFT }); at.y += 24;
  para('Approval paper', { f: 'serif', size: 32, color: BLOOD, after: 4 });
  para(`${m.name} (${m.model_ref})${m.version ? `, version ${m.version}` : ''}`, { size: 12, after: 3 });
  para(`For: ${m.route}. As of ${day(today)}.${demo ? ' This lender is made up.' : ''}`, { color: SOFT, size: 10, after: 16 });

  const wanted = asks(m), lines = wanted.length ? wanted : ['Nothing on record waits for a decision. This paper is for information.'];
  h2('What you are asked to decide');
  lines.forEach((t, i) => para(wanted.length > 1 ? `${i + 1}. ${t}` : t, { after: 5 }));

  h2('Read this before you decide', 'Points that Halvor found in the record. Each one is open today.');
  const asked = new Set(['Change waiting for approval', 'Tier not approved by the risk team', 'Not fit for use, but live', 'Waiting for approval to go live']);
  const points = [...new Set([...(m.go_live?.ask && settings ? openIfLive(m, m.go_live.ask.to_status, settings, today) : [...openFindings(m), ...m.attention])].filter((x) => !asked.has(x))), ...(m.missing.length ? [`Missing from the record: ${m.missing.map(lower).join(', ')}`] : [])];
  if (points.length) points.forEach((t) => para(t, { color: BAD, after: 4 })); else para('None. Every field the guidance asks for is filled in, and no check is open.', { color: SOFT });

  const live = isLive(m), ai = !!m.model_type && m.model_type !== 'Statistical', vendor = m.source === 'Vendor' || m.source === 'In-house on a vendor model';
  h2('The model');
  pair([
    ['What it is for, and not for', known(m.intended_use)], ['Status, area and type', [m.status, known(m.business_area), known(m.model_type)].filter(Boolean).join(', ')],
    ['Where it came from', [known(m.source), known(m.vendor)].filter(Boolean).join(', ')],
    ...(vendor ? [['Contract covers documents, audit, continuity and exit', known(m.vendor_contract), m.vendor_contract !== 'Yes']] : []),
    ['Owner', known(m.owner)], ['Developer', known(m.developer)], ['Validator', known(m.validator), m.attention.includes('Validator is not independent')],
    ['Takes input from', known(m.inputs_from)], ['Feeds into', known(m.feeds_into)],
    ...(ai && m.customer_facing === 'Yes' ? [['Customers are told it is AI, and offered a person', known(m.customers_told), m.customers_told !== 'Yes']] : []),
  ]);

  h2('Risk tier', !m.calc ? 'Not scored yet.' : `${m.tier}${m.tier_approved ? '' : ', not approved'}. The score is ${m.calc.score} of 100, which gives ${m.calc.tier}.${m.calc.forced ? ` Always High, because: ${lower(m.calc.forced)}` : ''}`);
  if (m.decision) para(`Last decision: ${m.decision.tier_after}, ${lower(m.decision.action)} by ${m.decision.decided_by} on ${day(m.decision.decided_on)}${m.decision.account_email ? `, from the sign-in ${m.decision.account_email}` : ''}. ${m.decision.reason || ''}`);
  if (m.calc) table([{ h: 'What was scored', w: 2.6, get: (r) => r.f.name }, { h: 'Points', w: 0.8, align: 'right', f: 'bold', get: (r) => `${r.s} of 3`, color: (r) => (r.s === 3 ? BAD : INK) }, { h: 'What that means', w: 4.6, get: (r) => `${r.f.levels[r.s - 1]}${settings?.meanings?.[r.f.name] ? `\nIn our company: ${settings.meanings[r.f.name]}` : ''}` }], FACTORS.map((f, i) => ({ f, s: m.scores[i] })), '');

  h2('Validation and findings');
  const v = m.life.validations[0];
  if (v) pair([
    ['Last validation', `${day(v.finished_on)}, by ${v.validator}${v.independent ? '' : ', who is not independent'}`, !v.independent], ['Outcome', v.outcome, v.outcome === 'Not fit for use'], ['In short', cut(v.summary, 900)],
    ['Next one due', m.next_validation_on ? day(m.next_validation_on) : null, live && m.attention.includes('Validation overdue')],
  ]);
  else para(m.last_validated_on > today ? `The record says it was last validated on ${day(m.last_validated_on)}. That date has not come yet, so it does not count.` : m.last_validated_on ? `Last validated on ${day(m.last_validated_on)}, as entered in the record. Halvor holds no report of it.` : 'No validation is on record.', { color: m.last_validated_on && m.last_validated_on <= today ? INK : BAD });
  table([
    { h: 'Open finding', w: 4, get: (f) => f.title }, { h: 'Severity', w: 1.1, get: (f) => f.severity, color: (f) => (f.severity === 'High' ? BAD : INK) },
    { h: 'Owner', w: 1.8, get: (f) => f.owner || 'Not named', color: (f) => (f.owner ? INK : BAD) }, { h: 'Due', w: 1.6, get: (f) => (f.due_on ? `${day(f.due_on)}${f.due_on < today ? ', overdue' : ''}` : 'Not set'), color: (f) => (!f.due_on || f.due_on < today ? BAD : INK) },
  ], m.signals?.findings || [], 'No open findings.');
  // What was closed since the last validation: the committee sees who said so, and on what proof.
  const closed = m.life.findings.filter((f) => f.status !== 'Open' && (!v || f.closed_on >= v.finished_on));
  const proofOf = (f) => (m.proofs || []).filter((p) => p.about === 'finding' && p.ref_id === f.id && !p.taken_back).map((p) => p.file_name).join('\n');
  if (v || closed.length) table([
    { h: v ? 'Closed since the last validation' : 'Closed finding', w: 2.6, get: (f) => `${f.title}\n${f.severity}` }, { h: 'How', w: 3, get: (f) => `${f.status}. ${cut(f.closing_note || '', 500)}` },
    { h: 'By whom, and when', w: 2.2, get: (f) => `${signed(f.closed_by, f.closed_account)}\n${day(f.closed_on)}` }, { h: 'Proof', w: 1.6, get: (f) => proofOf(f) || 'No file', color: (f) => (proofOf(f) || f.severity !== 'High' ? INK : BAD) },
  ], closed, 'No finding was closed since the last validation.');

  h2('How it does in use');
  const c = m.life.checks.find((x) => !x.is_reference), word = { Over: 'Outside its limits', Watch: 'Watch', Within: 'Within its limits' };
  const more = otherTests(m.life), fair = m.life.fairness.length > 0;
  table([{ h: 'Test', w: 3, get: (r) => r[0] }, { h: 'Data up to', w: 1.3, get: (r) => r[1] }, { h: 'Result', w: 3.7, get: (r) => r[2], color: (r) => (r[3] ? BAD : INK) }], [
    c ? [`Performance: ${c.label}`, day(c.data_to), word[c.state], c.state === 'Over'] : ['Performance', '', 'Not tested in Halvor yet', live],
    ...(fair ? [] : [['Equal treatment of customer groups', '', 'Not tested in Halvor yet', false]]),
    ...more.map((t) => [t.what, day(t.data_to), t.text, t.state === 'Over']),
  ], '');
  if (c?.result.vintage?.rows.length) table([{ h: 'Loans given', w: 3, get: (r) => r.name }, { h: 'Loans', w: 1.4, align: 'right', get: (r) => r.loans.toLocaleString('en-IN') }, ...c.result.vintage.ages.map((a, i) => ({ h: `Bad within ${a} months`, w: 1.6, align: 'right', get: (r) => (r.bad[i] === null ? 'Too young' : `${(r.bad[i] * 100).toFixed(1)}%`) }))], c.result.vintage.rows);
  if (m.signals?.fairness?.some((f) => f.state !== 'Within')) para('A gap between groups shows where to look. It does not prove that the model is unfair.', { size: 8.5, color: SOFT });

  if (m.life.incidents.length) {
    h2('What went wrong with it', 'The latest five incidents and near misses.');
    table([{ h: 'Noticed', w: 1.3, get: (i) => day(i.noticed_on) }, { h: 'What happened', w: 3, get: (i) => `${i.title}\n${i.kind}, ${i.severity}` }, { h: 'What came of it', w: 4, get: (i) => cut(inWords(i), 600), color: (i) => (i.state === 'Closed' || i.state === 'Mistake' ? INK : BAD) }], m.life.incidents.slice(0, 5));
  }

  h2('If it has to stop');
  pair([['What takes over', known(m.fallback)], ['Who may switch it off', known(m.switch_off_by)], ['Last switch-off test it passed', m.last_switch_test_on ? day(m.last_switch_test_on) : 'None', ai && !m.last_switch_test_on]]);

  // The decision is one block, so a signature never sits on a page of its own.
  const boxes = ['Approved', 'Approved with conditions', 'Sent back for more work', 'Refused'], tall = 224;
  room(tall + 10); at.y += 10;
  doc.roundedRect(L, at.y, W, tall, 6).fill(WASH);
  const x = L + 16, w = W - 32; let y = at.y + 13;
  write('Decision', x, y, { f: 'serif', size: 17 }); y += 24;
  write('Filled in by the people who decide. Halvor does not recommend a decision.', x, y, { size: 8.5, color: SOFT, width: w }); y += 20;
  boxes.forEach((b, i) => { const bx = x + (i % 2) * (w / 2), by = y + Math.floor(i / 2) * 19; doc.rect(bx, by, 10, 10).lineWidth(0.8).strokeColor(INK).stroke(); write(b, bx + 17, by - 0.5, { size: 9.5, width: w / 2 - 20 }); });
  y += 58;
  const rule = (label, rx, rw) => { doc.moveTo(rx, y).lineTo(rx + rw, y).lineWidth(0.6).strokeColor(SOFT).stroke(); write(label, rx, y + 4, { size: 8, color: SOFT, width: rw }); };
  rule('Reason and conditions, with a date for each', x, w); y += 47;
  rule('Name and position', x, w * 0.42); rule('Signature', x + w * 0.46, w * 0.3); rule('Date', x + w * 0.8, w * 0.2); y += 23;
  write('Then enter the decision in Halvor. Signing this paper does not change the record.', x, y, { size: 8, color: SOFT, width: w }); y += 13;
  if (seal) write(`Record seal, line ${seal.entries}: ${seal.hash}`, x, y, { size: 7, color: SOFT, width: w });
  at.y += tall;
  return finish(`${organisation}. ${m.model_ref}, approval paper of ${day(today)}${preparedBy ? `, printed from the account ${preparedBy}` : ''}.`);
}

module.exports = { committeePaper, asks };

'use strict';
// lib/domain/modelInventory/staffPage.js — one page for the people who work
// with a score every day: what it is for, what to tell a customer, what to do
// when it is off, and who to tell when it looks wrong. It repeats the record,
// and says where the record is silent.

const { openPdf, day, SOFT, BAD, INK, L, W } = require('./pdfKit');
const { reasonCodes, canRefuse, olderVersion } = require('./proof');
const { actsAlone, isLive, todayIST } = require('./logic');

const known = (v) => (v && v !== 'Not public' ? v : null);

/** → [{ label, text, none? }]. `text` is empty where nobody wrote it down; `none` is then said in its place. */
function staffLines(m, { contact = null } = {}) {
  const c = (k) => m.claims?.[k]?.detail || {}, codes = c('reasons').codes ? reasonCodes(c('reasons')) : [], trained = c('training'), stale = olderVersion(m, 'reasons');
  return [
    { label: 'What it is for, and what it is not for', text: known(m.intended_use) },
    { label: 'Used for', text: known(m.used_for) },
    ...(actsAlone(m) ? [{ label: 'What needs a person first', text: c('agent').person }, { label: 'What it must never do', text: c('agent').never }] : []),
    ...(m.customer_facing === 'Yes' || c('notice').words ? [{ label: 'What the customer is told', text: c('notice').words ? `"${c('notice').words}"` : null }, { label: 'How a customer reaches a person', text: c('notice').person }] : []),
    ...(canRefuse(m) || (!m.scores && /\b(credit|loans?|lend\w*|borrowers?|underwrit\w*|approv\w*|refus\w*|reject\w*|declin\w*|eligib\w*|pric(e|es|ing))\b/i.test(`${m.name} ${m.business_area || ''} ${m.used_for || ''} ${m.intended_use || ''}`)) ? [
      { label: 'When a customer is refused', text: stale ? `Do not give a reason from the list yet. It was written for version ${stale}, and version ${m.version} is in use. Ask the owner.` : codes.length ? `Give the reason in these words:\n${codes.slice(0, 12).map((x) => `${x.code}: ${x.words}`).join('\n')}${codes.length > 12 ? `\nand ${codes.length - 12} more, in Halvor` : ''}` : null },
      { label: 'Who can explain a single case', text: c('reasons').who },
      { label: 'Where a customer can complain', text: c('reasons').officer ? `${c('reasons').officer}${c('reasons').reply_days ? `. The answer is due within ${c('reasons').reply_days} days` : ''}` : null },
    ] : []),
    { label: 'When it is switched off or down', text: known(c('fallback').what || m.fallback) ? `${c('fallback').what || m.fallback}${c('fallback').run_by ? `\nRun by hand by: ${c('fallback').run_by}` : ''}` : null },
    { label: 'If a result looks wrong', text: `Do not change the input to get another result. Write down the case number, and tell ${known(m.owner) || 'the owner of the model'}${contact ? `, ${contact}` : ''}, today. In Halvor, press "Report a problem" on the page of this model.` },
    { label: 'Training', text: trained.trained_on ? `Last given on ${day(trained.trained_on)}${trained.next_due ? `. Next on ${day(trained.next_due)}` : ''}` : null },
  ];
}

async function staffPage({ organisation, preparedBy, demo = false, today, model: m, seal = null }) {
  const { at, doc, write, room, para, height, finish } = openPdf({ title: `For the people who use ${m.name}`, organisation });
  write(organisation, L, at.y, { size: 10, color: SOFT }); at.y += 24;
  if (demo) para('Made-up company, for demonstration only.', { color: BAD, size: 9 });
  para('For the people who use this score', { f: 'serif', size: 26, after: 4 });
  para([m.name, m.model_ref, m.version && `version ${m.version}`, m.status].filter(Boolean).join(', '), { size: 11, after: 14 });
  if (m.switch) para(`Switched off now, since ${day(todayIST(new Date(m.switch.at)))}. Do not use its result.`, { f: 'bold', color: BAD, size: 12, after: 12 });
  else if (!isLive(m)) para(`It is not live (${m.status || 'no status'}). Do not use its result for a customer.`, { f: 'bold', color: BAD, size: 12, after: 12 });
  for (const x of staffLines(m)) {
    const text = x.text || 'Not written down yet. Ask the owner.', w = W - 160, tall = Math.max(height(x.label, 'bold', 9.5, 146), height(text, 'sans', 10, w)) + 16;
    room(tall);
    doc.moveTo(L, at.y).lineTo(L + W, at.y).lineWidth(0.5).strokeColor('#DDD9D1').stroke();
    write(x.label, L, at.y + 8, { f: 'bold', size: 9.5, width: 146 }); write(text, L + 160, at.y + 8, { size: 10, width: w, color: x.text ? INK : BAD });
    at.y += tall;
  }
  at.y += 10;
  para('This page repeats what your team wrote down in Halvor. When the record changes, print it again.', { size: 8, color: SOFT });
  if (seal) para(`Record seal, line ${seal.entries}: ${seal.hash}`, { size: 7, color: SOFT });
  return finish(`${organisation}. ${m.model_ref}, as of ${day(today)}${preparedBy ? `, printed from the account ${preparedBy}` : ''}.`);
}

module.exports = { staffPage, staffLines };

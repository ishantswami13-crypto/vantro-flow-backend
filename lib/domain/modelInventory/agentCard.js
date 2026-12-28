'use strict';
// lib/domain/modelInventory/agentCard.js — what one AI agent may do, on a page
// to print, sign and give to the people who run it. It repeats what was written
// down. Halvor does not hold the agent to it, and the page says so.

const { openPdf, day, signed, SOFT, BAD, INK, L, W } = require('./pdfKit');
const { CLAIMS, readReach } = require('./proof');

async function agentCard({ organisation, preparedBy, demo = false, today, model: m, seal = null }) {
  const c = m.claims.agent, d = c.detail, late = !!d.next_review && d.next_review < today, lacks = CLAIMS.agent.lacks(d, today).filter((x) => !/overdue/.test(x));
  const { doc, at, write, room, para, table, height, finish } = openPdf({ title: 'What this agent may do', organisation });
  write(organisation, L, at.y, { size: 10, color: SOFT }); at.y += 24;
  if (demo) para('Made-up company, for demonstration only.', { color: BAD, size: 9 });
  para('What this agent may do', { f: 'serif', size: 26, after: 4 });
  para([m.name, m.model_ref, m.version && `version ${m.version}`, m.status].filter(Boolean).join(', '), { size: 11, after: 14 });

  const part = (label, text) => {
    const w = W - 150, tall = Math.max(height(label, 'bold', 9, 136), height(text || 'Not written down', 'sans', 9.5, w)) + 15;
    room(tall);
    doc.moveTo(L, at.y).lineTo(L + W, at.y).lineWidth(0.5).strokeColor('#DDD9D1').stroke();
    write(label, L, at.y + 7, { f: 'bold', size: 9, width: 136 });
    write(text || 'Not written down', L + 150, at.y + 7, { size: 9.5, width: w, color: text ? INK : BAD });
    at.y += tall;
  };
  part('May do alone', d.alone); part('Needs a person first', d.person); part('Must never do', d.never);
  part('Limits on money or volume', d.limits); part('Every action is logged in', d.log);
  part('Who can switch it off', m.switch_off_by && m.switch_off_by !== 'Not public' ? m.switch_off_by : null);
  at.y += 8;
  table([{ h: 'What it can reach', w: 5, get: (r) => r.system }, { h: 'It may there', w: 2, get: (r) => r.access.charAt(0).toUpperCase() + r.access.slice(1), color: (r) => (r.access === 'read' ? INK : BAD) }], readReach(d.reach).rows || [], 'What it can reach is not written down.');
  para(`${d.allowed_by ? `Allowed by ${d.allowed_by}${d.allowed_on ? ` on ${day(d.allowed_on)}` : ', with no date'}.` : 'Nobody is named as having allowed this.'} ${d.next_review ? `Access is next reviewed on ${day(d.next_review)}${late ? ', which has passed' : ''}.` : 'No date is set for the next review of its access.'}`, { color: !d.allowed_by || !d.next_review || late ? BAD : INK });
  para(d.reviewed_on ? `Access was last reviewed on ${day(d.reviewed_on)}${d.reviewed_by ? ` by ${d.reviewed_by}` : ''}${d.review_result ? `: ${d.review_result.replace(/[.\s]+$/, '')}` : ''}.` : 'No review of its access is on record.', d.reviewed_on ? {} : { color: BAD });
  if (lacks.length) para(`Still to write down: ${lacks.map((x) => x.charAt(0).toLowerCase() + x.slice(1)).join('; ')}.`, { color: BAD });

  room(118); at.y += 6;
  for (const who of [['Owner', m.owner], ['Allowed by', d.allowed_by], ['Runs the systems it can reach', null]]) {
    at.y += 24;
    const line = (x, w, label) => { doc.moveTo(x, at.y).lineTo(x + w, at.y).lineWidth(0.6).strokeColor(SOFT).stroke(); write(label, x, at.y + 3, { size: 7.5, color: SOFT, width: w }); };
    line(L, W * 0.42, who[1] && who[1] !== 'Not public' ? `${who[0]}: ${who[1].slice(0, 60)}` : who[0]); line(L + W * 0.46, W * 0.3, 'Signature'); line(L + W * 0.8, W * 0.2, 'Date');
    at.y += 12;
  }
  at.y += 10;
  para(`Written down by ${signed(c.said_by, c.account_email).replace('\n', '. ')}. This page repeats what your team wrote down. Halvor does not control the agent, so its access must be set to match in each system.`, { size: 8, color: SOFT, after: 3 });
  if (seal) para(`Record seal, line ${seal.entries}: ${seal.hash}`, { size: 7, color: SOFT });
  return finish(`${organisation}. ${m.model_ref}, limits as of ${day(today)}${preparedBy ? `, printed from the account ${preparedBy}` : ''}.`);
}

module.exports = { agentCard };

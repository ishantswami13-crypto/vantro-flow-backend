'use strict';
// lib/domain/modelInventory/readinessReport.js — the readiness check as a PDF.

const { openPdf, day, INK, SOFT, WASH, BLOOD, BAD, L, W } = require('./pdfKit');
const { OTHER_RULES, RBI } = require('./catalog');

function readinessReport({ company, answeredBy, on, answers, result }) {
  const { doc, at, write, para, h2, table, finish } = openPdf({ title: `Model risk readiness check, ${company}`, organisation: company });
  const { counts, rows, first } = result;
  write(company, L, at.y, { size: 10, color: SOFT }); at.y += 24;
  para('Model risk readiness check', { f: 'serif', size: 32, color: BLOOD, after: 4 });
  para(`Where you stand against the RBI's model risk guidance of ${day(RBI.date)}. Answered by ${answeredBy} on ${day(on)}.`, { color: SOFT, size: 10, after: 18 });
  const boxes = [[counts.yes, 'In place'], [counts.partly, 'Partly in place'], [counts.no, 'Not in place'], [counts.unsure, 'Not sure']];
  boxes.forEach(([n, label], i) => {
    const tw = (W - 30) / 4, tx = L + i * (tw + 10);
    doc.roundedRect(tx, at.y, tw, 66, 5).fill(WASH);
    write(String(n), tx + 12, at.y + 10, { f: 'serif', size: 25, width: tw - 24 });
    write(label, tx + 12, at.y + 43, { size: 8, color: SOFT, width: tw - 16 });
  });
  at.y += 82;
  para(`${counts.total} questions apply to you. You use ${{ 'Up to 10': 'up to 10', 'More than 50': 'more than 50', 'Not sure': 'a number of' }[answers.models] || answers.models} models${answers.vendors === 'Yes' ? ', some from vendors' : ''}${answers.ai === 'Yes' ? ', and some use AI' : ''}.`, { after: 4 });
  if (first.length) {
    h2('What to do first', 'In this order, because each step needs the one before it.');
    table([{ h: '', w: 0.4, get: (r) => first.indexOf(r) + 1 }, { h: 'Step', w: 6, get: (r) => r.todo }, { h: 'Now', w: 1.2, get: (r) => r.answer, color: (r) => (r.answer === 'No' ? BAD : INK) }, { h: 'Paragraphs', w: 1.6, get: (r) => r.paragraphs }], first);
  }
  h2('Every answer');
  table([{ h: 'Area', w: 1.4, get: (r) => r.area }, { h: 'Question', w: 5, get: (r) => r.ask }, { h: 'Answer', w: 1, f: 'bold', get: (r) => r.answer, color: (r) => (r.answer === 'No' ? BAD : INK) }, { h: 'Paragraphs', w: 1.6, get: (r) => r.paragraphs }], rows);
  h2('How to read this', undefined, 120);
  para('This is what one person answered. Nobody checked the answers against documents. The guidance is shortened to our own words, so read the paragraphs themselves before you rely on them.');
  para(`The guidance: ${RBI.title}, ${day(RBI.date)}. This is not legal advice, and it does not make a lender compliant. ${OTHER_RULES}`, { size: 8.5, color: SOFT });
  return finish(`${company}. Readiness check of ${day(on)}. Prepared in Halvor.`);
}

module.exports = { readinessReport };

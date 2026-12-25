'use strict';
// lib/domain/modelInventory/reviewReplies.js — the points of a review as an
// Excel file for the lender, and the same file read back with the replies.
// Only owner, date and reply are taken from it; the findings stay as they are.

const XLSX = require('xlsx');
const { readExcel } = require('../../excel/readExcel');
const { cellDate } = require('./importWorkbook');
const { text } = require('./validate');
const { WHEN_SAY } = require('./review');
const { day } = require('./pdfKit');

const SHEET = 'Points', TOP = 4;
const HEADS = ['No', 'Paragraph', 'What the guidance asks', 'Rating', 'What we saw', 'What is missing', 'What we suggest', 'Suggested time', 'YOUR OWNER', 'YOUR DATE', 'YOUR REPLY', 'Code (leave as it is)'];
const COL = { ask: 2, owner: 8, due_on: 9, response: 10, code: 11 };
const openPoints = (s) => { const by = new Map(s.requirements.map((r) => [r.key, r])); return s.plan.map((k) => by.get(k)); };

function pointsWorkbook({ snapshot: s, id }) {
  const points = openPoints(s), wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([
    [`Model risk readiness review for ${s.company}. Draft points of ${day(s.on)}, for your reply.`],
    ['Fill in the last three columns: who will own each point, by when, and your reply. If we got something wrong, say so and name the document that shows it. Your reply is printed in the report next to the point.'],
    [`Review ${id}`],
    HEADS,
    ...points.map((r, i) => [i + 1, r.paragraph, r.ask, r.rating, r.seen, r.gap, r.action, WHEN_SAY[r.when], r.owner || '', r.due_on ? day(r.due_on) : '', r.response || '', r.key]),
  ]);
  ws['!cols'] = [5, 12, 40, 12, 45, 40, 40, 16, 24, 14, 45, 14].map((wch) => ({ wch }));
  ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: TOP - 1, c: 0 }, e: { r: TOP - 1 + points.length, c: HEADS.length - 1 } }) };
  XLSX.utils.book_append_sheet(wb, ws, SHEET);
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

/** { error } or { changes: [{ key, paragraph, ask, set: { owner?, due_on?, response? } }], notes }. */
async function readReplies(buffer, { snapshot, id, today }) {
  let book;
  try { book = await readExcel(buffer, { read: { cellFormula: false, cellHTML: false, cellStyles: false, sheetRows: 500 }, rows: { raw: true, defval: null, blankrows: true } }); } catch { return { error: 'This file could not be read. Save it as .xlsx and try again.' }; }
  const rows = book.sheets.find((s) => s.name === SHEET)?.rows || [];
  const head = rows.findIndex((r) => r?.[COL.code] === HEADS[COL.code] && r?.[COL.response] === HEADS[COL.response]);
  if (head < 0) return { error: 'This is not the file with the points for the lender, or its columns were moved.' };
  if (!rows.slice(0, head).some((r) => String(r?.[0] ?? '').trim() === `Review ${id}`)) return { error: 'This file belongs to another review.' };
  const points = new Map(openPoints(snapshot).map((r) => [r.key, r])), changes = [], notes = [], seen = new Set();
  for (const row of rows.slice(head + 1)) {
    const key = String(row?.[COL.code] ?? '').trim(), r = points.get(key);
    if (!key) continue;
    const mark = `Paragraph ${r ? r.paragraph : String(row[1] ?? '').slice(0, 40)}`;
    if (!r) { notes.push(`${mark} is no longer an open point, so its reply was left out.`); continue; }
    if (seen.has(key)) { notes.push(`${mark} is in the file twice. Only the first is used.`); continue; }
    seen.add(key);
    const set = {};
    for (const [k, label, max, long] of [['owner', 'The owner', 300, false], ['response', 'The reply', 4000, true]]) {
      const v = text(row[COL[k]], label, max, { long });
      if (v.error) notes.push(`${mark}: ${v.error}`);
      else if (v.value && v.value !== (r[k] || null)) set[k] = v.value;       // a blank cell never erases anything
    }
    const typed = row[COL.due_on];
    if (typed !== null && String(typed).trim()) {
      const d = cellDate(typed, book.date1904);
      if (!d) notes.push(`${mark}: "${String(typed).slice(0, 40)}" is not a date, left out.`);
      else if (d !== (r.due_on || null)) { set.due_on = d; if (d < today) notes.push(`${mark}: the date ${day(d)} is in the past.`); }
    }
    if (Object.keys(set).length) changes.push({ key, paragraph: r.paragraph, ask: r.ask, set });
  }
  return { changes, notes };
}

module.exports = { pointsWorkbook, readReplies, openPoints };

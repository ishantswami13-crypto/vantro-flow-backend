'use strict';
// lib/domain/modelInventory/importWorkbook.js — reads a filled-in copy of
// model-inventory-template.xlsx (or a plain CSV with the same headings) into
// clean rows. It only reads: lib/routes/modelInventory.js shows the result as
// a preview and saves it after the person says so.
//
// Formula cells are never evaluated or trusted. Halvor works out scores,
// tiers and due dates again from what was typed.

const { SSF } = require('xlsx');
const { readExcel } = require('../../excel/readExcel');
const { parseCSV } = require('../ingestion/fileParser');
const { FIELDS, FACTORS, GAPS, DEFAULT_SETTINGS, TIERS, RESULT, GAP_STATUS } = require('./catalog');
const { field, text, isoDate, dateProblems } = require('./validate');
const { todayIST } = require('./logic');
const own = require('./ownList');

const MAX_ROWS = 2000;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const norm = (v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const pad = (n) => String(n).padStart(2, '0');

/** A cell as YYYY-MM-DD. Slashed dates are read the Indian way, day first. */
function cellDate(v, date1904 = false) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') {
    const p = SSF.parse_date_code(v, { date1904 });
    return p ? isoDate(`${p.y}-${pad(p.m)}-${pad(p.d)}`) : null;
  }
  const s = String(v).trim();
  let m;
  if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) return isoDate(`${m[1]}-${pad(m[2])}-${pad(m[3])}`);
  if ((m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/))) return isoDate(`${m[3]}-${pad(m[2])}-${pad(m[1])}`);
  // A year in two digits, as many lists have it, is in this century.
  if ((m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2})$/))) return isoDate(`20${m[3]}-${pad(m[2])}-${pad(m[1])}`);
  if ((m = s.match(/^(\d{1,2})[\s-]([A-Za-z]{3})[a-z]*[\s,-]+(\d{4}|\d{2})$/))) {
    const i = MONTHS.indexOf(m[2].toLowerCase());
    return i < 0 ? null : isoDate(`${m[3].length === 2 ? '20' : ''}${m[3]}-${pad(i + 1)}-${pad(m[1])}`);
  }
  return null;
}

/** The heading row: the first of the top ten rows that holds every wanted heading. */
function findHeader(rows, wanted) {
  for (let r = 0; r < Math.min(rows.length, 10); r++) {
    const h = (rows[r] || []).map(norm);
    if (wanted.every((w) => h.some((x) => x.startsWith(norm(w))))) return { row: r, heads: h };
  }
  return null;
}

// An exact heading first, then one that starts with it, so that "Tier" never
// lands on "Tier review due".
function column(heads, name) {
  const n = norm(name);
  const exact = heads.indexOf(n);
  return exact >= 0 ? exact : heads.findIndex((h) => h.startsWith(n));
}

const isExample = (ref, name) => /^example\b/i.test(String(name ?? '').trim()) || /^ex-0[12]$/i.test(String(ref ?? '').trim());

/**
 * Adds the models of one sheet to `out`. `mine`: { row, map } when a person
 * matched the columns of their own list. `sheet` is named when there are several.
 */
function readModels(rows, date1904, out, mine = null, sheet = null) {
  const head = mine || findHeader(rows, ['Model ID', 'Model name']);
  if (!head) return false;
  const cols = FIELDS.map((f) => [f, mine ? mine.map[f.key] ?? -1 : column(head.heads, f.heading)]).filter(([, c]) => c >= 0);
  if (!mine) out.unread = [...new Set([...out.unread, ...(rows[head.row] || []).filter((h, c) => String(h ?? '').trim() && !cols.some(([, x]) => x === c)).map((h) => String(h).trim().slice(0, 80))])].slice(0, 40);
  const noId = mine && !('model_ref' in mine.map), read = new Map(), { seen, names } = out, where = sheet ? { sheet } : {};
  out.fieldsFound = Math.max(out.fieldsFound, cols.length);
  for (let r = head.row + 1; r < rows.length; r++) {
    const raw = Object.fromEntries(cols.map(([f, c]) => [f.key, rows[r]?.[c] ?? null]));
    const typed = Object.values(raw).filter((v) => v !== null && String(v).trim() !== '');
    if (!typed.length) continue;
    const line = r + 1;
    const ref = text(raw.model_ref, 'Model ID', 40);
    const name = text(raw.name, 'Model name', 200);
    if (isExample(raw.model_ref, raw.name)) { out.skipped.push({ line, ...where, model_ref: ref.value || null, name: name.value || null, reason: 'Example row from the template' }); continue; }
    const why = ref.error || name.error || (!ref.value && !noId ? 'No Model ID' : !name.value ? 'No model name' : ref.value && seen.has(ref.value.toLowerCase()) ? 'ID used twice in this file' : noId && names.has(name.value.toLowerCase()) ? 'Name used twice in this file, and there is no ID to tell them apart' : null);
    if (why) { out.skipped.push({ line, ...where, model_ref: ref.value || null, name: name.value || null, reason: why, problem: true }); continue; }
    if (out.models.length >= MAX_ROWS) { out.skipped.push({ line, ...where, model_ref: ref.value, name: name.value, reason: `Only the first ${MAX_ROWS} models are read`, problem: true }); continue; }
    if (ref.value) seen.add(ref.value.toLowerCase());
    names.add(name.value.toLowerCase());
    const values = {}, warnings = [];
    for (const [f] of cols) {
      const v = raw[f.key];
      if (v === null || String(v).trim() === '') continue;           // a blank cell never erases anything
      if (f.type === 'date') {
        if (norm(v) === 'not public') continue;
        const d = cellDate(v, date1904);
        if (d) values[f.key] = d; else warnings.push(`${f.label}: "${String(v).slice(0, 40)}" is not a date, left out.`);
        continue;
      }
      const typed1 = typeof v === 'number' ? String(v) : v, said = own.plain(f, typed1), res = field(f, said);
      if (!res.error && norm(said) !== norm(typed1)) { const k = `"${String(typed1).trim().slice(0, 60)}" in ${f.label} was read as ${said}`; read.set(k, (read.get(k) || 0) + 1); }
      if (res.error) warnings.push(`${res.error.replace(/\.$/, '')}, left out.`);
      else if (res.value !== null) values[f.key] = res.value;
    }
    // A date that cannot be true is left out and named, so that a typing slip never counts as a validation.
    for (const p of dateProblems(values, out.today)) if (values[p.field]) { warnings.push(`${p.error} ${values[p.field]} was left out.`); delete values[p.field]; }
    out.models.push({ line, ...where, model_ref: values.model_ref || null, name: values.name, values, warnings, scoring: null, approval: null });
  }
  for (const [k, n] of read) out.notes.push(`${k} (${n} ${n === 1 ? 'row' : 'rows'}).`);
  return true;
}

function readScores(rows, date1904, out) {
  const head = findHeader(rows, ['Model ID', FACTORS[0].name]);
  if (!head) return;
  const c = (n) => column(head.heads, n);
  const fcols = FACTORS.map((f) => c(f.name));
  const at = { id: c('Model ID'), over: c('Tier you choose instead'), why: c('Reason for choosing'), by: c('Scored by'), on: c('Scored on'), atier: c('Tier the risk team approved'), aby: c('Approved by'), aon: c('Approved on'), basis: c('Why these scores') };
  const get = (row, i) => (i >= 0 ? row?.[i] ?? null : null);
  const by = new Map(out.models.map((m) => [m.model_ref.toLowerCase(), m]));
  for (const row of rows.slice(head.row + 1)) {
    const m = by.get(String(get(row, at.id) ?? '').trim().toLowerCase());
    if (!m) continue;
    const raw = fcols.map((i) => get(row, i));
    const given = raw.filter((v) => v !== null && String(v).trim() !== '');
    if (!given.length) continue;
    const scores = raw.map(Number);
    if (!scores.every((s) => s === 1 || s === 2 || s === 3)) { m.warnings.push(`Risk score left out: all ${FACTORS.length} points must be 1, 2 or 3.`); continue; }
    const told = cellDate(get(row, at.on), date1904), on = told && told <= out.today ? told : null;
    if (told && !on) m.warnings.push('The date it was scored is in the future, so today counts instead.');
    m.scoring = { scores, scored_by: text(get(row, at.by), 'Scored by', 300).value || null, scored_on: on, score_note: text(get(row, at.basis), 'Why these scores', 4000, { long: true }).value || null };
    const tier = TIERS.find((t) => t === String(get(row, at.atier) ?? '').trim());
    const who = text(get(row, at.aby), 'Approved by', 300).value;
    const when = cellDate(get(row, at.aon), date1904);
    const reason = text(get(row, at.why), 'Reason', 4000, { long: true }).value;
    if (tier && who && when) m.approval = { tier, decided_by: who, decided_on: when, reason };
    else if (tier) m.warnings.push('The approved tier has no name or date beside it, so it needs approving again here.');
    else if (get(row, at.over)) m.warnings.push('A different tier was chosen but not approved, so choose it again here.');
  }
}

function readTests(rows, date1904, out) {
  const head = findHeader(rows, ['Model ID', 'How it was tested']);
  if (!head) return;
  const c = (n) => column(head.heads, n);
  const at = { on: c('Date'), id: c('Model ID'), how: c('How it was tested'), stopped: c('Did it stop'), calls: c('Is nothing still calling it'), fall: c('Did the fallback work'), min: c('Minutes to stop'), by: c('Tested by'), result: c('Result'), notes: c('Notes') };
  const known = new Map(out.models.map((m) => [m.model_ref.toLowerCase(), m.model_ref]));
  const yes = (v) => (norm(v) === 'yes' ? true : norm(v) === 'no' ? false : null);
  for (const row of rows.slice(head.row + 1)) {
    const id = String(row?.[at.id] ?? '').trim();
    if (!id || isExample(id)) continue;
    const on = cellDate(row[at.on], date1904);
    const result = RESULT.find((x) => norm(x) === norm(row[at.result]));
    if (!known.has(id.toLowerCase()) || !on || on > out.today || !result) { out.notes.push(`A switch-off test for ${id.slice(0, 40)} was left out: it needs a listed model, a date that has come and a result.`); continue; }
    const minutes = row[at.min] === null || row[at.min] === '' ? null : Number(row[at.min]);
    out.tests.push({
      model_ref: known.get(id.toLowerCase()), tested_on: on, how: text(row[at.how], 'How', 4000, { long: true }).value || null, stopped: yes(row[at.stopped]), nothing_calls: yes(row[at.calls]), fallback_worked: yes(row[at.fall]),
      minutes_to_stop: Number.isFinite(minutes) && minutes >= 0 && minutes < 1e6 ? minutes : null, tested_by: text(row[at.by], 'Tested by', 300).value || 'Not recorded', result, notes: text(row[at.notes], 'Notes', 4000, { long: true }).value || null,
    });
  }
}

function readGaps(rows, date1904, out) {
  const head = findHeader(rows, ['Paragraph', 'What the guidance asks', 'Status']);
  if (!head) return;
  const c = (n) => column(head.heads, n);
  const at = { ask: c('What the guidance asks'), status: c('Status'), owner: c('Owner'), due: c('Due date'), missing: c('What is missing today'), evidence: c('Where the evidence is') };
  const byAsk = new Map(GAPS.map((g) => [norm(g.ask), g.key]));
  for (const row of rows.slice(head.row + 1)) {
    const key = byAsk.get(norm(row?.[at.ask]));
    if (!key) continue;
    const g = { gap_key: key, status: GAP_STATUS.find((s) => norm(s) === norm(row[at.status])) || 'Not started', owner: text(row[at.owner], 'Owner', 300).value || null, due_on: cellDate(row[at.due], date1904), missing: text(row[at.missing], 'Missing', 4000, { long: true }).value || null, evidence: text(row[at.evidence], 'Evidence', 4000, { long: true }).value || null };
    if (g.status !== 'Not started' || g.owner || g.due_on || g.missing || g.evidence) out.gaps.push(g);
  }
}

function readSettings(rows, out) {
  const find = (label) => rows.find((r) => norm(r?.[1]).startsWith(norm(label)));
  const s = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  const set = (label, col, put) => { const v = find(label)?.[col]; if (typeof v === 'number' && Number.isFinite(v)) put(v); };
  if (!find('Risk tier') || !find('Materiality')) return;
  for (const t of TIERS) {
    const r = rows.find((x) => norm(x?.[1]) === norm(t));
    if (typeof r?.[2] === 'number') s.months[t].validate = r[2];
    if (typeof r?.[3] === 'number') s.months[t].switchOff = r[3];
  }
  for (const g of Object.keys(s.weights)) { const r = rows.find((x) => norm(x?.[1]) === norm(g)); if (typeof r?.[2] === 'number') s.weights[g] = r[2]; }
  set('High from', 2, (v) => { s.cutoffs.High = v; });
  set('Medium from', 2, (v) => { s.cutoffs.Medium = v; });
  const yn = (label, k) => { const v = norm(find(label)?.[2]); if (v === 'yes' || v === 'no') s.alwaysHigh[k] = v === 'yes'; };
  yn('Always High when it decides', 'decidesAndHarms');
  yn('Always High when it moves', 'bigMoneyRegulated');
  set('Live models with an overdue validation', 2, (v) => { s.limits.overdueValidation = v; });
  set('Live models running with an exception', 2, (v) => { s.limits.exceptions = v; });
  set('Live models that rely on one vendor', 2, (v) => { s.limits.oneVendor = v; });
  const checked = require('./validate').settings(s);
  if (checked.error) out.notes.push(`The Settings sheet was left out: ${checked.error}`);
  else out.settings = checked.value;
}

// Sheets of Halvor's own template. They are read for what they are, or said to be left out.
const OURS = new Set(['risk score', 'switch off tests', 'gap checklist', 'settings', 'log', 'tier history']);
const HELP = new Set(['start here', 'summary', 'model test', 'scoring guide']);

/** Says which sheets were read and names every other list in the file, with its size. Nothing is dropped in silence. */
function leftOut(sheets, read, out) {
  if (read.length > 1) out.notes.push(`${read.length} sheets were read: ${read.map((s) => s.name).join(', ')}.`);
  const ours = sheets.some((s) => norm(s.name) === 'scoring guide');
  for (const s of sheets) {
    if (read.includes(s) || OURS.has(norm(s.name)) || (ours && HELP.has(norm(s.name)))) continue;
    const [list] = own.describe([s]);
    if (list && list.columns.length > 1) out.notes.push(`The sheet "${s.name}" was not read. It has ${list.lines} ${list.lines === 1 ? 'row' : 'rows'}. If it holds models, choose "Match the columns yourself" and pick that sheet.`);
  }
}

/** A CSV as text. Excel on Windows often saves one that is not UTF-8. */
function csvText(buffer) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buffer); } catch { return new TextDecoder('windows-1252').decode(buffer); }
}

/**
 * { error }, { match: [sheets] } when a person has to match the columns first, or
 * { models, tests, gaps, settings, skipped, notes, fieldsFound, unread }.
 * `columns`: 'ask' to match the columns by hand, or the choice that was made as JSON.
 */
async function readWorkbook(buffer, filename = '', { columns = null, today = todayIST() } = {}) {
  const out = { models: [], tests: [], gaps: [], settings: null, skipped: [], notes: [], fieldsFound: 0, unread: [], today, seen: new Set(), names: new Set() };
  const byHand = (sheets, date1904) => {
    if (columns && columns !== 'ask') {
      const c = own.choice(columns, sheets);
      if (c.error) return c;
      const chosen = sheets.find((s) => s.name === c.value.sheet), heads = (rows) => (rows?.[c.value.row] || []).map(norm).join('|');
      // Sheets with the very same headings are one list, such as a sheet for each department.
      const same = sheets.filter((s) => s !== chosen && heads(s.rows) === heads(chosen.rows)), several = same.length > 0;
      for (const s of [chosen, ...same]) readModels(s.rows, date1904, out, c.value, several ? s.name : null);
      leftOut(sheets, [chosen, ...same], out);
      return out;
    }
    const match = own.describe(sheets);
    return match.length ? { match } : { error: 'No list was found in this file. It needs one row of headings with the models under it.' };
  };
  const zip = buffer.length > 3 && buffer[0] === 0x50 && buffer[1] === 0x4b;
  if (/\.csv$/i.test(filename) && !zip) {
    const { headers, rows } = parseCSV(csvText(buffer)), all = [headers, ...rows].slice(0, MAX_ROWS + 50);
    return !columns && readModels(all, false, out) ? out : byHand([{ name: 'CSV', rows: all }], false);
  }
  let book;
  try { book = await readExcel(buffer, { read: { cellFormula: false, cellHTML: false, cellStyles: false, sheetRows: MAX_ROWS + 50 }, rows: { raw: true, defval: null, blankrows: true } }); } catch { return { error: 'This file could not be read. Save it as .xlsx or .csv and try again.' }; }
  const d1904 = book.date1904;
  const sheet = (n) => book.sheets.find((x) => norm(x.name) === norm(n))?.rows || [];
  const named = (n) => book.sheets.find((x) => norm(x.name) === n);
  if (columns) return byHand(book.sheets, d1904);
  // "Risk score" also has Model ID and Model name, so it is never the inventory.
  const lists = book.sheets.filter((s) => !OURS.has(norm(s.name)) && findHeader(s.rows, ['Model ID', 'Model name']) && !findHeader(s.rows, [FACTORS[0].name]));
  if (!lists.length) return byHand(book.sheets, d1904);
  const first = named('inventory');
  if (lists.includes(first)) lists.unshift(...lists.splice(lists.indexOf(first), 1));
  for (const s of lists) readModels(s.rows, d1904, out, null, lists.length > 1 ? s.name : null);
  leftOut(book.sheets, lists, out);
  readScores(sheet('Risk score'), d1904, out);
  readTests(sheet('Switch-off tests'), d1904, out);
  readGaps(sheet('Gap checklist'), d1904, out);
  readSettings(sheet('Settings'), out);
  for (const n of ['Log', 'Tier history']) {
    const rows = sheet(n).slice(4).filter((r) => r && r.some((v) => v !== null && String(v).trim() !== '') && !isExample(r[1]));
    if (rows.length) out.notes.push(`${rows.length} line${rows.length === 1 ? '' : 's'} on the ${n} sheet ${rows.length === 1 ? 'is' : 'are'} not imported. Keep the workbook as your record of ${rows.length === 1 ? 'it' : 'them'}.`);
  }
  return out;
}

module.exports = { readWorkbook, cellDate, MAX_ROWS };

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
const { FIELDS, FACTORS, GAPS_BEFORE, GAPS, DEFAULT_SETTINGS, TIERS, RESULT, GAP_STATUS } = require('./catalog');
const { field, text, isoDate, dateProblems } = require('./validate');
const { todayIST } = require('./logic');
const own = require('./ownList');
const { day } = require('./pdfKit');

const MAX_ROWS = 5000, READ_TO = MAX_ROWS + 50;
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
  if ((m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/))) return isoDate(`${m[1]}-${pad(m[2])}-${pad(m[3])}`);
  if ((m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/))) return isoDate(`${m[3]}-${pad(m[2])}-${pad(m[1])}`);
  // A year in two digits, as many lists have it, is in this century.
  if ((m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2})$/))) return isoDate(`20${m[3]}-${pad(m[2])}-${pad(m[1])}`);
  // 12-Mar-2025, 12th March 2025 and March 12, 2025.
  const named = s.match(/^(\d{1,2})(?:st|nd|rd|th)?[\s./-]*(?:of\s+)?([a-z]{3})[a-z]*[\s,./'-]+(\d{4}|\d{2})$/i), us = !named && s.match(/^([a-z]{3})[a-z]*\.?[\s-]+(\d{1,2})(?:st|nd|rd|th)?[\s,]+(\d{4})$/i);
  if ((m = named || (us && [0, us[2], us[1], us[3]]))) {
    const i = MONTHS.indexOf(m[2].toLowerCase());
    return i < 0 ? null : isoDate(`${m[3].length === 2 ? '20' : ''}${m[3]}-${pad(i + 1)}-${pad(m[1])}`);
  }
  return null;
}

/** A date as lists have it: { date, how }. `how` says what was read into it: a year or a month with no day, or Excel's own number kept as text. */
function listDate(v, date1904) {
  // A bare year, kept as text or as a number. As one of Excel's own day numbers it would be a day in 1905.
  const y = /^(19[7-9]\d|20\d\d)$/.exec(String(v ?? '').trim());
  if (y) return { date: `${y[1]}-01-01`, how: 'year' };
  const date = cellDate(v, date1904);
  if (date || typeof v !== 'string') return { date };
  const s = v.trim();
  if (/^\d{5}(\.\d+)?$/.test(s)) { const d = cellDate(Number(s), date1904); return { date: d, how: d && 'number' }; }
  const m = s.match(/^([a-z]{3})[a-z]*\.?[\s,./'-]*(\d{4}|\d{2})$/i), n = s.match(/^(\d{1,2})[/.-](\d{4})$/), i = m ? MONTHS.indexOf(m[1].toLowerCase()) + 1 : n ? Number(n[1]) : 0;
  const d = i ? isoDate(`${(m || n)[2].length === 2 ? '20' : ''}${(m || n)[2]}-${pad(i)}-01`) : null;
  return { date: d, how: d && 'month' };
}

const EXCEL_ERROR = /^#(N\/A|REF!|NAME\?|VALUE!|DIV\/0!|NUM!|NULL!)$/i;
const SLASHED = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})$/;
/** Date columns that are not simply day first: one date such as 12/25/2025 says how the others beside it are meant. */
function dateOrder(rows, head, cols) {
  const out = new Map();
  for (const [f, c] of cols) {
    if (f.type !== 'date') continue;
    let us = null, indian = null;
    for (let r = head + 1; r < rows.length; r++) {
      const m = typeof rows[r]?.[c] === 'string' && SLASHED.exec(rows[r][c].trim());
      if (m && Number(m[1]) <= 12 && Number(m[2]) > 12 && Number(m[2]) <= 31) us ||= m[0];
      if (m && Number(m[1]) > 12 && Number(m[1]) <= 31 && Number(m[2]) <= 12) indian ||= m[0];
    }
    if (us) out.set(f.label, { us, in: indian, mixed: !!indian });
  }
  return out;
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

// Reasons for leaving out a row that a person can still tick.
const AFTER_GAP = 'It stands after a gap at the bottom, so it may be a note', ONLY_NAME = 'Only an ID and a name, while other rows have more', NO_ID = 'No Model ID', SAME_NAME = 'Name used twice in this file. Tick it if it is a different model';

/** Rows that may be a footer and not a model, by number: { row: reason }. */
function doubtful(rows, from, cols, serial) {
  const at = new Set(cols.map(([, c]) => c)), who = new Set(cols.filter(([f]) => f.key === 'model_ref' || f.key === 'name').map(([, c]) => c)), nameAt = cols.find(([f]) => f.key === 'name')[1];
  const full = [], gaps = [];
  for (let r = from; r < rows.length; r++) {
    const cells = [];
    (rows[r] || []).forEach((v, c) => { if (c !== serial && !own.blank(v)) cells.push(c); });
    if (!cells.length && (own.blank(rows[r]?.[serial]) || serial < 0)) { if (full.length && full.at(-1).r === r - 1) gaps.push(r); continue; }
    full.push({ r, n: cells.length, bare: !cells.some((c) => at.has(c) && !who.has(c)) && cells.every((c) => who.has(c)), named: cells.includes(nameAt) });
  }
  const out = new Map(), list = full.filter((x) => x.named), sizes = list.map((x) => x.n).sort((a, b) => a - b), usual = sizes[Math.floor(sizes.length / 2)] || 0;
  if (list.filter((x) => !x.bare).length > list.length / 2) for (const x of list) if (x.bare) out.set(x.r, ONLY_NAME);
  const inner = gaps.filter((g) => g < (full.at(-1)?.r ?? 0)), last = inner.at(-1);
  if (last === undefined) return out;
  const tail = full.filter((x) => x.r > last);
  // One gap sets a footer apart. Where gaps also part the groups of a list, only thin rows near the end are in doubt.
  if (inner.length === 1 && tail.length <= 5 && tail.length < full.length - tail.length) for (const x of tail) out.set(x.r, AFTER_GAP);
  for (const x of full.slice(-12)) if (x.r > inner[0] && x.n < usual * 0.6 && !out.has(x.r)) out.set(x.r, AFTER_GAP);
  return out;
}

/**
 * Adds the models of one sheet to `out`. `how`: { row, map, words } says where
 * the headings are, which column is which field, and what a word of theirs means.
 * `sheet` is named when there are several.
 */
function readModels(rows, date1904, out, how, sheet = null) {
  const heads = rows[how.row] || [], cols = own.FIELDS.map((f) => [f, how.map[f.key] ?? -1]).filter(([, c]) => c >= 0), left = own.unread(rows, how.row, how.map);
  out.unread = [...new Set([...out.unread, ...left.map(([, h]) => h)])];
  for (const [f, c] of cols) if (own.norm(heads[c]) !== own.norm(f.heading)) out.read_as.set(`${String(heads[c] ?? '').trim().slice(0, 80) || `Column ${c + 1}`}`, f.label);
  const noId = !('model_ref' in how.map), read = new Map(), numbers = new Map(), { seen, names } = out, where = sheet ? { sheet } : {};
  const order = dateOrder(rows, how.row, cols);
  for (const [label, o] of order) out.notes.push(o.mixed ? `${label} has dates written both ways round, such as ${o.us} and ${o.in}. Every date in it that could be read both ways was left out.` : `${label} is written month first, such as ${o.us}, so every date in it was read that way.`);
  const serial = Object.values(how.map).includes(0) ? -1 : own.counts(heads, rows, how.row), doubt = doubtful(rows, how.row + 1, cols, serial);
  out.fieldsFound = Math.max(out.fieldsFound, cols.length);
  for (let r = how.row + 1; r < rows.length; r++) {
    const raw = Object.fromEntries(cols.map(([f, c]) => [f.key, rows[r]?.[c] ?? null]));
    const typed = Object.values(raw).filter((v) => v !== null && String(v).trim() !== '');
    const line = r + 1;
    if (!typed.length) {
      const note = (rows[r] || []).find((v, c) => c !== serial && !own.blank(v)) ?? (rows[r] || []).find((v) => typeof v === 'string' && /\p{L}/u.test(v));
      if (note !== undefined) out.skipped.push({ line, ...where, model_ref: null, name: String(note).trim().slice(0, 80), reason: 'Nothing in the columns that are read' });
      continue;
    }
    const ref = text(raw.model_ref, 'Model ID', 40);
    const name = text(raw.name, 'Model name', 200);
    if (isExample(raw.model_ref, raw.name)) { out.skipped.push({ line, ...where, model_ref: ref.value || null, name: name.value || null, reason: 'Example row from the template' }); continue; }
    const ticked = out.ticked.has(`${sheet || ''}:${line}`), bare = !ref.value && !noId;
    const why = ref.error || name.error || (!name.value ? 'No model name' : ref.value && seen.has(ref.value.toLowerCase()) ? 'ID used twice in this file' : null);
    const may = why ? null : doubt.get(r) || (bare ? NO_ID : null);
    if (why || (may && !ticked)) { out.skipped.push({ line, ...where, model_ref: ref.value || null, name: name.value || null, reason: bare && why === 'No model name' ? NO_ID : why || may, problem: true, ...(may && { may: true }) }); continue; }
    const again = !ref.value && names.has(name.value.toLowerCase());
    if (again && !ticked) { out.skipped.push({ line, ...where, model_ref: null, name: name.value, reason: SAME_NAME, problem: true, may: true }); continue; }
    if (out.models.length >= MAX_ROWS) { out.skipped.push({ line, ...where, model_ref: ref.value, name: name.value, reason: `Only the first ${MAX_ROWS} models are read`, problem: true }); continue; }
    if (ref.value) seen.add(ref.value.toLowerCase());
    names.add(name.value.toLowerCase());
    const values = {}, inferred = [], tell = (k) => read.set(k, (read.get(k) || 0) + 1), warnings = again ? ['Another row has the same name. Add the product to one of the names, so that reports tell them apart.'] : [];
    for (const [f] of cols) {
      const v = raw[f.key];
      if (v === null || String(v).trim() === '') continue;           // a blank cell never erases anything
      if (typeof v === 'string' && EXCEL_ERROR.test(v.trim())) { warnings.push(`${f.label}: the cell holds the Excel error ${v.trim()}, left out.`); continue; }
      if (f.type === 'date') {
        if (norm(v) === 'not public') continue;
        const o = order.get(f.label), slashed = o && typeof v === 'string' && SLASHED.exec(v.trim());
        if (slashed && o.mixed && Number(slashed[1]) <= 12 && Number(slashed[2]) <= 12 && slashed[1] !== slashed[2]) { warnings.push(`${f.label}: "${v.trim()}" can be read two ways, left out.`); continue; }
        const { date, how: via } = listDate(slashed && Number(slashed[1]) <= 12 ? `${slashed[2]}/${slashed[1]}/${slashed[3]}` : v, date1904), shown = String(v).trim().slice(0, 40);
        if (!date) { warnings.push(`${f.label}: "${shown}" is not a date, left out.`); continue; }
        values[f.key] = date;
        if (via === 'month') warnings.push(`${f.label}: "${shown}" names no day, so it was read as ${day(date)}.`);
        if (via === 'year') warnings.push(`${f.label}: "${shown}" names only a year, so it was read as ${day(date)}. Correct it if you know the day.`);
        if (via === 'number') numbers.set(f.label, [(numbers.get(f.label)?.[0] || 0) + 1, shown, date]);
        continue;
      }
      // "Policy rules" in the column for the type says what the entry is, not how it works.
      if (f.key === 'model_type' && own.saysRule(v)) { if (!values.kind) { values.kind = 'Rule'; const k = `"${String(v).trim().slice(0, 60)}" in ${f.label} was read as a fixed rule`; read.set(k, (read.get(k) || 0) + 1); } continue; }
      // One column often holds both who built it and who sold it. "In-house" there is not a vendor to depend on.
      if (f.key === 'vendor') {
        const what = own.vendorCell(v);
        if (what !== 'named') { tell(`"${String(v).trim().slice(0, 60)}" in ${f.label} was read as ${what === 'In-house' ? 'in-house, with no vendor' : 'no vendor'}`); if (what === 'In-house' && own.blank(raw.source)) { values.source = what; inferred.push('source'); } continue; }
      }
      const typed1 = typeof v === 'number' ? String(v) : v, said = own.plain(f, typed1, how.words), res = field(f, said);
      if (!res.error && f.type === 'choice' && own.word(said) !== own.word(typed1)) { const k = `"${String(typed1).trim().slice(0, 60)}" in ${f.label} was read as ${said}`; read.set(k, (read.get(k) || 0) + 1); }
      if (res.error && f.type === 'choice') { const k = `${f.key}:${own.word(typed1)}`, x = out.unknown.get(k); if (x) x.n++; else out.unknown.set(k, { field: f.key, word: String(typed1).trim().slice(0, 60), n: 1 }); }
      if (res.error) warnings.push(`${res.error.replace(/\.$/, '')}, left out.`);
      else if (res.value !== null) values[f.key] = res.value;
    }
    // A note such as "policy rule" in any other column says it too. It is reported back before anything is saved.
    if (!values.kind) {
      const c = (rows[r] || []).findIndex((v) => typeof v === 'string' && own.callsItRule(v));
      if (c >= 0) { values.kind = 'Rule'; const k = `"${String(rows[r][c]).trim()}" in ${String(heads[c] ?? '').trim().slice(0, 80) || `column ${c + 1}`} was read as a fixed rule`; read.set(k, (read.get(k) || 0) + 1); }
    }
    // A named vendor and a kind of model settle two more answers. They fill gaps only, and are reported back.
    if (values.vendor && values.vendor !== 'Not public' && !values.source && own.blank(raw.source)) { values.source = 'Vendor'; inferred.push('source'); tell('A named vendor was read as "Vendor" under where it came from'); }
    if (!values.kind && own.blank(raw.kind) && (values.model_type || own.callsItModel(raw.model_type))) { values.kind = 'Model'; inferred.push('kind'); tell(`"${String(raw.model_type).trim().slice(0, 60)}" in the type of model was read as a model, not a fixed rule`); }
    // A date that cannot be true is left out and named, so that a typing slip never counts as a validation.
    for (const p of dateProblems(values, out.today)) if (values[p.field]) { warnings.push(`${p.error} ${values[p.field]} was left out.`); delete values[p.field]; }
    const { claimed_tier: claimed = null, ...rest } = values;
    out.models.push({ line, ...where, model_ref: rest.model_ref || null, name: rest.name, values: rest, inferred, claimed, warnings, scoring: null, approval: null });
  }
  for (const [k, n] of read) out.notes.push(`${k} (${n} ${n === 1 ? 'row' : 'rows'}).`);
  for (const [label, [n, shown, date]] of numbers) out.notes.push(`${n === 1 ? 'One date' : `${n} dates`} in ${label} ${n === 1 ? 'is' : 'are'} written as Excel's own number for a day. "${shown}" was read as ${day(date)}.`);
  if (rows.length >= READ_TO) out.notes.push(`${sheet ? `The sheet "${sheet}"` : 'This list'} goes on after row ${READ_TO}. Later rows were not read, so put them in a second file.`);
}

function readScores(rows, date1904, out) {
  const head = findHeader(rows, ['Model ID', FACTORS[0].name]);
  if (!head) return;
  const c = (n) => column(head.heads, n);
  const fcols = FACTORS.map((f) => c(f.name));
  const at = { id: c('Model ID'), over: c('Tier you choose instead'), why: c('Reason for choosing'), by: c('Scored by'), on: c('Scored on'), atier: c('Tier the risk team approved'), aby: c('Approved by'), aon: c('Approved on'), basis: c('Why these scores') };
  const get = (row, i) => (i >= 0 ? row?.[i] ?? null : null);
  const by = new Map(out.models.filter((m) => m.model_ref).map((m) => [m.model_ref.toLowerCase(), m]));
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
  const known = new Map(out.models.filter((m) => m.model_ref).map((m) => [m.model_ref.toLowerCase(), m.model_ref]));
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
  const byAsk = new Map([...Object.entries(GAPS_BEFORE).map(([key, ask]) => [norm(ask), key]), ...GAPS.map((g) => [norm(g.ask), g.key])]);
  for (const row of rows.slice(head.row + 1)) {
    const key = byAsk.get(norm(row?.[at.ask]));
    if (!key) continue;
    const g = { gap_key: key, status: GAP_STATUS.find((s) => norm(s) === norm(row[at.status])) || 'Not started', owner: text(row[at.owner], 'Owner', 300).value || null, due_on: cellDate(row[at.due], date1904), missing: text(row[at.missing], 'Missing', 4000, { long: true }).value || null, evidence: text(row[at.evidence], 'Evidence', 4000, { long: true }).value || null };
    if (g.status !== 'Not started' || g.owner || g.due_on || g.missing || g.evidence) out.gaps.push(g);
  }
}

function readSettings(rows, out) {
  const find = (label) => rows.find((r) => norm(r?.[1]).startsWith(norm(label)));
  const { settings, LATER } = require('./validate'), s = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  const set = (label, col, put) => { const v = find(label)?.[col]; if (typeof v === 'number' && Number.isFinite(v)) put(v); };
  if (!find('Risk tier') || !find('Materiality')) return;
  let checked3 = 0;
  for (const t of TIERS) {
    const r = rows.find((x) => norm(x?.[1]) === norm(t));
    if (typeof r?.[2] === 'number') s.months[t].validate = r[2];
    if (typeof r?.[3] === 'number') s.months[t].switchOff = r[3];
    if (typeof r?.[5] === 'number') { s.months[t].check = r[5]; checked3++; }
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
  // An older sheet does not have these, and must not set them back to the starting values.
  const left = new Set(LATER);
  if (checked3 === TIERS.length) left.delete('check');
  set('Live models outside their performance limits', 2, (v) => { s.limits.outside = v; left.delete('outside'); });
  set('Live models with a serious or a repeated incident', 2, (v) => { s.limits.incidents = v; left.delete('incidents'); });
  out.settings_left = [...left];
  const checked = settings(s);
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
 * { error }, { match: [sheets], fields, words } when a person has to match the
 * columns first, or { models, tests, gaps, settings, skipped, notes, fieldsFound,
 * unread, unknown, read_as }. `columns`: 'ask' to match the columns by hand, or the
 * choice that was made as JSON. `rows`: "sheet:line" of rows in doubt that a person ticked.
 */
async function readWorkbook(buffer, filename = '', { columns = null, rows: ticked = [], today = todayIST() } = {}) {
  const out = { models: [], tests: [], gaps: [], settings: null, skipped: [], notes: [], fieldsFound: 0, unread: [], unknown: new Map(), read_as: new Map(), today, seen: new Set(), names: new Set(), ticked: new Set(ticked) };
  const zip = buffer.length > 3 && buffer[0] === 0x50 && buffer[1] === 0x4b;
  let sheets, d1904 = false;
  if (/\.csv$/i.test(filename) && !zip) {
    // An empty line stays a line, so that row numbers and gaps are the ones of the file.
    const said = csvText(buffer), first = said.split(/\r?\n/).find((l) => /[,;\t]/.test(l)) || '';
    // Excel in some countries saves a CSV with semicolons.
    const sep = [',', ';', '\t'].map((s) => [s, first.split(s).length]).sort((a, b) => b[1] - a[1])[0][0];
    const { headers, rows, openQuote, strayQuote } = parseCSV(said.replace(/^(?=\r?\n)|(\n)(?=\r?\n)/g, '$1 '), { sep });
    if (!openQuote && strayQuote) return { error: `Line ${strayQuote} has a quotation mark (") in the wrong place, so rows after it would be lost. Take it out, or save the list as .xlsx, and try again.` };
    if (openQuote) return { error: `Line ${openQuote} has a quotation mark (") that is never closed, so the rows after it cannot be told apart. Take it out, or save the list as .xlsx, and try again.` };
    sheets = [{ name: 'CSV', rows: [headers, ...rows].slice(0, READ_TO) }];
  } else {
    let book;
    try { book = await readExcel(buffer, { read: { cellFormula: false, cellHTML: false, cellStyles: false, sheetRows: READ_TO }, rows: { raw: true, defval: null, blankrows: true }, errors: true }); } catch { return { error: 'This file could not be read. Save it as .xlsx or .csv and try again.' }; }
    sheets = book.sheets; d1904 = book.date1904;
    // A hidden sheet is most often last year's list. It is read only when there is no other, and never without a word.
    const seen = sheets.filter((s) => !s.hidden), hidden = sheets.filter((s) => s.hidden && s.rows.length > 1 && !OURS.has(norm(s.name)));
    if (seen.length && hidden.length) { sheets = sheets.filter((s) => !hidden.includes(s)); out.notes.push(`${hidden.length === 1 ? `The hidden sheet "${hidden[0].name}" was` : `${hidden.length} hidden sheets were`} not read. Unhide ${hidden.length === 1 ? 'it' : 'them'} in Excel if ${hidden.length === 1 ? 'it belongs' : 'they belong'} to the list.`); }
  }
  const sheet = (n) => sheets.find((x) => norm(x.name) === norm(n))?.rows || [];
  // "Risk score" also has Model ID and Model name, so it is never the inventory.
  const lists = sheets.filter((s) => !OURS.has(norm(s.name)) && !findHeader(s.rows, [FACTORS[0].name]));
  const ask = () => { const match = own.describe(sheets); return match.length ? { match, fields: own.FIELDS, words: own.known() } : { error: 'No list was found in this file. It needs one row of headings with the models under it.' }; };

  let use;
  if (columns === 'ask') return ask();
  if (columns) {
    const c = own.choice(columns, sheets);
    if (c.error) return c;
    const { sheet: name, words, ...how } = c.value, chosen = sheets.find((s) => s.name === name);
    out.heads = chosen.rows[how.row];
    // Other sheets with these headings are the same list, such as a sheet for each department.
    use = [[chosen, { ...how, words }], ...lists.filter((s) => s !== chosen).map((s) => [s, own.fit(s.rows, chosen.rows[how.row], how.map)]).filter(([, h]) => h).map(([s, h]) => [s, { ...h, words }])];
  } else {
    // Halvor goes on by itself only when it knows every heading that has something under it.
    use = lists.map((s) => { const head = findHeader(s.rows, ['Model ID', 'Model name']); return head && [s, { row: head.row, map: own.guess(s.rows[head.row], { sure: true }) }]; }).filter(Boolean);
    if (!use.length || use.some(([s, h]) => !('model_ref' in h.map) || !('name' in h.map) || own.unread(s.rows, h.row, h.map).length)) return ask();
    use.sort(([a], [b]) => (norm(b.name) === 'inventory') - (norm(a.name) === 'inventory'));
  }
  for (const [s, how] of use) readModels(s.rows, d1904, out, how, use.length > 1 ? s.name : null);
  if (!columns) for (const [h, f] of out.read_as) out.notes.push(`The column "${h}" was read as ${f}.`);
  leftOut(sheets, use.map(([s]) => s), out);
  readScores(sheet('Risk score'), d1904, out);
  readTests(sheet('Switch-off tests'), d1904, out);
  readGaps(sheet('Gap checklist'), d1904, out);
  readSettings(sheet('Settings'), out);
  for (const n of ['Log', 'Tier history']) {
    const rows = sheet(n).slice(4).filter((r) => r && r.some((v) => v !== null && String(v).trim() !== '') && !isExample(r[1]));
    if (rows.length) out.notes.push(`${rows.length} line${rows.length === 1 ? '' : 's'} on the ${n} sheet ${rows.length === 1 ? 'is' : 'are'} not imported. Keep the workbook as your record of ${rows.length === 1 ? 'it' : 'them'}.`);
  }
  return { ...out, unknown: [...out.unknown.values()], read_as: [...out.read_as] };
}

module.exports = { readWorkbook, cellDate, listDate, MAX_ROWS };

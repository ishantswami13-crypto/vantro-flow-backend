'use strict';
// lib/domain/modelInventory/ownList.js — a lender's own list of models, whatever
// its columns are called. Halvor guesses which column is which, a person
// checks the guess, and every word that is read differently from how it was
// typed is reported back.

const { FIELDS: RECORD, TIERS } = require('./catalog');

// The tier the lender gave a model before. Halvor keeps it as what the list
// says: it is not a score, and nobody approved it here.
const CLAIMED = { key: 'claimed_tier', heading: 'Tier in your own list', label: 'Tier in your own list', group: 'What it is', type: 'choice', max: 300, options: TIERS };
const FIELDS = [...RECORD, CLAIMED];

const norm = (v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
/** The same for what is written in a cell, which can be in any script. */
const word = (v) => String(v ?? '').normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
const blank = (v) => v === null || v === undefined || String(v).trim() === '';
const MAX_COLUMNS = 120, MAX_WORDS = 60;

// Headings that lenders use, best first.
const NAMES = {
  model_ref: ['model id', 'id', 'model no', 'model number', 'model code', 'reference', 'ref', 'ref no', 'code', 'inventory id', 'model ref', 'model ref no', 'model reference', 'unique id', 'unique model id', 'model identifier', 'identifier'],
  name: ['model name', 'name', 'name of model', 'name of the model', 'model', 'model title', 'title', 'scorecard name', 'scorecard', 'algorithm', 'tool name', 'system name', 'name of scorecard', 'model scorecard name', 'model tool name', 'rule name', 'model rule name', 'model or rule name', 'rule model name', 'name of model rule', 'entry', 'entry name', 'what we call it', 'known as', 'called'],
  version: ['version', 'model version', 'current version', 'version no', 'version number', 'ver'],
  kind: ['model or rule', 'model rule', 'rule or model', 'classification'],
  kind_reason: ['reason for classification', 'classification rationale', 'why it is a model'],
  status: ['status', 'model status', 'current status', 'stage', 'lifecycle stage', 'live status', 'state', 'present status', 'model stage', 'status of model', 'production status', 'deployment status', 'usage status', 'active inactive', 'live or not', 'where it stands', 'where does it stand', 'current position', 'in use or not', 'is it live'],
  business_area: ['business area', 'department', 'dept', 'business unit', 'function', 'business line', 'product', 'vertical', 'area', 'team', 'portfolio', 'department name', 'business vertical', 'line of business', 'lob', 'division', 'business function', 'user department', 'user dept', 'loan product', 'product line', 'business segment', 'segment', 'business', 'biz line', 'biz area', 'biz unit', 'biz', 'bu', 'line of biz', 'business team'],
  intended_use: ['intended use', 'purpose', 'use', 'usage', 'use case', 'description', 'model description', 'objective', 'what it does', 'model purpose', 'business use', 'purpose of model', 'purpose of the model', 'model objective', 'used for', 'brief description', 'model usage', 'scope'],
  model_type: ['type of model', 'model type', 'type', 'methodology', 'technique', 'method', 'model category', 'algorithm type', 'model technique', 'modelling technique', 'modeling technique', 'model methodology', 'algorithm used', 'type of algorithm', 'kind', 'what kind', 'kind of model'],
  source: ['source', 'where it came from', 'built by', 'in house or vendor', 'inhouse vendor', 'internal external', 'origin', 'developed in house or vendor', 'build or buy', 'in house vendor', 'internal or external', 'internal vendor', 'inhouse outsourced', 'in house outsourced', 'model source', 'build buy'],
  vendor: ['vendor', 'vendor name', 'supplier', 'provider', 'third party', 'partner', 'name of vendor', 'name of the vendor', 'third party name', 'service provider', 'vendor partner', 'vendor if any', 'vendor details'],
  vendor_contract: ['vendor contract', 'vendor agreement', 'vendor contract covers documents, audit and exit?'].map((h) => norm(h)),
  customer_facing: ['customer facing', 'customer interface', 'faces customers'],
  customers_told: ['customers told', 'ai disclosure', 'customer disclosure', 'disclosure to customers'],
  owner: ['owner', 'model owner', 'business owner', 'responsible person', 'accountable person', 'spoc', 'owner name', 'model owner name', 'name of owner', 'owned by', 'business spoc', 'functional owner', 'process owner', 'first line owner', 'point of contact', 'looked after by', 'who looks after it', 'who owns it', 'in charge', 'person in charge', 'responsible', 'accountable', 'head', 'contact person'],
  developer: ['developer', 'model developer', 'developed by', 'development team', 'modeller', 'developer name', 'model builder', 'model developed by'],
  validator: ['validator', 'validated by', 'model validator', 'validation team', 'reviewer', 'validator name', 'independent validator', 'validation done by', 'validation agency', 'validation unit', 'model validated by'],
  approver: ['approver', 'approved by', 'approving authority', 'model approver', 'approval authority', 'approver name', 'approving committee', 'approval committee', 'sanctioned by'],
  commissioned_on: ['date commissioned', 'go live date', 'live date', 'live since', 'implementation date', 'deployment date', 'deployed on', 'production date', 'start date', 'go live', 'golive', 'golive date', 'date of go live', 'go live dt', 'go live on', 'live from', 'live on', 'live w e f', 'launch date', 'launched on', 'rollout date', 'implemented on', 'date of implementation', 'date of deployment', 'in production since', 'production since', 'effective date', 'effective from'],
  last_validated_on: ['last validated', 'last validation date', 'last validation', 'validation date', 'last validated on', 'date of last validation', 'last review date', 'date of validation', 'validated on', 'last validated date', 'last validation dt', 'last reviewed on', 'last reviewed', 'last review', 'previous validation date', 'last checked', 'last checked on', 'date last checked', 'checked on', 'last tested', 'last tested on', 'last audit date'],
  exception_ends_on: ['exception end date', 'exception valid till', 'exception expiry', 'exception expiry date', 'deviation valid till', 'waiver valid till'],
  decommissioned_on: ['date decommissioned', 'retired on', 'retirement date', 'end date', 'decommission date', 'decommissioned on', 'decommissioning date', 'date of retirement', 'discontinued on', 'sunset date'],
  inputs_from: ['takes input from', 'inputs', 'input', 'data sources', 'data source', 'input data', 'upstream', 'upstream systems', 'input variables', 'data inputs', 'source systems', 'upstream models', 'data used'],
  feeds_into: ['feeds into', 'outputs', 'output', 'downstream', 'downstream systems', 'used in', 'downstream models', 'output used by', 'output used in', 'consuming systems'],
  fallback: ['fallback', 'fallback plan', 'contingency', 'backup plan', 'manual process', 'contingency plan', 'fallback process', 'fall back', 'manual fallback', 'alternate process', 'bcp'],
  switch_off_by: ['who may switch it off', 'switch off by', 'kill switch owner', 'kill switch', 'kill switch authority', 'switch off authority', 'who can switch it off'],
  past_findings: ['past findings', 'findings', 'observations', 'issues', 'audit observations', 'validation findings', 'audit findings', 'open issues', 'open findings', 'validation observations', 'validation remarks', 'committee remarks', 'known limitations', 'limitations'],
  claimed_tier: ['risk tier', 'model risk tier', 'model tier', 'tier', 'risk rating', 'model risk rating', 'risk category', 'risk classification', 'risk level', 'risk grade', 'criticality', 'model criticality', 'materiality', 'model materiality', 'materiality tier', 'tiering', 'risk class', 'risk bucket', 'inherent risk', 'risk', 'rating', 'how critical', 'how risky', 'how important', 'importance', 'priority', 'severity'],
};

// What people write in a list, and the word Halvor uses for it.
const WORDS = {
  status: { Live: ['active', 'production', 'in production', 'prod', 'in use', 'operational', 'running', 'deployed', 'implemented', 'current', 'yes', 'hypercare', 'hyper care', 'bau', 'in bau', 'go live', 'gone live', 'stabilisation', 'stabilization', 'post go live'], Proposed: ['planned', 'development', 'in development', 'under development', 'new', 'pipeline', 'pilot', 'poc'], 'In validation': ['validation', 'under validation', 'testing', 'uat', 'in testing', 'under review'], Suspended: ['on hold', 'paused', 'stopped', 'disabled', 'inactive'], Decommissioned: ['retired', 'closed', 'discontinued', 'sunset', 'obsolete', 'archived', 'withdrawn'], 'To confirm': ['unknown', 'tbc', 'tbd', 'to be confirmed'] },
  kind: { Model: ['ml model', 'statistical model', 'scorecard', 'ai model'], Rule: ['rules', 'rule based', 'business rule', 'business rules', 'policy rule', 'policy rules', 'credit rules', 'rule engine', 'rules engine', 'rule set', 'fixed rule', 'fixed rules', 'policy', 'bre'], Unsure: ['tbd', 'unknown', 'not sure'] },
  model_type: { Statistical: ['logistic regression', 'regression', 'linear regression', 'scorecard', 'statistical model', 'logistic', 'time series', 'arima', 'pd model', 'lgd model', 'ead model', 'ecl model', 'score card', 'credit scorecard', 'application scorecard', 'behaviour scorecard', 'behavioural scorecard', 'regression model', 'logistic regression model', 'time series model', 'econometric model', 'survival model'], 'Machine learning': ['ml', 'xgboost', 'gbm', 'gradient boosting', 'random forest', 'lightgbm', 'neural network', 'deep learning', 'decision tree', 'machine learning model', 'ml model', 'ml based', 'ml scorecard', 'ai ml', 'ai ml model', 'xgboost model', 'gradient boosting model', 'gbm model', 'random forest model', 'neural network model', 'deep learning model', 'machine learning ml'], 'Vision or biometric': ['ocr', 'face match', 'computer vision', 'biometric', 'facial recognition', 'liveness', 'vision', 'ocr model', 'vision model', 'face match model'], 'Generative AI': ['genai', 'gen ai', 'llm', 'chatbot', 'large language model', 'llm model', 'generative ai model', 'genai model', 'gpt'], 'Agentic AI': ['agent', 'ai agent', 'agentic'], 'Other AI': ['ai', 'nlp', 'ai model', 'ai based', 'nlp model'] },
  claimed_tier: { High: ['h', 'high risk', 'tier 1', 'tier1', 't1', '1', 'tier i', 'i', 'critical', 'very high'], Medium: ['m', 'med', 'medium risk', 'moderate', 'tier 2', 'tier2', 't2', '2', 'tier ii', 'ii'], Low: ['l', 'low risk', 'tier 3', 'tier3', 't3', '3', 'tier iii', 'iii'] },
  source: { 'In-house': ['inhouse', 'in house', 'internal', 'own', 'built', 'developed internally', 'build'], Vendor: ['external', 'third party', 'bought', 'purchased', 'bureau', 'outsourced', 'buy'] },
};
const YES = { Yes: ['y', 'true'], No: ['n', 'false'], 'Not applicable': ['na', 'n a', 'nil'] };
const words = new Map(FIELDS.filter((f) => f.type === 'choice').map((f) => [f.key, new Map([
  ...Object.entries(WORDS[f.key] || (f.options.includes('Yes') ? YES : {})).flatMap(([to, list]) => list.map((w) => [w, to])), ...f.options.map((o) => [word(o), o])])]));

/** The word on Halvor's own list for what was typed, or what was typed. */
const plain = (f, v, mine = null) => (f.type === 'choice' ? mine?.get(f.key)?.get(word(v)) || words.get(f.key).get(word(v)) || v : v);
/** The same lists for the screen, so that it can ask about the words that are not on them. */
const known = () => Object.fromEntries([...words].map(([k, m]) => [k, Object.fromEntries(m)]));

// Columns that Halvor works out itself, in its own workbook and downloads.
const WORKED = new Set(['Risk tier', 'Who should approve it', 'Next validation due', 'Last passed switch-off test', 'Next switch-off test due', 'Missing fields', 'Which fields', 'Points to fix', 'What needs attention',
  'Tier approved?', 'Tier approved by', 'Tier decided by', 'Tier decided on', 'Score', 'Next validation', 'Next switch-off test', 'Tier review due', 'Switched off?'].map(norm));
const HEADINGS = new Set(RECORD.map((f) => norm(f.heading)));
/** Whether a row of headings is Halvor's own. */
const ours = (heads) => heads.filter((h) => HEADINGS.has(norm(h))).length >= 20;
const SERIAL = new Set(['s no', 'sr no', 'sl no', 'sr', 'sl', 's n', 'sno', 'srno', 'slno', 'serial no', 'serial number', 'sr number', 'no', 'row', '']);
/** The first column, when it only counts the rows. */
const counts = (heads, rows, row) => (String(heads[0] ?? '').trim() && !SERIAL.has(norm(heads[0])) && String(heads[0]).trim() !== '#' ? -1 : rows.slice(row + 1, row + 40).some((r) => typeof r?.[0] === 'number' || /^\d+\.?$/.test(String(r?.[0] ?? '').trim())) ? 0 : -1);

/** Columns with something in them that no field takes: [column, heading]. */
function unread(rows, row, map) {
  const heads = rows[row] || [], used = new Set(Object.values(map)), full = new Set(), isOurs = ours(heads);
  for (let r = row + 1; r < rows.length; r++) (rows[r] || []).forEach((v, c) => { if (!used.has(c) && !full.has(c) && !blank(v)) full.add(c); });
  return [...full].sort((a, b) => a - b).filter((c) => !isOurs || !WORKED.has(norm(heads[c]))).map((c) => [c, String(heads[c] ?? '').trim().slice(0, 80) || `Column ${c + 1}`]);
}

/** The likely heading row: the first of the top 20 with the most short texts, and something under it. */
function headingRow(rows) {
  let best = -1, most = 1;
  for (let r = 0; r < Math.min(rows.length - 1, 20); r++) {
    const cells = (rows[r] || []).filter((v) => !blank(v)), n = cells.filter((v) => typeof v === 'string' && v.trim().length <= 80 && /\p{L}/u.test(v)).length;
    if (n > most && n >= cells.length * 0.7 && (rows[r + 1] || []).some((v) => !blank(v))) { best = r; most = n; }
  }
  return best;
}

// "Name of Scorecard / Model / Rule" is the name, whatever else the heading mentions. "Name of model owner" is not.
const NAME_OF = /^name of (the )?(score ?card|model|rule|tool|algorithm|system|application|engine)\b/, SOMEONE = /\b(owner|developer|validator|approver|vendor|team|department)\b/;

/** { field: column } — each column goes to one field, the surest match first. */
function guess(heads, { sure = false } = {}) {
  const found = [], isOurs = ours(heads);
  FIELDS.forEach((f, i) => {
    const list = [norm(f.heading), ...(NAMES[f.key] || [])];
    heads.forEach((h, c) => {
      const n = norm(h);
      if (!sure && f.key === 'name' && NAME_OF.test(n) && !SOMEONE.test(n)) { found.push([60, i, f.key, c]); return; }
      if (!n || (isOurs && WORKED.has(n))) return;
      const exact = list.indexOf(n);
      if (exact >= 0) found.push([exact, i, f.key, c]);
      else if (!sure) { const part = list.findIndex((w) => w.length > 4 && w !== 'model' && ` ${n} `.includes(` ${w} `)); if (part >= 0) found.push([100 + part, i, f.key, c]); }
    });
  });
  const map = {}, used = new Set();
  for (const [, , key, c] of found.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[3] - b[3])) if (!(key in map) && !used.has(c)) { map[key] = c; used.add(c); }
  return map;
}

/** What a person needs to match the columns: every sheet that looks like a list. */
function describe(sheets) {
  // Words are gathered by heading, so a list spread over several sheets is asked about once.
  const said = new Map();
  const list = sheets.map(({ name, rows }) => {
    const row = headingRow(rows);
    if (row < 0) return null;
    const heads = Array.from({ length: Math.min(rows[row].length, MAX_COLUMNS) }, (_, c) => String(rows[row][c] ?? '').trim().slice(0, 80));
    const under = rows.slice(row + 1).filter((r) => r?.some((v) => !blank(v)));
    const columns = heads.map((heading, c) => {
      const key = word(heading) || `${name}:${c}`, all = said.get(key) || said.set(key, new Map()).get(key), sample = new Set();
      under.forEach((r, i) => {
        const v = r[c];
        if (blank(v)) return;
        const t = String(v).trim(), w = word(t);
        if (i < 50) sample.add(t.slice(0, 40));
        if (all.size <= MAX_WORDS && t.length <= 200 && w) { const x = all.get(w); if (x) x[1]++; else all.set(w, [t, 1]); }
      });
      return { col: c, heading: heading || `Column ${c + 1}`, sample: [...sample].slice(0, 2), key };
    }).filter((x) => heads[x.col] || x.sample.length);
    return { sheet: name, row, lines: under.length, columns, map: guess(heads) };
  }).filter(Boolean).sort((a, b) => ('name' in b.map) - ('name' in a.map) || Object.keys(b.map).length - Object.keys(a.map).length || b.lines - a.lines);
  // A column with this many different words is not a list of choices.
  for (const s of list) s.columns = s.columns.map(({ key, ...c }) => ({ ...c, words: said.get(key).size > MAX_WORDS ? [] : [...said.get(key).values()] }));
  return list;
}

/** The same columns on another sheet, wherever they stand there: { row, map }, or null when it is another kind of list. */
function fit(rows, heads, map) {
  const want = Object.entries(map).map(([k, c]) => [k, word(heads[c])]).filter(([, w]) => w);
  for (let r = 0; r < Math.min(rows.length - 1, 20); r++) {
    const here = (rows[r] || []).map(word), there = want.map(([k, w]) => [k, here.indexOf(w)]).filter(([, c]) => c >= 0), found = Object.fromEntries(there);
    if ('name' in found && ('model_ref' in found || !('model_ref' in map)) && there.length >= want.length / 2) return { row: r, map: found };
  }
  return null;
}

/** The person's choice, checked: { value: { sheet, row, map } } or { error }. */
function choice(raw, sheets) {
  let c;
  try { c = JSON.parse(raw); } catch { return { error: 'The columns could not be read.' }; }
  const s = sheets.find((x) => x.name === c?.sheet);
  if (!s || !Number.isInteger(c.row) || c.row < 0 || c.row >= s.rows.length || typeof c.map !== 'object' || !c.map) return { error: 'Choose the sheet again.' };
  const map = {}, used = new Set();
  for (const f of FIELDS) {
    const col = c.map[f.key];
    if (col === undefined || col === null) continue;
    if (!Number.isInteger(col) || col < 0 || col >= MAX_COLUMNS) return { error: 'Choose the columns again.' };
    if (used.has(col)) return { error: `One column is chosen twice. The second time is "${f.label}".` };
    used.add(col);
    map[f.key] = col;
  }
  if (!('name' in map)) return { error: 'Choose which column holds the model name.' };
  // What a word of theirs means. A word that is not on the list of the field is not taken.
  const mine = new Map();
  for (const f of FIELDS) for (const [w, to] of Object.entries((f.type === 'choice' && c.words?.[f.key]) || {})) if (f.options.includes(to) && word(w)) { if (!mine.has(f.key)) mine.set(f.key, new Map()); mine.get(f.key).set(word(w), to); }
  return { value: { sheet: s.name, row: c.row, map, words: mine } };
}

/** The choice that was made, with the heading of each column beside it, so that it fits the same list next month. */
const withHeads = (own, heads = []) => ({ ...own, heads: Object.fromEntries(Object.entries(own.map || {}).filter(([, c]) => c !== null && c !== undefined).map(([k, c]) => [k, word(heads[c])])) });
/** An earlier choice whose headings all stand in this file, moved to where they are now, or null. `sheets` as from describe(). */
function sameColumns(earlier, sheets) {
  for (const { heads, sheet, words } of earlier.filter((x) => x?.heads && Object.values(x.heads).every(Boolean))) {
    for (const s of [...sheets].sort((a, b) => (b.sheet === sheet) - (a.sheet === sheet))) {
      const map = {};
      for (const [k, h] of Object.entries(heads)) { const at = s.columns.filter((c) => word(c.heading) === h); if (at.length === 1) map[k] = at[0].col; }
      if ('name' in map && Object.keys(map).length === Object.keys(heads).length) return { sheet: s.sheet, row: s.row, map, ...(words && { words }) };
    }
  }
  return null;
}

/** Whether a word in the column for the type says that the entry is a fixed rule. */
const saysRule = (v) => words.get('kind').get(word(v)) === 'Rule';

/** Whether a whole cell, in any column, calls the entry a fixed rule. "Policy" alone is also a department, so it does not. */
const RULE_NOTE = /^(fixed|policy|business|credit) rules?$|^rule based$|^rules? engine$/;
const callsItRule = (v) => RULE_NOTE.test(word(v));

/** What a cell in the column for the vendor says about where the entry came from. "In-house" and "None" are not the names of vendors. */
const OWN_WORK = /^(built |developed |made |done )?(in ?house|internal|internally|own|self)( (team|built|build|developed|development|made|model))*$/, NOBODY = /^(none|nil|na|n a|no|no vendor|not applicable|nobody)?$/;
const vendorCell = (v) => (OWN_WORK.test(word(v)) ? 'In-house' : NOBODY.test(word(v)) ? 'none' : 'named');

/** Whether the words for the type call the entry a model, also where they do not say which kind. */
const callsItModel = (v) => /(^| )(model|models|score|score ?card)$/.test(word(v));

module.exports = { withHeads, sameColumns, callsItModel, vendorCell, saysRule, callsItRule, FIELDS, CLAIMED, describe, choice, plain, known, guess, unread, fit, ours, counts, headingRow, norm, word, blank };

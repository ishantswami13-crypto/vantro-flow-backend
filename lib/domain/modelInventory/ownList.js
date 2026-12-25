'use strict';
// lib/domain/modelInventory/ownList.js — a lender's own list of models, whatever
// its columns are called. Halvor guesses which column is which, a person
// checks the guess, and every word that is read differently from how it was
// typed is reported back.

const { FIELDS } = require('./catalog');

const norm = (v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const blank = (v) => v === null || v === undefined || String(v).trim() === '';
const MAX_COLUMNS = 120;

// Headings that lenders use, best first.
const NAMES = {
  model_ref: ['model id', 'id', 'model no', 'model number', 'model code', 'reference', 'ref', 'ref no', 'code', 'inventory id'],
  name: ['model name', 'name', 'name of model', 'name of the model', 'model', 'model title', 'title', 'scorecard name', 'scorecard', 'algorithm', 'tool name', 'system name'],
  version: ['version', 'model version', 'current version', 'version no'],
  kind: ['model or rule', 'model rule', 'rule or model', 'classification'],
  status: ['status', 'model status', 'current status', 'stage', 'lifecycle stage', 'live status', 'state'],
  business_area: ['business area', 'department', 'business unit', 'function', 'business line', 'product', 'vertical', 'area', 'team', 'portfolio'],
  intended_use: ['intended use', 'purpose', 'use', 'usage', 'use case', 'description', 'model description', 'objective', 'what it does', 'model purpose', 'business use'],
  model_type: ['type of model', 'model type', 'type', 'methodology', 'technique', 'method', 'model category', 'algorithm type'],
  source: ['source', 'where it came from', 'built by', 'in house or vendor', 'inhouse vendor', 'internal external', 'origin', 'developed in house or vendor', 'build or buy'],
  vendor: ['vendor', 'vendor name', 'supplier', 'provider', 'third party', 'partner'],
  owner: ['owner', 'model owner', 'business owner', 'responsible person', 'accountable person', 'spoc'],
  developer: ['developer', 'model developer', 'developed by', 'development team', 'modeller'],
  validator: ['validator', 'validated by', 'model validator', 'validation team', 'reviewer'],
  approver: ['approver', 'approved by', 'approving authority', 'model approver'],
  commissioned_on: ['date commissioned', 'go live date', 'live date', 'live since', 'implementation date', 'deployment date', 'deployed on', 'production date', 'start date'],
  last_validated_on: ['last validated', 'last validation date', 'last validation', 'validation date', 'last validated on', 'date of last validation', 'last review date'],
  decommissioned_on: ['date decommissioned', 'retired on', 'retirement date', 'end date', 'decommission date'],
  inputs_from: ['takes input from', 'inputs', 'input', 'data sources', 'data source', 'input data', 'upstream', 'upstream systems'],
  feeds_into: ['feeds into', 'outputs', 'output', 'downstream', 'downstream systems', 'used in'],
  fallback: ['fallback', 'fallback plan', 'contingency', 'backup plan', 'manual process'],
  switch_off_by: ['who may switch it off', 'switch off by', 'kill switch owner'],
  past_findings: ['past findings', 'findings', 'observations', 'issues', 'audit observations', 'validation findings', 'remarks', 'comments'],
};

// What people write in a list, and the word Halvor uses for it.
const WORDS = {
  status: { Live: ['active', 'production', 'in production', 'prod', 'in use', 'operational', 'running', 'deployed', 'implemented', 'current', 'yes'], Proposed: ['planned', 'development', 'in development', 'under development', 'new', 'pipeline', 'pilot', 'poc'], 'In validation': ['validation', 'under validation', 'testing', 'uat', 'in testing', 'under review'], Suspended: ['on hold', 'paused', 'stopped', 'disabled', 'inactive'], Decommissioned: ['retired', 'closed', 'discontinued', 'sunset', 'obsolete', 'archived', 'withdrawn'], 'To confirm': ['unknown', 'tbc', 'tbd', 'to be confirmed'] },
  kind: { Model: ['ml model', 'statistical model', 'scorecard', 'ai model'], Rule: ['rules', 'rule based', 'business rule', 'policy rule', 'rule engine'], Unsure: ['tbd', 'unknown', 'not sure'] },
  model_type: { Statistical: ['logistic regression', 'regression', 'linear regression', 'scorecard', 'statistical model', 'logistic', 'time series', 'arima'], 'Machine learning': ['ml', 'xgboost', 'gbm', 'gradient boosting', 'random forest', 'lightgbm', 'neural network', 'deep learning', 'decision tree', 'machine learning model'], 'Vision or biometric': ['ocr', 'face match', 'computer vision', 'biometric', 'facial recognition', 'liveness', 'vision'], 'Generative AI': ['genai', 'gen ai', 'llm', 'chatbot', 'large language model'], 'Agentic AI': ['agent', 'ai agent', 'agentic'], 'Other AI': ['ai', 'nlp'] },
  source: { 'In-house': ['inhouse', 'in house', 'internal', 'own', 'built', 'developed internally', 'build'], Vendor: ['external', 'third party', 'bought', 'purchased', 'bureau', 'outsourced', 'buy'] },
};
const YES = { Yes: ['y', 'true'], No: ['n', 'false'], 'Not applicable': ['na', 'n a', 'nil'] };
const words = new Map(FIELDS.filter((f) => f.type === 'choice').map((f) => [f.key, new Map([
  ...Object.entries(WORDS[f.key] || (f.options.includes('Yes') ? YES : {})).flatMap(([to, list]) => list.map((w) => [w, to])), ...f.options.map((o) => [norm(o), o])])]));

/** The word on Halvor's own list for what was typed, or what was typed. */
const plain = (f, v) => (f.type === 'choice' ? words.get(f.key).get(norm(v)) || v : v);

/** The likely heading row: the first of the top 20 with the most short texts, and something under it. */
function headingRow(rows) {
  let best = -1, most = 1;
  for (let r = 0; r < Math.min(rows.length - 1, 20); r++) {
    const cells = (rows[r] || []).filter((v) => !blank(v)), n = cells.filter((v) => typeof v === 'string' && v.trim().length <= 80 && /\p{L}/u.test(v)).length;
    if (n > most && n >= cells.length * 0.7 && (rows[r + 1] || []).some((v) => !blank(v))) { best = r; most = n; }
  }
  return best;
}

/** { field: column } — each column goes to one field, the surest match first. */
function guess(heads) {
  const found = [];
  FIELDS.forEach((f, i) => {
    const list = [norm(f.heading), ...(NAMES[f.key] || [])];
    heads.forEach((h, c) => {
      const n = norm(h);
      if (!n) return;
      const exact = list.indexOf(n);
      if (exact >= 0) found.push([exact, i, f.key, c]);
      else { const part = list.findIndex((w) => w.length > 4 && ` ${n} `.includes(` ${w} `)); if (part >= 0) found.push([100 + part, i, f.key, c]); }
    });
  });
  const map = {}, used = new Set();
  for (const [, , key, c] of found.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[3] - b[3])) if (!(key in map) && !used.has(c)) { map[key] = c; used.add(c); }
  return map;
}

/** What a person needs to match the columns: every sheet that looks like a list. */
function describe(sheets) {
  return sheets.map(({ name, rows }) => {
    const row = headingRow(rows);
    if (row < 0) return null;
    const heads = Array.from({ length: Math.min(rows[row].length, MAX_COLUMNS) }, (_, c) => String(rows[row][c] ?? '').trim().slice(0, 80));
    const under = rows.slice(row + 1).filter((r) => r?.some((v) => !blank(v)));
    const columns = heads.map((heading, c) => ({ col: c, heading: heading || `Column ${c + 1}`, sample: [...new Set(under.slice(0, 50).map((r) => r[c]).filter((v) => !blank(v)).map((v) => String(v).trim().slice(0, 40)))].slice(0, 2) })).filter((x) => heads[x.col] || x.sample.length);
    return { sheet: name, row, lines: under.length, columns, map: guess(heads) };
  }).filter(Boolean).sort((a, b) => ('name' in b.map) - ('name' in a.map) || Object.keys(b.map).length - Object.keys(a.map).length || b.lines - a.lines);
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
  return { value: { sheet: s.name, row: c.row, map } };
}

module.exports = { describe, choice, plain, guess, headingRow, norm };

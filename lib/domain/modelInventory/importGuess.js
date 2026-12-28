'use strict';
// lib/domain/modelInventory/importGuess.js — a lender's list often leaves out
// whether a row is a model or a fixed rule, how it works and who built it. The
// name usually says so. Halvor points at the word and suggests an answer; a
// person accepts it or picks another. Plain word lists, no AI. Pure functions.

const { FIELDS } = require('./catalog');

const KEYS = ['kind', 'model_type', 'source'];
const OPTIONS = Object.fromEntries(FIELDS.filter((f) => KEYS.includes(f.key)).map((f) => [f.key, f.options]));
const LABEL = Object.fromEntries(FIELDS.map((f) => [f.key, f.label]));

// Whole words and phrases, in lower case. The longest match is the one that is shown.
const CUES = {
  kind: {
    Rule: ['negative pincode list', 'negative pin code list', 'pincode list', 'pin code list', 'de dup', 'de dupe', 'dedup', 'rule', 'rules', 'rule set', 'rule engine', 'policy', 'policy check', 'eligibility', 'eligibility check', 'limit', 'limits', 'cap', 'negative list', 'blacklist', 'block list', 'dedupe', 'deviation matrix', 'pricing grid', 'rate card', 'rate grid', 'checklist', 'calculator'],
    Model: ['scorecard', 'score card', 'score', 'scoring', 'model', 'pd', 'lgd', 'ead', 'ecl', 'prediction', 'predictor', 'predictive', 'propensity', 'forecast', 'forecasting', 'classifier', 'classification', 'machine learning', 'ml', 'ai', 'xgboost', 'random forest', 'regression', 'chatbot', 'llm', 'gpt', 'ocr', 'face match', 'liveness', 'early warning', 'segmentation', 'estimation'],
  },
  model_type: {
    'Generative AI': ['chatbot', 'chat bot', 'llm', 'gpt', 'gen ai', 'genai', 'generative', 'copilot', 'summariser', 'summarizer', 'language model'],
    'Vision or biometric': ['ocr', 'face match', 'face', 'facial', 'liveness', 'selfie', 'biometric', 'image', 'fingerprint', 'video kyc'],
    'Machine learning': ['xgboost', 'lightgbm', 'catboost', 'random forest', 'gradient boosting', 'gbm', 'neural network', 'machine learning', 'ml', 'deep learning'],
    Statistical: ['scorecard', 'score card', 'logistic', 'logistic regression', 'regression', 'arima', 'time series', 'roll rate', 'vintage curve'],
  },
  source: {
    Vendor: ['cibil', 'transunion', 'experian', 'equifax', 'crif', 'high mark', 'highmark', 'fico', 'perfios', 'karza', 'hyperverge', 'signzy', 'idfy', 'finbox', 'digio', 'vendor', 'third party', 'bureau score', 'bureau'],
    'In-house': ['inhouse team', 'own team', 'in house', 'inhouse', 'internal model', 'built internally'],
  },
};
// "Fuzzy rules" or "rules mined from data" estimate something, so the word rule says nothing there (paragraph 9 of the RBI guidance).
const INFERS = /\b(infer\w*|fuzzy|probab\w*|estimat\w*|predict\w*|learn\w*|learnt|mined|mining|statistical\w*|weighted|weights?|likelihood|bayes\w*|expert system|cluster\w*|anomal\w*|similarity|matching score)\b/i;
const flat = (v) => ` ${String(v ?? '').normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim()} `;

/** What the words of one field point to: { value, word }, or null when they point nowhere or two ways. */
function pointsTo(key, words) {
  const hits = Object.entries(CUES[key]).map(([value, list]) => ({ value, word: list.filter((w) => words.includes(` ${w} `)).sort((a, b) => b.length - a.length)[0] })).filter((h) => h.word);
  return hits.length === 1 ? hits[0] : null;
}

/** { kind: { value, because } … } for the answers that are missing. The name counts first, then what it is used for. */
function suggest(values, need) {
  const out = {};
  for (const key of need) {
    for (const [from, called] of [['name', 'the name'], ['intended_use', 'what it is used for'], ...(key === 'source' ? [['developer', 'who built it']] : [])]) {
      const hit = pointsTo(key, flat(values[from]));
      if (hit && key === 'kind' && hit.value === 'Rule' && INFERS.test(`${values.name || ''} ${values.intended_use || ''} ${values.algorithm || ''}`)) break;
      // A name that points two ways is a question for a person, whatever else the row says.
      if (!hit && from === 'name' && Object.values(CUES[key]).filter((l) => l.some((w) => flat(values.name).includes(` ${w} `))).length > 1) break;
      // A vendor calls anything a scorecard, also what is machine learning inside. The word alone says nothing there.
      if (hit && key === 'model_type' && ['scorecard', 'score card'].includes(hit.word) && (values.vendor || (values.source || out.source?.value || pointsTo('source', flat(`${values.name} ${values.developer || ''}`))?.value || 'In-house') !== 'In-house')) break;
      if (hit) { out[key] = { value: hit.value, because: `"${hit.word}" in ${called}` }; break; }
    }
  }
  // How it works is asked of a model only.
  if ((values.kind || out.kind?.value) === 'Rule') delete out.model_type;
  return out;
}

const missing = (values) => KEYS.filter((k) => !values[k] && !(k === 'model_type' && values.kind === 'Rule'));

/** One row of the review: what the file leaves out, and what its words suggest. Null when nothing is missing. */
function review(m) {
  const need = missing(m.values);
  return need.length ? { need, suggest: suggest(m.values, need) } : null;
}

/** Puts a person's answers into the values of one row. Only what the file left out can be answered. → { set } or { error } */
function answer(m, given) {
  const need = missing(m.values), s = suggest(m.values, need), set = {};
  for (const [k, v] of Object.entries(given && typeof given === 'object' && !Array.isArray(given) ? given : {})) {
    if (v === null || v === '') continue;
    if (!need.includes(k)) return { error: `${LABEL[k] || 'An answer'} on "${m.name}" is in the file already. Read the file again.` };
    if (!OPTIONS[k].includes(v)) return { error: `${LABEL[k]} on "${m.name}": choose one from the list.` };
    set[k] = v;
  }
  if (set.kind === 'Rule') delete set.model_type;
  if (set.kind && set.kind !== 'Unsure' && !m.values.kind_reason) set.kind_reason = `Said by the person who imported the list.${s.kind?.value === set.kind ? ` Its record has ${s.kind.because}.` : ''}`;
  return { set };
}

module.exports = { review, answer, suggest, KEYS };

'use strict';
// lib/domain/modelInventory/finder/readResult.js — reads ai-finder-result.json,
// which ai_finder.py writes on the lender's own machine. The file comes from
// outside, so every part is checked and cut to size, and nothing in it can set
// more than a draft: a name, a type and the service.

const { TYPES } = require('../catalog');

const MAX_FOUND = 2000;
const NOT_OURS = 'This is not a result from the AI finder. Choose the file ai-finder-result.json.';
const line = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\ufeff]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max).trim() : '');
const list = (v, max, one) => (Array.isArray(v) ? v.slice(0, max).map(one).filter(Boolean) : []);
const number = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : 0);

/** { error } or { made_on, looked_at, problems, cannot, found }. */
function readResult(buffer) {
  let j;
  try { j = JSON.parse(buffer.toString('utf8').replace(/^\ufeff/, '')); } catch { return { error: NOT_OURS }; }
  if (j?.tool !== 'halvor-ai-finder' || !Array.isArray(j.found)) return { error: NOT_OURS };
  if (j.format !== 1) return { error: 'This result comes from another version of the AI finder. Download the finder again and run it once more.' };
  if (j.found.length > MAX_FOUND) return { error: `This result has more than ${MAX_FOUND} lines. Run the finder on fewer folders at a time.` };
  const seen = new Set(), found = [];
  for (const f of j.found) {
    const id = line(f?.id, 40), name = line(f?.name, 200);
    if (!/^AI-[0-9A-F]{10}$/.test(id) || !name || seen.has(id)) return { error: 'This result is damaged or was edited. Run the finder again.' };
    seen.add(id);
    found.push({
      id, name, type: TYPES.includes(f.type) ? f.type : null, service: line(f.service, 200), provider: line(f.provider, 200) || null, system: line(f.system, 200) || null, sure: f.sure === 'Likely' ? 'Likely' : 'Possible', why: line(f.why, 600),
      models: list(f.models, 10, (m) => line(m, 60)),
      evidence: list(f.evidence, 8, (e) => { const where = line(e?.where, 300), what = line(e?.what, 200); return where && what ? { where, what } : null; }), more: number(f.more),
    });
  }
  const at = j.looked_at || {};
  return {
    made_on: /^\d{4}-\d\d-\d\d$/.test(j.made_on) ? j.made_on : null, found,
    looked_at: { folders: list(at.folders, 50, (x) => line(x, 300)), files: number(at.files_read), logs: number(at.log_files), not_read: number(at.too_large) + number(at.could_not_read) + number(at.compiled_archives) },
    problems: list(j.problems, 100, (x) => line(x, 400)), cannot: list(j.cannot, 20, (x) => line(x, 400)),
  };
}

/** The draft for one line. What a person has to decide stays empty. */
const draft = (f) => ({ model_ref: f.id, name: f.name, kind: 'Unsure', status: 'To confirm', model_type: f.type, vendor: [f.provider, ...f.models].filter(Boolean).join(', ').slice(0, 300) || null });

module.exports = { readResult, draft, MAX_FOUND };

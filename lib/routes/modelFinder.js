'use strict';
// lib/routes/modelFinder.js — the AI finder. The lender's IT team runs a script
// inside its own network, and a person picks from its result what goes on the list.
//
//   GET  /api/model-inventory/finder/script   ai_finder.py, to read and to run
//   POST /api/model-inventory/finder          reads a result; with `picks`, adds those lines as drafts
//
// Adding never changes an entry that is already there. The result file itself
// is not kept: an added model keeps its own evidence in its history.

const path = require('path');
const { readResult, draft } = require('../domain/modelInventory/finder/readResult');

const SCRIPT = path.join(__dirname, '..', 'domain', 'modelInventory', 'finder', 'ai_finder.py');

function addFinderRoutes(router, { pool, upload, uid, safely, tx, event, insertModel, MAX_MODELS, Refused }) {
  router.get('/finder/script', safely(async (req, res) => {
    res.set({ 'Content-Type': 'text/x-python; charset=utf-8', 'Content-Disposition': 'attachment; filename="ai_finder.py"' });
    res.sendFile(SCRIPT);
  }));

  /** Which lines are on the list now, and which were deleted from it before. */
  const known = async (db, userId, found) => {
    const ids = found.map((f) => f.id.toLowerCase());
    const on = await db.query(`SELECT id, lower(btrim(model_ref)) AS ref FROM mi_models WHERE user_id = $1 AND lower(btrim(model_ref)) = ANY($2)`, [userId, ids]);
    const gone = await db.query(`SELECT DISTINCT lower(btrim(model_ref)) AS ref FROM mi_events WHERE user_id = $1 AND kind = 'deleted' AND lower(btrim(model_ref)) = ANY($2)`, [userId, ids]);
    return { on: new Map(on.rows.map((r) => [r.ref, r.id])), gone: new Set(gone.rows.map((r) => r.ref)) };
  };

  router.post('/finder', upload.single('file'), safely(async (req, res) => {
    if (!req.file) throw new Refused(400, 'Choose the file ai-finder-result.json.');
    const userId = uid(req), result = readResult(req.file.buffer);
    if (result.error) throw new Refused(400, result.error);
    if (req.body?.picks === undefined) {
      const k = await known(pool, userId, result.found);
      return res.json({ ...result, found: result.found.map((f) => ({ ...f, model_id: k.on.get(f.id.toLowerCase()) || null, removed_before: k.gone.has(f.id.toLowerCase()) })) });
    }
    let picks;
    try { picks = JSON.parse(req.body.picks); } catch { picks = null; }
    if (!Array.isArray(picks) || !picks.length || new Set(picks).size !== picks.length) throw new Refused(400, 'Choose at least one line.');
    const by = new Map(result.found.map((f) => [f.id, f])), chosen = picks.map((id) => by.get(id));
    if (chosen.some((f) => !f)) throw new Refused(400, 'A chosen line is not in this file. Open the file again.');
    const added = await tx(async (db) => {
      await db.query('SELECT mi_ledger_lock($1)', [userId]);
      const { on } = await known(db, userId, chosen), fresh = chosen.filter((f) => !on.has(f.id.toLowerCase()));
      const n = await db.query(`SELECT count(*)::int AS n FROM mi_models WHERE user_id = $1`, [userId]);
      if (n.rows[0].n + fresh.length > MAX_MODELS) throw new Refused(400, `The inventory holds up to ${MAX_MODELS} entries.`);
      for (const f of fresh) await event(db, userId, req, 'added', await insertModel(db, userId, draft(f)), { from: 'AI finder', found_on: result.made_on, sure: f.sure, why: f.why, evidence: f.evidence, more: f.more });
      return fresh.length;
    });
    res.status(201).json({ added, already: chosen.length - added });
  }));
}

module.exports = { addFinderRoutes };

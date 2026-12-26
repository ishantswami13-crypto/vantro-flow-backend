'use strict';
// lib/routes/modelImports.js — the receipts of saved imports, and joining names
// that are one person. Mounted by modelInventory.js, which has already checked the
// sign-in, the rights and the flag. The import itself is in modelInventory.js.
//
//   GET    /imports                 earlier imports, newest first
//   GET    /imports/:id[?file=csv]  what one import added, changed and left out
//   POST   /people/merge            one name for one person, on all their models

const V = require('../domain/modelInventory/validate');
const { asCsv } = require('../domain/modelInventory/importReceipt');
const { PARTS } = require('../domain/modelInventory/sameNames');
const { nameKey } = require('../domain/modelInventory/work');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function addImportRoutes(router, { pool, uid, email, safely, tx, event, updateModel, Refused }) {
  router.get('/imports', safely(async (req, res) => {
    const r = await pool.query(`SELECT id, file_name, sha256, counts, account_email, created_at FROM mi_imports WHERE user_id = $1 ORDER BY created_at DESC LIMIT 100`, [uid(req)]);
    res.json({ imports: r.rows });
  }));

  router.get('/imports/:id', safely(async (req, res) => {
    const one = UUID.test(req.params.id) && (await pool.query(`SELECT id, file_name, sha256, counts, detail, account_email, created_at, to_char(created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS on FROM mi_imports WHERE id = $1 AND user_id = $2`, [req.params.id, uid(req)])).rows[0];
    if (!one) throw new Refused(404, 'Import not found.');
    if (req.query.file !== 'csv') return res.json({ import: one });
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="import-receipt-${one.on}.csv"` });
    res.send(asCsv(one.detail));
  }));

  // Only the roles on the models. A decision, a finding and an RBI requirement keep the name that was typed.
  router.post('/people/merge', safely(async (req, res) => {
    const userId = uid(req), b = req.body || {}, keep = V.text(b.keep, 'The name to keep', 300, { required: true });
    if (keep.error) throw new Refused(400, keep.error, { field: 'keep' });
    if (!Array.isArray(b.names) || !b.names.length || b.names.length > 20 || b.names.some((n) => typeof n !== 'string' || !nameKey(n) || n.length > 300)) throw new Refused(400, 'Choose the names that are this person.', { field: 'names' });
    const from = new Set(b.names.map(nameKey));
    const models = await tx(async (db) => {
      await db.query('SELECT mi_ledger_lock($1)', [userId]);
      const { rows } = await db.query(`SELECT id, model_ref, name, kind, status, ${PARTS.join(', ')} FROM mi_models WHERE user_id = $1 ORDER BY lower(model_ref) FOR UPDATE`, [userId]);
      let n = 0;
      for (const m of rows) {
        const set = Object.fromEntries(PARTS.filter((k) => from.has(nameKey(m[k])) && m[k] !== keep.value).map((k) => [k, keep.value]));
        if (!Object.keys(set).length) continue;
        const changes = await updateModel(db, userId, m, set, { access: req.mi.access, account: email(req) });
        await event(db, userId, req, 'changed', m, { changes, same_person: [...new Set(Object.values(changes).map(([was]) => was))] });
        n++;
      }
      if (!n) throw new Refused(409, 'No model has these names now. Open the page again.', { code: 'STATE_CHANGED' });
      return n;
    });
    res.json({ models, keep: keep.value });
  }));
}

module.exports = { addImportRoutes };

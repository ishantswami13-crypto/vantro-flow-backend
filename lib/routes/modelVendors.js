'use strict';
// lib/routes/modelVendors.js — the companies behind the models, a list to start
// from, and a summary for investors and lending partners. Mounted by
// modelInventory.js, which has already checked the sign-in, the rights and the flag.
//
//   GET    /vendors                 each vendor with its models, what it sent and what to do next
//   POST   /vendors                 keep a record of a vendor
//   PATCH  /vendors/:id             change it, or note what was asked, received or refused
//   DELETE /vendors/:id             remove the record (its models stay)
//   GET    /vendors/:id/questions   the letter with our questions (Word); Halvor sends nothing
//   GET    /starter                 models that digital lenders often use
//   POST   /starter                 add the ones that were picked
//   POST   /partner-summary         a PDF that names no model, person or vendor

const V = require('../domain/modelInventory/validate');
const logic = require('../domain/modelInventory/logic');
const VN = require('../domain/modelInventory/vendors');
const { LIST } = require('../domain/modelInventory/starter');
const { SOURCE, TYPES } = require('../domain/modelInventory/catalog');
const { partnerSummary, forWhat } = require('../domain/modelInventory/partnerSummary');

const { judgedBy } = require('../domain/modelInventory/policy');
const { policyNow } = require('./modelPolicy');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WORD = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const MAX_VENDORS = 500;
const COLUMNS = ['name', 'role', 'covers', 'contact', 'note', 'items'];

const loadVendors = async (db, userId) => (await db.query(`SELECT id, ${COLUMNS.join(', ')} FROM mi_vendors WHERE user_id = $1 ORDER BY lower(name)`, [userId])).rows;

function addVendorRoutes(router, { yearAgo, pool, uid, safely, tx, event, hand, position, readSettings, loadModels, insertModel, organisation, sealOf, MAX_MODELS, Refused }) {
  const view = async (userId) => {
    const today = logic.todayIST(), saved = await readSettings(pool, userId), settings = judgedBy(saved, await policyNow(pool, userId, saved));
    const vendors = VN.vendorList(await loadVendors(pool, userId), await loadModels(pool, userId, settings, today), settings, today);
    return { today, vendors, roles: VN.ROLES, statuses: VN.STATUS, items: VN.ITEMS.map(({ question: _q, ...i }) => i), limit: settings.limits.oneVendor };
  };

  /** The values that were sent, checked. Items are merged one by one, so two people can fill in different ones. */
  const read = (b, before) => {
    const set = {};
    for (const [k, label, max, o] of [['name', 'The name', 200, { required: true }], ['contact', 'The contact', 300, {}], ['note', 'The note', 4000, { long: true }]]) {
      if (b[k] === undefined && before) continue;
      const t = V.text(b[k], label, max, o);
      if (t.error) throw new Refused(400, t.error, { field: k });
      set[k] = t.value;
    }
    if (b.role !== undefined || !before) {
      if (!VN.ROLES.includes(b.role || VN.ROLES[0])) throw new Refused(400, 'Choose what this company is from the list.', { field: 'role' });
      set.role = b.role || VN.ROLES[0];
    }
    if (b.covers !== undefined) {
      if (!Array.isArray(b.covers) || b.covers.length > 50 || b.covers.some((c) => typeof c !== 'string' || !c.trim() || c.length > 300)) throw new Refused(400, 'Choose the names to join from the list.', { field: 'covers' });
      set.covers = [...new Set(b.covers.map(VN.low))].sort();
    } else if (!before) set.covers = [VN.low(set.name)];
    if (b.items !== undefined) {
      if (!b.items || typeof b.items !== 'object' || Array.isArray(b.items)) throw new Refused(400, 'Send the items by name.');
      const items = { ...(before?.items || {}) };
      for (const [k, v] of Object.entries(b.items)) {
        const it = VN.ITEMS.find((i) => i.key === k);
        if (!it) throw new Refused(400, 'This item is not on the list.');
        if (!VN.STATUS.includes(v?.status)) throw new Refused(400, `${it.name}: choose a status from the list.`, { field: k });
        if (v.status === 'Not asked') { delete items[k]; continue; }
        const on = V.isoDate(v.on), note = V.text(v.note, 'The note', 1000, { long: true });
        if (!on || on > logic.todayIST()) throw new Refused(400, `${it.name}: give the date, today or earlier.`, { field: k });
        if (note.error) throw new Refused(400, note.error, { field: k });
        items[k] = { status: v.status, on, note: note.value };
      }
      set.items = items;
    }
    return set;
  };
  /** One way of writing a name belongs to one company only. */
  const free = async (db, userId, set, id) => {
    const others = (await loadVendors(db, userId)).filter((v) => v.id !== id);
    if (set.name && others.some((v) => VN.low(v.name) === VN.low(set.name))) throw new Refused(409, 'There is already a record with that name.', { field: 'name' });
    const taken = set.covers && others.find((v) => v.covers.some((c) => set.covers.includes(c)));
    if (taken) throw new Refused(409, `One of these names already belongs to ${taken.name}.`, { field: 'covers' });
    return others;
  };
  const one = async (db, userId, id) => {
    const r = UUID.test(id) && (await db.query(`SELECT id, ${COLUMNS.join(', ')} FROM mi_vendors WHERE id = $1 AND user_id = $2 FOR UPDATE`, [id, userId])).rows[0];
    if (!r) throw new Refused(404, 'Vendor not found.');
    return r;
  };

  router.get('/vendors', safely(async (req, res) => { res.json(await view(uid(req))); }));

  router.post('/vendors', safely(async (req, res) => {
    const userId = uid(req), set = read(req.body || {}, null);
    const id = await tx(async (db) => {
      await db.query('SELECT mi_ledger_lock($1)', [userId]);
      if ((await free(db, userId, set, null)).length >= MAX_VENDORS) throw new Refused(400, `Up to ${MAX_VENDORS} vendors can be kept.`);
      const r = await db.query(`INSERT INTO mi_vendors (user_id, name, role, covers, contact, note, items) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`, [userId, set.name, set.role, set.covers, set.contact, set.note, JSON.stringify(set.items || {})]);
      await event(db, userId, req, 'vendor', null, { vendor_id: r.rows[0].id, name: set.name, did: 'added', now: set });
      return r.rows[0].id;
    });
    res.status(201).json({ ...(await view(userId)), id });
  }));

  router.patch('/vendors/:id', safely(async (req, res) => {
    const userId = uid(req);
    await tx(async (db) => {
      await db.query('SELECT mi_ledger_lock($1)', [userId]);
      const before = await one(db, userId, req.params.id), set = read(req.body || {}, before);
      await free(db, userId, set, before.id);
      const keys = Object.keys(set).filter((k) => JSON.stringify(before[k] ?? null) !== JSON.stringify(set[k] ?? null));
      if (!keys.length) return;
      await db.query(`UPDATE mi_vendors SET ${keys.map((k, i) => `${k} = $${i + 3}`).join(', ')}, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [before.id, userId, ...keys.map((k) => (k === 'items' ? JSON.stringify(set[k]) : set[k]))]);
      await event(db, userId, req, 'vendor', null, { vendor_id: before.id, name: set.name || before.name, did: 'changed', changes: Object.fromEntries(keys.map((k) => [k, [before[k] ?? null, set[k] ?? null]])) });
    });
    res.json(await view(userId));
  }));

  router.delete('/vendors/:id', safely(async (req, res) => {
    const userId = uid(req);
    await tx(async (db) => {
      await db.query('SELECT mi_ledger_lock($1)', [userId]);
      const v = await one(db, userId, req.params.id);
      await db.query(`DELETE FROM mi_vendors WHERE id = $1 AND user_id = $2`, [v.id, userId]);
      await event(db, userId, req, 'vendor', null, { vendor_id: v.id, name: v.name, did: 'removed', was: v });
    });
    res.json(await view(userId));
  }));

  router.get('/vendors/:id/questions', safely(async (req, res) => {
    const userId = uid(req), { today, vendors } = await view(userId), vendor = vendors.find((v) => v.id && v.id === req.params.id);
    if (!vendor) throw new Refused(404, 'Vendor not found.');
    const file = VN.questionLetter({ company: await organisation(userId), vendor, today });
    res.set({ 'Content-Type': WORD, 'Content-Disposition': `attachment; filename="questions-for-${VN.low(vendor.name).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'vendor'}.docx"` });
    res.send(file);
  }));

  const names = async (db, userId) => new Set((await db.query(`SELECT lower(name) AS n FROM mi_models WHERE user_id = $1`, [userId])).rows.map((r) => r.n));
  router.get('/starter', safely(async (req, res) => {
    const have = await names(pool, uid(req));
    res.json({ list: LIST.map((s) => ({ ...s, have: have.has(s.name.toLowerCase()) })), sources: SOURCE, types: TYPES });
  }));

  router.post('/starter', safely(async (req, res) => {
    const userId = uid(req), picks = req.body?.picks;
    if (!Array.isArray(picks) || !picks.length || picks.length > LIST.length) throw new Refused(400, 'Choose at least one model.');
    const rows = picks.map((p) => {
      const s = LIST.find((x) => x.key === p?.key);
      if (!s) throw new Refused(400, 'This model is not on the list.');
      const v = V.modelFields({ model_ref: 'x', name: s.name, kind: s.kind, status: 'To confirm', business_area: s.area, intended_use: s.use, model_type: s.type || p.type || null, customer_facing: s.facing, source: p.source || null, vendor: p.vendor || null, owner: p.owner || null }, { partial: false });
      if (v.error) throw new Refused(400, `${s.name}: ${v.error}`, { field: v.field });
      return v.value;
    });
    if (new Set(rows.map((r) => r.name)).size !== rows.length) throw new Refused(400, 'A model was chosen twice.');
    const added = await tx(async (db) => {
      await db.query('SELECT mi_ledger_lock($1)', [userId]);
      const have = await names(db, userId), refs = new Set((await db.query(`SELECT lower(model_ref) AS r FROM mi_models WHERE user_id = $1`, [userId])).rows.map((r) => r.r));
      const fresh = rows.filter((r) => !have.has(r.name.toLowerCase()));
      if (refs.size + fresh.length > MAX_MODELS) throw new Refused(400, `The inventory holds up to ${MAX_MODELS} entries.`);
      let free = 1;
      for (const r of fresh) {
        do r.model_ref = `M-${String(free++).padStart(3, '0')}`; while (refs.has(r.model_ref.toLowerCase()));
        await event(db, userId, req, 'added', await insertModel(db, userId, r), { from: 'starting list' });
      }
      return fresh.length;
    });
    res.status(201).json({ added, already: rows.length - added });
  }));

  router.post('/partner-summary', safely(async (req, res) => {
    const userId = uid(req), { today, settings, models, summary, evidence } = await position(req);
    const last = (await pool.query(`SELECT f.snapshot, f.account_email, r.sent_email, to_char(f.created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS on FROM mi_review_finals f JOIN mi_reviews r ON r.id = f.review_id AND r.user_id = f.user_id WHERE f.user_id = $1 ORDER BY f.created_at DESC LIMIT 1`, [userId])).rows[0];
    const final = last ? { on: last.snapshot.on || last.on, counts: last.snapshot.counts, second: !!last.sent_email && last.sent_email !== last.account_email } : null;
    const usedFor = typeof req.body?.used_for === 'string' && req.body.used_for.trim() ? req.body.used_for.trim() : null;
    if (usedFor && !models.some((m) => forWhat(m).some((x) => x.toLowerCase() === usedFor.toLowerCase()))) throw new Refused(400, 'No model on the list is used for this. Write it in "Used for" on the page of each model.', { field: 'used_for' });
    const earlier = await yearAgo(userId, today);
    const pdf = await partnerSummary({ usedFor, earlier, organisation: await organisation(userId), today, models, summary, evidence, final, policy: await policyNow(pool, userId, settings), seal: await sealOf(pool, userId), demo: !!req.mi.demo });
    await hand(req, res, { kind: 'partner_summary', what: 'Model risk summary', file: `model-risk-summary-${today}.pdf`, type: 'application/pdf', bytes: pdf, detail: { entries: models.length, ...(usedFor && { used_for: usedFor }) } });
  }));
}

module.exports = { addVendorRoutes, loadVendors };

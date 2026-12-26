'use strict';
// lib/routes/modelWaiting.js — what waits for the person signed in, and the
// paper for the next meeting. Both only read the record. Mounted inside
// modelInventory.js.
//
//   GET    /waiting[?name=]   what this sign-in must decide or do, and what waits for others
//   GET    /waiting/count     how many, for the menu
//   POST   /waiting/paper     "Decisions for this meeting" (PDF)

const crypto = require('crypto');
const { waiting } = require('../domain/modelInventory/waiting');
const { meetingPaper } = require('../domain/modelInventory/waitingPaper');
const { trackedGaps } = require('../domain/modelInventory/evidence');
const logic = require('../domain/modelInventory/logic');
const { twoPeople } = require('./modelTeam');

function addWaitingRoutes(router, { pool, uid, email, safely, event, readSettings, loadModels, loadGaps, organisation }) {
  const factsOf = async (userId) => {
    const today = logic.todayIST(), settings = await readSettings(pool, userId), models = await loadModels(pool, userId, settings, today);
    const rows = await loadGaps(pool, userId), gaps = trackedGaps(rows, models, logic.summarise(models, settings), today);
    // The account that scored each model last, as the two-person rule reads it when someone approves the tier.
    const scored = await pool.query(`SELECT DISTINCT ON (model_id) model_id, account_email FROM mi_events WHERE user_id = $1 AND model_id IS NOT NULL
      AND (kind = 'scored' OR (kind = 'imported' AND (detail->'changes' IS NULL OR detail->'changes' ? 'scores'))) ORDER BY model_id, id DESC`, [userId]);
    const reviews = await pool.query(`SELECT id, company, lead, stage, sent_back, to_char(due_on, 'YYYY-MM-DD') AS due_on FROM mi_reviews WHERE user_id = $1 AND stage <> 'Final'`, [userId]);
    return { today, settings, models, gaps, scorers: new Map(scored.rows.map((r) => [r.model_id, r])), fullReviews: reviews.rows, twoPeople: await twoPeople(pool, userId), policy: gaps.find((g) => g.key === 'policy').policy };
  };
  const mine = async (req) => {
    const userId = uid(req), facts = await factsOf(userId), me = req.user.userId || req.user.id;
    const who = (await pool.query(`SELECT owner_name, (SELECT count(*)::int FROM mi_members WHERE user_id = $2) AS others FROM users WHERE id = $1`, [me, userId])).rows[0];
    // The name typed on this computer only decides what is listed first. What someone may do comes from the sign-in.
    const typed = typeof req.query.name === 'string' ? req.query.name.slice(0, 300) : null;
    return { today: facts.today, access: req.mi.access, two_people: facts.twoPeople, ...waiting(facts, { access: req.mi.access, email: email(req), names: [who?.owner_name, typed], alone: !who?.others }) };
  };

  router.get('/waiting', safely(async (req, res) => { res.json(await mine(req)); }));
  router.get('/waiting/count', safely(async (req, res) => { const { yours } = await mine(req); res.json({ count: yours.length, late: yours.filter((r) => r.late).length }); }));

  router.post('/waiting/paper', safely(async (req, res) => {
    const userId = uid(req), facts = await factsOf(userId);
    const pdf = await meetingPaper({ ...facts, organisation: await organisation(userId), preparedBy: email(req), demo: !!req.mi.demo });
    await event(pool, userId, req, 'meeting_paper', null, { sha256: crypto.createHash('sha256').update(pdf).digest('hex') });
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="decisions-for-the-meeting-${facts.today}.pdf"` });
    res.send(pdf);
  }));
}

module.exports = { addWaitingRoutes };

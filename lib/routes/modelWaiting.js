'use strict';
// lib/routes/modelWaiting.js — what waits for the person signed in, the paper
// for the next meeting, and what to do first. All of it only reads the record. Mounted inside
// modelInventory.js.
//
//   GET    /waiting[?name=]   what this sign-in must decide or do, and what waits for others
//   GET    /waiting/count     how many, for the menu
//   POST   /waiting/paper     "Decisions for this meeting" (PDF)
//   GET    /next-steps        what to do first, in order
//   POST   /where-we-stand    one page for the managing director (PDF)

const crypto = require('crypto');
const { waiting } = require('../domain/modelInventory/waiting');
const { steps, SHOWN } = require('../domain/modelInventory/nextSteps');
const { standingPaper } = require('../domain/modelInventory/standing');
const { meetingPaper, meeting } = require('../domain/modelInventory/waitingPaper');
const { trackedGaps } = require('../domain/modelInventory/evidence');
const logic = require('../domain/modelInventory/logic');
const { twoPeople } = require('./modelTeam');
const { loadScorers } = require('./modelProof');

function addWaitingRoutes(router, { pool, uid, email, safely, event, readSettings, loadModels, loadGaps, organisation }) {
  const factsOf = async (userId) => {
    const today = logic.todayIST(), settings = await readSettings(pool, userId), models = await loadModels(pool, userId, settings, today);
    const rows = await loadGaps(pool, userId), gaps = trackedGaps(rows, models, logic.summarise(models, settings), today);
    const reviews = await pool.query(`SELECT id, company, lead, stage, sent_back, to_char(due_on, 'YYYY-MM-DD') AS due_on FROM mi_reviews WHERE user_id = $1 AND stage <> 'Final'`, [userId]);
    return { today, settings, models, gaps, scorers: await loadScorers(pool, userId), settingsSaved: (await pool.query(`SELECT 1 FROM mi_settings WHERE user_id = $1`, [userId])).rowCount > 0, fullReviews: reviews.rows, twoPeople: await twoPeople(pool, userId), policy: gaps.find((g) => g.key === 'policy').policy };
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

  router.get('/next-steps', safely(async (req, res) => { const all = steps(await factsOf(uid(req))); res.json({ steps: all.slice(0, SHOWN), more: Math.max(0, all.length - SHOWN) }); }));
  router.post('/where-we-stand', safely(async (req, res) => {
    const userId = uid(req), f = await factsOf(userId);
    const pdf = await standingPaper({ ...f, summary: logic.summarise(f.models, f.settings), steps: steps(f), requests: ((x) => x.decide.length + x.exceptions.length)(meeting(f)), organisation: await organisation(userId), preparedBy: email(req), demo: !!req.mi.demo });
    await event(pool, userId, req, 'standing_paper', null, { sha256: crypto.createHash('sha256').update(pdf).digest('hex') });
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="where-we-stand-${f.today}.pdf"` });
    res.send(pdf);
  }));

  router.post('/waiting/paper', safely(async (req, res) => {
    const userId = uid(req), facts = await factsOf(userId);
    const pdf = await meetingPaper({ ...facts, organisation: await organisation(userId), preparedBy: email(req), demo: !!req.mi.demo });
    await event(pool, userId, req, 'meeting_paper', null, { sha256: crypto.createHash('sha256').update(pdf).digest('hex') });
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="decisions-for-the-meeting-${facts.today}.pdf"` });
    res.send(pdf);
  }));
}

module.exports = { addWaitingRoutes };

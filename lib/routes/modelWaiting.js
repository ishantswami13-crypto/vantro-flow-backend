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

const { waiting } = require('../domain/modelInventory/waiting');
const { steps, SHOWN } = require('../domain/modelInventory/nextSteps');
const { standingPaper } = require('../domain/modelInventory/standing');
const { meetingPaper, meeting } = require('../domain/modelInventory/waitingPaper');
const { trackedGaps } = require('../domain/modelInventory/evidence');
const { judgedRows } = require('../domain/modelInventory/policy');
const logic = require('../domain/modelInventory/logic');
const { twoPeople } = require('./modelTeam');
const { withLimits } = require('./modelPolicy');
const { loadScorers } = require('./modelProof');

function addWaitingRoutes(router, { pool, uid, email, safely, hand, readSettings, loadModels, loadGaps, organisation }) {
  const factsOf = async (userId) => {
    const today = logic.todayIST(), settings = await readSettings(pool, userId), models = await loadModels(pool, userId, settings, today);
    const rows = await loadGaps(pool, userId), summary = await withLimits(pool, userId, logic.summarise(models, judgedRows(settings, rows)), today), gaps = trackedGaps(rows, models, summary, today);
    const reviews = await pool.query(`SELECT id, company, lead, stage, sent_back, to_char(due_on, 'YYYY-MM-DD') AS due_on FROM mi_reviews WHERE user_id = $1 AND stage <> 'Final'`, [userId]);
    // What an Editor's list says and only an Approver may change. Nobody else would see it before opening the model.
    const fromLists = (await pool.query(`SELECT s.model_id, s.payload, s.source, s.made_by, s.created_at FROM mi_suggestions s WHERE s.user_id = $1 AND s.kind = 'field' AND s.source->>'list' = 'true'
      AND NOT EXISTS (SELECT 1 FROM mi_suggestion_decisions d WHERE d.suggestion_id = s.id) ORDER BY s.created_at, s.id`, [userId])).rows;
    const problems = (await pool.query(`SELECT id, model_id, what, reported_by, account_email, created_at FROM mi_problems WHERE user_id = $1 AND outcome IS NULL ORDER BY created_at LIMIT 500`, [userId])).rows;
    return { problems, fromLists, limits: summary.limits, today, settings, models, gaps, scorers: await loadScorers(pool, userId), settingsSaved: (await pool.query(`SELECT 1 FROM mi_settings WHERE user_id = $1`, [userId])).rowCount > 0, fullReviews: reviews.rows, twoPeople: await twoPeople(pool, userId), policy: gaps.find((g) => g.key === 'policy').policy };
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
    const pdf = await standingPaper({ ...f, summary: logic.summarise(f.models, judgedRows(f.settings, f.gaps)), steps: steps(f), requests: ((x) => x.decide.length + x.exceptions.length)(meeting(f)), organisation: await organisation(userId), preparedBy: email(req), demo: !!req.mi.demo });
    await hand(req, res, { kind: 'standing_paper', what: 'Where we stand', file: `where-we-stand-${f.today}.pdf`, type: 'application/pdf', bytes: pdf });
  }));

  router.post('/waiting/paper', safely(async (req, res) => {
    const userId = uid(req), facts = await factsOf(userId);
    const pdf = await meetingPaper({ ...facts, organisation: await organisation(userId), preparedBy: email(req), demo: !!req.mi.demo });
    await hand(req, res, { kind: 'meeting_paper', what: 'Decisions for the meeting', file: `decisions-for-the-meeting-${facts.today}.pdf`, type: 'application/pdf', bytes: pdf });
  }));
}

module.exports = { addWaitingRoutes };

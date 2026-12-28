'use strict';
// lib/routes/modelLimits.js — "is this a model?", the limits of an AI agent on
// one page, and the words for a refusal. Mounted inside modelInventory.js, so
// the feature flag, the sign-in and the team rules (access.js) already apply.
// The limits and the list of reasons are saved as claims in modelProof.js.
//
//   POST   /kind-suggestion            what the answers point to, and why; saves nothing
//   POST   /models/:id/kind-checks     the answers and what a person chose; sets the two fields of the record
//   POST   /models/:id/agent-card      what this agent may do (PDF)
//   POST   /models/:id/refusal-words   the text of a refusal letter from a customer's reason codes; saves nothing

const K = require('../domain/modelInventory/kindCheck');
const { letter } = require('../domain/modelInventory/reasonCodes');
const { agentCard } = require('../domain/modelInventory/agentCard');
const { staffPage } = require('../domain/modelInventory/staffPage');
const { todayIST, actsAlone } = require('../domain/modelInventory/logic');
const { olderVersion } = require('../domain/modelInventory/proof');

/** One line that is never changed: the questions, the answers, and who chose what. */
async function saveKindCheck(db, userId, account, modelId, v) {
  await db.query(`INSERT INTO mi_kind_checks (user_id, model_id, answers, suggested, chosen, reason, decided_by, account_email) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [userId, modelId, JSON.stringify(v.answers), v.suggested, v.chosen, v.reason, v.decided_by, account]);
}

function addLimitRoutes(router, { pool, uid, email, safely, tx, locked, detail, event, hand, updateModel, organisation, sealOf, Refused }) {
  const valid = (r) => { if (r.error) throw new Refused(400, r.error, { field: r.field }); return r.value; };

  router.post('/kind-suggestion', safely(async (req, res) => { res.json(K.suggest(valid(K.readAnswers(req.body?.answers)))); }));

  router.post('/models/:id/kind-checks', safely(async (req, res) => {
    const userId = uid(req), v = valid(K.kindCheck(req.body || {}));
    await tx(async (db) => {
      const m = await locked(db, userId, req.params.id);
      if (m.builtin && v.chosen === 'Rule') throw new Refused(400, "This is Halvor's own AI, so it is not a fixed rule.", { field: 'chosen' });
      // First the record, so that its rules about live models can still refuse this.
      const changes = await updateModel(db, userId, m, { kind: v.chosen, kind_reason: v.reason }, { access: req.mi.access, account: email(req) });
      await saveKindCheck(db, userId, email(req), m.id, v);
      await event(db, userId, req, 'kind_check', m, { by: v.decided_by, suggested: v.suggested, chosen: v.chosen, why: v.reason, changes });
    });
    res.status(201).json(await detail(userId, req.params.id));
  }));

  router.post('/models/:id/agent-card', safely(async (req, res) => {
    const userId = uid(req), { model } = await detail(userId, req.params.id), today = todayIST();
    if (!model.claims.agent || !actsAlone(model)) throw new Refused(409, actsAlone(model) ? 'Write down what the agent may do first.' : 'The record does not say that this is an AI agent.');
    const pdf = await agentCard({ organisation: await organisation(userId), preparedBy: email(req), demo: !!req.mi.demo, today, model, seal: await sealOf(pool, userId) });
    await hand(req, res, { kind: 'agent_card', model, what: 'Limits of an AI agent', file: `agent-limits-${model.model_ref.replace(/[^\w.-]+/g, '-')}-${today}.pdf`, type: 'application/pdf', bytes: pdf });
  }));

  router.post('/models/:id/staff-page', safely(async (req, res) => {
    const userId = uid(req), { model } = await detail(userId, req.params.id), today = todayIST();
    if (model.status === 'Decommissioned') throw new Refused(409, 'This model is no longer in use.');
    const pdf = await staffPage({ organisation: await organisation(userId), preparedBy: email(req), demo: !!req.mi.demo, today, model, seal: await sealOf(pool, userId) });
    await hand(req, res, { kind: 'staff_page', model, what: 'Page for the people who use it', file: `for-users-${model.model_ref.replace(/[^\w.-]+/g, '-')}-${today}.pdf`, type: 'application/pdf', bytes: pdf });
  }));

  router.post('/models/:id/refusal-words', safely(async (req, res) => {
    const userId = uid(req), { model } = await detail(userId, req.params.id), c = model.claims.reasons;
    if (!c) throw new Refused(409, 'Write down the list of reasons first.');
    const stale = olderVersion(model, 'reasons');
    if (stale) throw new Refused(409, `These reasons were written for version ${stale}, and version ${model.version} is in use. Check the list against the new version and save it again. Then the letter can use it.`, { code: 'OLD_REASONS' });
    const r = letter(c.detail.codes, String(req.body?.codes ?? '').slice(0, 1000), await organisation(userId), c.detail);
    if (r.error) throw new Refused(400, r.error, { field: 'codes' });
    res.json(r);
  }));
}

module.exports = { addLimitRoutes, saveKindCheck };

'use strict';
// lib/routes/modelInventory.js — model inventory for regulated lenders.
//
//   GET    /api/model-inventory                          every model with tier, missing fields and points to fix, plus totals
//   GET    /api/model-inventory/status                   { enabled, ready } for the menu
//   POST   /api/model-inventory/models                   add a model
//   GET    /api/model-inventory/models/:id               one model with decisions, switch-off tests and history
//   PATCH  /api/model-inventory/models/:id               change fields
//   DELETE /api/model-inventory/models/:id               only an entry with no decisions or tests (added by mistake)
//   PUT    /api/model-inventory/models/:id/scores        score the eleven points
//   POST   /api/model-inventory/models/:id/tier-decision approve or change the tier (who and why)
//   POST   /api/model-inventory/models/:id/switch-tests  record a switch-off test
//   POST   /api/model-inventory/models/:id/switch        switch off, confirm that it stopped, or switch on again (who and why)
//   POST   /api/model-inventory/models/:id/paper         the approval paper for this model (PDF)
//   POST   /api/model-inventory/models/:id/document      the model document, filled in from the record (Word)
//   PUT    /api/model-inventory/models/:id/gateway       send this model's calls through Halvor; gives the key once
//   DELETE /api/model-inventory/models/:id/gateway       stop routing (its calls through Halvor are then refused)
//   GET    /api/model-inventory/reviews                  every review with its due date, and those never done
//   GET    /api/model-inventory/as-of?date=[&file=xlsx]  the inventory as it was recorded on a past date
//   GET    /api/model-inventory/compare?from=&to=[&file=pdf]  what changed between two past dates
//   GET    /api/model-inventory/gaps                     the RBI gap tracker
//   PATCH  /api/model-inventory/gaps/:key                status, owner, due date, evidence
//   PUT    /api/model-inventory/settings                 weights, cut-offs, months, limits
//   GET    /api/model-inventory/template                 the blank workbook
//   POST   /api/model-inventory/import[?apply=1]         read a workbook; saves only with apply=1
//   Receipts of saved imports, and joining the names of one person: modelImports.js
//   One change, or one decision, for many models at once: modelBulk.js
//   Proof files, the detail behind each yes and approval to go live: modelProof.js
//   "Is this a model?", the limits of an AI agent on one page and the words for a refusal: modelLimits.js
//   RBI points for each model, the switch-off plan and timed drills: modelDrills.js
//   What waits for the person signed in, and the paper for the next meeting: modelWaiting.js
//   The policy the Board approved, against the settings of today: modelPolicy.js
//   Someone is leaving, and the sign-off of who has access: modelPeople.js
//   Vendors, the list to start from and the summary for partners: modelVendors.js
//   Score replay, weak spots, the same cases again and provisions: modelDeep.js
//   POST   /api/model-inventory/report                   the Board report (PDF)
//
// Off unless FEATURE_MODEL_INVENTORY_ENABLED=true. Needs migrations 080 to 089, 100 to 106 and 110 to 115. The
// tenant comes from the verified sign-in and its team membership only, and every
// statement is scoped by user_id. What each person may do is in access.js. AI
// only suggests (modelLifecycle.js, modelTeam.js): people score and approve.

const crypto = require('crypto');
const fs = require('fs/promises');
const path = require('path');
const express = require('express');
const multer = require('multer');
const { guardRouter } = require('./guardAsync');
const C = require('../domain/modelInventory/catalog');
const V = require('../domain/modelInventory/validate');
const logic = require('../domain/modelInventory/logic');
const { readWorkbook } = require('../domain/modelInventory/importWorkbook');
const { receipt } = require('../domain/modelInventory/importReceipt');
const { review, answer } = require('../domain/modelInventory/importGuess');
const { alike, lookLike } = require('../domain/modelInventory/nearName');
const { sameColumns, withHeads } = require('../domain/modelInventory/ownList');
const { sameNames } = require('../domain/modelInventory/sameNames');
const { addImportRoutes } = require('./modelImports');
const { boardReport } = require('../domain/modelInventory/report');
const { modelDocument } = require('../domain/modelInventory/modelDocument');
const { KINDS: INCIDENT_KINDS, LOSS_TYPES, REPLIES, RULINGS } = require('../domain/modelInventory/incidents');
const { workByPerson } = require('../domain/modelInventory/work');
const { handedTo } = require('./modelHanded');
const { committeePaper } = require('../domain/modelInventory/committeePaper');
const { compare, compareReport } = require('../domain/modelInventory/compare');
const { asOfWorkbook } = require('../domain/modelInventory/exportAsOf');
const G = require('../domain/modelInventory/gateway');
const LC = require('../domain/modelInventory/lifecycle');
const { allows } = require('../domain/modelInventory/access');
const { addLifecycleRoutes, aiState } = require('./modelLifecycle');
const { TESTS: DEEP_TESTS } = require('../domain/modelInventory/deep');
const { addSignedRoutes, withDaily } = require('./modelSigned');
const { addTeamRoutes, teamGate, twoPeople, openSuggestions, forTier, sealOf } = require('./modelTeam');
const { addPeopleRoutes } = require('./modelPeople');
const { longJobs } = require('../http/longJob');
const { addDeepRoutes } = require('./modelDeep');
const { addDemoRoutes } = require('./modelDemo');
const { addReviewRoutes } = require('./modelReview');
const { addHandoverRoutes } = require('./modelHandover');
const { aliases, refusals, vendorList, low } = require('../domain/modelInventory/vendors');
const { day } = require('../domain/modelInventory/pdfKit');

const RANK = { Low: 1, Medium: 2, High: 3 };
const { addVendorRoutes, loadVendors } = require('./modelVendors');
const { addDrillRoutes } = require('./modelDrills');
const { addLimitRoutes, saveKindCheck } = require('./modelLimits');
const { among } = require('../domain/modelInventory/scorers');
const { QUESTIONS, kindCheck } = require('../domain/modelInventory/kindCheck');
const { addProofRoutes, loadBehind, loadGoLive, loadScorers, loadDrills, gapFiles, goLiveLine } = require('./modelProof');
const { addBulkRoutes } = require('./modelBulk');
const { otherRules } = require('../domain/modelInventory/points');
const { planFor, planWord } = require('../domain/modelInventory/validationPlan');
const { easier, settingsDiff } = require('../domain/modelInventory/inspector');
const { since, meetings, sinceReport } = require('../domain/modelInventory/sinceLast');
const { addPolicyRoutes, policyNow, loadPolicies, withLimits, loadLimitDecisions } = require('./modelPolicy');
const { judgedBy, judgedRows } = require('../domain/modelInventory/policy');
const { addWaitingRoutes } = require('./modelWaiting');
const { newestClaims, contractSays, EXPLAIN, openIfLive, beforeLive, behind, canRefuse } = require('../domain/modelInventory/proof');
const { evidence, trackedGaps } = require('../domain/modelInventory/evidence');
const { asksFor, pointsOf } = require('../domain/modelInventory/points');
const { loadInspector } = require('./modelInspector');
const { addBackupRoutes } = require('./modelBackups');
const { historyWorkbook } = require('../domain/modelInventory/historyBook');
const { exhibits, label: exhibitLabel, indexSheet } = require('../domain/modelInventory/evidencePack');
const { clean: cleanName } = require('../domain/modelInventory/handover');
const { zip } = require('../domain/modelInventory/docx');
const { evidenceReport } = require('../domain/modelInventory/evidenceReport');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const WORD_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const TEMPLATE = path.join(__dirname, '..', 'domain', 'modelInventory', 'model-inventory-template.xlsx');
const MAX_MODELS = 5000;
// Whose inventory it is. teamGate sets it from the verified sign-in, never from the request.
const uid = (req) => req.mi?.tenant || null;
const email = (req) => (typeof req.user?.email === 'string' ? req.user.email.slice(0, 320) : null);
const KEYS = C.FIELDS.map((f) => f.key);
const DATES = new Set([...C.FIELDS.filter((f) => f.type === 'date').map((f) => f.key), 'scored_on']);
const SELECT_MODEL = ['id', ...[...KEYS, 'scored_on'].map((k) => (DATES.has(k) ? `to_char(${k}, 'YYYY-MM-DD') AS ${k}` : k)), 'scores', 'scored_by', 'score_note', 'builtin', 'created_at', 'updated_at'].join(', ');
const SELECT_DECISION = `id::text, model_id, action, scores, score, calc_tier, tier_before, tier_after, reason, decided_by, to_char(decided_on, 'YYYY-MM-DD') AS decided_on, account_email, about, created_at`;

class Refused extends Error { constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; } }

/** M-2 comes before M-10. */
const byRef = (a, b) => a.model_ref.localeCompare(b.model_ref, 'en', { numeric: true, sensitivity: 'base' });
/** Whether somebody saved the settings here. Until then they are only Halvor's starting values. */
const settingsSaved = async (db, userId) => (await db.query(`SELECT 1 FROM mi_settings WHERE user_id = $1`, [userId])).rowCount > 0;

async function readSettings(db, userId) {
  const r = await db.query(`SELECT settings FROM mi_settings WHERE user_id = $1`, [userId]);
  const checked = r.rowCount ? V.stored(r.rows[0].settings) : null;
  return checked && checked.value ? checked.value : C.DEFAULT_SETTINGS;
}

/** The state of each switched-off model, from its lines in time order. A model that is on is not in the map. */
function switchStates(rows) {
  const by = new Map();
  for (const r of rows) {
    if (r.action === 'off') by.set(r.model_id, { on: r.on, at: r.created_at, by: r.decided_by, account: r.account_email, reason: r.reason, drill: r.drill, confirmed: null });
    else if (r.action === 'confirmed' && by.has(r.model_id)) by.get(r.model_id).confirmed = { on: r.on, by: r.decided_by, account: r.account_email };
    else if (r.action === 'on') by.delete(r.model_id);
  }
  return by;
}
const SELECT_SWITCH = `model_id, action, drill, decided_by, account_email, reason, to_char(created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS on, created_at`;

/** Each incident as one row, with its steps in time order. `kept` says which steps count. */
const INCIDENTS = (kept) => `SELECT 'mi_incidents' AS kind, t.model_id, to_jsonb(t) || jsonb_build_object('steps', COALESCE((SELECT jsonb_agg(to_jsonb(s) - 'user_id' ORDER BY s.id) FROM mi_incident_steps s WHERE s.incident_id = t.id AND s.user_id = t.user_id AND ${kept === 'TRUE' ? kept : `s.${kept}`}), '[]'::jsonb)) AS row_data FROM mi_incidents t WHERE t.user_id = $1`;

// Who closed a finding, decided a change or recorded a report is kept in the
// history with the account it came from. The typed name alone proves nothing.
const ACCOUNTS = [['finding_status', 'finding_id', 'findings', 'closed_account'], ['change', 'change_id', 'changes', 'decided_account'], ['reported', 'validation_id', 'validations', 'reported_account']];
async function addAccounts(db, life, args, where) {
  if (!life.size) return life;
  const r = await db.query(`SELECT DISTINCT ON (kind, COALESCE(detail->>'finding_id', detail->>'change_id', detail->>'validation_id')) kind, model_id, detail, account_email, created_at FROM mi_events
    WHERE user_id = $1 AND (kind = 'reported' OR (kind = 'finding_status' AND detail->>'now' <> 'Open') OR (kind = 'change' AND detail->>'step' IN ('Approved', 'Refused', 'Dropped')))${where}
    ORDER BY kind, COALESCE(detail->>'finding_id', detail->>'change_id', detail->>'validation_id'), id DESC`, args);
  for (const e of r.rows) {
    const [, key, list, as] = ACCOUNTS.find(([k]) => k === e.kind), row = life.get(e.model_id)?.[list].find((x) => x.id === e.detail[key]);
    if (!row) continue;
    row[as] = e.account_email;
    if (e.kind === 'reported') row.reported_at = e.created_at;
  }
  return life;
}

/**
 * The tier the lender's own list gave each model: the last one an import brought.
 * It is read from the import's line in the history, so it needs no field of its
 * own, sits in the chain, and can never pass for a tier that was scored or approved.
 */
const loadClaimed = async (db, args, where) => new Map((await db.query(`SELECT DISTINCT ON (model_id) model_id, detail->>'claimed_tier' AS tier FROM mi_events WHERE user_id = $1 AND kind = 'imported' AND detail ? 'claimed_tier'${where} ORDER BY model_id, id DESC`, args)).rows.map((r) => [r.model_id, r.tier]));

/** The day on which the version in use took the place of another one. */
const loadVersions = async (db, args, where) => new Map((await db.query(`SELECT DISTINCT ON (model_id) model_id, to_char(created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS on FROM
  (SELECT model_id, id, created_at, row_data->>'version' AS now, lag(row_data->>'version') OVER (PARTITION BY model_id ORDER BY id) AS was FROM mi_model_versions WHERE user_id = $1${where}) v
  WHERE was <> '' AND now <> '' AND now <> was ORDER BY model_id, id DESC`, args)).rows.map((r) => [r.model_id, r.on]));
/** What the live models that take input from a retired one must know, for one model or for all. */
const loadFed = async (db, args) => logic.fedByRetired((await db.query(`SELECT id, model_ref, name, status, kind, inputs_from FROM mi_models WHERE user_id = $1`, args.slice(0, 1))).rows);
const LAST_TEST = `SELECT DISTINCT ON (model_id) model_id, result, stopped, nothing_calls, fallback_worked, to_char(tested_on, 'YYYY-MM-DD') AS on FROM mi_switch_tests`;
async function loadModels(db, userId, settings, today, onlyId = null) {
  const args = onlyId ? [userId, onlyId] : [userId];
  const one = (col) => (onlyId ? ` AND ${col} = $2` : '');
  const m = await db.query(`SELECT ${SELECT_MODEL} FROM mi_models WHERE user_id = $1${one('id')} ORDER BY lower(model_ref)`, args);
  m.rows.sort(byRef);
  const d = await db.query(`SELECT DISTINCT ON (model_id) ${SELECT_DECISION} FROM mi_tier_decisions WHERE user_id = $1${one('model_id')} ORDER BY model_id, mi_tier_decisions.id DESC`, args);
  const t = await db.query(`SELECT model_id, to_char(max(tested_on), 'YYYY-MM-DD') AS on FROM mi_switch_tests WHERE user_id = $1${one('model_id')} AND result = 'Pass' GROUP BY model_id`, args);
  const lt = await db.query(`${LAST_TEST} WHERE user_id = $1${one('model_id')} ORDER BY model_id, mi_switch_tests.tested_on DESC, id DESC`, args);
  const s = await db.query(`SELECT ${SELECT_SWITCH} FROM mi_switch_actions WHERE user_id = $1${one('model_id')} ORDER BY mi_switch_actions.id`, args);
  const l = await db.query(['validations', 'findings', 'changes', 'checks', 'fairness', 'challenges', 'overrides'].map((x) => `SELECT 'mi_${x}' AS kind, model_id, to_jsonb(t) AS row_data FROM mi_${x} t WHERE user_id = $1${one('model_id')}`).join(' UNION ALL ') + ` UNION ALL ${INCIDENTS('TRUE')}${one('t.model_id')}`, args);
  const sellers = (await db.query(`SELECT name, covers, items FROM mi_vendors WHERE user_id = $1`, [userId])).rows, of = aliases(sellers), shut = refusals(sellers);
  const proof = await loadBehind(db, userId, onlyId), going = await loadGoLive(db, args, one('model_id')), claimed = await loadClaimed(db, args, one('model_id')), since = await loadVersions(db, args, one('model_id')), fed = await loadFed(db, args);
  const dec = new Map(d.rows.map((r) => [r.model_id, r])), pass = new Map(t.rows.map((r) => [r.model_id, r.on])), tried = new Map(lt.rows.map(({ model_id, ...r }) => [model_id, r])), off = switchStates(s.rows), life = await addAccounts(db, LC.group(l.rows), args, one('model_id'));
  // Who reported it is history. Who follows it up now is the last handover of it.
  const handed = await handedTo(db, userId);
  if (handed.size) for (const x of life.values()) for (const y of [...x.incidents, ...x.changes]) if (handed.has(y.id)) y.followed_by = handed.get(y.id);
  return m.rows.map((r) => ({ ...r, vendor_refused: shut.get(low(r.vendor)) || [], ...contractSays({ claims: proof.get(r.id)?.claims }) })).map((row) => ({ ...row, claimed_tier: claimed.get(row.id) || null, ...proof.get(row.id), go_live: going.get(row.id), provider: of.get(low(row.vendor)) || null, life: life.get(row.id) || LC.empty(), version_since: since.get(row.id) || null, fed_by_retired: fed.get(row.id) || [], ...logic.computeModel({ ...row, claims: proof.get(row.id)?.claims, version_since: since.get(row.id) || null, fed_by_retired: fed.get(row.id) }, { goLive: going.get(row.id), life: life.get(row.id) || LC.empty(), decision: dec.get(row.id) || null, lastPass: pass.get(row.id) || null, lastTest: tried.get(row.id) || null, switched: off.get(row.id) || null, settings, today }) }));
}

/** Everything as it had been recorded by the end of `date`, India time. */
async function loadAsOf(db, userId, date) {
  const before = `created_at < (($2::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')`;
  const args = [userId, date];
  const v = await db.query(`SELECT DISTINCT ON (model_id) model_id, deleted, row_data FROM mi_model_versions WHERE user_id = $1 AND ${before} ORDER BY model_id, id DESC`, args);
  const d = await db.query(`SELECT ${SELECT_DECISION} FROM mi_tier_decisions WHERE user_id = $1 AND ${before} ORDER BY mi_tier_decisions.id`, args);
  const t = await db.query(`SELECT model_id, to_char(max(tested_on), 'YYYY-MM-DD') AS on FROM mi_switch_tests WHERE user_id = $1 AND ${before} AND result = 'Pass' GROUP BY model_id`, args);
  const lt = await db.query(`${LAST_TEST} WHERE user_id = $1 AND ${before} ORDER BY model_id, mi_switch_tests.tested_on DESC, id DESC`, args);
  const s = await db.query(`SELECT ${SELECT_SWITCH} FROM mi_switch_actions WHERE user_id = $1 AND ${before} ORDER BY mi_switch_actions.id`, args);
  // Settings then: what the last change by that date set, or what the first change after it replaced.
  const was = await db.query(`SELECT detail->'after' AS s FROM mi_events WHERE user_id = $1 AND kind = 'settings' AND ${before} ORDER BY id DESC LIMIT 1`, args);
  const next = was.rowCount ? was : await db.query(`SELECT detail->'before' AS s FROM mi_events WHERE user_id = $1 AND kind = 'settings' ORDER BY id LIMIT 1`, [userId]);
  const settings = (next.rowCount && V.stored(next.rows[0].s).value) || C.DEFAULT_SETTINGS;
  const first = await db.query(`SELECT to_char(min(created_at) AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS on FROM mi_model_versions WHERE user_id = $1`, [userId]);
  const l = await db.query(`(SELECT DISTINCT ON (row_id) kind, model_id, row_data FROM mi_lifecycle_versions WHERE user_id = $1 AND ${before} ORDER BY row_id, id DESC)
    UNION ALL SELECT 'mi_fairness', model_id, to_jsonb(t) FROM mi_fairness t WHERE user_id = $1 AND ${before}
    UNION ALL SELECT 'mi_challenges', model_id, to_jsonb(t) FROM mi_challenges t WHERE user_id = $1 AND ${before}
    UNION ALL SELECT 'mi_overrides', model_id, to_jsonb(t) FROM mi_overrides t WHERE user_id = $1 AND ${before}
    UNION ALL ${INCIDENTS(before)} AND t.${before}`, args);
  const dec = new Map(d.rows.map((r) => [r.model_id, r])), pass = new Map(t.rows.map((r) => [r.model_id, r.on])), tried = new Map(lt.rows.map(({ model_id, ...r }) => [model_id, r])), off = switchStates(s.rows), life = await addAccounts(db, LC.group(l.rows), args, ` AND ${before}`), going = await loadGoLive(db, args, ` AND ${before}`), claimed = await loadClaimed(db, args, ` AND ${before}`), changed = await loadVersions(db, args, ` AND ${before}`), fed = logic.fedByRetired(v.rows.filter((r) => !r.deleted).map((r) => r.row_data)), said = new Map();
  for (const [id, claims] of newestClaims((await db.query(`SELECT model_id, claim, detail, said_by, account_email, model_version, created_at FROM mi_claims WHERE user_id = $1 AND ${before} ORDER BY id`, args)).rows)) said.set(id, claims);
  const models = v.rows.filter((r) => !r.deleted).map(({ row_data: { user_id: _user, ...r } }) => ({ ...r, ...contractSays({ claims: said.get(r.id) }) })).map((row) => ({ ...row, claimed_tier: claimed.get(row.id) || null, go_live: going.get(row.id), life: life.get(row.id) || LC.empty(), claims: said.get(row.id) || {}, ...logic.computeModel({ ...row, claims: said.get(row.id), version_since: changed.get(row.id) || null, fed_by_retired: fed.get(row.id) }, { goLive: going.get(row.id), life: life.get(row.id) || LC.empty(), decision: dec.get(row.id) || null, lastPass: pass.get(row.id) || null, lastTest: tried.get(row.id) || null, switched: off.get(row.id) || null, settings, today: date }) }))
    .sort(byRef);
  const named = new Map(models.map((m) => [m.id, m]));
  const decisions = d.rows.filter((r) => named.has(r.model_id)).map((r) => ({ ...r, name: named.get(r.model_id).name, model_ref: named.get(r.model_id).model_ref }));
  return { models, settings, decisions, first: first.rows[0].on };
}

/** What only the Excel file of a day shows: every step of going live, and every switch-off test. */
async function linesAsOf(db, userId, date, models) {
  const before = `created_at < (($2::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')`, named = new Map(models.map((m) => [m.id, { model_ref: m.model_ref, name: m.name }]));
  const of = (r) => r.rows.filter((x) => named.has(x.model_id)).map((x) => ({ ...x, ...named.get(x.model_id) }));
  return {
    approvals: of(await db.query(`SELECT model_id, step, to_status, to_char(ends_on, 'YYYY-MM-DD') AS ends_on, reason, done_by, still_open, account_email, to_char(created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS on FROM mi_go_live WHERE user_id = $1 AND ${before} ORDER BY id`, [userId, date])),
    switchOffs: of(await db.query(`SELECT model_id, action, drill, decided_by, reason, account_email, to_char(created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS on, to_char(created_at AT TIME ZONE 'Asia/Kolkata', 'HH24:MI') AS at FROM mi_switch_actions WHERE user_id = $1 AND ${before} ORDER BY id`, [userId, date])),
    requirements: await notesAsOf(db, userId, date),
    limitDecisions: await loadLimitDecisions(db, userId, date),
    switchTests: of(await db.query(`SELECT model_id, to_char(tested_on, 'YYYY-MM-DD') AS tested_on, how, stopped, nothing_calls, fallback_worked, minutes_to_stop::float AS minutes_to_stop, tested_by, result, notes FROM mi_switch_tests WHERE user_id = $1 AND ${before} ORDER BY mi_switch_tests.tested_on, id`, [userId, date])),
  };
}

/** What people had written for each RBI requirement by the end of a day: today's words, with every later change taken back. */
async function notesAsOf(db, userId, date) {
  const now = new Map((await db.query(`SELECT gap_key, status, owner, to_char(due_on, 'YYYY-MM-DD') AS due_on, missing, evidence FROM mi_gaps WHERE user_id = $1`, [userId])).rows.map((r) => [r.gap_key, r]));
  const later = await db.query(`SELECT kind, detail FROM mi_events WHERE user_id = $1 AND kind IN ('gap', 'gaps_imported', 'readiness_applied', 'review') AND detail ? 'changes' AND created_at >= (($2::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata') ORDER BY id DESC`, [userId, date]);
  // One line changed by hand, or many at once from a file, a readiness check or a review: { [line]: { [field]: [before, after] } }.
  for (const { kind, detail: d } of later.rows) for (const [key, changes] of kind === 'gap' ? [[d.gap_key, d.changes]] : Object.entries(d.changes)) for (const [k, pair] of Object.entries(changes || {})) if (Array.isArray(pair) && now.has(key)) now.get(key)[k] = pair[0];
  return C.GAPS.map((g) => ({ paragraph: g.paragraph, ask: g.ask, ...now.get(g.key) }));
}

async function loadGaps(db, userId) {
  const rows = (await db.query(`SELECT gap_key, status, owner, to_char(due_on, 'YYYY-MM-DD') AS due_on, missing, evidence FROM mi_gaps WHERE user_id = $1`, [userId])).rows;
  // The Board's policy travels with its own line, so every count of the requirements sees the same.
  if (!rows.some((r) => r.gap_key === 'policy')) rows.push({ gap_key: 'policy' });
  // When each note was last written, and from which sign-in, for the reports that print it beside today's numbers.
  const notes = (await db.query(`SELECT DISTINCT ON (detail->>'gap_key', k) detail->>'gap_key' AS gap_key, k, account_email, to_char(created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS on
    FROM mi_events, jsonb_object_keys(CASE WHEN jsonb_typeof(detail->'changes') = 'object' THEN detail->'changes' ELSE '{}'::jsonb END) AS k WHERE user_id = $1 AND kind = 'gap' AND k IN ('missing', 'evidence') ORDER BY detail->>'gap_key', k, id DESC`, [userId])).rows;
  for (const r of rows) r.noted = Object.fromEntries(notes.filter((x) => x.gap_key === r.gap_key).map((x) => [x.k, { by: x.account_email, on: x.on }]));
  rows.find((r) => r.gap_key === 'policy').policy = await policyNow(db, userId, await readSettings(db, userId));
  return rows;
}

const event = async (db, userId, req, kind, model, detail) => db.query(
  `INSERT INTO mi_events (user_id, model_id, model_ref, kind, detail, account_email) VALUES ($1, $2, $3, $4, $5, $6)`,
  [userId, model?.id || null, model?.model_ref || null, kind, JSON.stringify(await withDaily(db, userId, detail || {}, sealOf)), email(req)]);

/** A live or scored model that is called a fixed rule leaves every check behind: no tier, no validation, no approval. */
const becomesRule = (was, now) => now.kind === 'Rule' && was.kind !== 'Rule' && (!!was.go_live?.approval || !!was.decision || (!!was.tier && was.tier !== 'Not scored') || (was.kind === 'Model' && logic.isLive(was)));
/** Out of live use, or out of the models: the same decision as going live, the other way. */
/** A retired model that is taken up again, or called something else. */
const backInUse = (was, now) => was.kind !== 'Rule' && was.status === 'Decommissioned' && (now.status !== 'Decommissioned' || now.kind === 'Rule');
const BACK = 'This model is retired. Only an Approver can take it up again.';
const leavesLive = (was, now) => (was.kind !== 'Rule' && logic.isLive(was) && !logic.isLive(now)) || becomesRule(was, now);
/** A live fixed rule that is now called a model: nobody approved it as one. */
const becomesModel = (was, now) => was.kind === 'Rule' && now.kind !== 'Rule' && logic.isLive(was) && logic.isLive(now);
/** A fixed rule is not a model, so it goes live without this. */
const needsApproval = (was, now) => now.kind !== 'Rule' && logic.isLive(now) && !becomesModel(was, now) && (was.status !== now.status || (now.status === 'Live with exception' && (was.exception_ends_on || null) !== (now.exception_ends_on || null)));
/**
 * What a new entry is saved as. An Approver may list a model that already runs;
 * it shows as not approved until someone approves it. From an Editor the same
 * entry waits: it is saved as "To confirm", with the request already made.
 */
function newEntry(req, value) {
  if (!logic.isLive(value) || value.kind === 'Rule' || allows(req.mi.access, 'Approver')) return { value, ask: null };
  const ends = value.status === 'Live with exception' ? value.exception_ends_on || null : null;
  return { value: { ...value, status: 'To confirm' }, ask: { step: 'Asked', to: value.status, ends_on: ends, reason: 'Listed in Halvor as already in use.', by: email(req) || 'An Editor' } };
}
async function addEntry(db, userId, req, value, detail = {}, kind = 'added') {
  const e = newEntry(req, value), m = await insertModel(db, userId, e.value);
  await event(db, userId, req, kind, m, detail);
  if (e.ask) { await goLiveLine(db, userId, m.id, email(req), { ...e.ask, record: logic.whatIs(m) }); await event(db, userId, req, 'go_live', m, { step: 'Asked', to: e.ask.to, ends_on: e.ask.ends_on, by: e.ask.by, why: e.ask.reason }); }
  return m;
}

async function insertModel(db, userId, value) {
  const keys = Object.keys(value);
  const r = await db.query(`INSERT INTO mi_models (user_id, ${keys.join(', ')}) VALUES ($1, ${keys.map((_, i) => `$${i + 2}`).join(', ')}) RETURNING ${SELECT_MODEL}`, [userId, ...keys.map((k) => value[k])]);
  return r.rows[0];
}

/**
 * Saves the fields that really changed; returns { field: [before, after] }.
 * Every change of a model's fields passes here, so this is where nothing goes
 * live, and no exception runs longer, without the approval in modelProof.js,
 * and where only an Approver takes a model out of live use. Left out, `access`
 * is taken as too low for that.
 */
async function updateModel(db, userId, before, set, { approved = false, access = null, account = null } = {}) {
  let value = set;
  // The reason belongs to the old answer, so it does not stand behind the new one.
  if ('kind' in value && value.kind !== before.kind && !('kind_reason' in value)) value = { ...value, kind_reason: null };
  // Correcting a rule to a model is right, so it is not refused. It then waits for an Approver, as a new entry from an Editor does.
  if (!approved && becomesModel(before, { ...before, ...value }) && !allows(access, 'Approver')) {
    const now = { ...before, ...value }, ask = { step: 'Asked', to: now.status, ends_on: now.status === 'Live with exception' ? now.exception_ends_on || null : null, by: account || 'An Editor', reason: 'It was listed as a fixed rule in use, and is now called a model.' };
    value = { ...value, status: 'To confirm' };
    await goLiveLine(db, userId, before.id, account, { ...ask, record: logic.whatIs(now) });
  }
  const keys = Object.keys(value).filter((k) => JSON.stringify(before[k] ?? null) !== JSON.stringify(value[k] ?? null));
  if (!keys.length) return {};
  if (!approved && needsApproval(before, { ...before, ...value })) throw new Refused(409, 'Only an Approver can make a model live or change its exception. On the model\'s page, use "Going live" to ask for it or approve it.', { code: 'NEEDS_APPROVAL', field: 'status' });
  if (!approved && backInUse(before, { ...before, ...value }) && !allows(access, 'Approver')) throw new Refused(409, BACK, { code: 'NEEDS_APPROVAL', field: 'status' });
  if (!approved && leavesLive(before, { ...before, ...value }) && !allows(access, 'Approver')) throw new Refused(409, becomesRule(before, { ...before, ...value }) ? 'Only an Approver can call a model that is live or has a risk tier a fixed rule. A fixed rule has no tier and is not validated.' : 'Only an Approver can take a live model out of use. Ask one of them to change it, or to switch the model off.', { code: 'NEEDS_APPROVAL', field: becomesRule(before, { ...before, ...value }) ? 'kind' : 'status' });
  if (!approved && before.go_live?.approval && logic.isLive(before) && !logic.isLive({ ...before, ...value })) await goLiveLine(db, userId, before.id, account, { step: 'Ended' });
  await db.query(`UPDATE mi_models SET ${keys.map((k, i) => `${k} = $${i + 3}`).join(', ')}, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [before.id, userId, ...keys.map((k) => value[k])]);
  return Object.fromEntries(keys.map((k) => [k, [before[k] ?? null, value[k] ?? null]]));
}

/** A later validation date typed into a live model. The record of a validation moves the date by itself, so a typed one is a claim with nothing behind it. */
const typesLater = (was, set) => logic.isLive(was) && was.kind !== 'Rule' && !!set.last_validated_on && set.last_validated_on > (was.last_validated_on || '');
const TYPED_DATE = 'Record the validation itself on the Validation tab, and the date follows. Only an Approver can type in a later date for a live model.';

/** One line in the tier history. `model` is a computed model, already locked. */
async function decide(db, userId, req, model, { action, tier, reason, decidedBy, decidedOn }) {
  const before = model.decision ? model.decision.tier_after : null;
  await db.query(
    `INSERT INTO mi_tier_decisions (user_id, model_id, action, scores, score, calc_tier, tier_before, tier_after, reason, decided_by, decided_on, account_email, about)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
    [userId, model.id, action, model.scores, model.calc.score, model.calc.tier, before, tier, reason, decidedBy, decidedOn, email(req), JSON.stringify(logic.whatIs(model))]);
}

function modelInventoryRouter({ pool, authMiddleware, isEnabled }) {
  const router = guardRouter(express.Router());
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } });
  router.use(authMiddleware);

  const on = () => isEnabled('model_inventory_enabled');
  router.get('/status', async (req, res) => {
    if (!on()) return res.json({ enabled: false, ready: false });
    const r = await pool.query(`SELECT to_regclass('mi_models') IS NOT NULL AND to_regclass('mi_fairness') IS NOT NULL AND to_regclass('mi_drill_steps') IS NOT NULL AND to_regclass('mi_go_live') IS NOT NULL AND to_regclass('mi_imports') IS NOT NULL AND to_regclass('mi_deep_tests') IS NOT NULL AND to_regclass('user_two_step') IS NOT NULL
      AND EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('mi_incident_steps') AND attname = 'loss_type' AND NOT attisdropped)
      AND EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('mi_incident_steps') AND attname = 'from_insurer' AND NOT attisdropped)
      AND to_regclass('mi_problems') IS NOT NULL AND to_regclass('mi_limit_decisions') IS NOT NULL AS ready`);
    // An account with no invoices of its own is here for the models, so the app
    // starts there with a short menu. People can bring the other tools back.
    const { ready } = r.rows[0], me = req.user.userId || req.user.id;
    const only = ready && (await pool.query(`SELECT EXISTS (SELECT 1 FROM mi_demos WHERE owner_id = $1) OR NOT EXISTS (SELECT 1 FROM invoices WHERE user_id = $1) AS only`, [me])).rows[0].only;
    res.json({ enabled: true, ready, models_only: only });
  });
  router.use((req, res, next) => (on() ? next() : res.status(404).json({ error: 'Not found' })));

  // Known refusals become a sentence; anything else goes to guardRouter's 500.
  const safely = (fn) => async (req, res) => {
    try { await fn(req, res); } catch (err) {
      if (err instanceof Refused) return res.status(err.status).json({ error: err.message, ...(err.extra || {}) });
      if (err.notCsv) return res.status(400).json({ error: err.message, code: 'NOT_CSV' });
      if (err.code === '42P01' || err.code === '42703') return res.status(503).json({ error: 'The model inventory needs a database update (migrations 080 to 089, 100 to 106 and 110 to 115) before it can be used.', code: 'MODEL_INVENTORY_UNAVAILABLE' });
      if (err.code === '23505') return res.status(409).json({ error: 'Another entry already has that Model ID.', field: 'model_ref' });
      throw err;
    }
  };
  /** Refuses a date that cannot be true, when it or a field beside it is being set now. */
  const trueDates = (whole, set) => {
    const bad = V.dateProblems(whole, logic.todayIST()).find((p) => p.field in set || (['commissioned_on', 'decommissioned_on'].includes(p.field) && ('status' in set || 'commissioned_on' in set)));
    if (bad) throw new Refused(400, bad.error, { field: bad.field });
  };
  const gate = teamGate({ pool, Refused });
  router.use((req, res, next) => safely(async () => { await gate(req); next(); })(req, res));
  const tx = async (fn) => {
    const client = await pool.connect();
    try { await client.query('BEGIN'); const out = await fn(client); await client.query('COMMIT'); return out; } catch (err) { await client.query('ROLLBACK').catch(() => {}); throw err; } finally { client.release(); }
  };
  // Lock the row, then work it out: a decision is always about the scores as they are now.
  const locked = async (db, userId, id) => {
    if (!UUID.test(id)) throw new Refused(404, 'Model not found.');
    await db.query('SELECT mi_ledger_lock($1)', [userId]);
    const r = await db.query(`SELECT id FROM mi_models WHERE id = $1 AND user_id = $2 FOR UPDATE`, [id, userId]);
    if (!r.rowCount) throw new Refused(404, 'Model not found.');
    return (await loadModels(db, userId, await readSettings(db, userId), logic.todayIST(), id))[0];
  };
  const detail = async (userId, id) => {
    if (!UUID.test(id)) throw new Refused(404, 'Model not found.');
    const settings = await readSettings(pool, userId);
    const [model] = await loadModels(pool, userId, settings, logic.todayIST(), id);
    if (!model) throw new Refused(404, 'Model not found.');
    // Which cards belong on its page, by the same rules as the points of the guidance.
    model.cards = { agent: logic.actsAlone(model), reasons: canRefuse(model), more: asksFor(model) };
    const [decisions, tests, events, switches, gate, counts, suggestions, pair, deep, problems] = await Promise.all([
      pool.query(`SELECT ${SELECT_DECISION} FROM mi_tier_decisions WHERE user_id = $1 AND model_id = $2 ORDER BY mi_tier_decisions.id DESC LIMIT 200`, [userId, id]),
      pool.query(`SELECT id::text, to_char(tested_on, 'YYYY-MM-DD') AS tested_on, how, stopped, nothing_calls, fallback_worked, minutes_to_stop::float AS minutes_to_stop, tested_by, result, notes FROM mi_switch_tests WHERE user_id = $1 AND model_id = $2 ORDER BY mi_switch_tests.tested_on DESC, mi_switch_tests.id DESC LIMIT 200`, [userId, id]),
      pool.query(`SELECT id::text, kind, detail - 'signature' AS detail, account_email, created_at FROM mi_events WHERE user_id = $1 AND model_id = $2 ORDER BY mi_events.id DESC LIMIT 1000`, [userId, id]),
      pool.query(`SELECT action, drill, decided_by, reason, account_email, created_at FROM mi_switch_actions WHERE user_id = $1 AND model_id = $2 ORDER BY mi_switch_actions.id DESC LIMIT 1000`, [userId, id]),
      pool.query(`SELECT url, fallback_url, key_hint FROM mi_gateways WHERE user_id = $1 AND model_id = $2`, [userId, id]),
      // Since the switch-off if it is off, else the last 7 days. Counts are per hour, so an hour that began before the switch-off is left to last_at.
      pool.query(`SELECT outcome, sum(n)::int AS n, max(last_at) AS last_at FROM mi_gateway_counts WHERE user_id = $1 AND model_id = $2 AND last_at >= COALESCE($3::timestamptz, NOW() - INTERVAL '7 days') GROUP BY outcome`, [userId, id, model.switch?.at || null]),
      openSuggestions(pool, userId, id), twoPeople(pool, userId),
      pool.query(`SELECT id, kind, label, to_char(data_to, 'YYYY-MM-DD') AS data_to, state, run_by FROM mi_deep_tests WHERE user_id = $1 AND model_id = $2 ORDER BY mi_deep_tests.created_at DESC LIMIT 200`, [userId, id]),
      pool.query(`SELECT id, what, to_char(seen_on, 'YYYY-MM-DD') AS seen_on, example, reported_by, account_email, created_at, outcome, answer, answered_by, answered_email, answered_at FROM mi_problems WHERE user_id = $1 AND model_id = $2 ORDER BY mi_problems.created_at DESC LIMIT 200`, [userId, id]),
    ]);
    // One more exception may pass the limit. Whoever approves it should see that before, not in the next Board report.
    const run = (await pool.query(`SELECT count(*) FILTER (WHERE status = 'Live with exception' AND id <> $2)::int AS count, count(*) FILTER (WHERE status LIKE 'Live%' AND id <> $2)::int AS of FROM mi_models WHERE user_id = $1 AND kind IS DISTINCT FROM 'Rule'`, [userId, id])).rows[0];
    const exceptions = { count: run.count + 1, of: run.of + 1, limit: judgedBy(settings, await policyNow(pool, userId, settings)).limits.exceptions };
    const by = Object.fromEntries(counts.rows.map((r) => [r.outcome, { n: r.n, last_at: r.last_at }]));
    const gateway = { available: G.allowedOrigins().size > 0, path: `/api/model-gateway/${id}`, set: gate.rows[0] || null, counts: { passed: by.passed || null, blocked: by.blocked || null, fallback: by.fallback || null } };
    return { model, settings, problems: problems.rows, decisions: decisions.rows, tests: tests.rows, deep_tests: deep.rows.map((t) => ({ ...t, title: DEEP_TESTS[t.kind].title })), events: events.rows, switches: switches.rows, gateway, suggestions: suggestions.map((s) => forTier(s, model.tier)), two_people: pair, exceptions, other_rules: otherRules(model), validation_plan: model.kind === 'Rule' ? null : planFor(model), rbi_open: pointsOf(model).filter((p) => p.missing.length).length, open_if_live: { Live: openIfLive(model, 'Live', settings, logic.todayIST()), 'Live with exception': openIfLive(model, 'Live with exception', settings, logic.todayIST()) }, before_live: beforeLive(model, settings, logic.todayIST()) };
  };

  const organisation = async (userId) => (await pool.query(`SELECT business_name FROM users WHERE id = $1`, [userId])).rows[0]?.business_name || 'Your company';
  // The list view needs the signals, not every validation and finding behind them.
  const slim = (models) => models.map(({ life: _life, proofs: _proofs, claims: _claims, kind_check: _kind, ...m }) => ({ ...m, go_live: { ...m.go_live, history: undefined } }));
  const lists = { reasons: LC.REASONS, outcomes: LC.OUTCOMES, sources: LC.SOURCES, severity: LC.SEVERITY, incidents: INCIDENT_KINDS, lossTypes: LOSS_TYPES, replies: REPLIES, rulings: RULINGS, explain: EXPLAIN, status: C.STATUS, types: C.TYPES, tiers: C.TIERS, results: C.RESULT, gapStatus: C.GAP_STATUS, fields: C.FIELDS, factors: C.FACTORS, missing: C.MISSING, missingField: C.MISSING_FIELD, checks: C.CHECKS, rbi: C.RBI, kindQuestions: QUESTIONS };

  router.get('/', safely(async (req, res) => {
    const userId = uid(req), today = logic.todayIST();
    const settings = await readSettings(pool, userId);
    const models = await loadModels(pool, userId, settings, today);
    const rows = await loadGaps(pool, userId), summary = await withLimits(pool, userId, logic.summarise(models, judgedRows(settings, rows)), today);
    const gaps = trackedGaps(rows, models, summary, today);
    res.json({ today, models: slim(models), summary, settings, settings_saved: await settingsSaved(pool, userId), defaults: C.DEFAULT_SETTINGS, ai: await aiState(pool, userId), access: req.mi.access, member: !!req.mi.member, demo: !!req.mi.demo, gapTotals: logic.gapTotals(gaps, today), lists });
  }));

  router.post('/models', safely(async (req, res) => {
    const userId = uid(req);
    const v = V.modelFields(req.body || {}, { partial: false });
    if (v.error) throw new Refused(400, v.error, { field: v.field });
    trueDates(v.value, v.value);
    // The answers to "is this a model?" come with the entry, so they are saved together or not at all.
    const k = req.body?.kind_check ? kindCheck(req.body.kind_check) : null;
    if (k?.error) throw new Refused(400, k.error, { field: k.field });
    if (k) Object.assign(v.value, { kind: k.value.chosen, kind_reason: k.value.reason });
    const id = await tx(async (db) => {
      const n = await db.query(`SELECT count(*)::int AS n FROM mi_models WHERE user_id = $1`, [userId]);
      if (n.rows[0].n >= MAX_MODELS) throw new Refused(400, `The inventory holds up to ${MAX_MODELS} entries.`);
      if (k) await db.query('SELECT mi_ledger_lock($1)', [userId]);
      const m = await addEntry(db, userId, req, v.value);
      if (k) { await saveKindCheck(db, userId, email(req), m.id, k.value); await event(db, userId, req, 'kind_check', m, { by: k.value.decided_by, suggested: k.value.suggested, chosen: k.value.chosen, why: k.value.reason, changes: {} }); }
      return m.id;
    });
    res.status(201).json(await detail(userId, id));
  }));

  router.get('/models/:id', safely(async (req, res) => { const d = await detail(uid(req), req.params.id); res.json({ ...d, ai: await aiState(pool, uid(req)), access: req.mi.access, lists, today: logic.todayIST() }); }));

  router.patch('/models/:id', safely(async (req, res) => {
    const userId = uid(req);
    const v = V.modelFields(req.body || {}, { partial: true });
    if (v.error) throw new Refused(400, v.error, { field: v.field });
    await tx(async (db) => {
      const before = await locked(db, userId, req.params.id);
      trueDates({ ...before, ...v.value }, v.value);
      if (v.value.vendor_contract === 'Yes' && contractSays(before).vendor_contract) throw new Refused(409, 'The clauses on record for its contract do not cover all four. Write down the missing one on the Proof tab, and this answer follows.', { field: 'vendor_contract' });
      if (typesLater(before, v.value) && !allows(req.mi.access, 'Approver')) throw new Refused(409, TYPED_DATE, { code: 'NEEDS_APPROVAL', field: 'last_validated_on' });
      // An older ID with other signs may stay as it is, but a new one follows the rule.
      const ref = v.value.model_ref === undefined || v.value.model_ref === before.model_ref ? {} : V.modelRef(v.value.model_ref);
      if (ref.error) throw new Refused(400, ref.error, { field: 'model_ref' });
      // `was` is what the screen showed. A field that someone else changed meanwhile is not overwritten unseen.
      const was = req.body?.was && typeof req.body.was === 'object' ? req.body.was : {};
      const other = C.FIELDS.filter((f) => f.key in v.value && Object.hasOwn(was, f.key) && (before[f.key] || '') !== (was[f.key] || '') && (before[f.key] || '') !== (v.value[f.key] || ''));
      if (other.length) throw new Refused(409, `Someone else changed ${other.map((f) => `"${f.label}" to "${String(before[f.key] || 'nothing').slice(0, 80)}"`).join(' and ')} while you were editing. Save again to replace it with yours.`, { code: 'EDITED_MEANWHILE', now: Object.fromEntries(other.map((f) => [f.key, before[f.key] || ''])) });
      const changes = await updateModel(db, userId, before, v.value, { access: req.mi.access, account: email(req) });
      if (Object.keys(changes).length) await event(db, userId, req, 'changed', { ...before, ...v.value }, { changes });
    });
    res.json(await detail(userId, req.params.id));
  }));

  // Which entries already run. Saying so is a fact, not an approval: the model shows
  // as "Live without approval" until an Approver decides. From an Editor it waits for one.
  const ANSWERS = { yes: 'Live', no: 'Proposed', gone: 'Decommissioned' };
  router.post('/in-use', safely(async (req, res) => {
    const userId = uid(req), rows = req.body?.rows, by = V.text(req.body?.done_by, 'Your name', 300, { required: true });
    if (by.error) throw new Refused(400, by.error, { field: 'done_by' });
    if (!Array.isArray(rows) || !rows.length || rows.length > 500) throw new Refused(400, 'Answer for at least one entry.');
    const out = await tx(async (db) => {
      const done = { live: 0, waits: 0, other: 0 };
      for (const r of rows) {
        const answer = Object.hasOwn(ANSWERS, String(r?.answer)) ? ANSWERS[r.answer] : null;
        if (!answer) throw new Refused(400, 'Choose an answer from the list.');
        const before = await locked(db, userId, String(r.id));
        if (before.status !== 'To confirm') throw new Refused(409, `${before.name} was answered in the meantime. Open the page again.`, { code: 'STATE_CHANGED' });
        const given = V.modelFields({ status: answer, ...(r.answer === 'yes' && { commissioned_on: r.since || undefined, last_validated_on: r.validated || undefined }), owner: r.owner || undefined }, { partial: true });
        if (given.error) throw new Refused(400, `${before.name}: ${given.error}`, { field: given.field });
        const value = Object.fromEntries(Object.entries(given.value).filter(([, v]) => v !== null && v !== undefined));
        trueDates({ ...before, ...value }, value);
        const e = newEntry(req, { kind: before.kind, ...value });
        const { kind: _kind, ...set } = e.value;
        const changes = await updateModel(db, userId, before, set, { approved: true, access: req.mi.access, account: email(req) });
        if (e.ask && !before.go_live.ask) { await goLiveLine(db, userId, before.id, email(req), { ...e.ask, by: by.value, record: logic.whatIs({ ...before, ...set }) }); await event(db, userId, req, 'go_live', before, { step: 'Asked', to: e.ask.to, ends_on: null, by: by.value, why: e.ask.reason }); }
        await event(db, userId, req, 'changed', { ...before, ...set }, { changes, in_use: r.answer, by: by.value });
        done[e.ask ? 'waits' : r.answer === 'yes' ? 'live' : 'other']++;
      }
      return done;
    });
    res.json(out);
  }));

  router.delete('/models/:id', safely(async (req, res) => {
    const userId = uid(req);
    await tx(async (db) => {
      const m = await locked(db, userId, req.params.id);
      const t = await db.query(`SELECT 1 FROM mi_switch_tests WHERE user_id = $1 AND model_id = $2 LIMIT 1`, [userId, m.id]);
      const sw = await db.query(`SELECT 1 FROM mi_switch_actions WHERE user_id = $1 AND model_id = $2 LIMIT 1`, [userId, m.id]);
      if (m.builtin) throw new Refused(409, "This is Halvor's own AI, so it stays on the list.");
      const dr = await db.query(`SELECT 1 FROM mi_drills WHERE user_id = $1 AND model_id = $2 UNION ALL SELECT 1 FROM mi_scorecards WHERE user_id = $1 AND model_id = $2 UNION ALL SELECT 1 FROM mi_deep_tests WHERE user_id = $1 AND model_id = $2 LIMIT 1`, [userId, m.id]);
      const rv = await db.query(`SELECT 1 FROM mi_review_items WHERE user_id = $1 AND kind = 'sample' AND item_key = $2 LIMIT 1`, [userId, m.id]);
      const used = dr.rowCount > 0 || rv.rowCount > 0 || m.proofs.length > 0 || Object.keys(m.claims).length > 0 || !!m.kind_check || m.go_live.any || Object.values(m.life).some((x) => x.length);
      // Set back to Proposed, or called a rule, it was in use all the same.
      const once = (m.status === 'Decommissioned' && m.kind !== 'Rule') || (await db.query(`SELECT 1 FROM mi_model_versions WHERE user_id = $1 AND model_id = $2 AND row_data->>'status' = 'Decommissioned' AND COALESCE(row_data->>'kind', '') <> 'Rule' LIMIT 1`, [userId, m.id])).rowCount > 0;
      if (once) throw new Refused(409, 'This model was in use once, so it stays on the list. The RBI guidance asks for a list that keeps retired models (paragraph 22).');
      if (m.decision || t.rowCount || sw.rowCount || used) throw new Refused(409, 'This entry has decisions, tests or other work on record, so it cannot be deleted. Set its status to Decommissioned instead.');
      // An entry that runs, or that somebody scored, is more than a slip. Whoever deletes it is on the Board report.
      if (m.kind !== 'Rule' && (logic.isLive(m) || m.calc) && !allows(req.mi.access, 'Approver')) throw new Refused(403, `Only an Approver can delete an entry that is ${logic.isLive(m) ? 'live' : 'scored'}. If it is no longer used, ask one of them to set it to Decommissioned.`, { code: 'NEEDS_ACCESS', need: 'Approver' });
      await event(db, userId, req, 'deleted', m, { name: m.name, status: m.status, kind: m.kind, tier: m.tier });
      await db.query(`DELETE FROM mi_models WHERE id = $1 AND user_id = $2`, [m.id, userId]);
    });
    res.json({ success: true });
  }));

  const ai = longJobs({ who: (req) => `${req.user?.userId || req.user?.id}:${uid(req)}` });
  const { hand, signed, stamp, sign } = addSignedRoutes(router, { pool, uid, safely, Refused, sealOf, event });
  const { validationPdf } = addLifecycleRoutes(router, { ai, pool, uid, email, safely, tx, locked, detail, event, hand, updateModel, insertModel, readSettings, Refused });
  /** The whole inventory today, and what it shows for each RBI requirement. */
  const evidenceFor = async (db, userId, today) => {
    const settings = await readSettings(db, userId);
    const models = await loadModels(db, userId, settings, today);
    const rows = await loadGaps(db, userId), judged = judgedRows(settings, rows), summary = await withLimits(db, userId, logic.summarise(models, judged), today);
    const inspector = await loadInspector(db, userId, models, await twoPeople(db, userId)), vendors = vendorList(await loadVendors(db, userId), models, judged, today);
    const gaps = trackedGaps(rows, models, summary, today, { inspector, vendors });
    const drills = await loadDrills(db, userId);
    const marked = (await db.query(`SELECT DISTINCT ON (model_id) model_id, state, result->>'headline' AS headline FROM mi_deep_tests WHERE user_id = $1 AND kind = 'answers' ORDER BY model_id, data_to DESC, created_at DESC`, [userId])).rows;
    const proof = { models: models.map((m) => ({ ...m, drills: drills.get(m.id) || [] })), files: (await gapFiles(db, userId)).filter((f) => !f.taken_back) };
    return { today, settings, models, summary, gaps, evidence: evidence({ gaps, proof: (key) => ({ items: behind(key, proof.models), files: proof.files.filter((f) => f.gap_key === key) }), models, summary, vendors, inspector, today, marked }) };
  };
  const position = (req) => evidenceFor(pool, uid(req), logic.todayIST());
  const { reviewFiles } = addReviewRoutes(router, { pool, uid, email, safely, tx, event, hand, position, Refused });
  const proofs = addProofRoutes(router, { pool, uid, email, safely, tx, locked, detail, event, updateModel, readSettings, loadModels, loadGaps, Refused });
  /** The limits as they stand, with what was decided about each. */
  const limitsNow = async (db, userId, today) => {
    const settings = await readSettings(db, userId), models = await loadModels(db, userId, settings, today);
    return (await withLimits(db, userId, logic.summarise(models, judgedRows(settings, await loadGaps(db, userId))), today)).limits;
  };
  addPolicyRoutes(router, { limitsNow, pool, uid, email, safely, tx, event, readSettings, proofs, organisation, Refused });
  addWaitingRoutes(router, { pool, uid, email, safely, hand, readSettings, loadModels, loadGaps, organisation, sealOf });
  /** The inventory 12 months ago, or soon after it began when it is younger. Null in its first month, when there is nothing to compare. */
  const yearAgo = async (userId, today) => {
    const first = (await pool.query(`SELECT to_char(min(created_at) AT TIME ZONE 'Asia/Kolkata' + interval '1 day', 'YYYY-MM-DD') AS on FROM mi_model_versions WHERE user_id = $1`, [userId])).rows[0].on, year = logic.addMonths(today, -12);
    if (!first || first > logic.addMonths(today, -1)) return null;
    const on = first > year ? first : year;
    return { on, start: first > year, models: (await loadAsOf(pool, userId, on)).models };
  };
  addVendorRoutes(router, { yearAgo, pool, uid, email, safely, tx, event, hand, position, readSettings, loadModels, insertModel, organisation, sealOf, MAX_MODELS, Refused });
  addLimitRoutes(router, { pool, uid, email, safely, tx, locked, detail, event, hand, updateModel, organisation, sealOf, Refused });
  addDrillRoutes(router, { pool, uid, email, safely, tx, locked, event, hand, addEntry, readSettings, loadModels, organisation, MAX_MODELS, Refused });
  addDemoRoutes(router, { pool, safely, tx, insertModel, loadModels, evidenceFor });
  addTeamRoutes(router, { ai, pool, uid, email, safely, tx, locked, detail, event, hand, updateModel, Refused, aiState, trueDates });
  addImportRoutes(router, { pool, uid, email, safely, tx, event, updateModel, Refused });
  addPeopleRoutes(router, { pool, uid, email, safely, tx, event, updateModel, readSettings, loadModels, loadGaps, Refused });
  addDeepRoutes(router, { pool, uid, email, safely, tx, locked, detail, event, hand, organisation, Refused });

  router.put('/models/:id/scores', safely(async (req, res) => {
    const userId = uid(req), b = req.body || {};
    const scores = V.scoreList(b.scores);
    if (!scores) throw new Refused(400, 'Give each of the eleven points a score of 1, 2 or 3.');
    const by = V.text(b.scored_by, 'Your name', 300, { required: true });
    const note = V.text(b.score_note, 'The reason', 4000, { long: true });
    if (by.error || note.error) throw new Refused(400, by.error || note.error);
    await tx(async (db) => {
      const m = await locked(db, userId, req.params.id);
      if (m.kind === 'Rule') throw new Refused(400, 'A fixed rule has no risk tier. Change it to Model or Unsure to score it.');
      // Two people can score at the same moment. The second one must see what the first one saved.
      if (b.was !== undefined && JSON.stringify(b.was || null) !== JSON.stringify(m.scores || null)) throw new Refused(409, `${m.scored_by || 'Somebody'} saved other scores while this page was open. Nothing of yours is saved yet. Cancel, look at the new scores, and score again if you still see it differently.`, { code: 'STATE_CHANGED' });
      await db.query(`UPDATE mi_models SET scores = $3, scored_by = $4, scored_on = $5, score_note = $6, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [m.id, userId, scores, by.value, logic.todayIST(), note.value]);
      const was = m.calc ? { score: m.calc.score, tier: m.calc.tier } : null;
      const now = logic.calcScore(scores, await readSettings(db, userId));
      await event(db, userId, req, 'scored', m, { by: by.value, was, now: { score: now.score, tier: now.tier }, points: C.FACTORS.map((f, i) => [f.name, m.scores ? m.scores[i] : null, scores[i]]).filter(([, a, z]) => a !== z) });
    });
    res.json(await detail(userId, req.params.id));
  }));

  // Approve the tier from the score, or choose another. Both need a name and a
  // reason. The screen sends back what it showed, so nobody approves a score
  // that changed while they were reading.
  const tierStep = async (db, req, m, b) => {
    const userId = uid(req);
    if (b.action !== 'approve' && b.action !== 'change') throw new Refused(400, 'Choose to approve the tier or to change it.');
    const who = V.text(b.decided_by, 'The name of the person deciding', 300, { required: true });
    const why = V.text(b.reason, 'A reason', 4000, { required: true, long: true, explain: true });
    if (who.error || why.error) throw new Refused(400, who.error || why.error, { field: who.error ? 'decided_by' : 'reason' });
    if (!m.calc) throw new Refused(400, m.kind === 'Rule' ? 'A fixed rule has no risk tier.' : 'Score this model first.');
    if (b.seen?.score !== m.calc.score || b.seen?.tier !== m.calc.tier) throw new Refused(409, 'The score changed while this page was open. Read it again before deciding.', { code: 'SCORE_CHANGED' });
    // Two people can decide at the same moment. The second one must see what the first one did.
    if ((b.seen.decision ?? null) !== (m.decision?.id ?? null)) throw new Refused(409, m.decision ? `${m.decision.decided_by} decided on this tier while this page was open: ${m.decision.tier_after}. Read it again before deciding.` : 'This tier was decided while this page was open. Read it again before deciding.', { code: 'STATE_CHANGED' });
    const tier = b.action === 'approve' ? m.calc.tier : b.tier;
    if (await twoPeople(db, userId)) {
      const scorers = (await loadScorers(db, userId, m.id)).get(m.id) || [];
      if (among(scorers, email(req)) !== false) throw new Refused(403, scorers.length > 1 ? 'You gave this model some of its scores, so someone else must approve it.' : 'You scored this model, so someone else must approve it.', { code: 'SECOND_PERSON' });
    }
    if (!C.TIERS.includes(tier)) throw new Refused(400, 'Choose High, Medium or Low.', { field: 'tier' });
    if (b.action === 'change' && tier === m.calc.tier) throw new Refused(400, `The score already gives ${tier}. Approve it, or choose a different tier.`, { field: 'tier' });
    // A lower tier than the score gives, or than the one that stands for these scores, means fewer checks and no committee. One sign-in alone may not choose that.
    let reason = why.value;
    if (RANK[tier] < RANK[m.calc.tier] || (m.tier_approved && RANK[tier] < RANK[m.tier])) {
      const met = V.isoDate(b.committee_on), minute = V.text(b.committee_minute, 'The number of the minute', 100, { required: true });
      if (!met || minute.error) throw new Refused(409, `${tier} is lower than ${RANK[tier] < RANK[m.calc.tier] ? 'the score gives' : 'the tier that was approved'}. That needs a decision on paper: write down who decided, on which date, and the number of the minute or note.`, { code: 'NEEDS_COMMITTEE', field: met ? 'committee_minute' : 'committee_on' });
      if (met > logic.todayIST()) throw new Refused(400, 'The date of their decision must be today or earlier.', { field: 'committee_on' });
      if (m.scored_on && met < m.scored_on) throw new Refused(400, `The model was scored on ${day(m.scored_on)}, so a decision before that day cannot be about these scores.`, { field: 'committee_on' });
      reason = `${why.value.replace(/[.\s]+$/, '')}. Decided on ${day(met)}, minute ${minute.value}.`;
    }
    await decide(db, userId, req, m, { action: b.action === 'approve' ? 'Approved' : 'Changed', tier, reason, decidedBy: who.value, decidedOn: logic.todayIST() });
  };
  router.post('/models/:id/tier-decision', safely(async (req, res) => {
    await tx(async (db) => tierStep(db, req, await locked(db, uid(req), req.params.id), req.body || {}));
    res.status(201).json(await detail(uid(req), req.params.id));
  }));
  addBulkRoutes(router, { uid, email, safely, tx, locked, event, updateModel, trueDates, readSettings, pool, tierStep, goLiveStep: proofs.goLiveStep, Refused });

  router.post('/models/:id/switch-tests', safely(async (req, res) => {
    const userId = uid(req), b = req.body || {};
    const today = logic.todayIST();
    const on = V.isoDate(b.tested_on);
    if (!on || on > today) throw new Refused(400, 'Give the date of the test, today or earlier.', { field: 'tested_on' });
    if (!C.RESULT.includes(b.result)) throw new Refused(400, 'Choose Pass, Fail or Partly.', { field: 'result' });
    const by = V.text(b.tested_by, 'Who tested it', 300, { required: true });
    const how = V.text(b.how, 'How it was tested', 4000, { long: true }), notes = V.text(b.notes, 'Notes', 4000, { long: true });
    if (by.error || how.error || notes.error) throw new Refused(400, by.error || how.error || notes.error);
    const yn = (v) => (typeof v === 'boolean' ? v : null);
    if (b.result === 'Pass' && (yn(b.stopped) !== true || yn(b.nothing_calls) !== true || yn(b.fallback_worked) !== true)) throw new Refused(400, 'A test passes only if the model stopped, nothing still calls it and the fallback worked.', { field: 'result' });
    const minutes = b.minutes_to_stop === null || b.minutes_to_stop === undefined || b.minutes_to_stop === '' ? null : Number(b.minutes_to_stop);
    if (minutes !== null && !(minutes >= 0 && minutes < 1e6)) throw new Refused(400, 'Minutes to stop must be a number.', { field: 'minutes_to_stop' });
    await tx(async (db) => {
      const m = await locked(db, userId, req.params.id);
      const old = V.tooOld(on, 'The date of the test', m.commissioned_on);
      if (old) throw new Refused(400, old, { field: 'tested_on' });
      await db.query(
        `INSERT INTO mi_switch_tests (user_id, model_id, tested_on, how, stopped, nothing_calls, fallback_worked, minutes_to_stop, tested_by, result, notes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [userId, m.id, on, how.value, yn(b.stopped), yn(b.nothing_calls), yn(b.fallback_worked), minutes, by.value, b.result, notes.value]);
      await event(db, userId, req, 'switch_test', m, { result: b.result, tested_on: on });
    });
    res.status(201).json(await detail(userId, req.params.id));
  }));

  // Off, then confirmed by a person who checked, then on again. For a model
  // whose calls run through Halvor, "off" stops them from the next call. For
  // any other model Halvor only keeps the record: people stop it themselves.
  router.post('/models/:id/switch', safely(async (req, res) => {
    const userId = uid(req), b = req.body || {};
    if (!['off', 'confirmed', 'on'].includes(b.action)) throw new Refused(400, 'Choose to switch it off, confirm it or switch it on.');
    const who = V.text(b.decided_by, 'A name', 300, { required: true });
    const why = b.action === 'confirmed' ? V.text(b.reason || 'Checked that it stopped.', 'Notes', 4000, { long: true }) : V.text(b.reason, 'A reason', 4000, { required: true, long: true, explain: true });
    if (who.error || why.error) throw new Refused(400, who.error || why.error, { field: who.error ? 'decided_by' : 'reason' });
    await tx(async (db) => {
      const m = await locked(db, userId, req.params.id);
      if (b.action === 'off' && m.kind === 'Rule') throw new Refused(400, 'This is a fixed rule, not a model.');
      if (b.action === 'off' && m.switch) throw new Refused(409, 'It is already switched off.', { code: 'STATE_CHANGED' });
      if (b.action !== 'off' && !m.switch) throw new Refused(409, 'It is already switched on.', { code: 'STATE_CHANGED' });
      if (b.action === 'confirmed' && m.switch.confirmed) throw new Refused(409, 'The switch-off is already confirmed.', { code: 'STATE_CHANGED' });
      if (b.action === 'confirmed' && !(b.stopped === true && b.nothing_calls === true && b.fallback_worked === true)) throw new Refused(400, 'Confirm only when the model has stopped, nothing still calls it and the fallback is working.');
      const drill = b.action === 'off' ? b.drill === true : m.switch.drill;
      // Anyone who may do it stops a model alone, at once. Starting it again can wait for a second look.
      if (b.action === 'on' && await twoPeople(db, userId)) {
        const me = String(email(req)).toLowerCase(), moved = (await db.query(`SELECT lower(account_email) AS who FROM mi_events WHERE user_id = $1 AND model_id = $2 AND kind = 'gateway' AND created_at >= $3 AND detail->'was'->>'url' IS DISTINCT FROM detail->'now'->>'url' ORDER BY id DESC LIMIT 1`, [userId, m.id, m.switch.at])).rows[0];
        if (moved && moved.who === me) throw new Refused(403, 'You changed its address while it was off, so someone else must agree that it starts again.', { code: 'SECOND_PERSON' });
        // Where someone else changed the address, two people have already taken part.
        if (!drill && !moved && String(m.switch.account).toLowerCase() === me) throw new Refused(403, 'You switched it off, so someone else must agree that it starts again.', { code: 'SECOND_PERSON' });
      }
      await db.query(`INSERT INTO mi_switch_actions (user_id, model_id, action, drill, decided_by, reason, account_email) VALUES ($1, $2, $3, $4, $5, $6, $7)`, [userId, m.id, b.action, drill, who.value, why.value, email(req)]);
      // Halvor's own AI really stops: the same step turns AI help off or on.
      if (m.builtin === 'halvor_ai' && b.action !== 'confirmed') await db.query(`INSERT INTO mi_ai_switch (user_id, is_on, decided_by, reason, account_email) VALUES ($1, $2, $3, $4, $5)`, [userId, b.action === 'on', who.value, why.value, email(req)]);
      // A drill that ends well is a passed switch-off test, so it goes on that list by itself.
      if (b.action === 'confirmed' && drill) {
        await db.query(
          `INSERT INTO mi_switch_tests (user_id, model_id, tested_on, how, stopped, nothing_calls, fallback_worked, minutes_to_stop, tested_by, result, notes)
           VALUES ($1, $2, $3, 'A drill run in Halvor. The minutes run from the switch-off to this check.', TRUE, TRUE, TRUE, LEAST(round((EXTRACT(EPOCH FROM (NOW() - $4::timestamptz)) / 60)::numeric, 1), 9999999), $5, 'Pass', $6)`,
          [userId, m.id, logic.todayIST(), m.switch.at, who.value, why.value]);
      }
    });
    res.status(201).json(await detail(userId, req.params.id));
  }));

  router.put('/models/:id/gateway', safely(async (req, res) => {
    const userId = uid(req), b = req.body || {}, origins = G.allowedOrigins();
    if (!origins.size) throw new Refused(400, 'Routing calls through Halvor is not set up on this server.');
    const url = G.gatewayUrl(b.url, 'The model address', origins), fall = b.fallback_url ? G.gatewayUrl(b.fallback_url, 'The fallback address', origins) : { value: null };
    if (url.error || fall.error) throw new Refused(400, url.error || fall.error, { field: url.error ? 'url' : 'fallback_url' });
    if (url.value === fall.value) throw new Refused(400, 'The fallback address must differ from the model address, or switching off would change nothing.', { field: 'fallback_url' });
    const key = await tx(async (db) => {
      const m = await locked(db, userId, req.params.id);
      if (m.kind === 'Rule') throw new Refused(400, 'This is a fixed rule, not a model.');
      const old = (await db.query(`SELECT url, fallback_url FROM mi_gateways WHERE user_id = $1 AND model_id = $2`, [userId, m.id])).rows[0];
      const fresh = !old || b.new_key === true ? G.newKey() : null;
      if (!old) await db.query(`INSERT INTO mi_gateways (user_id, model_id, url, fallback_url, key_hash, key_hint) VALUES ($1, $2, $3, $4, $5, $6)`, [userId, m.id, url.value, fall.value, fresh.hash, fresh.hint]);
      else await db.query(`UPDATE mi_gateways SET url = $3, fallback_url = $4, key_hash = COALESCE($5, key_hash), key_hint = COALESCE($6, key_hint), updated_at = NOW() WHERE user_id = $1 AND model_id = $2`, [userId, m.id, url.value, fall.value, fresh?.hash || null, fresh?.hint || null]);
      // Who can send a live model's calls elsewhere has changed the model, so two people take part. A drill is no way round it.
      if (logic.isLive(m) && await twoPeople(db, userId) && (old || (await db.query(`SELECT 1 FROM mi_events WHERE user_id = $1 AND model_id = $2 AND kind = 'gateway' LIMIT 1`, [userId, m.id])).rowCount)) {
        const off = m.switch && !m.switch.drill;
        if (!off && (old?.url !== url.value || old?.fallback_url !== fall.value)) throw new Refused(403, 'Two people have to agree on where the calls of a live model go. Switch it off first, not as a drill, change the address, and let somebody else switch it on again.', { code: 'SECOND_PERSON', field: old?.url === url.value ? 'fallback_url' : 'url' });
        if (off && (old?.fallback_url || null) !== fall.value && String(m.switch.account).toLowerCase() === String(email(req)).toLowerCase()) throw new Refused(403, 'You switched it off, so its calls go to the fallback now. Someone else must change that address.', { code: 'SECOND_PERSON', field: 'fallback_url' });
      }
      if (fresh || old.url !== url.value || old.fallback_url !== fall.value) await event(db, userId, req, 'gateway', m, { was: old || null, now: { url: url.value, fallback_url: fall.value }, new_key: !!fresh });
      return fresh ? fresh.key : null;
    });
    res.json({ ...(await detail(userId, req.params.id)), key });
  }));

  router.delete('/models/:id/gateway', safely(async (req, res) => {
    const userId = uid(req);
    await tx(async (db) => {
      const m = await locked(db, userId, req.params.id);
      if (logic.isLive(m) && !(m.switch && !m.switch.drill) && await twoPeople(db, userId)) throw new Refused(403, 'Two people have to agree on where the calls of a live model go. Switch it off first, not as a drill, and then take the address out.', { code: 'SECOND_PERSON' });
      if (m.switch && !m.switch.drill && logic.isLive(m) && String(m.switch.account).toLowerCase() === String(email(req)).toLowerCase() && await twoPeople(db, userId)) throw new Refused(403, 'You switched it off, so its calls go to the fallback now. Someone else must take that away.', { code: 'SECOND_PERSON' });
      const r = await db.query(`DELETE FROM mi_gateways WHERE user_id = $1 AND model_id = $2 RETURNING url, fallback_url`, [userId, m.id]);
      if (r.rowCount) await event(db, userId, req, 'gateway', m, { was: r.rows[0], now: null });
    });
    res.json(await detail(userId, req.params.id));
  }));

  router.get('/reviews', safely(async (req, res) => {
    const userId = uid(req), today = logic.todayIST();
    const settings = await readSettings(pool, userId);
    const models = await loadModels(pool, userId, settings, today);
    const rows = await loadGaps(pool, userId), gaps = trackedGaps(rows, models, logic.summarise(models, judgedRows(settings, rows)), today);
    res.json({ today, reviews: logic.reviews(models, gaps, today), people: workByPerson(models, gaps, today), same_names: sameNames(models) });
  }));

  router.get('/as-of', safely(async (req, res) => {
    const userId = uid(req), today = logic.todayIST(), date = V.isoDate(req.query.date);
    if (!date || date > today) throw new Refused(400, 'Choose a date, today or earlier.', { field: 'date' });
    const then = await loadAsOf(pool, userId, date);
    if (req.query.file !== 'xlsx') return res.json({ today, date, first: then.first, models: slim(then.models) });
    const file = asOfWorkbook({ organisation: await organisation(userId), date, today, at: (await pool.query(`SELECT to_char(NOW() AT TIME ZONE 'Asia/Kolkata', 'HH24:MI') AS at`)).rows[0].at, by: email(req), seal: await sealOf(pool, userId), limits: logic.summarise(then.models, then.settings).limits, models: then.models, decisions: then.decisions, ...(await linesAsOf(pool, userId, date, then.models)) });
    await hand(req, res, { kind: 'exported', what: 'Model inventory', file: `model-inventory-as-of-${date}.xlsx`, type: XLSX_TYPE, bytes: file, detail: { as_of: date, entries: then.models.length } });
  }));

  // Every line of history between two days, for an auditor.
  router.get('/history', safely(async (req, res) => {
    const userId = uid(req), today = logic.todayIST(), from = V.isoDate(req.query.from), to = V.isoDate(req.query.to) || today, MOST = 50000;
    if (!from || from > to) throw new Refused(400, 'Choose a first day that is not after the last one.', { field: 'from' });
    const { rows } = await pool.query(`SELECT e.kind, e.detail, e.account_email, to_char(e.created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS') AS at, COALESCE(m.model_ref, v.ref, e.detail->>'model_ref') AS model_ref, COALESCE(m.name, v.name, e.detail->>'name') AS name, l.seq::int AS seq, l.hash, count(*) OVER ()::int AS n
      FROM mi_events e LEFT JOIN mi_models m ON m.id = e.model_id AND m.user_id = e.user_id
      LEFT JOIN LATERAL (SELECT row_data->>'model_ref' AS ref, row_data->>'name' AS name FROM mi_model_versions x WHERE x.user_id = e.user_id AND x.model_id = e.model_id AND m.id IS NULL ORDER BY x.id DESC LIMIT 1) v ON TRUE
      LEFT JOIN mi_ledger l ON l.user_id = e.user_id AND l.line_table = 'mi_events' AND l.line_id = e.id::text
      WHERE e.user_id = $1 AND e.created_at >= ($2::date::timestamp AT TIME ZONE 'Asia/Kolkata') AND e.created_at < (($3::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata') ORDER BY e.id LIMIT ${MOST}`, [userId, from, to]);
    const now = (await pool.query(`SELECT to_char(NOW() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI') AS now`)).rows[0].now;
    const bytes = historyWorkbook({ organisation: await organisation(userId), from, to, exported: now, by: email(req), seal: await sealOf(pool, userId), rows, names: new Map(C.FIELDS.map((f) => [f.key, f.label])), cutOff: Math.max(0, (rows[0]?.n || 0) - rows.length) });
    await hand(req, res, { kind: 'exported', what: 'History', file: `model-history-${from}-to-${to}.xlsx`, type: XLSX_TYPE, bytes, detail: { from, to, lines: rows.length } });
  }));

  router.get('/compare', safely(async (req, res) => {
    const userId = uid(req), today = logic.todayIST(), from = V.isoDate(req.query.from), to = V.isoDate(req.query.to);
    if (!from) throw new Refused(400, 'Choose the first date.', { field: 'from' });
    if (!to || to > today) throw new Refused(400, 'Choose a second date, today or earlier.', { field: 'to' });
    if (from >= to) throw new Refused(400, 'The first date must be before the second.', { field: 'from' });
    const before = await loadAsOf(pool, userId, from), after = await loadAsOf(pool, userId, to), result = compare(before.models, after.models);
    if (req.query.file !== 'pdf') return res.json({ today, from, to, first: after.first, ...result });
    const pdf = await compareReport({ organisation: await organisation(userId), from, to, first: after.first, result, preparedBy: email(req), seal: await sealOf(pool, userId), demo: !!req.mi.demo });
    await hand(req, res, { kind: 'compare_report', what: 'What changed', file: `what-changed-${from}-to-${to}.pdf`, type: 'application/pdf', bytes: pdf, detail: { from, to } });
  }));

  router.post('/models/:id/validation-plan', safely(async (req, res) => {
    const userId = uid(req), { model } = await detail(userId, req.params.id), today = logic.todayIST();
    if (model.kind === 'Rule') throw new Refused(400, 'A fixed rule needs no validation. Its owner checks it once a year.');
    const file = planWord({ organisation: await organisation(userId), model, today });
    await hand(req, res, { kind: 'validation_plan', model, what: 'Validation plan', file: `validation-plan-${model.model_ref.replace(/[^\w.-]+/g, '-')}-${today}.docx`, type: WORD_TYPE, bytes: file });
  }));

  // "Since the last meeting": what went wrong, what was made easier, what was decided and what is still open.
  const going = async (userId) => (await pool.query(`SELECT model_id, step, to_status, reason, done_by, still_open, to_char(ends_on, 'YYYY-MM-DD') AS ends_on, record->>'committee' AS committee, record->>'committee_on' AS committee_on, account_email, created_at FROM mi_go_live WHERE user_id = $1 ORDER BY id`, [userId])).rows;
  const metOn = async (userId, today) => {
    const reports = await pool.query(`SELECT created_at FROM mi_events WHERE user_id = $1 AND kind = 'report' ORDER BY id DESC LIMIT 50`, [userId]);
    const validations = await pool.query(`SELECT reported_to, to_char(reported_on, 'YYYY-MM-DD') AS reported_on FROM mi_validations WHERE user_id = $1 AND reported_on IS NOT NULL`, [userId]);
    return meetings({ approvals: await going(userId), validations: validations.rows, policies: await loadPolicies(pool, userId), reports: reports.rows.map((r) => r.created_at) }, today);
  };
  router.get('/meetings', safely(async (req, res) => { const today = logic.todayIST(); res.json({ today, meetings: await metOn(uid(req), today) }); }));
  router.get('/since', safely(async (req, res) => {
    const userId = uid(req), today = logic.todayIST(), from = V.isoDate(req.query.from);
    if (!from || from >= today) throw new Refused(400, 'Choose the day of the last meeting, before today.', { field: 'from' });
    const before = await loadAsOf(pool, userId, from), after = await loadAsOf(pool, userId, today), { evidence: { inspector } } = await position(req);
    const tests = (await pool.query(`SELECT model_id, result, stopped, nothing_calls, fallback_worked, tested_by, to_char(tested_on, 'YYYY-MM-DD') AS tested_on, created_at FROM mi_switch_tests WHERE user_id = $1 ORDER BY mi_switch_tests.tested_on, id`, [userId])).rows;
    const lists = since({ from, to: today, before: before.models, after: after.models, items: inspector, approvals: await going(userId), decisions: after.decisions, policies: await loadPolicies(pool, userId), tests });
    const { totals } = compare(before.models, after.models);
    // Only a day on which somebody met may be called the last meeting.
    const met = (await metOn(userId, today)).some((x) => x.on === from);
    if (req.query.file !== 'pdf') return res.json({ from, to: today, met, first: after.first, ...lists, totals });
    const pdf = await sinceReport({ organisation: await organisation(userId), from, to: today, met, first: after.first, lists, totals, preparedBy: email(req), seal: await sealOf(pool, userId), demo: !!req.mi.demo });
    await hand(req, res, { kind: 'since_report', what: 'Since the last meeting', file: `since-${from}.pdf`, type: 'application/pdf', bytes: pdf, detail: { from, to: today } });
  }));

  router.get('/gaps', safely(async (req, res) => {
    const { today, gaps, evidence: { inspector, unconfirmed } } = await position(req);
    res.json({ today, gaps, totals: logic.gapTotals(gaps, today), inspector, unconfirmed, access: req.mi.access, statuses: C.GAP_STATUS, rbi: C.RBI });
  }));

  // One owner and one date for every open requirement that has none. What somebody filled in stays.
  router.post('/gaps/assign', safely(async (req, res) => {
    const userId = uid(req), b = req.body || {}, owner = V.text(b.owner, 'Owner', 300), due = b.due_on ? V.isoDate(b.due_on) : null;
    if (owner.error) throw new Refused(400, owner.error, { field: 'owner' });
    if (b.due_on && (!due || due < logic.todayIST())) throw new Refused(400, 'The due date must be today or later.', { field: 'due_on' });
    if (!owner.value && !due) throw new Refused(400, 'Give an owner, a date or both.');
    const { gaps } = await position(req), open = gaps.filter((g) => g.state === 'Open').map((g) => g.key);
    const changed = await tx(async (db) => {
      let n = 0;
      for (const key of open) {
        await db.query(`INSERT INTO mi_gaps (user_id, gap_key) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [userId, key]);
        const before = (await db.query(`SELECT owner, to_char(due_on, 'YYYY-MM-DD') AS due_on FROM mi_gaps WHERE user_id = $1 AND gap_key = $2 FOR UPDATE`, [userId, key])).rows[0];
        const set = { ...(owner.value && !before.owner && { owner: owner.value }), ...(due && !before.due_on && { due_on: due }) }, keys = Object.keys(set);
        if (!keys.length) continue;
        await db.query(`UPDATE mi_gaps SET ${keys.map((k, i) => `${k} = $${i + 3}`).join(', ')}, updated_at = NOW() WHERE user_id = $1 AND gap_key = $2`, [userId, key, ...keys.map((k) => set[k])]);
        await event(db, userId, req, 'gap', null, { gap_key: key, changes: Object.fromEntries(keys.map((k) => [k, [before[k] ?? null, set[k]]])) });
        n++;
      }
      return n;
    });
    res.json({ changed });
  }));

  router.patch('/gaps/:key', safely(async (req, res) => {
    const userId = uid(req), b = req.body || {}, key = req.params.key;
    if (!C.GAPS.some((g) => g.key === key)) throw new Refused(404, 'Requirement not found.');
    const set = {};
    if (b.status !== undefined) { if (!C.GAP_STATUS.includes(b.status)) throw new Refused(400, 'Choose a status from the list.'); set.status = b.status; }
    if (b.due_on !== undefined) { if (b.due_on && !V.isoDate(b.due_on)) throw new Refused(400, 'The due date must be a date.'); set.due_on = b.due_on || null; }
    for (const [k, label, max] of [['owner', 'Owner', 300], ['missing', 'What is missing', 4000], ['evidence', 'Evidence', 4000]]) {
      if (b[k] === undefined) continue;
      const t = V.text(b[k], label, max, { long: k !== 'owner', explain: k !== 'owner' });
      if (t.error) throw new Refused(400, t.error, { field: k });
      set[k] = t.value;
    }
    if (!Object.keys(set).length) throw new Refused(400, 'Nothing to change.');
    await tx(async (db) => {
      await db.query(`INSERT INTO mi_gaps (user_id, gap_key) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [userId, key]);
      const before = (await db.query(`SELECT status, owner, to_char(due_on, 'YYYY-MM-DD') AS due_on, missing, evidence FROM mi_gaps WHERE user_id = $1 AND gap_key = $2 FOR UPDATE`, [userId, key])).rows[0];
      const keys = Object.keys(set).filter((k) => (before[k] ?? null) !== set[k]), after = { ...before, ...set };
      const SAID = { status: 'the status', owner: 'the owner', due_on: 'the due date', missing: 'what is missing', evidence: 'where the evidence is' };
      const other = keys.filter((k) => b.was && typeof b.was === 'object' && k in b.was && (b.was[k] || null) !== (before[k] || (k === 'status' ? 'Not started' : null)));
      if (other.length) throw new Refused(409, `Somebody changed ${other.map((k) => SAID[k]).join(' and ')} of this requirement while the form was open. Nothing of yours is saved yet. Cancel, look at it again, and then change it.`, { code: 'STATE_CHANGED' });
      if (!keys.length) return;
      // Saying that a requirement does not apply is a decision, and so is a new reason for it.
      if (after.status === 'Not applicable' && (keys.includes('status') || keys.includes('missing'))) {
        if (!allows(req.mi.access, 'Approver')) throw new Refused(403, 'Only an Approver can say that a requirement does not apply.', { code: 'NEEDS_ACCESS', need: 'Approver' });
        if (!logic.saysWhy(after.missing)) throw new Refused(400, 'Say why it does not apply, in at least 15 characters.', { field: 'missing' });
      }
      await db.query(`UPDATE mi_gaps SET ${keys.map((k, i) => `${k} = $${i + 3}`).join(', ')}, updated_at = NOW() WHERE user_id = $1 AND gap_key = $2`, [userId, key, ...keys.map((k) => set[k])]);
      await event(db, userId, req, 'gap', null, { gap_key: key, changes: Object.fromEntries(keys.map((k) => [k, [before[k] ?? null, set[k]]])) });
    });
    const today = logic.todayIST(), settings = await readSettings(pool, userId);
    const models = await loadModels(pool, userId, settings, today);
    const rows = await loadGaps(pool, userId), gaps = trackedGaps(rows, models, logic.summarise(models, judgedRows(settings, rows)), today);
    res.json({ gap: gaps.find((g) => g.key === key), totals: logic.gapTotals(gaps, today) });
  }));

  /** `confirm`: a person saved the page as it is, so the starting values are now the lender's own. */
  const saveSettings = async (db, userId, req, given, { confirm = false, why = null } = {}) => {
    const before = V.toStore(await readSettings(db, userId)), value = V.toStore(given);
    if (JSON.stringify(before) === JSON.stringify(value) && !(confirm && !await settingsSaved(db, userId))) return false;
    await db.query(`INSERT INTO mi_settings (user_id, settings) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET settings = EXCLUDED.settings, updated_at = NOW()`, [userId, JSON.stringify(value)]);
    await event(db, userId, req, 'settings', null, { before, after: value, ...(why && { why }) });
    return true;
  };
  router.put('/settings', safely(async (req, res) => {
    const v = V.settings(req.body);
    if (v.error) throw new Refused(400, v.error);
    const why = V.text(req.body?.reason, 'The reason', 1000, { long: true, explain: true });
    if (why.error) throw new Refused(400, why.error, { field: 'reason' });
    await tx(async (db) => {
      const userId = uid(req), { unset: _unset, ...before } = await readSettings(db, userId), numbers = ({ meanings: _words, ...s }) => s, changed = settingsDiff(numbers(before), numbers(v.value)).length > 0;
      const seen = req.body?.seen ? V.settings(req.body.seen).value : null;
      if (seen && settingsDiff(numbers(before), numbers(seen)).length) throw new Refused(409, 'Somebody saved other settings while this page was open. Nothing of yours is saved yet. Load the page again, and then make your changes.', { code: 'STATE_CHANGED' });
      if (req.body?.meanings === undefined && before.meanings) v.value.meanings = before.meanings;
      // Asking for less is a decision. Where the numbers are those of the policy that the Board approved, the Board took it.
      if (changed && !why.value && easier(before, v.value)) { const p = await policyNow(db, userId, v.value); if (!p || p.differs.length) throw new Refused(400, 'This asks for less than before, or moves the weights. Write down why. The reason is printed in the Board report.', { code: 'NEEDS_REASON', field: 'reason' }); }
      await saveSettings(db, userId, req, v.value, { confirm: true, why: why.value });
    });
    res.json({ settings: v.value });
  }));

  router.get('/template', safely(async (req, res) => {
    res.set({ 'Content-Type': XLSX_TYPE, 'Content-Disposition': 'attachment; filename="model-inventory-template.xlsx"' });
    res.send(await fs.readFile(TEMPLATE));
  }));

  // Two steps with the same file: first what would change, then ?apply=1 with
  // the fingerprint of that preview, so the person saves what they were shown.
  // A list that is too large is a sentence with the limit in it, not a server error.
  const listFile = (req, res, next) => upload.single('file')(req, res, (err) => (err instanceof multer.MulterError ? res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'The file is larger than 5 MB. Leave out columns that Halvor does not read, or split the list.' : 'Choose one file.' }) : (req.file && (req.file.originalname = V.text(Buffer.from(req.file.originalname || '', 'latin1').toString('utf8').replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]+/g, ' '), 'File name', 1000).value || ''), next(err))));
  router.post('/import', listFile, safely(async (req, res) => {
    if (!req.file) throw new Refused(400, 'Choose a file to import.');
    if (!/\.(xlsx|xlsm|xls|csv)$/i.test(req.file.originalname || '')) throw new Refused(400, 'Choose an Excel or CSV file.');
    const columns = typeof req.body?.columns === 'string' ? req.body.columns.slice(0, 200000) : null;
    // Rows in doubt that a person ticked, as "sheet:line".
    let ticked = [];
    try { const v = JSON.parse(String(req.body?.rows || '[]').slice(0, 500000)); if (Array.isArray(v)) ticked = v.filter((x) => typeof x === 'string'); } catch { throw new Refused(400, 'Tick the rows again.'); }
    // What a person answered on the screen for cells that the list leaves out: { "sheet:line": { kind, model_type, source } }.
    let answers = {};
    try { const v = JSON.parse(String(req.body?.answers || '{}').slice(0, 2000000)); if (v && typeof v === 'object' && !Array.isArray(v)) answers = v; } catch { throw new Refused(400, 'Choose the answers again.'); }
    // Rows that look like an entry that is here, and what a person said about each: { "sheet:line": the id of that entry, or "new" }.
    let same = {};
    try { const v = JSON.parse(String(req.body?.same || '{}').slice(0, 2000000)); if (v && typeof v === 'object' && !Array.isArray(v)) same = v; } catch { throw new Refused(400, 'Say again which rows are entries you have.'); }
    const read = (c) => readWorkbook(req.file.buffer, req.file.originalname, { columns: c, rows: ticked, today: logic.todayIST() });
    let book = await read(columns), own = null;
    // The same list comes back every month, so the columns are matched once.
    if (book.match && !columns) {
      const before = (await pool.query(`SELECT detail->'columns' AS columns FROM mi_imports WHERE user_id = $1 AND detail ? 'columns' ORDER BY created_at DESC LIMIT 5`, [uid(req)])).rows;
      own = sameColumns(before.map((x) => x.columns), book.match);
      if (own) { const again = await read(JSON.stringify(own)); if (again.error || again.match) own = null; else { book = again; book.notes.push('The columns were read as in your last import of this list.'); } }
    } else if (columns && columns !== 'ask' && !book.error && !book.match) { try { own = JSON.parse(columns); } catch { own = null; } }
    if (book.error) throw new Refused(400, book.error);
    if (book.match) return res.json({ match: book.match, fields: book.fields, words: book.words });
    const userId = uid(req), apply = req.query.apply === '1', today = logic.todayIST();

    const result = await tx(async (db) => {
      if (apply) await db.query('SELECT mi_ledger_lock($1)', [userId]);
      if (apply) await db.query(`SELECT id FROM mi_models WHERE user_id = $1 FOR UPDATE`, [userId]);
      const settingsNow = await readSettings(db, userId);
      const existing = await loadModels(db, userId, settingsNow, today);
      const by = new Map(existing.map((m) => [m.model_ref.toLowerCase(), m]));
      // A list without IDs: the same name keeps its ID, and a new model gets the next free number.
      const byName = new Map();
      for (const m of existing) byName.set(m.name.toLowerCase(), [...(byName.get(m.name.toLowerCase()) || []), m]);
      const inFile = new Set(book.models.filter((m) => m.model_ref).map((m) => m.model_ref.toLowerCase())), taken = (id) => by.has(id.toLowerCase()) || inFile.has(id.toLowerCase());
      let free = 1;
      const place = (m) => `${m.sheet || ''}:${m.line}`, lc = (v) => String(v).toLowerCase();
      // A row is an entry that is here by its ID, unless the name under that ID is another one: then the IDs may have been given out again.
      const holds = (m) => (m.model_ref ? by.get(lc(m.model_ref)) : null), strange = (m, x) => lc(m.name) !== lc(x.name) && (!alike(m.name, x.name) || (byName.get(lc(m.name)) || []).some((y) => y.id !== x.id));
      const sureOf = new Set(), named = new Set(book.models.filter((m) => !m.model_ref).map((m) => lc(m.name)));
      for (const m of book.models) { const x = holds(m); if (x && !strange(m, x)) sureOf.add(x.id); }
      // Which entries no row of the file names yet, by its ID or by the very same name. Only one of those can be meant by a row that differs.
      const loose = existing.filter((x) => !sureOf.has(x.id) && !named.has(lc(x.name))), looks = [], linked = new Map(), fresh = new Set();
      for (const m of book.models) {
        const holder = holds(m), at = place(m), said = Object.hasOwn(same, at) ? same[at] : null;
        if (holder ? sureOf.has(holder.id) : !m.model_ref && byName.has(lc(m.name))) continue;
        const like = lookLike(m, holder ? loose.filter((x) => x.id !== holder.id) : loose);
        // The same name under another ID comes before the same ID under another name.
        if (holder) like.splice(like[0]?.sure ? 1 : 0, 0, { id: holder.id, model_ref: holder.model_ref, name: holder.name, sure: !like[0]?.sure, because: `It has the ID of ${holder.name}.` });
        let one = said && said !== 'new' ? loose.find((x) => x.id === said) : null;
        if (said && said !== 'new' && !one) throw new Refused(400, `"${m.name}": choose one of the entries that are shown, or say that it is new.`, { field: 'same' });
        if (one && !like.some((x) => x.id === one.id)) like.unshift({ id: one.id, model_ref: one.model_ref, name: one.name, because: 'You linked it yourself.' });
        if (!like.length) continue;
        const l = { at, line: m.line, ...(m.sheet && { sheet: m.sheet }), name: m.name, model_ref: m.model_ref || null, like, said, problem: null };
        looks.push(l);
        if (said === 'new') fresh.add(m);
        if (!one) continue;
        if ([...linked.values()].some((x) => x.id === one.id)) { l.problem = `Another row is ${one.model_ref}, ${one.name}, already.`; continue; }
        linked.set(m, one);
        // The ID in the file is the lender's own, so it takes the place of the one that is here.
        if (!m.model_ref) { m.model_ref = one.model_ref; m.values.model_ref = one.model_ref; inFile.add(lc(one.model_ref)); }
      }
      // An ID that a row takes over has to be free: the entry that has it now needs a row of its own with another ID.
      for (const [m, l] of looks.map((x) => [book.models.find((y) => place(y) === x.at), x])) {
        const holder = holds(m), moved = holder && [...linked].find(([, x]) => x.id === holder.id);
        if (l.said && !l.problem && holder && linked.get(m)?.id !== holder.id && !(moved && lc(moved[0].model_ref) !== lc(holder.model_ref))) l.problem = `${holder.model_ref} is the ID of ${holder.name} here. Say first which row that entry is now, or give this row another ID in your file.`;
      }
      for (const m of book.models) {
        if (m.model_ref) continue;
        // Two models can share a name. The one in the same business area is meant first.
        const known = (byName.get(m.name.toLowerCase()) || []).filter((x) => !inFile.has(x.model_ref.toLowerCase())), area = low(m.values.business_area);
        if (known.length) m.model_ref = (known.find((x) => low(x.business_area) === area) || known[0]).model_ref;
        while (!m.model_ref) { const id = `M-${String(free++).padStart(3, '0')}`; if (!taken(id)) m.model_ref = id; }
        inFile.add(m.model_ref.toLowerCase());
        m.values.model_ref = m.model_ref;
      }
      let held = 0;
      const rows = book.models.map((m) => {
        const link = linked.get(m), old = link || (fresh.has(m) ? undefined : by.get(m.model_ref.toLowerCase()));
        // What was only read between the lines of the list never replaces an answer that is here.
        const known = m.inferred.filter((k) => old?.[k]);
        if (known.length) m = { ...m, values: Object.fromEntries(Object.entries(m.values).filter(([k]) => !known.includes(k))) };
        // Of a new entry, what the file leaves out is asked. The answers are the person's, and the receipt says so.
        const at = place(m), asked = old ? null : review(m);
        if (asked && Object.hasOwn(answers, at)) {
          const said = answer(m, answers[at]);
          if (said.error) throw new Refused(400, said.error, { field: 'answers' });
          if (Object.keys(said.set).length) m = { ...m, values: { ...m.values, ...said.set }, answered: said.set };
        }
        // A file cannot approve: what updateModel would refuse is left out cell by cell, and said, so that the rest still comes in.
        const asks = [], drop = (keys, why, ask = false) => {
          const out = keys.filter((k) => k in m.values && (old[k] ?? null) !== m.values[k]);
          if (ask) asks.push(...out.filter((k) => m.values[k]).map((k) => ({ field: k, value: m.values[k] })));
          m = { ...m, values: Object.fromEntries(Object.entries(m.values).filter(([k]) => !keys.includes(k))), warnings: [...m.warnings, ...out.map((k) => `${C.FIELDS.find((f) => f.key === k).label}: "${m.values[k]}" was left out. ${why}`)] };
        };
        if (old && needsApproval(old, { ...old, ...m.values })) { held++; drop(['status', 'exception_ends_on'], 'Only an Approver can approve that, on the model\'s page.'); }
        if (old && m.values.vendor_contract === 'Yes' && contractSays(old).vendor_contract) drop(['vendor_contract'], 'The clauses on record for its contract do not cover all four.');
        for (const k of ['status', 'kind']) if (old && !allows(req.mi.access, 'Approver') && m.values[k] && backInUse(old, { ...old, [k]: m.values[k] })) drop([k], BACK, true);
        for (const k of ['status', 'kind']) if (old && !allows(req.mi.access, 'Approver') && leavesLive(old, { ...old, ...m.values })) drop([k], k === 'kind' ? 'Only an Approver can call a model that is live or has a risk tier a fixed rule.' : 'Only an Approver can take a live model out of use.', true);
        if (old && !allows(req.mi.access, 'Approver') && typesLater(old, m.values)) drop(['last_validated_on'], TYPED_DATE, true);
        const changed = old ? Object.keys(m.values).filter((k) => (k !== 'model_ref' || link) && (old[k] ?? null) !== m.values[k]) : [];
        if (old && m.claimed && m.claimed !== old.claimed_tier) changed.push('claimed_tier');
        const newScores = m.scoring && (!old || !old.scores || old.scores.some((s, i) => s !== m.scoring.scores[i]));
        return { ...m, old, asked, changed, newScores, asks, waits: !old && !!newEntry(req, m.values).ask, action: !old ? 'new' : changed.length || newScores ? 'update' : 'same' };
      });
      if (existing.length + rows.filter((r) => r.action === 'new').length > MAX_MODELS) throw new Refused(400, `The inventory holds up to ${MAX_MODELS} entries.`);
      // A file must not be a way around the rules: only an Admin changes settings, and
      // where a second person must approve, approvals are made here and not imported.
      const pair = await twoPeople(db, userId), mayset = req.mi.access === 'Admin', notes = [...book.notes];
      if (pair && rows.some((r) => r.approval)) { notes.push('Tier approvals in the file are left out, because a second person must approve in Halvor.'); for (const r of rows) r.approval = null; }
      if (!allows(req.mi.access, 'Approver') && rows.some((r) => r.approval)) { notes.push('Tier approvals in the file are left out. Only an Approver can bring them in.'); for (const r of rows) r.approval = null; }
      const waiting = rows.filter((r) => r.waits).length;
      if (waiting) notes.push(`${waiting === 1 ? 'One new model is' : `${waiting} new models are`} live in the file. ${waiting === 1 ? 'It is saved as To confirm and waits' : 'They are saved as To confirm and wait'} for an Approver.`);
      if (held) notes.push(`${held === 1 ? 'One model is' : `${held} models are`} live in the file, but not approved to go live here. ${held === 1 ? 'Its status stays' : 'Their status stays'} as it is until an Approver approves it on the model's page.`);
      if (book.settings && !mayset) notes.push('Settings in the file are left out. Only an Admin can change them.');
      // Blank answers in a file change nothing, and a file never takes back what was marked done here.
      const answered = new Map((await loadGaps(db, userId)).map((g) => [g.gap_key, g]));
      const gapRows = book.gaps.map((g) => {
        const old = answered.get(g.gap_key) || {}, keep = old.status && (g.status === 'Not started' || (old.status === 'Done' && g.status !== 'Done'));
        const next = { status: keep ? old.status : g.status, ...Object.fromEntries(['owner', 'due_on', 'missing', 'evidence'].map((k) => [k, g[k] ?? old[k] ?? null])) };
        return { gap_key: g.gap_key, ...next, kept: !!keep && old.status !== g.status && g.status !== 'Not started', changes: Object.fromEntries(Object.keys(next).filter((k) => (old[k] ?? (k === 'status' ? 'Not started' : null)) !== next[k]).map((k) => [k, [old[k] ?? null, next[k]]])) };
      });
      const kept = gapRows.filter((g) => g.kept).length, gapsNow = gapRows.filter((g) => Object.keys(g.changes).length);
      if (kept) notes.push(`${kept} ${kept === 1 ? 'requirement is' : 'requirements are'} marked done here but not in the file. ${kept === 1 ? 'It stays' : 'They stay'} done.`);
      if (book.settings && settingsNow.meanings) book.settings.meanings = settingsNow.meanings;
      if (book.settings && book.settings_left?.length) { const unset = (settingsNow.unset || []).filter((k) => book.settings_left.includes(k)); for (const k of book.settings_left) if (k === 'check') for (const t of C.TIERS) book.settings.months[t].check = settingsNow.months[t].check; else book.settings.limits[k] = settingsNow.limits[k]; if (unset.length) book.settings.unset = unset; }
      // As on the settings page: asking for less needs a written reason, and a file has no place for one. The starting values were nobody's decision, so a first file may set them.
      const numbers = ({ meanings: _m, unset: _u, ...x }) => x;
      if (book.settings && mayset && settingsDiff(numbers(settingsNow), numbers(book.settings)).length && await settingsSaved(db, userId) && easier(settingsNow, book.settings)) {
        const p = await policyNow(db, userId, book.settings);
        if (!p || p.differs.length) { notes.push('Settings in the file are left out, because they may ask for less than the ones here. Change them under Settings, where you write down why.'); book.settings = null; }
      }
      const settingsChange = mayset && !!book.settings && JSON.stringify(book.settings) !== JSON.stringify(settingsNow);
      // A model whose row was left out is still in the file.
      const inRows = new Set(book.skipped.map((s) => s.model_ref?.toLowerCase())), known = new Set(rows.filter((x) => x.old).map((x) => x.old.id));
      const missing = existing.filter((m) => !known.has(m.id) && !inRows.has(m.model_ref.toLowerCase())).map((m) => ({ id: m.id, model_ref: m.model_ref, name: m.name, status: m.status }));
      // What the last import said about the same rows is not news. It is counted, and shown when asked for.
      const last = (await db.query(`SELECT detail->'warnings' AS warnings FROM mi_imports WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`, [userId])).rows[0];
      const told = new Set((last?.warnings || []).map((w) => `${w.name}\n${w.text}`));
      const preview = {
        rows: rows.map((r) => ({ line: r.line, ...(r.sheet && { sheet: r.sheet }), model_ref: r.model_ref, name: r.name, action: r.action, changed: r.changed, was: Object.fromEntries(r.changed.map((k) => [k, [r.old[k] ?? null, k === 'claimed_tier' ? r.claimed : r.values[k]]])), scored: !!r.newScores, ...(r.old && r.newScores && { old_points: r.old.scores, points: r.scoring.scores }), ...(r.claimed && { claimed: r.claimed }), ...(r.waits && { waits: true }), approval: r.approval ? r.approval.tier : null, warnings: r.warnings, ...(r.asks.length && { asks: r.asks.map((a) => ({ ...a, now: r.old[a.field] ?? null })) }), ...(r.warnings.some((w) => told.has(`${r.name}\n${w}`)) && { told: r.warnings.filter((w) => told.has(`${r.name}\n${w}`)) }) })),
        // What is still to be said about new entries, with a suggestion where the words of the row hold one.
        looks,
        ask: rows.filter((r) => r.asked).map((r) => ({ at: `${r.sheet || ''}:${r.line}`, line: r.line, ...(r.sheet && { sheet: r.sheet }), name: r.name, used_for: r.values.intended_use?.slice(0, 160) || null, ...r.asked })),
        answered: rows.filter((r) => r.answered).map((r) => ({ line: r.line, ...(r.sheet && { sheet: r.sheet }), model_ref: r.model_ref, name: r.name, set: r.answered })),
        ...(own && { columns: own }), skipped: book.skipped, unread: book.unread, unknown: book.unknown, missing, notes, settings: settingsChange, gaps: gapsNow.length, tests: book.tests.length,
        counts: { new: rows.filter((r) => r.action === 'new').length, update: rows.filter((r) => r.action === 'update').length, same: rows.filter((r) => r.action === 'same').length, skipped: book.skipped.filter((s) => s.problem).length },
      };
      const fingerprint = crypto.createHash('sha256').update(req.file.buffer).update(JSON.stringify(preview)).digest('hex');
      if (!apply) return { ...preview, fingerprint };
      if (req.body?.fingerprint !== fingerprint) throw new Refused(409, 'The inventory or the file changed since the preview. Check it again.', { code: 'PREVIEW_STALE' });

      const unsaid = looks.filter((l) => !l.said || l.problem).length;
      if (unsaid) throw new Refused(409, `${unsaid === 1 ? 'One row looks' : `${unsaid} rows look`} like an entry you have. Say for each if it is the same one or a new one.`, { code: 'SAY_SAME' });
      if (settingsChange) await saveSettings(db, userId, req, book.settings);
      const settings = settingsChange ? book.settings : settingsNow;
      // An ID that goes from one entry to another is taken off the first one before the second gets it.
      for (const r of rows) if (r.old && r.changed.includes('model_ref') && by.has(r.model_ref.toLowerCase())) await db.query(`UPDATE mi_models SET model_ref = '~' || id WHERE user_id = $1 AND id = $2`, [userId, by.get(r.model_ref.toLowerCase()).id]);
      const ids = new Map(), said = (r) => (r.claimed ? { claimed_tier: r.claimed } : {});
      for (const r of rows) {
        const scoring = r.newScores ? { ...r.scoring, scored_on: r.scoring.scored_on || today } : {};
        let m = r.old;
        if (!m) {
          m = await addEntry(db, userId, req, { ...r.values, ...scoring }, { file: req.file.originalname.slice(0, 200), ...said(r), ...(r.answered && { answered: Object.keys(r.answered) }) }, 'imported');
        } else if (r.action === 'update') {
          const values = { ...r.values, ...scoring };
          if (!r.changed.includes('model_ref')) delete values.model_ref;
          const changes = await updateModel(db, userId, m, values, { access: req.mi.access, account: email(req) });
          if (r.changed.includes('claimed_tier')) changes.claimed_tier = [m.claimed_tier, r.claimed];
          await event(db, userId, req, 'imported', m, { file: req.file.originalname.slice(0, 200), changes, ...said(r) });
        }
        ids.set(r.model_ref.toLowerCase(), m.id);
        // What an Editor may not change alone goes to an Approver as a question on the model, once.
        for (const a of r.asks) {
          await db.query(
            `INSERT INTO mi_suggestions (user_id, model_id, kind, payload, made_by, source)
             SELECT $1, $2, 'field', $3::jsonb, $4, $5::jsonb WHERE NOT EXISTS (SELECT 1 FROM mi_suggestions s WHERE s.user_id = $1 AND s.model_id = $2 AND s.payload = $3::jsonb AND NOT EXISTS (SELECT 1 FROM mi_suggestion_decisions d WHERE d.suggestion_id = s.id))`,
            [userId, m.id, JSON.stringify({ field: a.field, value: a.value }), email(req), JSON.stringify({ file: req.file.originalname.slice(0, 200), list: true, quote: `${C.FIELDS.find((f) => f.key === a.field).label}: ${a.value}`, account_email: email(req) })]);
        }
        if (r.approval && r.values.kind !== 'Rule') {
          const [now] = await loadModels(db, userId, settings, today, m.id);
          const have = now.decision;
          const known = have && have.decided_on === r.approval.decided_on && have.decided_by === r.approval.decided_by && have.tier_after === r.approval.tier;
          // An older approval from the file never replaces a newer one made here.
          if (now.calc && !known && r.approval.decided_on <= today && (!have || have.decided_on < r.approval.decided_on)) {
            await decide(db, userId, req, now, { action: 'Imported', tier: r.approval.tier, reason: r.approval.reason || 'Approved in the workbook that was imported.', decidedBy: r.approval.decided_by, decidedOn: r.approval.decided_on });
          }
        }
      }
      for (const t of book.tests) {
        const id = ids.get(t.model_ref.toLowerCase());
        await db.query(
          `INSERT INTO mi_switch_tests (user_id, model_id, tested_on, how, stopped, nothing_calls, fallback_worked, minutes_to_stop, tested_by, result, notes)
           SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11 WHERE NOT EXISTS (SELECT 1 FROM mi_switch_tests WHERE user_id = $1 AND model_id = $2 AND tested_on = $3::date AND how IS NOT DISTINCT FROM $4 AND result = $10)`,
          [userId, id, t.tested_on, t.how, t.stopped, t.nothing_calls, t.fallback_worked, t.minutes_to_stop, t.tested_by, t.result, t.notes]);
      }
      for (const g of gapsNow) {
        await db.query(
          `INSERT INTO mi_gaps (user_id, gap_key, status, owner, due_on, missing, evidence) VALUES ($1,$2,$3,$4,$5,$6,$7)
           ON CONFLICT (user_id, gap_key) DO UPDATE SET status = EXCLUDED.status, owner = EXCLUDED.owner, due_on = EXCLUDED.due_on, missing = EXCLUDED.missing, evidence = EXCLUDED.evidence, updated_at = NOW()`,
          [userId, g.gap_key, g.status, g.owner, g.due_on, g.missing, g.evidence]);
      }
      if (gapsNow.length) await event(db, userId, req, 'gaps_imported', null, { file: req.file.originalname.slice(0, 200), count: gapsNow.length, changes: Object.fromEntries(gapsNow.map((g) => [g.gap_key, g.changes])) });
      const note = receipt(preview, book); if (own) note.detail.columns = withHeads(own, book.heads);
      const saved = (await db.query(`INSERT INTO mi_imports (user_id, file_name, sha256, counts, detail, account_email) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [userId, req.file.originalname.slice(0, 200), crypto.createHash('sha256').update(req.file.buffer).digest('hex'), JSON.stringify(note.counts), JSON.stringify(note.detail), email(req)])).rows[0];
      await event(db, userId, req, 'import_saved', null, { import_id: saved.id, file: req.file.originalname.slice(0, 200), counts: note.counts });
      return { ...preview, applied: true, import_id: saved.id };
    });
    res.json(result);
  }));

  const boardPdf = async (req) => {
    const userId = uid(req), { today, settings, models, summary, gaps, evidence: { unconfirmed, inspector } } = await position(req);
    const decisions = await pool.query(
      `SELECT d.action, d.calc_tier, d.tier_after, d.reason, d.decided_by, d.account_email, to_char(d.decided_on, 'YYYY-MM-DD') AS decided_on, m.name, m.model_ref
         FROM mi_tier_decisions d JOIN mi_models m ON m.id = d.model_id AND m.user_id = d.user_id
        WHERE d.user_id = $1 AND d.decided_on > $2::date - INTERVAL '12 months' ORDER BY d.decided_on DESC, d.id DESC`, [userId, today]);
    // What each finding said, and how serious it was, before anyone changed it.
    const findingsBefore = new Map();
    for (const { id, fields: f } of (await pool.query(`SELECT detail->>'finding_id' AS id, detail->'fields' AS fields FROM mi_events WHERE user_id = $1 AND kind = 'finding_edited' ORDER BY id`, [userId])).rows) {
      const x = findingsBefore.get(id) || {};
      if (f?.title?.[0] && !x.title) x.title = f.title[0];
      if (f?.severity?.[0] && !(RANK[x.severity] >= RANK[f.severity[0]])) x.severity = f.severity[0];
      findingsBefore.set(id, x);
    }
    const pdf = await boardReport({ findingsBefore, inspector: { items: inspector }, organisation: await organisation(userId), preparedBy: email(req), seal: await sealOf(pool, userId), today, models, summary, gaps, gapTotals: logic.gapTotals(gaps, today), unconfirmed, policy: gaps.find((g) => g.key === 'policy')?.policy || null, settings, settingsSaved: await settingsSaved(pool, userId), decisions: decisions.rows });
    return { pdf, entries: models.length, today };
  };
  router.post('/report', safely(async (req, res) => {
    const userId = uid(req), { pdf, entries, today } = await boardPdf(req);
    await hand(req, res, { kind: 'report', what: 'Board report', file: `model-risk-report-${today}.pdf`, type: 'application/pdf', bytes: pdf, detail: { entries } });
  }));

  const evidencePdf = async (req) => {
    const userId = uid(req), { today, models, evidence: shown } = await position(req);
    const pdf = await evidenceReport({ organisation: await organisation(userId), preparedBy: email(req), demo: !!req.mi.demo, today, seal: await sealOf(pool, userId), evidence: shown });
    return { pdf, entries: models.length, today };
  };
  router.post('/evidence', safely(async (req, res) => {
    const userId = uid(req), { pdf, entries, today } = await evidencePdf(req);
    await hand(req, res, { kind: 'evidence_report', what: 'RBI evidence report', file: `rbi-evidence-${today}.pdf`, type: 'application/pdf', bytes: pdf, detail: { entries } });
  }));

  // The same report with every file behind it, each under the exhibit number that the report prints.
  router.post('/evidence/pack', safely(async (req, res) => {
    const userId = uid(req), { evidence: shown, today } = await position(req), list = exhibits(shown.rows).filter((x) => !x.file.taken_back);
    const total = list.reduce((a, x) => a + x.file.size, 0);
    if (total > 300 * 1024 * 1024) throw new Refused(413, 'The files behind the report are more than 300 MB together. Use the copy of everything under Team and security.');
    const pdf = await stamp(req, (await evidencePdf(req)).pdf, 'RBI evidence report', 'RBI evidence report.pdf'), files = [];
    for (const x of list) {
      const f = (await pool.query(`SELECT bytes FROM mi_proof_files WHERE proof_id = $1 AND user_id = $2`, [x.file.id, userId])).rows[0], dot = x.file.file_name.lastIndexOf('.');
      if (!f) continue;
      x.path = `Exhibits/${exhibitLabel(x.no)} ${cleanName(x.file.file_name.slice(0, dot))}.${x.file.file_name.slice(dot + 1).toLowerCase()}`; files.push([x.path, f.bytes]);
    }
    const bytes = zip([['RBI evidence report.pdf', pdf], ['Index of exhibits.xlsx', indexSheet({ organisation: await organisation(userId), today, list: list.filter((x) => x.path) })], ...files]);
    await hand(req, res, { kind: 'evidence_report', what: 'RBI evidence pack', file: `rbi-evidence-pack-${today}.zip`, type: 'application/zip', bytes, detail: { exhibits: files.length } });
  }));

  router.post('/models/:id/paper', safely(async (req, res) => {
    const userId = uid(req), { model, settings } = await detail(userId, req.params.id);
    if (model.kind === 'Rule') throw new Refused(409, 'This is a fixed rule. Whoever approves the rule can do so without this paper.');
    if (model.status === 'Decommissioned') throw new Refused(409, 'This model is no longer in use, so there is nothing to approve.');
    const today = logic.todayIST(), pdf = await committeePaper({ organisation: await organisation(userId), preparedBy: email(req), demo: !!req.mi.demo, today, model, settings, seal: await sealOf(pool, userId) });
    await hand(req, res, { kind: 'committee_paper', model, what: 'Approval paper', file: `approval-paper-${model.model_ref.replace(/[^\w.-]+/g, '-')}-${today}.pdf`, type: 'application/pdf', bytes: pdf });
  }));

  router.post('/models/:id/document', safely(async (req, res) => {
    const userId = uid(req), { model } = await detail(userId, req.params.id);
    if (model.kind === 'Rule') throw new Refused(409, 'This is a fixed rule. Its record already says what it does.');
    const today = logic.todayIST(), { buf, blanks } = modelDocument({ organisation: await organisation(userId), demo: !!req.mi.demo, today, model });
    await hand(req, res, { kind: 'model_document', model, what: 'Model document', file: `model-document-${model.model_ref.replace(/[^\w.-]+/g, '-')}-${today}.docx`, type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', bytes: buf, detail: { found: blanks } });
  }));

  const inventoryFile = async (req) => {
    const userId = uid(req), date = logic.todayIST(), then = await loadAsOf(pool, userId, date);
    return asOfWorkbook({ organisation: await organisation(userId), date, today: date, models: then.models, decisions: then.decisions, ...(await linesAsOf(pool, userId, date, then.models)) });
  };
  addBackupRoutes(router, { safely, Refused });
  addHandoverRoutes(router, { pool, uid, email, safely, tx, signed, stamp, sign, Refused, sealOf, twoPeople, inventoryFile, boardPdf: async (req) => (await boardPdf(req)).pdf, evidencePdf: async (req) => (await evidencePdf(req)).pdf, validationPdf, reviewFiles });

  return router;
}

module.exports = { modelInventoryRouter };

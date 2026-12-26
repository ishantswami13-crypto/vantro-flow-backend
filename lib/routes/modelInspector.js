'use strict';
// lib/routes/modelInspector.js — reads the history behind "What an inspector
// will ask about" (domain/modelInventory/inspector.js). It only reads. `models`
// comes from loadModels, so the lists on each model are already there.

const { inspector } = require('../domain/modelInventory/inspector');

async function loadInspector(db, userId, models, twoPeople) {
  const rows = async (sql) => (await db.query(sql, [userId])).rows;
  const events = await rows(`SELECT kind, model_id, account_email, created_at, CASE WHEN kind IN ('imported', 'changed') THEN jsonb_strip_nulls(jsonb_build_object('changes', detail->'changes')) ELSE detail END AS detail FROM mi_events
    WHERE user_id = $1 AND (kind IN ('scored', 'imported', 'finding_edited') OR (kind = 'team' AND detail->>'did' LIKE 'second person rule%') OR (kind = 'changed' AND detail->'changes' ? 'last_validated_on') OR (kind = 'change' AND detail->>'step' = 'Made')) ORDER BY id`);
  const approvals = await rows(`SELECT model_id, step, to_status, done_by, still_open, account_email, created_at FROM mi_go_live WHERE user_id = $1 ORDER BY id`);
  const decisions = await rows(`SELECT model_id, action, tier_after, decided_by, to_char(decided_on, 'YYYY-MM-DD') AS decided_on, account_email, created_at FROM mi_tier_decisions WHERE user_id = $1 ORDER BY id`);
  const withdrawals = await rows(`SELECT p.model_id, p.file_name, w.taken_by, w.reason, w.account_email, w.created_at FROM mi_proof_withdrawals w JOIN mi_proofs p ON p.id = w.proof_id AND p.user_id = w.user_id WHERE w.user_id = $1 ORDER BY w.id`);
  const tests = await rows(`SELECT model_id, to_char(tested_on, 'YYYY-MM-DD') AS tested_on, created_at FROM mi_switch_tests WHERE user_id = $1 ORDER BY id`);
  return inspector({ models, events, approvals, decisions, withdrawals, tests, twoPeople });
}

module.exports = { loadInspector };

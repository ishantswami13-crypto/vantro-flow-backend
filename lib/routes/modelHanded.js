'use strict';
// lib/routes/modelHanded.js — who follows up a change, an incident or a drill
// today, when somebody handed it over. The last handover counts.

async function handedTo(db, userId) {
  const h = await db.query(`SELECT detail->'handed' AS lines FROM mi_events WHERE user_id = $1 AND kind = 'handed_over' ORDER BY id`, [userId]);
  return new Map(h.rows.flatMap((r) => (r.lines || []).filter((x) => x.kind !== 'findings').map((x) => [x.id, x.to])));
}

module.exports = { handedTo };

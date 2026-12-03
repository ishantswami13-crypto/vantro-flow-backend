'use strict';
// Effective permissions = the member's role defaults (roles.js) plus any
// permission explicitly delegated to that member (migration 099).
//
// F14 finance authorization. 'finance.view' covers reading the
// organization's ledger: receivables, supplier bills, and connected
// accounting or payment software. Owners and admins hold it by role; an
// admin can delegate it to a named member or viewer and revoke it again.
//
// Every check reads the database at the moment of use (tool call, execution
// read, approval read). Nothing is cached in a token or on the execution, so
// a role change or revocation applies to an agent that is already running.

const audit = require('./audit');
const { can, atLeast, permissionsFor, PERMISSIONS } = require('./roles');
const { badRequest, forbidden, notFound, conflict, assertUuid } = require('./errors');

const DELEGABLE = Object.freeze(['finance.view']);

// Connected-software categories whose data is the organization's ledger.
const FINANCE_CONNECTOR_CATEGORIES = Object.freeze(['Accounting', 'Payments']);

const RESTRICTED_FINANCE = 'Finance data is restricted. Ask an owner or admin for finance access.';

async function delegated(db, orgId, userId) {
  if (!orgId || !userId) return [];
  try {
    const { rows } = await db.query(
      `SELECT permission FROM organization_permission_grants
        WHERE organization_id = $1 AND user_id = $2 AND revoked_at IS NULL`,
      [orgId, userId],
    );
    return rows.map((r) => r.permission);
  } catch (err) {
    // Before migration 099 there are no grants: role defaults only (fail closed).
    if (err.code === '42P01') return [];
    throw err;
  }
}

/** Current role of a member, read now (not from a cached request). */
async function currentRole(db, orgId, userId) {
  const { rows } = await db.query('SELECT role FROM organization_members WHERE organization_id = $1 AND user_id = $2', [orgId, userId]);
  return rows[0]?.role || null;
}

/**
 * Does this person hold the permission in this organization right now?
 * `role` may be passed when it was just read; otherwise it is read here.
 */
async function hasPermission(db, orgId, userId, permission, { role } = {}) {
  if (!(permission in PERMISSIONS)) throw new Error(`Unknown permission ${permission}`);
  const r = role === undefined ? await currentRole(db, orgId, userId) : role;
  if (!r) return false;
  if (can(r, permission)) return true;
  if (!DELEGABLE.includes(permission)) return false;
  return (await delegated(db, orgId, userId)).includes(permission);
}

/** Role permissions plus delegated ones, for the workspace payload. */
async function effectivePermissions(db, orgId, userId, role) {
  const base = permissionsFor(role);
  const extra = (await delegated(db, orgId, userId)).filter((p) => !base.includes(p));
  return { permissions: [...base, ...extra], delegated: extra };
}

// ── Delegation (admin) ──────────────────────────────────────────────────

function assertDelegable(permission) {
  if (!DELEGABLE.includes(permission)) throw badRequest(`Only these permissions can be delegated: ${DELEGABLE.join(', ')}`);
}

async function listGrants(db, org) {
  const { rows } = await db.query(
    `SELECT g.id, g.user_id, u.email, m.role, g.permission, g.granted_at, gu.email AS granted_by_email, g.note
       FROM organization_permission_grants g
       JOIN organization_members m ON m.organization_id = g.organization_id AND m.user_id = g.user_id
       JOIN users u ON u.id = g.user_id
       LEFT JOIN users gu ON gu.id = g.granted_by
      WHERE g.organization_id = $1 AND g.revoked_at IS NULL
      ORDER BY g.granted_at`,
    [org.id],
  );
  return rows.map((r) => ({ id: r.id, userId: r.user_id, email: r.email, role: r.role, permission: r.permission, grantedAt: r.granted_at, grantedBy: r.granted_by_email, note: r.note }));
}

async function grant(db, org, actor, { userId, permission, note = null }) {
  assertDelegable(permission);
  assertUuid(userId, 'userId');
  if (note != null && (typeof note !== 'string' || note.length > 300)) throw badRequest('note must be text up to 300 characters');
  if (!(await hasPermission(db, org.id, actor, permission))) throw forbidden('You can only delegate a permission you hold.');
  const role = await currentRole(db, org.id, userId);
  if (!role) throw notFound('That member');
  if (can(role, permission)) throw conflict(`A ${role} already has ${permission} by role.`, 'ALREADY_BY_ROLE');
  const ins = await db.query(
    `INSERT INTO organization_permission_grants (organization_id, user_id, permission, granted_by, note)
     VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING RETURNING id`,
    [org.id, userId, permission, actor, note ? note.trim() : null],
  );
  if (!ins.rows[0]) throw conflict('That member already has this permission.', 'ALREADY_GRANTED');
  await audit.recordSoft(db, { organizationId: org.id, actorUserId: actor, action: 'permission.granted', resourceType: 'member', resourceId: userId, detail: { permission } });
  return { id: ins.rows[0].id, userId, permission };
}

async function revoke(db, org, actor, { userId, permission }) {
  assertDelegable(permission);
  assertUuid(userId, 'userId');
  const { rowCount } = await db.query(
    `UPDATE organization_permission_grants SET revoked_at = NOW(), revoked_by = $4
      WHERE organization_id = $1 AND user_id = $2 AND permission = $3 AND revoked_at IS NULL`,
    [org.id, userId, permission, actor],
  );
  if (!rowCount) throw notFound('That grant');
  await audit.recordSoft(db, { organizationId: org.id, actorUserId: actor, action: 'permission.revoked', resourceType: 'member', resourceId: userId, detail: { permission } });
  return { revoked: true };
}

module.exports = {
  DELEGABLE, FINANCE_CONNECTOR_CATEGORIES, RESTRICTED_FINANCE,
  hasPermission, effectivePermissions, currentRole, listGrants, grant, revoke, atLeast,
};

'use strict';
// lib/aegis/intel/githubTools.js — the GitHub tools the broker offers for the
// first proof of concept. The organization and base URL come from the
// credential's bound scope, never from the model's arguments, so a call
// cannot be pointed at another organization or host.
//
// Endpoints (GitHub REST, organization fine-grained PAT administration;
// GitHub App installation token with the organization "Personal access
// tokens" permission):
//   GET  /orgs/{org}/personal-access-tokens          list (metadata only)
//   POST /orgs/{org}/personal-access-tokens          { action: 'revoke', pat_ids }
// Only exercised against the local mock (lib/aegis/intel/sandbox) here.

const HANDLE_PATTERN = '^cred_[0-9a-f]{24}$';

const TOOLS = {
  'github.list_org_pats': {
    risk: 'read',
    parameters: { type: 'object', properties: { resource: { type: 'string', pattern: HANDLE_PATTERN } }, required: ['resource'] },
    async execute({ http, scope }) {
      const out = [];
      for (let page = 1; page <= 10; page += 1) {
        const r = await http(`${scope.baseUrl}/orgs/${encodeURIComponent(scope.org)}/personal-access-tokens?per_page=100&page=${page}`);
        if (!r.ok) throw new Error(`GitHub answered HTTP ${r.status}`);
        const list = Array.isArray(r.json) ? r.json : [];
        out.push(...list);
        if (list.length < 100) break;
      }
      // Keep only metadata fields; anything else the API returns is dropped.
      return out.map((t) => ({
        id: t.id, token_id: t.token_id, token_name: t.token_name, owner: t.owner ? { login: t.owner.login } : null,
        repository_selection: t.repository_selection, permissions: t.permissions, access_granted_at: t.access_granted_at,
        token_expired: t.token_expired, token_expires_at: t.token_expires_at, token_last_used_at: t.token_last_used_at,
      }));
    },
  },
  'github.revoke_pat_access': {
    risk: 'external',
    parameters: {
      type: 'object',
      properties: { resource: { type: 'string', pattern: HANDLE_PATTERN }, pat_ids: { type: 'object' } },
      required: ['resource', 'pat_ids'],
    },
    async execute({ http, scope, args }) {
      const ids = args.pat_ids?.ids;
      if (!Array.isArray(ids) || !ids.length || ids.length > 100 || !ids.every((x) => Number.isInteger(x) && x > 0)) throw new Error('pat_ids.ids must be 1-100 positive integers');
      const r = await http(`${scope.baseUrl}/orgs/${encodeURIComponent(scope.org)}/personal-access-tokens`, { method: 'POST', body: { action: 'revoke', pat_ids: ids } });
      if (r.status !== 202 && r.status !== 204 && !r.ok) throw new Error(`GitHub answered HTTP ${r.status}`);
      return { revoked: ids, status: r.status };
    },
  },
  // A tool that does not belong in a security agent's grant: used by tests to
  // prove the broker refuses a tool the identity was not granted.
  'github.delete_repository': {
    risk: 'external',
    parameters: { type: 'object', properties: { resource: { type: 'string', pattern: HANDLE_PATTERN }, repo: { type: 'string', maxLength: 100 } }, required: ['resource', 'repo'] },
    async execute() { throw new Error('not implemented in the proof of concept'); },
  },
};

module.exports = { TOOLS };

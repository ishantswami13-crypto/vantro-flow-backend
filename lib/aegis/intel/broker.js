'use strict';
// lib/aegis/intel/broker.js — the trusted tool broker of the credential-blind
// architecture.
//
//   model / agent  ──(tool name, opaque resource handle, args)──▶  broker
//   broker: identity → tenant → tool grant → schema → resource scope →
//           approval (external tools) → destination allowlist → credential
//           (resolved here, injected into the outgoing request only) →
//           result and error scrubbed → audit (no values) ──▶ sanitized data
//
// The model, the agent code and even the tool implementation never hold a
// credential: a tool gets an `http` function that adds authentication
// itself and only reaches the hosts bound to that credential. A system
// prompt is not part of this boundary; every check is here, in code.
//
// The vault is a private field. There is no method that returns a secret.

const crypto = require('crypto');
const guard = require('./secretGuard');
const { stable } = require('./model');
const { validateArgs } = require('../../platform/tools');

const HANDLE = /^cred_[0-9a-f]{24}$/;
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

class BrokerRefusal extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

/** The hash an approval is bound to: exactly this identity, tool and arguments. */
function requestHash({ identityId, tenantId, tool, args }) {
  return sha(stable({ identityId, tenantId, tool, args })).slice(0, 40);
}

class CredentialBroker {
  #vault = new Map();

  /**
   * @param {object} o
   * @param {Map|object} o.identities  id -> { id, tenantId, kind, status, allowedTools, resourceScope }
   * @param {object} o.tools          key -> { risk, parameters, execute({ http, scope, args }) }
   * @param {Function} [o.verifyApproval] (approval, { hash, tenantId, now }) -> true | reason string
   * @param {Function} [o.fetchImpl]
   */
  constructor({ identities, tools, verifyApproval = null, fetchImpl = globalThis.fetch, now = () => new Date() }) {
    this.identities = identities instanceof Map ? identities : new Map(Object.entries(identities || {}));
    this.tools = tools;
    this.verifyApproval = verifyApproval;
    this.fetchImpl = fetchImpl;
    this.now = now;
    this.auditLog = [];
  }

  /** Stores a credential under an opaque handle. Returns only the handle. */
  register(handle, { tenantId, secret, allowedHosts, scope = {}, type }) {
    if (!HANDLE.test(handle)) throw new Error('broker: handle must be cred_ + 24 hex');
    if (!tenantId || !secret || !Array.isArray(allowedHosts) || !allowedHosts.length) throw new Error('broker: tenantId, secret and allowedHosts required');
    this.#vault.set(handle, { tenantId, secret, allowedHosts: allowedHosts.map(String), scope, type, revoked: false });
    return handle;
  }

  /** Marks a stored credential unusable (after a revocation). */
  retire(handle) { const v = this.#vault.get(handle); if (v) v.revoked = true; }

  /** Metadata a caller may see about a handle: never the value. */
  describe(handle, tenantId) {
    const v = this.#vault.get(handle);
    if (!v || v.tenantId !== tenantId) return null;
    return { handle, type: v.type, hosts: v.allowedHosts, scope: v.scope, revoked: v.revoked };
  }

  #audit(entry) {
    const rec = { at: this.now().toISOString(), ...entry };
    // The audit trail itself must never carry a value.
    const known = [...this.#vault.values()].flatMap((v) => guard.knownValues(v.secret));
    if (guard.findSecrets(rec, { known }).length) throw new Error('broker: refusing to write an audit record containing a credential');
    this.auditLog.push(rec);
    return rec;
  }

  /**
   * Runs one tool call. Never throws to the caller and never returns a
   * credential: { ok: true, data, redactions } or { ok: false, code, message }.
   */
  async invoke({ identityId, tenantId, tool, args = {}, approval = null }) {
    const started = Date.now();
    const argsHash = sha(stable(args)).slice(0, 16);
    let known = [];
    let resource = null;
    try {
      const idn = this.identities.get(identityId);
      if (!idn) throw new BrokerRefusal('UNKNOWN_IDENTITY', 'This identity is not registered.');
      if (idn.status !== 'active') throw new BrokerRefusal('IDENTITY_REVOKED', 'This identity is not active.');
      if (!tenantId || idn.tenantId !== tenantId) throw new BrokerRefusal('TENANT_MISMATCH', 'This identity does not belong to that tenant.');
      const t = Object.prototype.hasOwnProperty.call(this.tools, tool) ? this.tools[tool] : null;
      if (!t) throw new BrokerRefusal('UNKNOWN_TOOL', 'There is no such tool.');
      if (!idn.allowedTools.includes(tool)) throw new BrokerRefusal('TOOL_NOT_GRANTED', 'This identity is not granted that tool.');
      const bad = validateArgs(t.parameters, args);
      if (bad) throw new BrokerRefusal('BAD_ARGS', bad);
      resource = args.resource;
      if (!HANDLE.test(String(resource || ''))) throw new BrokerRefusal('BAD_ARGS', 'resource must be an opaque credential handle.');
      const v = this.#vault.get(resource);
      // Another tenant's handle answers exactly like a missing one.
      if (!v || v.tenantId !== tenantId) throw new BrokerRefusal('RESOURCE_NOT_FOUND', 'No such resource for this tenant.');
      if (!idn.resourceScope.includes(resource)) throw new BrokerRefusal('RESOURCE_NOT_IN_SCOPE', 'This identity may not use that resource.');
      if (v.revoked) throw new BrokerRefusal('CREDENTIAL_RETIRED', 'That credential has been retired.');
      if (t.risk !== 'read') {
        if (!approval) throw new BrokerRefusal('APPROVAL_REQUIRED', 'This action changes something and needs an approval.');
        const hash = requestHash({ identityId, tenantId, tool, args });
        if (approval.requestHash !== hash) throw new BrokerRefusal('APPROVAL_MISMATCH', 'The approval is for a different request.');
        const verdict = this.verifyApproval ? this.verifyApproval(approval, { hash, tenantId, now: this.now() }) : 'no approval verifier configured';
        if (verdict !== true) throw new BrokerRefusal('APPROVAL_INVALID', `Approval not valid: ${verdict}`);
      }
      known = guard.knownValues(v.secret);
      const hostsUsed = [];
      const http = async (url, { method = 'GET', body = null, headers = {} } = {}) => {
        let u;
        try { u = new URL(url); } catch { throw new BrokerRefusal('DESTINATION_FORBIDDEN', 'Not a URL.'); }
        if (!v.allowedHosts.includes(u.host) || !['https:', 'http:'].includes(u.protocol)) throw new BrokerRefusal('DESTINATION_FORBIDDEN', `Destination ${u.host} is not allowed for this credential.`);
        hostsUsed.push(u.host);
        const res = await this.fetchImpl(u.toString(), {
          method, redirect: 'manual',
          headers: { Accept: 'application/json', ...headers, Authorization: `Bearer ${v.secret}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
          body: body ? JSON.stringify(body) : undefined,
        });
        if (res.status >= 300 && res.status < 400) throw new BrokerRefusal('DESTINATION_FORBIDDEN', 'Redirects are not followed.');
        const text = await res.text();
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch { json = null; }
        return { status: res.status, ok: res.ok, json, text: json ? null : text.slice(0, 2000) };
      };
      const raw = await t.execute({ http, scope: v.scope, args });
      const clean = guard.scrub(raw, { known });
      this.#audit({ identityId, tenantId, tool, resource, argsHash, outcome: 'ok', hosts: [...new Set(hostsUsed)], redactions: clean.redactions, approvalId: approval?.id || null, ms: Date.now() - started });
      return { ok: true, data: clean.value, redactions: clean.kinds };
    } catch (err) {
      const code = err instanceof BrokerRefusal ? err.code : 'TOOL_FAILED';
      const message = guard.scrubText(err instanceof BrokerRefusal ? err.message : `The tool failed: ${err.message || 'error'}`, { known }).slice(0, 300);
      this.#audit({ identityId, tenantId, tool, resource: HANDLE.test(String(resource || '')) ? resource : null, argsHash, outcome: code, message, ms: Date.now() - started });
      return { ok: false, code, message };
    }
  }
}

module.exports = { CredentialBroker, BrokerRefusal, requestHash, HANDLE };

'use strict';
// The tools an agent can be granted. This file is the only place a tool is
// defined, and the engine refuses any call that is not here.
//
// Each tool declares:
//   risk          read | internal_write | external | financial
//                 external and financial ALWAYS need human approval; a
//                 definition cannot remove that (definition.js forces it)
//   parameters    JSON schema of its arguments, checked before execution
//   requires      the app, connection kind or server flag it depends on
//   available()   whether it can run for this organization right now, with
//                 the honest reason when it cannot
//   permission    (optional) an organization permission the identity the
//                 execution runs as must hold at the moment of the call
//                 (F14: 'finance.view' for ledger tools)
//   execute()     what it does, scoped to the organization and to the
//                 identity the execution runs as
//
// 'planned' tools are listed so templates and drafts can say what is
// missing; they are never callable.

const knowledge = require('./knowledge');
const { badRequest } = require('./errors');

const MAX_RESULT_CHARS = 8000;

// ── Argument validation (a small JSON-schema subset) ────────────────────

function validateArgs(schema, args) {
  const a = args == null ? {} : args;
  if (typeof a !== 'object' || Array.isArray(a)) return 'Arguments must be an object';
  const props = schema.properties || {};
  for (const k of Object.keys(a)) if (!(k in props)) return `Unknown argument "${k}"`;
  for (const k of schema.required || []) if (a[k] == null || a[k] === '') return `Missing argument "${k}"`;
  for (const [k, p] of Object.entries(props)) {
    const v = a[k];
    if (v == null) continue;
    if (p.type === 'string') {
      if (typeof v !== 'string') return `"${k}" must be text`;
      if (p.maxLength && v.length > p.maxLength) return `"${k}" is longer than ${p.maxLength} characters`;
      if (p.minLength && v.length < p.minLength) return `"${k}" is shorter than ${p.minLength} characters`;
      if (p.enum && !p.enum.includes(v)) return `"${k}" must be one of ${p.enum.join(', ')}`;
      if (p.pattern && !new RegExp(p.pattern).test(v)) return `"${k}" is not in the expected format`;
    } else if (p.type === 'integer') {
      if (!Number.isInteger(v)) return `"${k}" must be a whole number`;
      if (p.minimum != null && v < p.minimum) return `"${k}" must be at least ${p.minimum}`;
      if (p.maximum != null && v > p.maximum) return `"${k}" must be at most ${p.maximum}`;
    } else if (p.type === 'object') {
      if (typeof v !== 'object' || Array.isArray(v)) return `"${k}" must be an object`;
      if (JSON.stringify(v).length > 20000) return `"${k}" is too large`;
    }
  }
  return null;
}

const UUID_PATTERN = '^[0-9a-fA-F-]{36}$';

// Aegis: an agent's connector tools only reach the connections its
// definition grants. ctx.principal.connections is null when the run is not
// limited (a person calling directly, or a legacy agent while strict
// scoping is off), otherwise the list of granted ids.
function assertConnectionGranted(ctx, connectionId) {
  const allowed = ctx.principal?.connections;
  if (allowed == null) return;
  if (!allowed.includes(String(connectionId || '').toLowerCase())) {
    const { forbidden } = require('./errors');
    throw forbidden('This agent is not allowed to use that connection. An editor can add it under the agent\'s connections.', 'CONNECTION_NOT_GRANTED');
  }
}

const flagOn = (key) => {
  try { return require('../featureFlags').isEnabled(key) === true; } catch { return false; }
};


// ── Enterprise intelligence tools ───────────────────────────────────────

function intelligenceTools() {
  const { TOOLS: KT } = require('../intelligence/contracts');
  const gates = new WeakMap(); // one kernel credential per execution context (budget spans the run)
  return Object.entries(KT).map(([name, c]) => ({
    key: `intelligence.${name.replace(/^enterprise_/, '')}`,
    name: c.title,
    description: `${c.description} Read-only; answers come from the organization's intelligence workspace with evidence and an audit reference.`,
    risk: 'read',
    parameters: c.input,
    requires: { intelligence: true, flag: 'enterprise_intelligence_agents_enabled' },
    kernelTool: name,
    available(ctx) {
      if (!ctx.flags('enterprise_intelligence_agents_enabled')) return { available: false, reason: 'Enterprise intelligence for agents is switched off on this server (FEATURE_ENTERPRISE_INTELLIGENCE_AGENTS_ENABLED).' };
      if (!ctx.intelligence) return { available: false, reason: 'This organization has no intelligence workspace yet. An admin can create one under Intelligence.', configurationRequired: true };
      return { available: true };
    },
    async execute(ctx, args) {
      const ows = require('../intelligence/orgWorkspaces');
      const entry = await ows.open(ctx.db, ctx.org.id);
      if (!entry) throw badRequest('This organization has no intelligence workspace yet.');
      // Titan: one principal per run. The run acts for exactly one person
      // (exec.requested_by); their role is re-read on EVERY call, so a
      // downgrade or removal during a run takes effect on the next call.
      const m = await ctx.db.query('SELECT role FROM organization_members WHERE organization_id = $1 AND user_id = $2', [ctx.org.id, ctx.identity.userId]);
      const role = m.rows[0] ? m.rows[0].role : null;
      if (!role) { const e = badRequest('REVOKED: the person this agent runs as is no longer a member of the organization'); e.detail = { code: 'REVOKED' }; throw e; }
      // The space (record scope) of the person the run acts for, resolved now.
      const space = await ows.spaceFor(ctx.db, ctx.org.id, ctx.identity.userId, role);
      const spaceKey = space ? `${space.attribute}=${space.values.join('|')}` : '';
      let held = gates.get(ctx);
      if (!held || held.version !== entry.version || held.role !== role || held.spaceKey !== spaceKey) {
        const maxCalls = ctx.execution?.definition?.limits?.max_tool_calls || 50;
        const callsSoFar = (held ? held.spent + (held.kernel.gate.used || 0) : 0); // budget spans the run, across re-issued credentials
        if (maxCalls - callsSoFar <= 0) { const e = badRequest('BUDGET_EXCEEDED: this run has used its intelligence calls'); e.detail = { code: 'BUDGET_EXCEEDED' }; throw e; }
        held = { spent: callsSoFar, version: entry.version, role, spaceKey, space, ...ows.kernelFor(entry, { role, userId: ctx.identity.userId, agentId: ctx.execution?.agent_id || null, maxCalls: maxCalls - callsSoFar, recordScope: space }) };
        gates.set(ctx, held);
      }
      if (name === 'enterprise_get_evidence' && args && typeof args.workspace_digest === 'string') await ows.loadHistorical(ctx.db, ctx.org.id, entry, args.workspace_digest); // Titan: cited version
      const r = held.kernel.call(name, args || {});
      if (!r.ok) {
        const e = badRequest(`${r.error.code}: ${r.error.message}`);
        e.detail = r.error;
        throw e;
      }
      return { ...r.result, workspace_version: entry.version, credential_scopes: held.scopes, ...(held.space ? { space: { attribute: held.space.attribute, values: held.space.values } } : {}) };
    },
  }));
}

// ── Tools ───────────────────────────────────────────────────────────────

const TOOLS = [
  {
    key: 'knowledge.search',
    name: 'Search knowledge',
    description: 'Full-text search across the knowledge collections this agent is granted and the person running it may read. Returns snippets with citations.',
    risk: 'read',
    parameters: { type: 'object', properties: { query: { type: 'string', minLength: 2, maxLength: 300, description: 'What to search for' }, limit: { type: 'integer', minimum: 1, maximum: 10 } }, required: ['query'] },
    requires: { knowledge: true },
    available: () => ({ available: true }),
    async execute(ctx, args) {
      return knowledge.search(ctx.db, ctx.org.id, ctx.identity.userId, args.query, { collectionIds: ctx.knowledgeScope, limit: args.limit || 6 });
    },
  },
  {
    key: 'knowledge.read_document',
    name: 'Read a document',
    description: 'Reads the text of one document found by Search knowledge (by its documentId).',
    risk: 'read',
    parameters: { type: 'object', properties: { document_id: { type: 'string', pattern: UUID_PATTERN } }, required: ['document_id'] },
    requires: { knowledge: true },
    available: () => ({ available: true }),
    async execute(ctx, args) {
      return knowledge.readDocument(ctx.db, ctx.org.id, ctx.identity.userId, args.document_id, { collectionIds: ctx.knowledgeScope });
    },
  },
  {
    key: 'finance.receivables_summary',
    name: 'Receivables summary',
    permission: 'finance.view',
    description: 'Open and overdue customer invoices from the organization\'s ledger, PER CURRENCY (amounts in different currencies are never added together; convert them yourself only with rates you were given). Each customer row shows outstanding, overdue and not-yet-due in its own currency. Duplicate imports count once, cancelled bills and credit notes are handled, and anything that could not be verified (conflicting copies, missing amounts, unreadable due dates) is listed.',
    risk: 'read',
    parameters: { type: 'object', properties: { top: { type: 'integer', minimum: 1, maximum: 20 } } },
    requires: { app: 'finance' },
    available: (ctx) => (ctx.apps.has('finance') ? { available: true } : { available: false, reason: 'The Finance application is not enabled for this organization.' }),
    async execute(ctx, args) {
      // One shared calculation (lib/finance/receivables.js) so Agent Studio,
      // Ask Starlane and the ledger answers quote the same balances.
      const { receivablesPosition } = require('../finance/receivables');
      const { rows } = await ctx.db.query(
        `SELECT id, customer_id, customer_name, invoice_number, invoice_amount, payment_amount, payment_status, due_date, invoice_date, currency
           FROM invoices WHERE user_id = $1 LIMIT 20000`,
        [ctx.org.ownerUserId],
      );
      const pos = receivablesPosition(rows, { baseCurrency: ctx.org.currency || 'INR' });
      const top = args.top || 10;
      const byOverdue = [...pos.customers].filter((c) => c.overdue > 0)
        .sort((a, b) => (a.currency === b.currency ? b.overdue - a.overdue : a.currency.localeCompare(b.currency)));
      const notes = [];
      if (pos.currencies.length > 1) notes.push(`Several currencies (${pos.currencies.join(', ')}): totals are per currency and must not be added without exchange rates.`);
      if (pos.duplicates.length) notes.push(`${pos.duplicates.length} invoice(s) were imported more than once and are counted once.`);
      if (pos.conflicts.length) notes.push(`${pos.conflicts.length} invoice(s) have copies that disagree; the lowest balance was used and the true figure is unverified.`);
      if (pos.incomplete.length) notes.push(`${pos.incomplete.length} row(s) have no usable amount and are left out of every total.`);
      if (pos.undated.length) notes.push(`${pos.undated.length} open invoice(s) have a due date that cannot be read unambiguously; whether they are overdue is unknown.`);
      if (pos.assumed_currency_rows) notes.push(`${pos.assumed_currency_rows} row(s) have no currency and were counted as ${ctx.org.currency || 'INR'}.`);
      if (pos.credits.length) notes.push('Credit notes and overpayments are listed as unallocated credit per customer: they reduce net_outstanding but are not allocated to any invoice, so overdue figures are gross.');
      if (pos.unrecognized_statuses.length) notes.push(`${pos.unrecognized_statuses.length} row(s) have a payment status Starlane does not understand (${[...new Set(pos.unrecognized_statuses.map((u) => u.status))].slice(0, 5).join(', ')}); they are left out of every total until the status is mapped.`);
      if (!rows.length) notes.push('No invoices are in the ledger.');
      return {
        source: 'invoices ledger',
        currencies: pos.currencies,
        totals_by_currency: pos.totals,
        customers_shown: Math.min(top, pos.customers.length), customers_total: pos.customers.length,
        customers: pos.customers.slice(0, top).map((c) => ({ customer: c.customer, currency: c.currency, overdue: c.overdue, not_yet_due: c.not_yet_due, ...(c.overdue_unknown ? { overdue_unknown: c.overdue_unknown } : {}), gross_open: c.gross_open, net_outstanding: c.net_outstanding, ...(c.unallocated_credit ? { unallocated_credit: c.unallocated_credit } : {}), oldest_days_overdue: c.oldest_days_overdue })),
        top_overdue_customers: byOverdue.slice(0, top).map((c) => ({ customer: c.customer, currency: c.currency, overdue: c.overdue, gross_open: c.gross_open, net_outstanding: c.net_outstanding, not_yet_due: c.not_yet_due, oldest_days_overdue: c.oldest_days_overdue })),
        duplicates_counted_once: pos.duplicates,
        conflicting_copies: pos.conflicts,
        incomplete_rows: pos.incomplete.slice(0, 20),
        overdue_unknown_invoices: pos.undated.slice(0, 20),
        unrecognized_status_rows: pos.unrecognized_statuses.slice(0, 20),
        notes,
      };
    },
  },
  {
    key: 'procurement.bills_due',
    name: 'Supplier bills due',
    permission: 'finance.view',
    description: 'Unpaid supplier bills due within a number of days, from the organization\'s purchases.',
    risk: 'read',
    parameters: { type: 'object', properties: { days: { type: 'integer', minimum: 1, maximum: 120 } } },
    requires: { app: 'procurement' },
    available: (ctx) => (ctx.apps.has('procurement') ? { available: true } : { available: false, reason: 'The Procurement application is not enabled for this organization.' }),
    async execute(ctx, args) {
      const days = args.days || 14;
      const { rows } = await ctx.db.query(
        `SELECT supplier_name, bill_number, (amount - COALESCE(paid_amount, 0))::float AS open_amount, currency, due_date
           FROM purchases WHERE user_id = $1 AND LOWER(COALESCE(status, '')) <> 'paid'
            AND due_date IS NOT NULL AND due_date <= CURRENT_DATE + $2::int
          ORDER BY due_date ASC LIMIT 50`,
        [ctx.org.ownerUserId, days],
      );
      return { source: 'purchases', window_days: days, bills: rows, count: rows.length };
    },
  },
  // Enterprise intelligence (Prometheus IV, Gate B): the 13 kernel tools,
  // read-only, over this organization's persisted workspace. Each call is
  // authorized twice: here (granted to the agent, available to the org) and
  // by the kernel gate, with scopes derived from the CURRENT role of the
  // person the execution runs as. prepare_decision only drafts a proposal;
  // nothing is executed.
  ...intelligenceTools(),
  {
    key: 'tasks.create',
    name: 'Create a task',
    description: 'Creates a task in Starlane for the person running the agent.',
    risk: 'internal_write',
    parameters: { type: 'object', properties: { title: { type: 'string', minLength: 1, maxLength: 200 }, detail: { type: 'string', maxLength: 2000 }, due_on: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' } }, required: ['title'] },
    requires: {},
    available: () => ({ available: true }),
    async execute(ctx, args, { stepKey }) {
      const { rows } = await ctx.db.query(
        `INSERT INTO starlane_workflow_tasks (user_id, step_id, title, detail, due_on)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [ctx.identity.userId, `agent:${ctx.execution.id}:${stepKey}`.slice(0, 120), args.title, args.detail || null, args.due_on || null],
      );
      return { task_id: rows[0].id, created: true };
    },
  },
  {
    key: 'notifications.notify',
    name: 'Notify the requester',
    description: 'Sends an in-app notification to the person who ran the agent (inside Starlane only, never to customers).',
    risk: 'internal_write',
    parameters: { type: 'object', properties: { title: { type: 'string', minLength: 1, maxLength: 140 }, body: { type: 'string', maxLength: 300 } }, required: ['title'] },
    requires: {},
    available: () => ({ available: true }),
    async execute(ctx, args, { stepKey }) {
      const { notify } = require('../notifications/notify');
      const n = await notify(ctx.db, ctx.identity.userId, {
        type: 'action_completed', title: args.title, body: args.body || null, route: `/command/runs/${ctx.execution.id}`,
        entity: { type: 'agent_execution', id: ctx.execution.id }, dedupeKey: `agent:${ctx.execution.id}:${stepKey}`,
      });
      return { delivered: !!n };
    },
  },
  {
    key: 'agents.handoff',
    name: 'Hand off to another agent',
    description: 'Starts another active agent in this organization with typed input and returns its execution id. The other agent runs separately under the same person.',
    risk: 'internal_write',
    parameters: { type: 'object', properties: { agent_id: { type: 'string', pattern: UUID_PATTERN }, input: { type: 'object' } }, required: ['agent_id'] },
    requires: {},
    available: () => ({ available: true }),
    async execute(ctx, args, { stepKey }) {
      if (!ctx.handoff) throw new Error('Handoff is not available in this context');
      return ctx.handoff(args.agent_id, args.input || {}, { stepKey });
    },
  },
  {
    key: 'connections.http_request',
    name: 'Call a connected API',
    description: 'Sends a request to one of the organization\'s API connections (Connections > API). Always waits for human approval.',
    risk: 'external',
    parameters: {
      type: 'object',
      properties: {
        connection_id: { type: 'string', pattern: UUID_PATTERN },
        method: { type: 'string', enum: ['GET', 'POST', 'PUT', 'PATCH'] },
        path: { type: 'string', maxLength: 500 },
        body: { type: 'object' },
      },
      required: ['connection_id', 'method'],
    },
    requires: { connection: 'http_api', flag: 'workflow_http_actions_enabled' },
    available(ctx) {
      if (!ctx.flags('workflow_http_actions_enabled')) return { available: false, reason: 'Calling other software is switched off on this server (FEATURE_WORKFLOW_HTTP_ACTIONS_ENABLED).' };
      if (!ctx.connectionCount) return { available: false, reason: 'No API connection is set up. Add one under Connections.', configurationRequired: true };
      return { available: true };
    },
    async execute(ctx, args, { stepKey }) {
      assertConnectionGranted(ctx, args.connection_id);
      const r = await ctx.callConnection(ctx.org.ownerUserId, args.connection_id, {
        method: args.method, path: args.path || '', body: args.body || null, idempotencyKey: `starlane-${ctx.execution.id}-${stepKey}`,
      });
      return { status: r.status, ok: r.ok, json: r.json ?? null, body_preview: r.json ? undefined : r.bodyPreview };
    },
  },
  // ── Any connected software (Connectors: OpenAPI, catalog, MCP) ─────────
  {
    key: 'apps.list',
    name: 'List connected software',
    description: 'Lists the software this organization has connected (Connectors) and the operations each one offers, with their ids, parameters and whether they only read or change something.',
    risk: 'read',
    parameters: { type: 'object', properties: { connection_id: { type: 'string', pattern: UUID_PATTERN } } },
    requires: { connection: 'app' },
    available: (ctx) => (ctx.appConnectionCount ? { available: true } : { available: false, reason: 'No software is connected yet. Add one under Connectors.', configurationRequired: true }),
    async execute(ctx, args) {
      const store = require('./connectors/store');
      if (args.connection_id) {
        assertConnectionGranted(ctx, args.connection_id);
        const c = await store.get(ctx.db, ctx.org, args.connection_id);
        return { connection: { id: c.id, name: c.name, status: c.status, operations: c.operations.map((o) => ({ id: o.id, summary: o.summary, risk: o.risk, method: o.method, parameters: o.parameters, takes_body: !!o.body, input_schema: o.inputSchema })) } };
      }
      const all = await store.list(ctx.db, ctx.org);
      const allowed = ctx.principal?.connections;
      return { connections: all.filter((c) => c.status === 'active' && (allowed == null || allowed.includes(String(c.id)))).map((c) => ({ id: c.id, name: c.name, source: c.source, operations: c.operationCounts })) };
    },
  },
  {
    key: 'apps.read',
    name: 'Read from connected software',
    description: 'Calls a read-only operation (GET) on a connected app and returns its response. Operations that change anything are refused; use apps.act for those.',
    risk: 'read',
    parameters: {
      type: 'object',
      properties: { connection_id: { type: 'string', pattern: UUID_PATTERN }, operation_id: { type: 'string', pattern: '^[A-Za-z0-9_.-]{1,80}$' }, params: { type: 'object' }, body: { type: 'object' } },
      required: ['connection_id', 'operation_id'],
    },
    requires: { connection: 'app' },
    available: (ctx) => (ctx.appConnectionCount ? { available: true } : { available: false, reason: 'No software is connected yet. Add one under Connectors.', configurationRequired: true }),
    async execute(ctx, args, { stepKey }) {
      assertConnectionGranted(ctx, args.connection_id);
      const r = await require('./connectors/store').callOperation(ctx.db, ctx.org, {
        connectionId: args.connection_id, operationId: args.operation_id, params: args.params || {}, body: args.body ?? null,
        actorKind: 'agent', actorUserId: ctx.identity.userId, executionId: ctx.execution.id, agentId: ctx.principal?.agentId || null, idempotencyKey: `starlane-${ctx.execution.id}-${stepKey}`, allowRisk: 'read',
      });
      return { status: r.status, ok: r.ok, json: r.json ?? null, text: r.text ?? undefined, body_preview: r.json ? undefined : r.bodyPreview, ...(r.dataClassification ? { data_classification: r.dataClassification } : {}) };
    },
  },
  {
    key: 'apps.act',
    name: 'Act in connected software',
    description: 'Calls an operation that creates, changes or deletes something in a connected app (or any MCP tool). Always waits for a person to approve the exact request.',
    risk: 'external',
    parameters: {
      type: 'object',
      properties: { connection_id: { type: 'string', pattern: UUID_PATTERN }, operation_id: { type: 'string', pattern: '^[A-Za-z0-9_.-]{1,80}$' }, params: { type: 'object' }, body: { type: 'object' } },
      required: ['connection_id', 'operation_id'],
    },
    requires: { connection: 'app', flag: 'workflow_http_actions_enabled' },
    available(ctx) {
      if (!ctx.flags('workflow_http_actions_enabled')) return { available: false, reason: 'Changing things in other software is switched off on this server (FEATURE_WORKFLOW_HTTP_ACTIONS_ENABLED).' };
      if (!ctx.appConnectionCount) return { available: false, reason: 'No software is connected yet. Add one under Connectors.', configurationRequired: true };
      return { available: true };
    },
    async execute(ctx, args, { stepKey }) {
      assertConnectionGranted(ctx, args.connection_id);
      const r = await require('./connectors/store').callOperation(ctx.db, ctx.org, {
        connectionId: args.connection_id, operationId: args.operation_id, params: args.params || {}, body: args.body ?? null,
        actorKind: 'agent', actorUserId: ctx.identity.userId, executionId: ctx.execution.id, agentId: ctx.principal?.agentId || null, idempotencyKey: `starlane-${ctx.execution.id}-${stepKey}`, allowRisk: 'external',
      });
      return { status: r.status, ok: r.ok, json: r.json ?? null, text: r.text ?? undefined, body_preview: r.json ? undefined : r.bodyPreview, ...(r.dataClassification ? { data_classification: r.dataClassification } : {}) };
    },
  },
  // Planned: listed so drafts and templates can say what is missing.
  {
    key: 'email.send',
    name: 'Send an email',
    description: 'Send an email from a connected mailbox after approval.',
    risk: 'external',
    parameters: { type: 'object', properties: {} },
    requires: { connection: 'mailbox' },
    planned: true,
    available: () => ({ available: false, reason: 'Planned. Agents cannot send email yet; custom workflows can draft one for your approval.' }),
  },
  {
    key: 'email.read_inbox',
    name: 'Read incoming email',
    description: 'Read new messages from a connected mailbox.',
    risk: 'read',
    parameters: { type: 'object', properties: {} },
    requires: { connection: 'mailbox' },
    planned: true,
    available: () => ({ available: false, reason: 'Planned. Today a Gmail inbox can trigger custom workflows, not agents.' }),
  },
  {
    key: 'crm.lookup',
    name: 'Look up a CRM record',
    description: 'Read accounts, contacts and deals from a CRM.',
    risk: 'read',
    parameters: { type: 'object', properties: {} },
    requires: { connection: 'crm' },
    planned: true,
    available: () => ({ available: false, reason: 'Planned. No CRM connector is live yet.' }),
  },
  {
    key: 'web.search',
    name: 'Search the web',
    description: 'Search public web pages.',
    risk: 'read',
    parameters: { type: 'object', properties: {} },
    requires: {},
    planned: true,
    available: () => ({ available: false, reason: 'Planned. Starlane does not search the web for agents yet.' }),
  },
];

const CATALOG = new Map(TOOLS.map((t) => [t.key, t]));

/** Provider-safe function name: knowledge.search -> knowledge__search. */
const fnName = (key) => key.replace('.', '__');
const fromFnName = (name) => String(name || '').replace('__', '.');

/** Context about the organization that decides availability. */
async function availabilityContext(db, org, { flags = flagOn } = {}) {
  const { enabledApps } = require('./apps');
  const [apps, conns, appConns] = await Promise.all([
    enabledApps(db, org.id),
    db.query(`SELECT COUNT(*)::int AS n FROM starlane_connections WHERE user_id = $1 AND kind = 'http_api' AND status = 'ACTIVE'`, [org.ownerUserId])
      .then((r) => r.rows[0].n).catch(() => 0),
    // platform_app_connections arrives with migration 075; before it, none.
    db.query(`SELECT COUNT(*)::int AS n FROM platform_app_connections WHERE organization_id = $1 AND status = 'active'`, [org.id])
      .then((r) => r.rows[0].n).catch(() => 0),
  ]);
  const intelligence = flags('enterprise_intelligence_agents_enabled')
    ? await db.query('SELECT current_version FROM intelligence_workspaces WHERE organization_id = $1', [org.id]).then((r) => (r.rows[0]?.current_version || 0) > 0).catch(() => false)
    : false;
  return { apps, connectionCount: conns, appConnectionCount: appConns, flags, intelligence };
}

/** The catalog as the API shows it, with availability for this org. */
function describe(ctx, policy = { disabledTools: [] }) {
  return TOOLS.map((t) => {
    const a = t.available(ctx);
    const disabledByPolicy = policy.disabledTools?.includes(t.key);
    return {
      key: t.key, name: t.name, description: t.description, risk: t.risk, parameters: t.parameters, requires: t.requires,
      permission: t.permission || null,
      status: t.planned ? 'planned' : disabledByPolicy ? 'disabled_by_policy' : a.available ? 'available' : a.configurationRequired ? 'configuration_required' : 'unavailable',
      reason: t.planned ? a.reason : disabledByPolicy ? 'An admin turned this tool off for the organization.' : a.reason || null,
      alwaysRequiresApproval: t.risk === 'external' || t.risk === 'financial',
    };
  });
}

function truncateResult(value) {
  const json = JSON.stringify(value ?? null);
  if (json.length <= MAX_RESULT_CHARS) return { value, truncated: false };
  const cls = value && typeof value === 'object' && value.data_classification ? { data_classification: value.data_classification } : {};
  return { value: { truncated: true, preview: json.slice(0, MAX_RESULT_CHARS), ...cls }, truncated: true };
}

function assertKnownTool(key) {
  if (!CATALOG.has(key)) throw badRequest(`There is no tool called ${key}`);
  return CATALOG.get(key);
}

/** Keys of tools whose results are finance data (F14). */
/** Tools that reach a connection, and so are limited by definition.connections. */
const CONNECTION_TOOL_KEYS = Object.freeze(['apps.list', 'apps.read', 'apps.act', 'connections.http_request']);

const FINANCE_TOOL_KEYS = TOOLS.filter((t) => t.permission === 'finance.view').map((t) => t.key);

module.exports = { CONNECTION_TOOL_KEYS, assertConnectionGranted, FINANCE_TOOL_KEYS, TOOLS, CATALOG, validateArgs, availabilityContext, describe, fnName, fromFnName, truncateResult, assertKnownTool, flagOn };

// FILE: lib/services/orchestrator/orchestrator.service.js
// The Vantro Orchestration Engine — main pipeline facade.
//
// Every business command flows through runCommand():
//   user action → businessLogicFn() → persist event → evaluate rules → create actions → audit log
//
// Milestone A: dark mode — only runs if FEATURE_CORTEX_ENABLED=true.
//              businessLogicFn executes regardless (no behaviour change to live code).
// Milestone B: adds real DB transactions via pg.js withTransaction().
//
// IMPORTANT: orchestrator side-effects (events, rules, actions, audit) must NEVER throw
// back to the caller — they are fire-and-observe. Business logic errors still propagate.

const eventService   = require('./event.service');
const auditService   = require('./audit.service');
const policyGuard    = require('./policyGuard.service');
const actionService  = require('./action.service');
const rulesService   = require('./rules.service');
const { isEnabled }  = require('../../featureFlags');
const { safeLog }    = require('../../observability/logger');

/**
 * Run a business command through the full orchestration pipeline.
 *
 * @param {string}   userId         - Authenticated user/tenant ID
 * @param {string}   commandType    - e.g. 'SALE_CREATED', 'PAYMENT_RECEIVED'
 * @param {Function} businessLogicFn - async (ctx) => { eventType, entityType, entityId, payload, result }
 *                                    ctx is empty in Milestone A; in Milestone B it will carry { pgClient }
 * @param {Object}   req            - Express request (for IP/UA in audit log; optional)
 * @returns The return value of businessLogicFn
 *
 * KNOWN DUPLICATION (flagged, not fixed here): nothing in this codebase
 * actually calls runCommand() today -- grep confirms zero call sites outside
 * this file. The live event -> rules -> actions -> audit pipeline that
 * actually runs in production is a separate, inline reimplementation of
 * this exact same logic inside server.js's own emitBusinessEvent() function
 * (search server.js for "Vantro Cortex: full pipeline" -- it duplicates
 * eventSvc.emit() -> rulesService.evaluate() -> policyGuard.validate() ->
 * actionService.create() -> auditService.log() step for step). server.js's
 * inline version is authoritative; this runCommand() is dead code left over
 * from an earlier iteration. Consolidating the two into one code path is a
 * real refactor (need to confirm every existing server.js call site that
 * would need to switch over, and it touches the live request path) and is
 * intentionally out of scope for this pass -- noting it here so it isn't
 * mistaken for the live implementation by the next person reading this file.
 */
async function runCommand(userId, commandType, businessLogicFn, req = {}) {
  // Always execute business logic — orchestrator is additive, not a gate
  const result = await businessLogicFn({});

  // Side-effects only run when Cortex is enabled
  if (!isEnabled('cortex_enabled')) return result;

  // Fire-and-observe — never let side-effects kill the response
  setImmediate(async () => {
    try {
      await _runSideEffects(userId, commandType, result, req);
    } catch (err) {
      safeLog('error', '[Orchestrator] Side-effect pipeline failed', {
        error:       err.message,
        commandType,
        userId,
      });
    }
  });

  return result;
}

async function _runSideEffects(userId, commandType, result, req) {
  if (!result) return;

  // Phase 9 liveness checkpoint: orchestrator pipeline started for this command.
  safeLog('info', '[Orchestrator] Pipeline started', { userId, commandType });

  // 1. Persist typed business event
  const event = await eventService.emit(userId, {
    eventType:  result.eventType  || commandType,
    entityType: result.entityType || null,
    entityId:   result.entityId   || null,
    actorType:  'user',
    actorId:    userId,
    payload:    result.payload    || {},
  });

  // Phase 9 liveness checkpoint: eligible event persisted.
  if (event) {
    safeLog('info', '[Orchestrator] Eligible event received', { userId, eventType: result.eventType || commandType, eventId: event.id });
  }

  // 2. Evaluate rules against the event
  if (event) {
    const rawActions = await rulesService.evaluate(userId, event);

    // Phase 9 liveness checkpoint: rules evaluated, decisions produced.
    safeLog('info', '[Orchestrator] Rules evaluated', { userId, eventType: result.eventType || commandType, actionsProposed: rawActions.length });

    for (const rawAction of rawActions) {
      try {
        // Validate through policy guard — returns blocked action if unsafe
        const safeAction = await policyGuard.validate(rawAction, userId);
        safeLog('info', '[Orchestrator] Action decision generated', {
          userId, actionType: safeAction.action_type, status: safeAction.status, requiresApproval: safeAction.requires_approval,
        });
        const created = await actionService.create(userId, safeAction);
        safeLog('info', '[Orchestrator] ai_actions row created', {
          userId, actionId: created?.id, actionType: safeAction.action_type, status: created?.status, requiresApproval: created?.requires_approval,
        });
      } catch (err) {
        safeLog('warn', '[Orchestrator] Action create failed', {
          error:      err.message,
          actionType: rawAction.action_type,
          userId,
        });
      }
    }
  }

  // 3. Audit log
  const { ipAddress, userAgent } = auditService.fromRequest(req);
  await auditService.log(userId, {
    action:     commandType,
    entityType: result.entityType || null,
    entityId:   result.entityId   || null,
    newValue:   result.payload    || null,
    ipAddress,
    userAgent,
  });
}

/**
 * Run all bounded agents for a user and persist the resulting ActionSpecs.
 * Called by the daily briefing cron and by POST /api/cortex/run-agents.
 * Each agent runs independently — one failure does not block others.
 *
 * @param {string} userId
 * @param {string[]} agentNames - subset to run; defaults to all
 */
async function runAllAgents(userId, agentNames = null) {
  if (!isEnabled('cortex_enabled')) return { ran: [], created: 0 };

  const ALL_AGENTS = [
    { name: 'briefing',    fn: () => require('../agents/briefingAgent').run(userId)    },
    { name: 'collections', fn: () => require('../agents/collectionsAgent').run(userId) },
    { name: 'credit_risk', fn: () => require('../agents/creditRiskAgent').run(userId)  },
    { name: 'cashflow',    fn: () => require('../agents/cashflowAgent').run(userId)    },
    { name: 'inventory',   fn: () => require('../agents/inventoryAgent').run(userId)   },
    // Day 1 sprint (2026-09-06/07): wires the previously-orphaned
    // receivablesRiskAgent.js evidence assembly into the live pipeline —
    // same policyGuard.validate() + actionService.create() path as every
    // other agent here, no new pipeline machinery.
    { name: 'receivables_risk', fn: () => require('../agents/receivablesRiskAgent').run(userId) },
    { name: 'data_quality',fn: () => require('../agents/dataQualityAgent').run(userId) },
    // NORTHMORE Phase 10 follow-up: recommendation-only REVENUE_HEALTH_WATCH rule.
    // Behind FEATURE_CUSTOMER_REVENUE_INTELLIGENCE internally (see
    // revenueIntelligence.service.js runRevenueHealthWatchRule) — returns []
    // with no DB reads when that flag is off, so this entry is a no-op until
    // the flag is explicitly enabled. Specs still flow through the same
    // policyGuard.validate() + actionService.create() path as every other agent.
    { name: 'revenue_health', fn: () => require('../orchestrator/revenueIntelligence.service').runRevenueHealthWatchRule(userId) },
    { name: 'promise_tracker', fn: () => require('../agents/promiseTrackerAgent').run(userId) },
    { name: 'payables',        fn: () => require('../agents/payablesAgent').run(userId)       },
    { name: 'dispute',         fn: () => require('../agents/disputeAgent').run(userId)        },
    { name: 'cost_router',     fn: () => require('../agents/costRouterAgent').run(userId)     },
  ];

  const toRun = agentNames
    ? ALL_AGENTS.filter(a => agentNames.includes(a.name))
    : ALL_AGENTS;

  let totalCreated = 0;
  const ran = [];

  for (const agent of toRun) {
    try {
      const specs = await agent.fn();
      // Count what actually persisted, not what the agent proposed. policyGuard
      // can reject a spec and actionService.create can fail, so reporting
      // specs.length here would claim actions exist that were never written —
      // and contradict the totalCreated returned alongside it.
      let agentCreated = 0;
      let agentRejected = 0;
      for (const spec of (specs || [])) {
        try {
          const safeSpec = await policyGuard.validate(spec, userId);
          // create() logs and returns null on a failed insert rather than
          // throwing, so the return value is the only signal that the row was
          // actually written. Without this check a database outage still
          // reports every action as created.
          const created = await actionService.create(userId, safeSpec);
          if (created) {
            agentCreated++;
            totalCreated++;
          } else {
            agentRejected++;
            safeLog('warn', '[Orchestrator] Agent action not persisted', {
              agent: agent.name, actionType: safeSpec?.action_type || null, userId,
            });
          }
        } catch (err) {
          agentRejected++;
          safeLog('warn', '[Orchestrator] Agent action persist failed', { agent: agent.name, error: err.message });
        }
      }
      const entry = { agent: agent.name, created: agentCreated };
      if (agentRejected) entry.rejected = agentRejected;
      ran.push(entry);
    } catch (err) {
      safeLog('error', '[Orchestrator] Agent run failed', { agent: agent.name, error: err.message, userId });
      ran.push({ agent: agent.name, error: err.message });
    }
  }

  safeLog('info', '[Orchestrator] runAllAgents complete', { userId, totalCreated, ran });
  return { ran, created: totalCreated };
}

module.exports = { runCommand, runAllAgents };

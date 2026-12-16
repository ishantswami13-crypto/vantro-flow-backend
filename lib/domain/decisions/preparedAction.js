// FILE: lib/domain/decisions/preparedAction.js
// Objective-driven execution for one decision: turn the chosen intervention
// into a prepared action that cannot run until a second, authorised person
// approves it, that withdraws itself when the facts it relied on change, and
// whose outcome is checked against the prediction.
//
//   prepare()   maker (needs decision.prepare) builds the action: steps,
//               messages (fixed templates), spend, the objective it serves
//               (which order lines it should keep on time) and a fingerprint
//               of the facts it assumed.
//   authorize() checker (needs decision.approve, plus spend.approve when it
//               costs money) approves; maker != checker; same tenant; refused
//               if the facts changed since preparation.
//   isStale()   compares the current facts' fingerprint.
//   simulate()  runs the plan in a simulated world where the action happened
//               and returns the order lines that end on time. It never sends
//               anything: external sending is a separate flag
//               (FEATURE_EXTERNAL_MESSAGE_SENDING_ENABLED) and is not read here.
//   verify()    compares observed against predicted, line by line:
//               MATCHED, DIVERGED (with which lines) or UNVERIFIABLE.

const { planFulfilment } = require('./commitments');
const { customerUpdateMessage } = require('./detectors/supplierDelay');
const { can } = require('../semantics/model');
const { digest } = require('./decisionLedger');

class ActionError extends Error { constructor(code, message) { super(message); this.code = code; } }

/** The facts an action depends on, reduced to a fingerprint. */
function factsFingerprint(inputs, delayedLine) {
  const line = inputs.inbound.find((l) => l.purchaseLineId === delayedLine.purchaseLineId) || {};
  return digest({
    eta: line.expectedAt || null,
    received: line.receivedQuantity || 0,
    stock: inputs.stock.map((s) => [s.productId, s.onHand]).sort(),
    orders: inputs.orderLines.map((o) => [o.orderLineId, o.quantity, o.neededBy]).sort(),
    // Only present when the plan uses build lead times, so fingerprints of
    // every earlier decision are unchanged.
    ...(inputs.buildDays ? { build: Object.entries(inputs.buildDays).sort() } : {}),
    ...(inputs.buildSlots ? { slots: Object.entries(inputs.buildSlots).sort() } : {}),
  });
}

function supplierExpediteMessage({ supplier, poRef, productName, newDay }) {
  return `Dear ${supplier}, please confirm in writing that ${poRef}${productName ? ` (${productName})` : ''} can be delivered by ${newDay}, and the expedite charge. We will confirm the order change on receipt of your written confirmation.`;
}

function prepare({ tenantId, comparison, optionKey, inputs, delayedLine, maker }) {
  if (!maker || maker.tenantId !== tenantId) throw new ActionError('FORBIDDEN', 'maker belongs to another tenant');
  if (!can(maker, 'decision.prepare')) throw new ActionError('FORBIDDEN', 'needs decision.prepare');
  const opt = comparison.options.find((o) => o.key === optionKey);
  if (!opt) throw new ActionError('BAD_INPUT', `no option ${optionKey}`);
  if (opt.money.totalBase == null) throw new ActionError('BAD_INPUT', `${optionKey} has no price yet; get the quote first`);
  const line = inputs.inbound.find((l) => l.purchaseLineId === delayedLine.purchaseLineId) || {};
  const product = inputs.products.find((p) => p.id === delayedLine.productId);
  const steps = [];
  if (optionKey === 'EXPEDITE') steps.push({ type: 'SUPPLIER_REQUEST', to: line.supplier, text: supplierExpediteMessage({ supplier: line.supplier, poRef: line.poRef, productName: product && product.name, newDay: comparison.assumptions.expedite.newDay }) });
  if (optionKey === 'REALLOCATE') steps.push({ type: 'INTERNAL_ALLOCATION', text: `Reserve stock for ${comparison.atRisk.length} at-risk line(s) ahead of later orders.` });
  // Customers whose lines stay late under this option get an update.
  for (const l of opt.outcome.late) {
    const src = inputs.orderLines.find((o) => o.orderLineId === l.orderLineId);
    steps.push({ type: 'CUSTOMER_UPDATE', to: l.customerName, orderId: l.orderId, text: customerUpdateMessage({ customerName: l.customerName, orderRef: l.orderId, productName: src && src.productName, neededBy: src && src.neededBy, revisedDate: null }) });
  }
  const objective = {
    statement: `Keep ${comparison.atRisk.length - opt.outcome.late.filter((l) => comparison.atRisk.includes(l.orderLineId)).length} of ${comparison.atRisk.length} at-risk order line(s) on their promised date`,
    measure: 'order lines ON_TIME in the plan after the action, among the lines at risk',
    predictedOnTime: comparison.atRisk.filter((id) => !opt.outcome.late.some((l) => l.orderLineId === id)),
    predictedLate: opt.outcome.late.map((l) => l.orderLineId),
  };
  return {
    id: `act_${digest({ tenantId, optionKey, at: delayedLine, f: factsFingerprint(inputs, delayedLine) }).slice(0, 16)}`,
    tenantId,
    optionKey,
    status: 'PENDING_APPROVAL',
    steps,
    spend: opt.directCost || 0,
    objective,
    factsFingerprint: factsFingerprint(inputs, delayedLine),
    maker: { id: maker.id, roles: maker.roles },
    policy: {
      requires: ['decision.approve', ...(opt.directCost ? ['spend.approve'] : [])],
      makerCheckerRequired: true,
      externalSending: 'not performed by this module; FEATURE_EXTERNAL_MESSAGE_SENDING_ENABLED governs any send',
    },
  };
}

function isStale(action, inputs, delayedLine) {
  return action.factsFingerprint !== factsFingerprint(inputs, delayedLine);
}

function authorize(action, checker, { inputs, delayedLine }) {
  if (!checker || checker.tenantId !== action.tenantId) throw new ActionError('FORBIDDEN', 'checker belongs to another tenant');
  if (checker.id === action.maker.id) throw new ActionError('FORBIDDEN', 'the person who prepared an action cannot also approve it');
  for (const p of action.policy.requires) if (!can(checker, p)) throw new ActionError('FORBIDDEN', `needs ${p}`);
  if (action.status !== 'PENDING_APPROVAL') throw new ActionError('CONFLICT', `action is ${action.status}`);
  if (isStale(action, inputs, delayedLine)) {
    action.status = 'WITHDRAWN_STALE';
    throw new ActionError('STALE', 'The facts this action relied on have changed; it was withdrawn. Re-run the comparison.');
  }
  action.status = 'APPROVED';
  action.approvedBy = { id: checker.id, roles: checker.roles };
  return action;
}

/**
 * Simulated world after execution. world: { asOfDay, inputs, delayedLine,
 * actualEta } — actualEta is the date the goods really arrive in the
 * simulation (e.g. the supplier only partly honours the expedite).
 */
function simulate(action, world) {
  if (action.status !== 'APPROVED') throw new ActionError('CONFLICT', 'only an approved action can be executed');
  const { asOfDay, inputs, delayedLine, actualEta } = world;
  const inbound = inputs.inbound;
  let priority = null;
  if (action.optionKey === 'REALLOCATE') {
    const ids = new Set([...action.objective.predictedOnTime, ...action.objective.predictedLate]);
    priority = (a, b) => (ids.has(b.orderLineId) ? 1 : 0) - (ids.has(a.orderLineId) ? 1 : 0);
  }
  const plan = planFulfilment({ asOfDay, orderLines: inputs.orderLines, stock: inputs.stock, inbound, bom: inputs.bom, buildDays: inputs.buildDays || null, buildSlots: inputs.buildSlots || null, overrides: { [delayedLine.purchaseLineId]: actualEta }, priority });
  const watched = new Set([...action.objective.predictedOnTime, ...action.objective.predictedLate]);
  const observedOnTime = plan.filter((l) => watched.has(l.orderLineId) && l.status === 'ON_TIME').map((l) => l.orderLineId);
  return { mode: 'SIMULATED', actualEta, observedOnTime };
}

function verifyOutcome(action, observed) {
  if (!observed) return { verdict: 'UNVERIFIABLE', reason: 'no observation' };
  const pred = new Set(action.objective.predictedOnTime);
  const obs = new Set(observed.observedOnTime);
  const missed = [...pred].filter((x) => !obs.has(x));
  const extra = [...obs].filter((x) => !pred.has(x));
  return {
    verdict: missed.length || extra.length ? 'DIVERGED' : 'MATCHED',
    mode: observed.mode,
    predictedOnTime: pred.size,
    observedOnTime: obs.size,
    missed,
    unexpectedlyOnTime: extra,
    objectiveMet: missed.length === 0,
    note: observed.mode === 'SIMULATED' ? 'Simulated outcome: shows the action does what the plan says if the world behaves as simulated. A real outcome needs the next export (verification.js does this for live decisions).' : null,
  };
}

module.exports = { prepare, authorize, isStale, simulate, verifyOutcome, factsFingerprint, ActionError };

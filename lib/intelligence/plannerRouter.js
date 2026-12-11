'use strict';
// FILE: lib/intelligence/plannerRouter.js
// Prometheus IV, Gate B. A clearly labelled DETERMINISTIC PLANNER that can
// stand in for a language model inside the existing Agent Studio engine when
// no model is available (GEMINI_API_KEY is not set on this server).
//
// It is NOT a language model and does not pretend to be one:
//   - model id `starlane-deterministic-planner`, provider `starlane`,
//     label "Deterministic planner (no language model)"
//   - reports 0 tokens and costs nothing
//   - follows one fixed plan over the intelligence tools the agent was
//     granted, in the engine's normal tool-calling protocol, so every call
//     goes through the same grants, validation, kernel gate, step records,
//     audit and economics as a model-driven run
//
// For every other model id it delegates to the real model router unchanged.
// It is only selected when an agent definition names it explicitly.

const PLANNER_ID = 'starlane-deterministic-planner';
const LABEL = 'Deterministic planner (no language model)';

function parseToolResults(messages) {
  const out = [];
  for (const m of messages) {
    if (m.role !== 'tool') continue;
    const mm = /^<untrusted_data tool="([^"]+)">\n([\s\S]*)\n<\/untrusted_data>$/.exec(m.content || '');
    if (!mm) continue;
    let v = null;
    try { v = JSON.parse(mm[2]); } catch { v = null; }
    out.push({ tool: mm[1], value: v });
  }
  return out;
}

const call = (name, args, n) => ({
  message: { role: 'assistant', content: '', tool_calls: [{ id: `planner_${n}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] },
  usage: { input: 0, output: 0 },
});
const say = (text) => ({ message: { role: 'assistant', content: text }, usage: { input: 0, output: 0 } });

// The fixed plan (supplier-delay objective): describe -> detect exceptions ->
// context packet -> compare options -> prepare a proposal -> summarize.
// A step is skipped when its tool was not granted; the plan stops honestly
// when the data is not understood or a tool is refused.
function plan(messages, toolSpecs) {
  const offered = new Set((toolSpecs || []).map((t) => t.function.name));
  const has = (k) => offered.has(`intelligence__${k}`);
  const results = parseToolResults(messages);
  const n = results.length;
  const last = (k) => { for (let i = results.length - 1; i >= 0; i -= 1) if (results[i].tool === `intelligence.${k}`) return results[i].value; return undefined; };
  const done = (k) => last(k) !== undefined;
  const failed = (v) => v && (v.error || v.dry_run);

  if (!offered.size) return say(`${LABEL}: this agent was granted no intelligence tools, so there is nothing to run.`);
  if (has('describe') && !done('describe')) return call('intelligence__describe', {}, n);
  const d = last('describe');
  if (d && !failed(d) && d.status && d.status !== 'READY') {
    const open = (d.clarifications && d.clarifications.open) || [];
    return say(`${LABEL}: stopped. The data is not understood well enough (${open.length} open question(s)); a person must answer them before any figure is given. Nothing was guessed.`);
  }
  if (!has('detect_exceptions')) return say(`${LABEL}: this agent cannot look for exceptions (Detect exceptions was not granted).`);
  if (!done('detect_exceptions')) return call('intelligence__detect_exceptions', { types: ['COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY'], limit: 5 }, n);
  const ex = last('detect_exceptions');
  if (failed(ex)) return say(`${LABEL}: Detect exceptions was refused (${ex.reason || ex.error}). Stopping.`);
  const first = ex.exceptions && ex.exceptions[0];
  if (!first) return say(`${LABEL}: no supplier delay puts a customer commitment at risk in workspace version ${ex.workspace_version}.`);
  if (has('context_packet') && !done('context_packet')) return call('intelligence__context_packet', { task: 'supplier_delay_impact', subject_id: first.id }, n);
  if (has('compare_interventions') && !done('compare_interventions')) return call('intelligence__compare_interventions', { exception_id: first.id }, n);
  const cmp = last('compare_interventions');
  if (has('prepare_decision') && !done('prepare_decision') && cmp && !failed(cmp)) return call('intelligence__prepare_decision', { exception_id: first.id }, n);

  const pk = last('context_packet');
  const prop = last('prepare_decision');
  const expo = pk && !failed(pk) ? (pk.economics ? pk.economics.exposure : pk.exposure) : null;
  const refused = results.filter((r) => failed(r.value)).map((r) => `${r.tool} (${(r.value.reason || r.value.error || '').slice(0, 120)})`);
  const lines = [
    `${LABEL}. Workspace version ${ex.workspace_version}, data digest ${ex.workspace_digest || '?'}, as of ${ex.as_of || '?'}.`,
    `${ex.total ?? ex.exceptions.length} exception(s) of type supplier delay -> customer commitment. First: ${typeof first.title === 'string' ? first.title : first.id} [${first.id}].`,
    expo && expo.value_text ? `Exposure: INR ${expo.value_text} (exact, from the kernel).` : 'Exposure: not visible to this credential.',
    cmp && !failed(cmp) && cmp.recommendation ? `Lowest modelled cost: ${String(cmp.recommendation.key).toLowerCase()} (${cmp.recommendation.reason}).` : 'Options: not compared (tool not granted or refused).',
    prop && !failed(prop) && prop.proposal ? `Proposal ${prop.proposal.id} prepared. It executes nothing. Approvals needed: ${(prop.proposal.approvals_required || []).join('; ') || 'none'}.` : '',
    refused.length ? `Refused: ${refused.join('; ')}.` : '',
    `Evidence: audit refs ${results.map((r) => r.value && r.value.audit_ref).filter(Boolean).join(', ')}.`,
  ].filter(Boolean);
  return say(lines.join('\n'));
}

function plannerSession() {
  return {
    model: { provider: 'starlane', model: PLANNER_ID, label: LABEL },
    async chat(messages, toolSpecs) { return plan(messages, toolSpecs); },
  };
}

/** Wrap the real router: the planner is offered as one extra, labelled model. */
function withDeterministicPlanner(realRouter) {
  return {
    ...(realRouter || {}),
    health() {
      const h = realRouter && realRouter.health ? realRouter.health() : { configured: [], preferred: null, providers: [], models: [] };
      return { ...h, models: [...(h.models || []), { id: PLANNER_ID, label: LABEL, note: 'Not a language model. Fixed plan over intelligence tools; 0 tokens.', provider: 'starlane', available: true }] };
    },
    session(opts = {}) {
      if (opts.model === PLANNER_ID) return plannerSession();
      if (!realRouter) { const e = new Error('No AI model is configured'); e.name = 'ModelUnavailableError'; e.code = 'NO_PROVIDER'; throw e; }
      return realRouter.session(opts);
    },
  };
}

module.exports = { withDeterministicPlanner, PLANNER_ID, LABEL, plan };

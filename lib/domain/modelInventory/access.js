'use strict';
// lib/domain/modelInventory/access.js — who may do what in the inventory.
// Anything that is not listed here needs Admin, so a new route starts closed.

const LEVELS = ['Viewer', 'Editor', 'Approver', 'Admin'];
const rank = (a) => LEVELS.indexOf(a);

const ID = '[^/]+';
const RULES = [
  // Reading, and reports made from what is there.
  ['GET', '.*', 'Viewer'], ['POST', '/report', 'Viewer'], ['POST', '/trust/check', 'Viewer'], ['POST', '/trust/file', 'Viewer'], ['POST', '/evidence', 'Viewer'], ['POST', '/evidence/pack', 'Editor'], ['POST', '/partner-summary', 'Viewer'], ['POST', '/switch-plan', 'Viewer'], ['POST', '/(waiting/paper|where-we-stand)', 'Viewer'], ['POST', `/models/${ID}/(paper|document|agent-card|staff-page|refusal-words|problems)`, 'Viewer'], ['POST', `/problems/${ID}/answer`, 'Editor'], ['POST', '/kind-suggestion', 'Viewer'],
  // A demo is the person's own and touches nothing real.
  ['POST', '/demo', 'Viewer'], ['DELETE', '/demo', 'Viewer'],
  // Keeping the record.
  ['POST', '/models', 'Editor'], ['PATCH', `/models/${ID}`, 'Editor'], ['DELETE', `/models/${ID}`, 'Editor'], ['PUT', `/models/${ID}/scores`, 'Editor'],
  ['POST', `/models/${ID}/(switch-tests|validations|findings|changes|checks|fairness|challenges|overrides|incidents|drills|proofs|kind-checks|read-document)`, 'Editor'],
  // Taking a model out of use is a decision, like letting it go live.
  ['POST', `/models/${ID}/claims`, (b) => (b.claim === 'retired' ? 'Approver' : 'Editor')],
  ['PUT', `/validations/${ID}/sections`, 'Editor'], ['POST', `/validations/${ID}/drafts`, 'Editor'], ['POST', `/drafts/${ID}/reject`, 'Editor'], ['POST', `/suggestions/${ID}`, 'Editor'],
  ['PATCH', `/gaps/${ID}`, 'Editor'], ['POST', '/points/models', 'Editor'], ['POST', `/drills/${ID}/steps`, 'Editor'], ['POST', '/import', 'Editor'], ['POST', '/in-use', 'Editor'], ['POST', '/bulk/fields', 'Editor'], ['POST', '/bulk/(look|decide)', (b) => (b.what === 'ask' ? 'Editor' : 'Approver')], ['POST', '/gaps/assign', 'Editor'], ['POST', '/people/merge', 'Editor'], ['POST', '/starter', 'Editor'], ['POST', '/vendors', 'Editor'], ['PATCH', `/vendors/${ID}`, 'Editor'], ['DELETE', `/vendors/${ID}`, 'Editor'], ['POST', '/readiness', 'Editor'], ['POST', `/readiness/${ID}/apply`, 'Editor'],
  ['POST', '/full-reviews', 'Editor'], ['POST', '/full-reviews/(proposal|assurance)', 'Editor'], ['PATCH', `/full-reviews/${ID}`, 'Editor'], ['DELETE', `/full-reviews/${ID}`, 'Approver'],
  ['PUT', `/full-reviews/${ID}/items/${ID}/${ID}`, 'Editor'], ['DELETE', `/full-reviews/${ID}/items/${ID}/${ID}`, 'Editor'], ['POST', `/full-reviews/${ID}/documents/${ID}/file`, 'Editor'],
  ['POST', `/full-reviews/${ID}/(apply|replies|delivery)`, 'Editor'], ['POST', `/full-reviews/${ID}/step`, (b) => (b.to === 'send' ? 'Editor' : 'Approver')],
  ['POST', `/incidents/${ID}/steps`, (b) => (b.kind === 'Closed' || b.kind === 'Mistake' ? 'Approver' : 'Editor')],
  ['PATCH', `/findings/${ID}`, (b) => (b.status === undefined ? 'Editor' : 'Approver')],
  ['POST', `/changes/${ID}/step`, (b) => (b.status === 'Made' || b.status === 'Dropped' ? 'Editor' : 'Approver')],
  // Proof, and going live. Taking a file back removes it, so that is a decision too.
  ['POST', `/gaps/${ID}/proofs`, 'Editor'], ['POST', `/proofs/${ID}/take-back`, 'Approver'], ['POST', `/models/${ID}/go-live`, (b) => (b.step === 'ask' ? 'Editor' : 'Approver')],
  // The policy the Board approved, and the signed copy of it.
  ['POST', '/policy', 'Approver'], ['POST', `/limits/${ID}/decision`, 'Approver'], ['POST', `/policy/${ID}/proofs`, 'Editor'],
  // Deep tests: an approved points table is a decision, running a test is keeping the record.
  ['POST', '/deep/panel', 'Viewer'], ['POST', `/models/${ID}/score-one`, 'Viewer'], ['POST', `/models/${ID}/scorecards`, 'Approver'],
  ['POST', `/models/${ID}/deep/(replay|weak-spots|retest|provisions|answers|values)(/look)?`, 'Editor'], ['POST', `/models/${ID}/deep/replay/affected`, 'Editor'],
  // Deciding.
  ['POST', `/models/${ID}/tier-decision`, 'Approver'], ['POST', `/models/${ID}/switch`, 'Approver'], ['POST', `/validations/${ID}/reported`, 'Approver'],
  // Handing over what someone held. Taking their sign-in away in the same step is for an Admin.
  ['POST', '/people/handover', (b) => (b.remove ? 'Admin' : 'Approver')],
  // Someone who was taken off a team starts a list of their own. The gate lets only them through.
  ['POST', '/team/start-own', 'Viewer'],
  ['POST', '/team/access-reviews', 'Admin'],
  // Running it: settings, gateway, the AI switch, the team, and the copy and deletion of everything stay with Admin.
].map(([m, p, need]) => [m, new RegExp(`^${p}$`), need]);

/** The lowest level that may make this call. */
function needed(method, path, body) {
  const clean = path.length > 1 ? path.replace(/\/+$/, '') : path;
  const verb = method === 'HEAD' ? 'GET' : method;
  // Same case-blind match as the router, so /Models/x cannot slip past a rule.
  const hit = RULES.find(([m, re]) => m === verb && re.test(clean.toLowerCase()));
  return !hit ? 'Admin' : typeof hit[2] === 'function' ? hit[2](body || {}) : hit[2];
}
const allows = (have, need) => rank(have) >= rank(need) && rank(have) >= 0;

module.exports = { LEVELS, needed, allows };

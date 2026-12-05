// FILE: bench/deep-core/steward.js
// A SIMULATED data steward for the benchmark: answers discovery's questions
// from the generator's ground truth, exactly as a person who knows their own
// files would. Each answer is counted as one unit of onboarding effort.

function truthSteward(ent) {
  return (q) => {
    const id = q.assertionId;
    if (id.startsWith('role:')) {
      const table = id.slice(5);
      const want = ent.truth.tableRoles[table];
      return want === q.proposed ? { decision: 'CONFIRM' } : { decision: 'CORRECT', object: want };
    }
    if (id.startsWith('field:')) {
      const [, table, field] = id.match(/^field:(.+):([a-z_]+)$/);
      const cols = ent.truth.columns[table] || {};
      const header = Object.keys(cols).find((h) => cols[h] === field) || null;
      if (header === q.proposed) return { decision: 'CONFIRM' };
      if (!header) return q.proposed ? { decision: 'REJECT' } : null;
      return { decision: 'CORRECT', object: header };
    }
    if (id.startsWith('dateOrder:')) {
      return ent.truth.dateOrder === q.proposed ? { decision: 'CONFIRM' } : { decision: 'CORRECT', object: ent.truth.dateOrder };
    }
    return { decision: 'CONFIRM' };
  };
}

module.exports = { truthSteward };

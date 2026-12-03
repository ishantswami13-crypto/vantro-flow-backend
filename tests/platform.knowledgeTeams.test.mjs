// Team-restricted knowledge at the retrieval layer: one team's collection is
// never returned to another team's members or to an agent running for them,
// even when the agent definition names that collection. Same for reading the
// document directly, for personal collections, and across organizations.
// Needs DATABASE_URL and JWT_SECRET.
import { createRequire } from 'node:module';
import { makeChecker, openPool, seedUser, deleteUsers } from './helpers/httpHarness.mjs';

const require = createRequire(import.meta.url);
if (!process.env.DATABASE_URL) { console.log('SKIP DATABASE_URL not set'); process.exit(0); }
const knowledge = require('../lib/platform/knowledge');
const tools = require('../lib/platform/tools');
const { check, done } = makeChecker();
const pool = openPool();
const users = [];

const agentSearch = (org, userId, query, scope) => tools.CATALOG.get('knowledge.search').execute(
  { db: pool, org: { id: org.id }, identity: { userId }, knowledgeScope: scope, apps: new Set() }, { query });
const agentRead = (org, userId, documentId, scope) => tools.CATALOG.get('knowledge.read_document').execute(
  { db: pool, org: { id: org.id }, identity: { userId }, knowledgeScope: scope, apps: new Set() }, { document_id: documentId });
const hits = (r) => (r.results || []).length;

try {
  const [O, A, B, V, X] = await Promise.all(['kt-owner', 'kt-alpha', 'kt-beta', 'kt-viewer', 'kt-outsider'].map((l) => seedUser(pool, l)));
  users.push(O.id, A.id, B.id, V.id, X.id);
  const orgId = (await pool.query(`INSERT INTO organizations (owner_user_id, display_name) VALUES ($1,'Team Test Co') RETURNING id`, [O.id])).rows[0].id;
  const otherOrg = (await pool.query(`INSERT INTO organizations (owner_user_id, display_name) VALUES ($1,'Other Co') RETURNING id`, [X.id])).rows[0].id;
  for (const [u, role] of [[O, 'owner'], [A, 'member'], [B, 'member'], [V, 'viewer']]) await pool.query(`INSERT INTO organization_members (organization_id, user_id, role) VALUES ($1,$2,$3)`, [orgId, u.id, role]);
  await pool.query(`INSERT INTO organization_members (organization_id, user_id, role) VALUES ($1,$2,'owner')`, [otherOrg, X.id]);
  const alpha = (await pool.query(`INSERT INTO platform_teams (organization_id, name) VALUES ($1,'Alpha') RETURNING id`, [orgId])).rows[0].id;
  const beta = (await pool.query(`INSERT INTO platform_teams (organization_id, name) VALUES ($1,'Beta') RETURNING id`, [orgId])).rows[0].id;
  await pool.query(`INSERT INTO platform_team_members (organization_id, team_id, user_id) VALUES ($1,$2,$3),($1,$4,$5)`, [orgId, alpha, A.id, beta, B.id]);

  const org = (role) => ({ id: orgId, role });
  const alphaCol = await knowledge.createCollection(pool, org('member'), A.id, { name: 'Alpha pricing', scope: 'team', teamId: alpha });
  const alphaDoc = await knowledge.addDocument(pool, org('member'), A.id, alphaCol.id, { title: 'Alpha price list', content: 'Zephyrine account discount is seventeen percent until March.', sourceKind: 'paste' });
  const personal = await knowledge.createCollection(pool, org('member'), A.id, { name: 'My notes', scope: 'personal' });
  await knowledge.addDocument(pool, org('member'), A.id, personal.id, { title: 'Note', content: 'Quillfeather renewal call notes for Zephyrine.', sourceKind: 'paste' });
  const orgCol = await knowledge.createCollection(pool, org('owner'), O.id, { name: 'Policies', scope: 'organization' });
  await knowledge.addDocument(pool, org('owner'), O.id, orgCol.id, { title: 'Travel policy', content: 'Zephyrine visits are booked through the travel desk.', sourceKind: 'paste' });
  const docId = alphaDoc.id || alphaDoc.document?.id;

  console.log('— people');
  check('Alpha member finds the Alpha team document', (await knowledge.search(pool, orgId, A.id, 'discount seventeen')).results.length === 1);
  check('Beta member does not', hits(await knowledge.search(pool, orgId, B.id, 'discount seventeen')) === 0);
  check('viewer outside both teams does not', hits(await knowledge.search(pool, orgId, V.id, 'discount seventeen')) === 0);
  check('the owner, not in Alpha, does not either (team scope is membership, not rank)', hits(await knowledge.search(pool, orgId, O.id, 'discount seventeen')) === 0);
  check('a personal collection is read only by its owner', hits(await knowledge.search(pool, orgId, B.id, 'Quillfeather')) === 0 && hits(await knowledge.search(pool, orgId, A.id, 'Quillfeather')) === 1);
  check('an organization collection is read by every member', [O, A, B, V].every(Boolean) && (await Promise.all([O, A, B, V].map((u) => knowledge.search(pool, orgId, u.id, 'travel desk')))).every((r) => hits(r) === 1));
  let readErr; try { await knowledge.readDocument(pool, orgId, B.id, docId); } catch (e) { readErr = e; }
  check('Beta member cannot open the Alpha document by id', !!readErr && /not found|That document/i.test(readErr.message), readErr?.message);

  console.log('— agents (the grant can only narrow, never widen)');
  check('agent for an Alpha member finds it', hits(await agentSearch(org('member'), A.id, 'discount seventeen', [alphaCol.id])) === 1);
  check('agent for a Beta member granted the Alpha collection still finds nothing', hits(await agentSearch(org('member'), B.id, 'discount seventeen', [alphaCol.id])) === 0);
  let agentReadErr; try { await agentRead(org('member'), B.id, docId, [alphaCol.id]); } catch (e) { agentReadErr = e; }
  check('agent for a Beta member cannot read the Alpha document by id', !!agentReadErr, agentReadErr?.message);
  check('agent for an Alpha member limited to the org collection does not see Alpha', hits(await agentSearch(org('member'), A.id, 'discount seventeen', [orgCol.id])) === 0);

  console.log('— across organizations');
  check('a user of another organization finds nothing, even naming the collection', hits(await knowledge.search(pool, orgId, X.id, 'Zephyrine')) === 0 && hits(await agentSearch({ id: otherOrg }, X.id, 'Zephyrine', [alphaCol.id, orgCol.id])) === 0);
} catch (err) {
  console.error('crashed:', err);
  process.exitCode = 1;
} finally {
  await pool.query('DELETE FROM organizations WHERE owner_user_id = ANY($1)', [users]).catch(() => {});
  await deleteUsers(pool, users);
  await pool.end();
  done();
}

#!/usr/bin/env node
/* global localStorage, document */ // used inside page.addInitScript / page.evaluate
// F14 in the browser: a member without finance access, the same member after
// an admin gives it in Organization > Members and roles, and after it is
// removed. Synthetic data, local database only.
//
// Agent runs need a model; there is none in this environment, so the runs are
// produced by the real engine with the scripted stand-in model that the
// platform tests use (same seam as tests/platform.engine.test.mjs), writing to
// the same database the real server reads. Everything the browser shows comes
// from the real server.js and the real frontend.
//
// Run (both servers up, as in rc-roles.mjs):
//   DATABASE_URL=... JWT_SECRET=$S node eval/journeys/finance-access.mjs --shots dir [--json out.json]
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { openPool, seedUser, deleteUsers } from '../../tests/helpers/httpHarness.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const express = require('express');
const jwt = require('jsonwebtoken');
const { platformRouter } = require('../../lib/routes/platform');
const engine = require('../../lib/platform/engine');

const APP = process.env.E2E_APP || 'http://127.0.0.1:3000';
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const SHOTS = arg('--shots');
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const SECRET = 'Zephyr Antiquities GmbH';

const pool = openPool();
const users = [];
const results = [];
const check = (name, ok, detail) => { results.push({ name, ok, detail: ok ? undefined : detail }); console.log(ok ? '  ✅' : '  ❌', name, ok ? '' : (detail ? `— ${String(detail).slice(0, 300)}` : '')); };

// Seeding API: the real platform router with the scripted model.
const toolMsgs = (m) => m.filter((x) => x.role === 'tool');
const fnCall = (name, args) => ({ message: { role: 'assistant', content: '', tool_calls: [{ id: randomUUID(), type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, usage: { input: 100, output: 20 } });
let script = (m) => (toolMsgs(m).length ? { message: { role: 'assistant', content: `Overdue: ${toolMsgs(m)[0].content.slice(0, 300)}` }, usage: { input: 1, output: 1 } } : fnCall('finance__receivables_summary', {}));
const router = { health: () => ({ configured: ['test'], models: [] }), session: () => ({ model: { provider: 'test', model: 'scripted' }, chat: async (m) => script(m) }) };
const seedApp = express();
seedApp.use(express.json());
seedApp.use('/api/platform', platformRouter({ pool, authMiddleware: (req, res, next) => { try { req.user = jwt.verify((req.get('authorization') || '').slice(7), process.env.JWT_SECRET); next(); } catch { res.status(401).end(); } }, router }));
const seedServer = seedApp.listen(0);
const SEED = `http://127.0.0.1:${seedServer.address().port}/api/platform`;
const api = async (u, method, p, body, org) => {
  const r = await fetch(`${SEED}${p}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${u.token}`, ...(org ? { 'X-Starlane-Org': org } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return r.json().catch(() => ({}));
};
const drain = () => engine.drain(pool, { router });

let browser;
try {
  const owner = await seedUser(pool, 'fa-owner');
  const member = await seedUser(pool, 'fa-member');
  users.push(owner.id, member.id);
  await api(owner, 'POST', '/organization/setup', { name: 'Ledgerline Ltd', industry: 'Wholesale', apps: ['finance'] });
  const org = (await api(owner, 'GET', '/workspace')).organization.id;
  await api(owner, 'POST', '/members', { email: member.email, memberRole: 'member' });
  await pool.query(`INSERT INTO invoices (id, user_id, customer_name, invoice_number, invoice_amount, payment_status, due_date, currency, created_at)
    VALUES ($1,$2,$3,'Z-1',48213,'Pending',CURRENT_DATE - 9,'EUR',NOW())`, [randomUUID(), owner.id, SECRET]);
  const ag = await api(owner, 'POST', '/agents', { definition: { name: 'Receivables brief', objective: 'Summarise overdue receivables.', tools: [{ key: 'finance.receivables_summary' }, { key: 'tasks.create' }], approval: { approver_role: 'member', always_for_writes: true } }, visibility: 'organization' });
  await api(owner, 'POST', `/agents/${ag.id}/test`, { input: {} }); await drain();
  await api(owner, 'POST', `/agents/${ag.id}/publish`, {}); await api(owner, 'POST', `/agents/${ag.id}/activate`, {});
  const run = await api(owner, 'POST', `/agents/${ag.id}/run`, { input: { instruction: 'brief me' } }); await drain();
  script = (m) => { const t = toolMsgs(m); return t.length === 0 ? fnCall('finance__receivables_summary', {}) : t.length === 1 ? fnCall('tasks__create', { title: `Chase ${SECRET}` }) : { message: { role: 'assistant', content: 'done' }, usage: { input: 1, output: 1 } }; };
  const run2 = await api(owner, 'POST', `/agents/${ag.id}/run`, { input: { instruction: 'chase' } }); await drain();
  const approvalId = (await pool.query('SELECT id FROM platform_approval_requests WHERE execution_id = $1', [run2.executionId])).rows[0]?.id;
  check('seeded: owner run and a pending approval exist', !!run.executionId && !!approvalId);

  browser = await chromium.launch();
  const open = async (u, label) => {
    const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 } });
    await ctx.addInitScript(([t, user, o]) => {
      localStorage.setItem('vantro_cookie_consent', 'declined');
      localStorage.setItem('vantro_token', t);
      localStorage.setItem('vantro_user', JSON.stringify(user));
      if (o) localStorage.setItem('starlane_active_org', o);
    }, [u.token, { id: u.id, email: u.email, business_name: label }, org]);
    await ctx.addCookies([{ name: 'vantro_token', value: u.token, url: APP }]);
    const page = await ctx.newPage();
    page.errors = [];
    page.on('pageerror', (e) => page.errors.push(e.message));
    return page;
  };
  const visit = async (page, p, waitFor, shot) => {
    await page.goto(`${APP}${p}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.getByText(waitFor).first().waitFor({ timeout: 20000 }).catch(() => {});
    await page.waitForTimeout(800);
    if (SHOTS && shot) await page.screenshot({ path: path.join(SHOTS, `${shot}.png`), fullPage: true });
    return page.evaluate(() => document.body.innerText);
  };

  // 1. Member without finance access.
  const mp = await open(member, 'Member');
  let text = await visit(mp, `/command/runs/${run.executionId}`, 'finance data', '1-member-run-restricted');
  check('member: run page says the result is hidden for finance access', /hidden because you do not have finance access/.test(text), text.slice(0, 400));
  check('member: no ledger figure on the run page', !text.includes(SECRET) && !text.includes('48213') && !text.includes('48,213'));
  text = await visit(mp, `/approvals?id=${approvalId}`, 'finance', '2-member-approval-restricted');
  check('member: approval says details are hidden and needs finance access to decide', /details are hidden/.test(text) && /needs finance access/.test(text), text.slice(0, 400));
  check('member: no ledger figure in approvals and no approve button', !text.includes(SECRET) && !/Approve and continue/.test(text));
  check('member: no script errors', mp.errors.length === 0, mp.errors.join(' | '));

  // 2. Owner gives finance access in the Organization page.
  const op = await open(owner, 'Owner');
  await visit(op, '/organization?tab=members', 'Finance access');
  if (SHOTS) await op.screenshot({ path: path.join(SHOTS, '3-owner-finance-access-section.png'), fullPage: true });
  const give = op.getByRole('button', { name: 'Give finance access' }).first();
  check('owner: Finance access section offers to give access', await give.isVisible().catch(() => false));
  await give.click().catch(() => {});
  await op.getByRole('button', { name: 'Remove finance access' }).first().waitFor({ timeout: 15000 }).catch(() => {});
  if (SHOTS) await op.screenshot({ path: path.join(SHOTS, '4-owner-gave-access.png'), fullPage: true });
  const grants = await pool.query(`SELECT COUNT(*)::int AS n FROM organization_permission_grants WHERE organization_id = $1 AND user_id = $2 AND revoked_at IS NULL`, [org, member.id]);
  check('owner: click stored a live grant', grants.rows[0].n === 1);

  // 3. Member with delegated access sees the figures.
  text = await visit(mp, `/command/runs/${run.executionId}`, 'Result', '5-member-run-with-access');
  check('member with access: ledger figures shown (EUR 48,213 in the result)', text.includes('48213') && !/hidden because/.test(text), text.slice(0, 400));

  // 4. Removed again: hidden again.
  await visit(op, '/organization?tab=members', 'Finance access');
  const remove = op.getByRole('button', { name: 'Remove finance access' }).first();
  await remove.waitFor({ timeout: 15000 }).catch(() => {});
  await remove.click().catch(() => {});
  await op.getByRole('button', { name: 'Give finance access' }).first().waitFor({ timeout: 15000 }).catch(() => {});
  text = await visit(mp, `/command/runs/${run.executionId}`, 'finance data', '6-member-after-removal');
  check('member after removal: hidden again', !text.includes(SECRET) && /hidden because/.test(text));
  check('owner: no script errors', op.errors.length === 0, op.errors.join(' | '));
} catch (err) {
  check('journey ran to the end', false, err.stack || err.message);
} finally {
  if (browser) await browser.close();
  seedServer.close();
  await deleteUsers(pool, users);
  await pool.end();
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed}/${results.length} passed`);
  const out = arg('--json');
  if (out) fs.writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), passed, total: results.length, results }, null, 2));
  process.exit(passed === results.length ? 0 : 1);
}

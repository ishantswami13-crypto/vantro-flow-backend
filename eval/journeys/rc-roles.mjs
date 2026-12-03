#!/usr/bin/env node
/* global localStorage */ // used inside page.addInitScript, which runs in the browser
// Browser journeys over the integrated release candidate: backend PR #99 +
// frontend PR #104, against a local database with synthetic data only.
//
// Organizations: an existing one (ledger, members in four roles) and a brand
// new empty one. Every page in the release scope is opened as each person;
// a page passes when it renders its own content (not the sign-in page, not
// an error screen) with no uncaught script error. Role checks: controls a
// role may not use are absent, and pages a role may not open say so instead
// of crashing.
//
// Run (both servers already up):
//   backend: PORT=3971 DATABASE_URL=... JWT_SECRET=$S node server.js
//   frontend: NEXT_PUBLIC_API_URL=http://127.0.0.1:3971 next build && next start -p 3000 -H 127.0.0.1
//   DATABASE_URL=... JWT_SECRET=$S node eval/journeys/rc-roles.mjs [--shots dir] [--json out.json]
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { openPool, seedUser, deleteUsers } from '../../tests/helpers/httpHarness.mjs';

// require() so a globally installed Playwright resolves too.
const { chromium } = createRequire(import.meta.url)('playwright');

const APP = process.env.E2E_APP || 'http://127.0.0.1:3000';
const API = process.env.E2E_API || 'http://127.0.0.1:3971';
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const SHOTS = arg('--shots');
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

const PAGES = [
  ['Agent Studio', '/agents'], ['Knowledge', '/knowledge'], ['Connected apps', '/connectors'], ['Approvals', '/approvals'],
  ['Command Center', '/command'], ['Decisions', '/decisions'], ['Operational intelligence', '/intelligence'],
  ['Security Center', '/security-center'], ['Organization', '/organization'], ['Data import', '/decisions/import'],
  ['Data feeds', '/decisions/feeds'], ['Outcome verification', '/decisions/proof'],
];

const pool = openPool();
const users = [];
const results = [];
const check = (name, ok, detail) => { results.push({ name, ok, detail: ok ? undefined : detail }); console.log(ok ? '  ✅' : '  ❌', name, ok ? '' : (detail ? `— ${String(detail).slice(0, 300)}` : '')); };
const api = async (token, method, p, body, org) => {
  const r = await fetch(`${API}${p}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(org ? { 'X-Starlane-Org': org } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const day = (o) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + o); return d.toISOString().slice(0, 10); };

let browser;
try {
  // ── Seed ──────────────────────────────────────────────────────────────
  const owner = await seedUser(pool, 'rc-owner');
  const admin = await seedUser(pool, 'rc-admin');
  const member = await seedUser(pool, 'rc-member');
  const viewer = await seedUser(pool, 'rc-viewer');
  const fresh = await seedUser(pool, 'rc-new');
  users.push(owner.id, admin.id, member.id, viewer.id, fresh.id);
  for (const [c, n, amt, due, cur, st] of [
    ['Sharma Engineering Works', 'IN-101', 150000, -40, 'INR', 'Pending'], ['Sharma Engineering Works', 'IN-102', 80000, 10, 'INR', 'Partial'],
    ['Iyer & Sons', 'CR-1', -15000, -5, 'INR', 'Pending'], ['Iyer & Sons', 'IN-202', 40000, -5, 'INR', 'Pending'],
    ['株式会社トヨダ部品', 'T-1', 4000000, -15, 'JPY', 'Pending'], ['Müller Antriebstechnik GmbH', 'RE-1', 18450.5, -30, 'EUR', 'Pending'],
  ]) {
    await pool.query(`INSERT INTO invoices (id, user_id, customer_name, invoice_number, invoice_amount, payment_amount, payment_status, due_date, invoice_date, currency, created_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NOW())`, [randomUUID(), owner.id, c, n, amt, st === 'Partial' ? 30000 : null, st, day(due), day(-60), cur]);
  }
  const ws = await api(owner.token, 'GET', '/api/platform/workspace');
  const orgId = ws.body.organization?.id;
  check('existing org: workspace opens for the owner', ws.status === 200 && !!orgId, ws.body);
  const setup = await api(owner.token, 'POST', '/api/platform/organization/setup', { name: 'RC Journey Co', industry: 'manufacturing', apps: ['finance', 'procurement'] }, orgId);
  check('existing org: owner completes setup with Finance', setup.status === 200, setup.body);
  for (const [u, role] of [[admin, 'admin'], [member, 'member'], [viewer, 'viewer']]) {
    const add = await api(owner.token, 'POST', '/api/platform/members', { email: u.email, memberRole: role }, orgId);
    check(`existing org: ${role} added`, add.status === 200, add.body);
  }
  const col = await api(owner.token, 'POST', '/api/platform/knowledge/collections', { name: 'Policies', scope: 'organization' }, orgId);
  check('existing org: an organization collection exists', col.status === 200, col.body);
  const fws = await api(fresh.token, 'GET', '/api/platform/workspace');
  check('new org: a brand-new account gets its own empty workspace', fws.status === 200 && fws.body.organization?.id && fws.body.organization.id !== orgId, fws.body);

  // ── Browse ────────────────────────────────────────────────────────────
  browser = await chromium.launch();
  const people = [
    ['owner', owner, orgId], ['admin', admin, orgId], ['member', member, orgId], ['viewer', viewer, orgId], ['new-org owner', fresh, fws.body.organization?.id],
  ];
  for (const [label, u, org] of people) {
    console.log(`— ${label}`);
    const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 } });
    await ctx.addInitScript(([t, user, o]) => {
      localStorage.setItem('vantro_cookie_consent', 'declined');
      localStorage.setItem('vantro_token', t);
      localStorage.setItem('vantro_user', JSON.stringify(user));
      if (o) localStorage.setItem('starlane_active_org', o);
    }, [u.token, { id: u.id, email: u.email, business_name: label }, org]);
    await ctx.addCookies([{ name: 'vantro_token', value: u.token, url: APP }]);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    for (const [name, p] of PAGES) {
      errors.length = 0;
      let status = 0;
      try {
        const resp = await page.goto(`${APP}${p}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
        status = resp?.status() || 0;
        await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
        await page.waitForTimeout(400);
      } catch (e) { errors.push(`navigation: ${e.message}`); }
      const url = page.url();
      const text = (await page.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ');
      const crashed = /Application error|Something went wrong on our side|Unhandled Runtime Error/i.test(text);
      const signedOut = /\/login/.test(url);
      const ok = status > 0 && status < 400 && !signedOut && !crashed && errors.length === 0 && text.length > 80;
      check(`${label}: ${name} (${p})`, ok, { status, url, crashed, signedOut, errors: errors.slice(0, 3), text: text.slice(0, 160) });
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${label.replace(/\W+/g, '-')}${p.replace(/\//g, '_')}.png`) }).catch(() => {});
    }
    // Role-specific: who may create a collection.
    await page.goto(`${APP}/knowledge?tab=collections`, { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(500);
    const newBtn = await page.getByRole('button', { name: 'New collection' }).count();
    const mayWrite = label !== 'viewer';
    check(`${label}: "New collection" ${mayWrite ? 'offered' : 'not offered'}`, mayWrite ? newBtn > 0 : newBtn === 0, { newBtn });
    await ctx.close();
  }
} catch (err) {
  console.error('journey crashed:', err);
  results.push({ name: 'run', ok: false, detail: err.message });
} finally {
  if (browser) await browser.close();
  await pool.query('DELETE FROM organizations WHERE owner_user_id = ANY($1)', [users]).catch(() => {});
  await deleteUsers(pool, users).catch(() => {});
  await pool.end();
  const out = arg('--json');
  if (out) fs.writeFileSync(out, JSON.stringify(results, null, 1));
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
}

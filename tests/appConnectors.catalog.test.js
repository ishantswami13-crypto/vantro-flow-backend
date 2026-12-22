// FILE: tests/appConnectors.catalog.test.js
// The wider app catalog: Stripe, HubSpot, Pipedrive, Salesforce, Zoho CRM.
//   - pure: each vendor's records map as the vendor states them; CRM
//     contacts only fill a company's missing phone and email; secret Stripe
//     keys and forged Salesforce org hosts are refused;
//   - honesty: each stays "Coming soon" with no connect action until its flag
//     and credentials are set; Live apps say "read_only"; no connector can
//     write;
//   - end to end against a local server standing in for each vendor and a
//     real Postgres: API-key and OAuth connect, sync into customers (and
//     invoices for Stripe), a re-sync that changes nothing, a phone the owner
//     typed is never replaced, tenant isolation, a refused token becomes
//     "Reconnect", and every request to a vendor's data endpoints is a GET.
//
// Run: DATABASE_URL=... node --test tests/appConnectors.catalog.test.js
// Database tests skip (never pass silently) without a database.

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const crypto = require('crypto');
const express = require('express');

process.env.OUTBOUND_CREDENTIALS_KEY = process.env.OUTBOUND_CREDENTIALS_KEY || crypto.randomBytes(32).toString('hex');
process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const stripe = require('../lib/connectors/apps/stripe');
const hubspot = require('../lib/connectors/apps/hubspot');
const pipedrive = require('../lib/connectors/apps/pipedrive');
const salesforce = require('../lib/connectors/apps/salesforce');
const zohoCrm = require('../lib/connectors/apps/zohoCrm');
const { dedupe } = require('../lib/connectors/apps/customers');
const apps = require('../lib/connectors/apps');
const registry = require('../lib/connectors/registry');
const appHttp = require('../lib/connectors/apps/http');

const NEW = ['stripe', 'hubspot', 'pipedrive', 'salesforce', 'zoho_crm'];
const LIVE_ENV = {
  FEATURE_CONNECTOR_STRIPE_ENABLED: 'true', FEATURE_CONNECTOR_HUBSPOT_ENABLED: 'true', FEATURE_CONNECTOR_PIPEDRIVE_ENABLED: 'true',
  FEATURE_CONNECTOR_SALESFORCE_ENABLED: 'true', SALESFORCE_CLIENT_ID: 'sf-client', SALESFORCE_CLIENT_SECRET: 'sf-secret',
  FEATURE_CONNECTOR_ZOHO_CRM_ENABLED: 'true', ZOHO_CLIENT_ID: 'zoho-client', ZOHO_CLIENT_SECRET: 'zoho-secret',
  PUBLIC_API_URL: 'https://api.starlane.test', FRONTEND_URL: 'https://app.starlane.test',
};
// Fake keys are assembled at runtime so no key-shaped literal sits in the repo.
const fakeKey = (prefix, fill = 'Xy') => `${prefix}${fill.repeat(12)}`;
const HS_TOKEN = ['pat', 'na1', '11111111', '2222', '3333', '4444', '555555555555'].join('-');
const PD_TOKEN = 'a'.repeat(40);
const RK = fakeKey(['rk', 'test', ''].join('_'));

// ── Pure ────────────────────────────────────────────────────────────────

test('Stripe invoices map with subunits, remaining balance and paid date as Stripe states them', () => {
  const i = stripe.mapInvoice({ id: 'in_1', customer: 'cus_1', customer_name: 'Acme Traders', number: 'A-0001', total: 1180000, amount_remaining: 180000, currency: 'inr', status: 'open', status_transitions: { finalized_at: 1788220800 }, due_date: 1790812800 });
  assert.equal(i.amount, 11800);
  assert.equal(i.balance, 1800);
  assert.equal(i.currency, 'INR');
  assert.equal(i.issuedOn, '2026-09-01');
  assert.equal(i.dueOn, '2026-10-01');
  assert.equal(i.paidOn, null);
  const paid = stripe.mapInvoice({ id: 'in_2', customer: 'cus_2', number: 'A-2', total: 5000, amount_remaining: 0, currency: 'jpy', status: 'paid', created: 1788220800, status_transitions: { paid_at: 1789430400 } });
  assert.equal(paid.amount, 5000, 'JPY has no subunits');
  assert.equal(paid.balance, 0);
  assert.equal(paid.paidOn, '2026-09-15');
});

test('Stripe refuses a secret key: Starlane only holds restricted keys', async () => {
  await assert.rejects(stripe.verify({ apiKey: fakeKey(['sk', 'live', ''].join('_')) }), /secret key/);
  await assert.rejects(stripe.verify({ apiKey: fakeKey(['pk', 'live', ''].join('_')) }), /rk_live_/);
});

test('CRM contacts fill a company’s missing phone and email, and never override the company’s own', () => {
  const hs = hubspot.mergeCompanies(
    [{ id: '1', properties: { name: 'Acme Traders', phone: '+91 22 4000 0000' } }, { id: '2', properties: { name: 'Gupta & Sons', phone: null } }, { id: '3', properties: { name: 'No People Ltd' } }],
    [
      { id: 'c1', properties: { email: 'ap@acme.test', phone: '+91 98111 11111' }, associations: { companies: { results: [{ id: '1' }] } } },
      { id: 'c2', properties: { email: 'raj@gupta.test', mobilephone: '+91 98222 22222' }, associations: { companies: { results: [{ id: '2' }] } } },
      { id: 'c3', properties: { email: 'lead@nowhere.test' } },
    ]);
  assert.deepEqual(hs, [
    { id: '1', name: 'Acme Traders', phone: '+91 22 4000 0000', email: 'ap@acme.test' },
    { id: '2', name: 'Gupta & Sons', phone: '+91 98222 22222', email: 'raj@gupta.test' },
    { id: '3', name: 'No People Ltd', phone: null, email: null },
  ], 'a contact with no company is not a customer');

  const pd = pipedrive.mergeOrganizations([{ id: 7, name: 'Mehta Agencies' }], [{ id: 1, org_id: { value: 7 }, phone: [{ value: '', primary: false }, { value: '+91 98333 33333', primary: true }], email: [{ value: 'a@mehta.test', primary: true }] }]);
  assert.deepEqual(pd, [{ id: 7, name: 'Mehta Agencies', phone: '+91 98333 33333', email: 'a@mehta.test' }]);

  const sf = salesforce.mergeAccounts([{ Id: '001A', Name: 'Shah Steel', Phone: null }], [{ AccountId: '001A', Email: 'p@shah.test', Phone: '022 1111', MobilePhone: '+91 98444 44444' }]);
  assert.deepEqual(sf, [{ id: '001A', name: 'Shah Steel', phone: '+91 98444 44444', email: 'p@shah.test' }]);

  const zc = zohoCrm.mergeAccounts([{ id: '91', Account_Name: 'Rao Foods', Phone: '080 2222' }], [{ Account_Name: { id: '91', name: 'Rao Foods' }, Email: 'acc@rao.test', Mobile: '+91 98555 55555' }]);
  assert.deepEqual(zc, [{ id: '91', name: 'Rao Foods', phone: '080 2222', email: 'acc@rao.test' }]);
});

test('customers are de-duplicated by name; records with no name are rejected with a reason', () => {
  const { customers, rejected } = dedupe([
    { sourceId: '1', name: '  Acme   Traders ', phone: null, email: 'AP@ACME.TEST' },
    { sourceId: '2', name: 'acme traders', phone: '+91 98111 11111', email: 'other@acme.test' },
    { sourceId: '3', name: '', phone: '1' },
    { sourceId: '4', name: 'Bad Email Co', email: 'not-an-email' },
  ]);
  assert.deepEqual(customers, [
    { name: 'Acme Traders', phone: '9811111111', email: 'ap@acme.test', gstin: null },
    { name: 'Bad Email Co', phone: null, email: null, gstin: null },
  ]);
  assert.deepEqual(rejected, [{ sourceId: '3', reason: 'no name' }]);
});

test('a forged Salesforce token response cannot point Starlane at another host', () => {
  for (const ok of ['https://acme.my.salesforce.com', 'https://acme--uat.sandbox.my.salesforce.com', 'https://na1.salesforce.com']) assert.ok(salesforce.INSTANCE_RE.test(ok), ok);
  for (const bad of ['https://acme.my.salesforce.com.evil.test', 'http://acme.my.salesforce.com', 'https://evil.test', 'https://acme.force.com', 'https://acme.my.salesforce.com/']) {
    assert.equal(salesforce.INSTANCE_RE.test(bad), false, bad);
  }
  assert.ok(salesforce.LOGIN_RE.test('https://test.salesforce.com'));
  assert.equal(salesforce.LOGIN_RE.test('https://login.salesforce.com.evil.test'), false);
});

test('each new connector is read-only and stays Coming soon until its flag and credentials are set', () => {
  for (const id of NEW) {
    const p = apps.provider(id);
    assert.ok(p, id);
    assert.deepEqual([...p.connector.capabilities], ['READ'], `${id} declares READ only`);
    assert.equal(typeof p.connector.write, 'undefined');
    assert.equal(typeof p.connector.execute, 'undefined');
    const off = registry.getManifest(id, {});
    assert.equal(off.availability, 'not_available', id);
    assert.match(off.unavailableReason, /Coming soon/);
    assert.equal(off.connect, undefined, `${id} offers no connect action while not Live`);
    assert.equal(off.accessMode, null);
    const live = registry.getManifest(id, { ...LIVE_ENV, OUTBOUND_CREDENTIALS_KEY: 'k' });
    assert.equal(live.availability, 'available', id);
    assert.equal(live.accessMode, 'read_only', id);
    assert.ok(live.connect && live.access.length, id);
    assert.deepEqual(registry.validateManifest(live), [], id);
  }
  // Salesforce flag on without its Connected App credentials: not Live.
  assert.equal(registry.getManifest('salesforce', { FEATURE_CONNECTOR_SALESFORCE_ENABLED: 'true', OUTBOUND_CREDENTIALS_KEY: 'k', PUBLIC_API_URL: 'x' }).availability, 'not_available');
  // A built app is listed once, never also as planned.
  const ids = registry.listManifests({}).map((m) => m.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const m of registry.listManifests({})) assert.deepEqual(registry.validateManifest(m), [], m.id);
});

// ── End to end ──────────────────────────────────────────────────────────

function mockVendors() {
  const log = [];
  const state = { hsCompanyPhone: null, sfRevoked: false };
  const send = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const u = new URL(req.url, 'http://x');
      const p = u.pathname;
      const q = u.searchParams;
      const auth = req.headers.authorization || '';
      log.push({ method: req.method, path: p });
      // Stripe
      if (p.startsWith('/stripe/')) {
        if (auth !== `Bearer ${RK}`) return send(res, 401, { error: { message: 'Invalid API Key provided' } });
        if (p === '/stripe/v1/customers') return send(res, 200, { data: [{ id: 'cus_1', name: 'Acme Traders', email: 'ap@acme.test', phone: '+91 98111 11111' }], has_more: false });
        if (p === '/stripe/v1/invoices') {
          if (q.get('limit') === '1') return send(res, 200, { data: [], has_more: false });
          if (!q.get('starting_after')) return send(res, 200, { has_more: true, data: [
            { id: 'in_1', customer: 'cus_1', customer_name: 'Acme Traders', number: 'ST-1', total: 1180000, amount_remaining: 180000, currency: 'inr', status: 'open', status_transitions: { finalized_at: 1788220800 }, due_date: 1790812800 },
            { id: 'in_draft', customer: 'cus_1', number: null, total: 100, amount_remaining: 100, currency: 'inr', status: 'draft', created: 1788220800 },
          ] });
          return send(res, 200, { has_more: false, data: [
            { id: 'in_2', customer: 'cus_1', customer_name: 'Acme Traders', number: 'ST-2', total: 50000, amount_remaining: 0, currency: 'inr', status: 'paid', status_transitions: { finalized_at: 1788220800, paid_at: 1789430400 } },
          ] });
        }
      }
      // HubSpot
      if (p.startsWith('/hubspot/')) {
        if (auth !== `Bearer ${HS_TOKEN}`) return send(res, 401, { message: 'Authentication credentials not found.' });
        if (p === '/hubspot/account-info/v3/details') return send(res, 200, { portalId: 4400 });
        if (p === '/hubspot/crm/v3/objects/companies') {
          if (q.get('limit') === '1') return send(res, 200, { results: [] });
          if (!q.get('after')) return send(res, 200, { results: [{ id: '1', properties: { name: 'Acme Traders', phone: state.hsCompanyPhone } }], paging: { next: { after: '1' } } });
          return send(res, 200, { results: [{ id: '2', properties: { name: 'Gupta & Sons' } }] });
        }
        if (p === '/hubspot/crm/v3/objects/contacts') {
          assert.equal(q.get('associations'), 'companies');
          return send(res, 200, { results: [
            { id: 'c1', properties: { email: 'hs@acme.test', phone: '+91 98999 99999' }, associations: { companies: { results: [{ id: '1' }] } } },
            { id: 'c2', properties: { email: 'raj@gupta.test', mobilephone: '+91 98222 22222' }, associations: { companies: { results: [{ id: '2' }] } } },
            { id: 'c3', properties: { email: 'lead@nowhere.test' } },
          ] });
        }
      }
      // Pipedrive
      if (p.startsWith('/pipedrive/')) {
        if (req.headers['x-api-token'] !== PD_TOKEN || q.has('api_token')) return send(res, 401, { success: false, error: 'unauthorized access' });
        if (p === '/pipedrive/v1/users/me') return send(res, 200, { data: { company_id: 55, company_name: 'Acme Distribution' } });
        if (p === '/pipedrive/v1/organizations') return send(res, 200, { data: [{ id: 7, name: 'Mehta Agencies' }], additional_data: { pagination: { more_items_in_collection: false } } });
        if (p === '/pipedrive/v1/persons') return send(res, 200, { data: [{ id: 1, org_id: { value: 7 }, phone: [{ value: '+91 98333 33333', primary: true }], email: [{ value: 'a@mehta.test', primary: true }] }], additional_data: { pagination: { more_items_in_collection: false } } });
      }
      // Salesforce
      if (p === '/sf-login/services/oauth2/token') {
        const f = new URLSearchParams(body);
        if (f.get('client_secret') !== 'sf-secret') return send(res, 400, { error: 'invalid_client' });
        if (f.get('grant_type') === 'authorization_code' && f.get('code') === 'sf-code') {
          return send(res, 200, { access_token: 'sf-at-1', refresh_token: 'sf-rt', instance_url: 'https://acme.my.salesforce.com', id: 'https://login.salesforce.com/id/00D5g000001AbCdEAK/0055g000001XyZ' });
        }
        if (f.get('grant_type') === 'refresh_token' && f.get('refresh_token') === 'sf-rt' && !state.sfRevoked) return send(res, 200, { access_token: 'sf-at-2', instance_url: 'https://acme.my.salesforce.com' });
        return send(res, 400, { error: 'invalid_grant' });
      }
      if (p.startsWith('/sf/services/data/v61.0/')) {
        if (!['Bearer sf-at-1', 'Bearer sf-at-2'].includes(auth)) return send(res, 401, [{ errorCode: 'INVALID_SESSION_ID' }]);
        if (p === '/sf/services/data/v61.0/query/01gNEXT-2000') return send(res, 200, { done: true, records: [{ Id: '001B', Name: 'Patel Plastics', Phone: '+91 98666 66666' }] });
        const soql = q.get('q') || '';
        if (soql.includes('FROM Organization')) return send(res, 200, { done: true, records: [{ Name: 'Acme Distribution' }] });
        if (soql.includes('FROM Account')) return send(res, 200, { done: false, nextRecordsUrl: '/services/data/v61.0/query/01gNEXT-2000', records: [{ Id: '001A', Name: 'Shah Steel', Phone: null }] });
        if (soql.includes('FROM Contact')) return send(res, 200, { done: true, records: [{ AccountId: '001A', Email: 'p@shah.test', MobilePhone: '+91 98444 44444' }] });
      }
      // Zoho
      if (p === '/zoho-accounts/oauth/v2/token') {
        const f = new URLSearchParams(body);
        if (f.get('code') === 'zcrm-code') return send(res, 200, { access_token: 'zcrm-at', refresh_token: 'zcrm-rt', api_domain: 'https://www.zohoapis.in', expires_in: 3600 });
        return send(res, 200, { error: 'invalid_code' });
      }
      if (p.startsWith('/zoho-api/crm/v6/')) {
        if (auth !== 'Zoho-oauthtoken zcrm-at') return send(res, 401, { code: 'INVALID_TOKEN' });
        if (p === '/zoho-api/crm/v6/org') return send(res, 200, { org: [{ id: '9001', company_name: 'Acme Distribution' }] });
        if (p === '/zoho-api/crm/v6/Accounts') { assert.ok(q.get('fields')); return send(res, 200, { data: [{ id: '91', Account_Name: 'Rao Foods', Phone: null }], info: { more_records: false } }); }
        if (p === '/zoho-api/crm/v6/Contacts') return send(res, 200, { data: [{ Account_Name: { id: '91', name: 'Rao Foods' }, Email: 'acc@rao.test', Mobile: '+91 98555 55555' }], info: { more_records: false } });
      }
      send(res, 404, { error: `mock has no ${req.method} ${p}` });
    });
  });
  return { server, log, state };
}

async function listen(server) {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${server.address().port}`;
}

test('end to end: connect each new app, sync customers (and Stripe invoices), stay read-only, isolated per tenant', async (t) => {
  const { dbReady, createTenant, deleteTenant } = require('./helpers/decisionHarness');
  const ready = await dbReady();
  if (!ready.ok) { t.skip(`SKIP database: ${ready.reason}`); return; }
  const pool = ready.pool;
  const migrated = (await pool.query(`SELECT to_regclass('public.app_connector_accounts') AS t`)).rows[0].t;
  if (!migrated) { t.skip('SKIP database: migration 070 not applied'); return; }

  const saved = {};
  for (const [k, v] of Object.entries(LIVE_ENV)) { saved[k] = process.env[k]; process.env[k] = v; }
  const vendors = mockVendors();
  const mock = await listen(vendors.server);
  appHttp.__setTestOverrides({ urls: {
    stripeApi: `${mock}/stripe`, hubspotApi: `${mock}/hubspot`, pipedriveApi: `${mock}/pipedrive`,
    salesforceLogin: `${mock}/sf-login`, salesforceInstance: `${mock}/sf`, zohoAccounts: `${mock}/zoho-accounts`, zohoApi: `${mock}/zoho-api`,
  } });

  const { connectorsRouter } = require('../lib/routes/connectors');
  const app = express();
  app.use(express.json());
  const authMiddleware = (req, res, next) => { const u = req.get('x-test-user'); if (!u) return res.status(401).json({ error: 'auth' }); req.user = { userId: u }; next(); };
  app.use('/api/connectors', connectorsRouter({ pool, authMiddleware }));
  const api = http.createServer(app);
  const base = await listen(api);
  const call = async (user, method, path, body) => {
    const r = await fetch(`${base}${path}`, { method, redirect: 'manual', headers: { ...(user ? { 'x-test-user': user.id } : {}), 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch { json = { raw: text }; }
    return { status: r.status, body: json, location: r.headers.get('location') };
  };
  const syncOk = async (user, id) => {
    let s = await call(user, 'POST', `/api/connectors/${id}/sync`);
    for (let i = 0; i < 5 && s.status === 409 && s.body.code === 'SYNC_RUNNING'; i++) { await new Promise((r) => setTimeout(r, 300)); s = await call(user, 'POST', `/api/connectors/${id}/sync`); }
    assert.equal(s.status, 200, `${id}: ${JSON.stringify(s.body)}`);
    return s.body;
  };

  const a = await createTenant(pool, 'catalog-a');
  const b = await createTenant(pool, 'catalog-b');
  // A number the owner typed for Gupta & Sons: HubSpot must not replace it.
  await pool.query(`INSERT INTO customers (user_id, name, phone) VALUES ($1, 'Gupta & Sons', '9000000001')`, [a.id]);

  t.after(async () => {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    appHttp.__setTestOverrides(null);
    await new Promise((r) => api.close(r));
    await new Promise((r) => vendors.server.close(r));
    for (const u of [a, b]) {
      await pool.query('DELETE FROM connector_sync_runs WHERE user_id = $1', [u.id]).catch(() => {});
      await pool.query('DELETE FROM app_connector_accounts WHERE user_id = $1', [u.id]).catch(() => {});
      await pool.query('DELETE FROM invoices WHERE user_id = $1', [u.id]).catch(() => {});
      await pool.query('DELETE FROM customers WHERE user_id = $1', [u.id]).catch(() => {});
      await deleteTenant(pool, u.id);
    }
  });
  const customer = async (user, name) => (await pool.query('SELECT phone, email FROM customers WHERE user_id = $1 AND name = $2', [user.id, name])).rows[0] || null;

  // ── Stripe: restricted key → invoices and customers ──
  assert.equal((await call(a, 'POST', '/api/connectors/stripe/credentials', { apiKey: fakeKey(['sk', 'test', ''].join('_')) })).status, 400);
  const badRk = await call(a, 'POST', '/api/connectors/stripe/credentials', { apiKey: fakeKey(['rk', 'test', ''].join('_'), 'Wr') });
  assert.equal(badRk.status, 400);
  assert.match(badRk.body.error, /did not accept/);
  const st = await call(a, 'POST', '/api/connectors/stripe/credentials', { apiKey: RK });
  assert.equal(st.status, 201, JSON.stringify(st.body));
  assert.ok(!JSON.stringify(st.body).includes(RK), 'the key is never returned');
  assert.equal(st.body.sync.counts.inserted, 2, 'the open and the paid invoice; the draft is skipped; both pages read');
  const si = (await pool.query(`SELECT invoice_number, invoice_amount::float AS amt, payment_status, payment_amount::float AS paid, payment_date::text AS pd FROM invoices WHERE user_id = $1 AND source_type = 'stripe' ORDER BY invoice_number`, [a.id])).rows;
  assert.deepEqual(si, [
    { invoice_number: 'ST-1', amt: 11800, payment_status: 'Pending', paid: 10000, pd: null },
    { invoice_number: 'ST-2', amt: 500, payment_status: 'Paid', paid: 500, pd: '2026-09-15' },
  ]);
  assert.deepEqual(await customer(a, 'Acme Traders'), { phone: '9811111111', email: 'ap@acme.test' });
  const again = await syncOk(a, 'stripe');
  assert.equal(again.counts.inserted, 0);
  assert.equal(again.counts.unchanged, 2);

  // ── HubSpot: private app token → customers, gaps filled only ──
  assert.equal((await call(a, 'POST', '/api/connectors/hubspot/credentials', { token: 'not-a-token' })).status, 400);
  const hs = await call(a, 'POST', '/api/connectors/hubspot/credentials', { token: HS_TOKEN });
  assert.equal(hs.status, 201, JSON.stringify(hs.body));
  assert.equal(hs.body.account.label, 'HubSpot account 4400');
  assert.equal(hs.body.sync.counts.customersCreated, 0, 'Acme came from Stripe; Gupta was typed by the owner');
  assert.equal(hs.body.sync.counts.customersUpdated, 1, 'Gupta gets an email; Acme already has a phone and email');
  assert.deepEqual(await customer(a, 'Gupta & Sons'), { phone: '9000000001', email: 'raj@gupta.test' }, 'the typed phone is kept');
  assert.deepEqual(await customer(a, 'Acme Traders'), { phone: '9811111111', email: 'ap@acme.test' }, 'existing details are not replaced');
  assert.equal(await customer(a, 'lead@nowhere.test'), null);
  const hs2 = await syncOk(a, 'hubspot');
  assert.equal(hs2.counts.customersUnchanged, 2);
  assert.equal(hs2.counts.customersUpdated, 0);
  assert.equal(hs2.counts.inserted, 0, 'a CRM never writes invoices');

  // ── Pipedrive: token in a header, never the URL ──
  const pd = await call(a, 'POST', '/api/connectors/pipedrive/credentials', { token: PD_TOKEN });
  assert.equal(pd.status, 201, JSON.stringify(pd.body));
  assert.equal(pd.body.account.label, 'Pipedrive · Acme Distribution');
  assert.equal(pd.body.sync.counts.customersCreated, 1);
  assert.deepEqual(await customer(a, 'Mehta Agencies'), { phone: '9833333333', email: 'a@mehta.test' });

  // ── Salesforce: OAuth, org host checked, SOQL paging ──
  const cu = await call(a, 'GET', '/api/connectors/salesforce/connect-url');
  assert.equal(cu.status, 200, JSON.stringify(cu.body));
  const consent = new URL(cu.body.url);
  assert.equal(consent.searchParams.get('scope'), 'api refresh_token');
  assert.equal(consent.searchParams.get('redirect_uri'), 'https://api.starlane.test/api/connectors/salesforce/callback');
  const sfState = consent.searchParams.get('state');
  const wrongApp = await call(null, 'GET', `/api/connectors/zoho_crm/callback?code=sf-code&state=${encodeURIComponent(sfState)}`);
  assert.equal(wrongApp.status, 400, 'a Salesforce state cannot complete a Zoho CRM connect');
  const cb = await call(null, 'GET', `/api/connectors/salesforce/callback?code=sf-code&state=${encodeURIComponent(sfState)}`);
  assert.equal(cb.status, 302);
  assert.equal(cb.location, 'https://app.starlane.test/sources?app=salesforce&result=connected');
  const sfAcct = (await pool.query(`SELECT account_label, external_account_id, credentials_enc FROM app_connector_accounts WHERE user_id = $1 AND connector_id = 'salesforce'`, [a.id])).rows[0];
  assert.equal(sfAcct.account_label, 'Salesforce · Acme Distribution');
  assert.equal(sfAcct.external_account_id, '00D5g000001AbCdEAK');
  assert.ok(!sfAcct.credentials_enc.includes('sf-rt'), 'the refresh token is stored encrypted');
  await new Promise((r) => setTimeout(r, 300));
  const sf = await syncOk(a, 'salesforce');
  assert.ok(sf.counts.customersCreated + sf.counts.customersUnchanged >= 2);
  assert.deepEqual(await customer(a, 'Shah Steel'), { phone: '9844444444', email: 'p@shah.test' });
  assert.deepEqual(await customer(a, 'Patel Plastics'), { phone: '9866666666', email: null }, 'the second SOQL page was read');

  // The session expires and Salesforce refuses the refresh: Reconnect.
  vendors.state.sfRevoked = true;
  await pool.query(`UPDATE app_connector_accounts SET credentials_enc = $2 WHERE user_id = $1 AND connector_id = 'salesforce'`,
    [a.id, require('../lib/domain/outbound/credentials').encrypt({ refreshToken: 'sf-rt', accessToken: 'sf-at-1', expiresAt: Date.now() - 1000 })]);
  const refused = await call(a, 'POST', '/api/connectors/salesforce/sync');
  assert.equal(refused.status, 409);
  assert.equal(refused.body.code, 'AUTH_REQUIRED');
  const { getConnectorStates } = require('../lib/connectors/state');
  const states = await getConnectorStates(pool, a.id);
  const sfs = states.find((c) => c.id === 'salesforce');
  assert.equal(sfs.state.health, 'error');
  assert.equal(sfs.accessMode, 'read_only');

  // ── Zoho CRM: OAuth on the Zoho Books client, data centre checked ──
  const zu = await call(a, 'GET', '/api/connectors/zoho_crm/connect-url');
  const zConsent = new URL(zu.body.url);
  assert.equal(zConsent.searchParams.get('scope'), 'ZohoCRM.modules.accounts.READ,ZohoCRM.modules.contacts.READ,ZohoCRM.org.READ');
  const zcb = await call(null, 'GET', `/api/connectors/zoho_crm/callback?code=zcrm-code&accounts-server=${encodeURIComponent('https://accounts.zoho.in')}&state=${encodeURIComponent(zConsent.searchParams.get('state'))}`);
  assert.equal(zcb.location, 'https://app.starlane.test/sources?app=zoho_crm&result=connected');
  await new Promise((r) => setTimeout(r, 300));
  await syncOk(a, 'zoho_crm');
  assert.deepEqual(await customer(a, 'Rao Foods'), { phone: '9855555555', email: 'acc@rao.test' });

  // ── Isolation: tenant B sees nothing and cannot sync A's apps ──
  assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM customers WHERE user_id = $1', [b.id])).rows[0].n, 0);
  for (const id of NEW) assert.equal((await call(b, 'POST', `/api/connectors/${id}/sync`)).status, 409, id);

  // ── Read-only: every request to a vendor's data endpoints was a GET ──
  const data = vendors.log.filter((r) => !r.path.endsWith('/oauth2/token') && !r.path.endsWith('/oauth/v2/token'));
  assert.ok(data.length > 15);
  assert.deepEqual([...new Set(data.map((r) => r.method))], ['GET']);

  // Disconnect forgets the stored access.
  assert.equal((await call(a, 'DELETE', '/api/connectors/hubspot/connection')).status, 200);
  assert.equal((await pool.query(`SELECT COUNT(*)::int AS n FROM app_connector_accounts WHERE user_id = $1 AND connector_id = 'hubspot'`, [a.id])).rows[0].n, 0);
});

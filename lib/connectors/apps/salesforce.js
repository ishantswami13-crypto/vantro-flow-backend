'use strict';
// lib/connectors/apps/salesforce.js — Salesforce, read-only, through OAuth
// (the web server flow of a Connected App that Starlane registers once).
//
// Scopes: api and refresh_token. Salesforce has no read-only variant of
// "api", so read-only is enforced here: this connector declares READ only and
// sends GET requests only, to the SOQL query endpoint.
//
// Each Salesforce org lives on its own host (instance_url in the token
// response, e.g. https://acme.my.salesforce.com). That host is checked
// against Salesforce's own domains before it is stored or called, so a forged
// token response cannot point Starlane anywhere else.
// SALESFORCE_LOGIN_URL=https://test.salesforce.com signs in to sandboxes.
//
// Accounts become customers; a contact at the account gives it a phone
// number and email when it has none.

const { defineConnector, ConnectorError } = require('../sdk');
const { vendorRequest, base, form } = require('./http');

const ID = 'salesforce';
const SCOPES = ['api', 'refresh_token'];
const API_VERSION = 'v61.0';
const MAX_PAGES = 50; // 2,000 rows a page → 100,000 rows per object per sync
const INSTANCE_RE = /^https:\/\/[a-z0-9][a-z0-9-]{0,62}(\.[a-z0-9][a-z0-9-]{0,62}){0,3}\.(my\.salesforce\.com|salesforce\.com)$/;
const LOGIN_RE = /^https:\/\/(login|test)\.salesforce\.com$|^https:\/\/[a-z0-9-]+(\.sandbox)?\.my\.salesforce\.com$/;

const env = () => ({
  clientId: process.env.SALESFORCE_CLIENT_ID,
  clientSecret: process.env.SALESFORCE_CLIENT_SECRET,
  loginUrl: String(process.env.SALESFORCE_LOGIN_URL || 'https://login.salesforce.com').replace(/\/+$/, ''),
});

function loginUrl() {
  const o = base('salesforceLogin', null);
  if (o) return o;
  const v = env().loginUrl;
  if (!LOGIN_RE.test(v)) throw new ConnectorError('PERMANENT', 'SALESFORCE_LOGIN_URL is not a Salesforce sign-in address.');
  return v;
}

function checkedInstance(raw) {
  const o = base('salesforceInstance', null);
  if (o) return o;
  const v = String(raw || '').replace(/\/+$/, '').toLowerCase();
  if (!INSTANCE_RE.test(v)) throw new ConnectorError('PERMANENT', 'Salesforce named an org address that is not Salesforce’s.');
  return v;
}

function authorizeUrl({ state, redirectUri }) {
  return `${loginUrl()}/services/oauth2/authorize?${new URLSearchParams({
    response_type: 'code', client_id: env().clientId, redirect_uri: redirectUri, scope: SCOPES.join(' '), state, prompt: 'login consent',
  })}`;
}

async function tokenRequest(params) {
  const e = env();
  const r = await vendorRequest(`${loginUrl()}/services/oauth2/token`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form({ ...params, client_id: e.clientId, client_secret: e.clientSecret }), raw: true, label: 'Salesforce',
  });
  if (r.status >= 500) throw new ConnectorError('TRANSIENT', `Salesforce answered HTTP ${r.status}`);
  if (r.status === 429) throw new ConnectorError('RATE_LIMITED', 'Salesforce is rate limiting sign-ins');
  if (r.status >= 400 || !r.json?.access_token) throw new ConnectorError('AUTH_EXPIRED', `Salesforce refused the sign-in (${String(r.json?.error || `HTTP ${r.status}`).slice(0, 80)}). Connect Salesforce again.`);
  return r.json;
}

function makeClient({ accessToken, config }) {
  const root = `${checkedInstance(config.instanceUrl)}/services/data/${API_VERSION}`;
  return async (path, query = {}) => {
    // nextRecordsUrl is a path under the same org; anything else is refused.
    const url = path.startsWith('/services/data/')
      ? `${checkedInstance(config.instanceUrl)}${path}`
      : `${root}${path}${Object.keys(query).length ? `?${new URLSearchParams(query)}` : ''}`;
    return (await vendorRequest(url, { headers: { Authorization: `Bearer ${accessToken}` }, label: 'Salesforce' })).json || {};
  };
}

// Salesforce access tokens carry no expiry; sessions last about two hours by default.
const SESSION_MS = 90 * 60 * 1000;

async function exchangeCode({ query, redirectUri }) {
  const tok = await tokenRequest({ grant_type: 'authorization_code', code: String(query.code), redirect_uri: redirectUri });
  if (!tok.refresh_token) throw new ConnectorError('AUTH_EXPIRED', 'Salesforce did not grant offline access. Make sure the Connected App allows the refresh_token scope.');
  const instanceUrl = checkedInstance(tok.instance_url);
  const orgId = /\/id\/(00D[A-Za-z0-9]{12,15})\//.exec(String(tok.id || ''))?.[1] || null;
  const get = makeClient({ accessToken: tok.access_token, config: { instanceUrl } });
  let orgName = null;
  try { orgName = ((await get('/query', { q: 'SELECT Name FROM Organization LIMIT 1' })).records || [])[0]?.Name || null; } catch { /* label only */ }
  return {
    credentials: { refreshToken: tok.refresh_token, accessToken: tok.access_token, expiresAt: Date.now() + SESSION_MS },
    config: { instanceUrl, orgId },
    externalAccountId: orgId,
    label: orgName ? `Salesforce · ${orgName}` : 'Salesforce',
  };
}

async function refresh(credentials, config) {
  const tok = await tokenRequest({ grant_type: 'refresh_token', refresh_token: credentials.refreshToken });
  return {
    credentials: { ...credentials, accessToken: tok.access_token, refreshToken: tok.refresh_token || credentials.refreshToken, expiresAt: Date.now() + SESSION_MS },
    config: tok.instance_url ? { ...config, instanceUrl: checkedInstance(tok.instance_url) } : config,
  };
}

async function soql(get, q) {
  const out = [];
  let j = await get('/query', { q });
  for (let p = 0; p < MAX_PAGES; p++) {
    out.push(...(Array.isArray(j.records) ? j.records : []));
    if (j.done !== false || !j.nextRecordsUrl) break;
    if (!String(j.nextRecordsUrl).startsWith('/services/data/')) break;
    j = await get(String(j.nextRecordsUrl));
  }
  return out;
}

/** Pure: accounts, with contact details filled from a contact at each. */
function mergeAccounts(accounts, contacts) {
  const byAccount = new Map();
  for (const c of contacts) {
    if (!c.AccountId || byAccount.has(c.AccountId)) continue;
    byAccount.set(c.AccountId, { phone: c.MobilePhone || c.Phone || null, email: c.Email || null });
  }
  return accounts.map((a) => {
    const person = byAccount.get(a.Id) || {};
    return { id: a.Id, name: a.Name || null, phone: a.Phone || person.phone || null, email: person.email || null };
  });
}

function mapCustomer(c) {
  return { sourceId: String(c.id), name: c.name || null, phone: c.phone || null, email: c.email || null };
}

const connector = defineConnector({
  id: ID,
  provider: 'Salesforce',
  version: '1.0.0',
  mode: 'api',
  authType: 'oauth',
  capabilities: ['READ'],
  rateLimit: { requestsPerMinute: 100 },
  entities: { customer: { map: mapCustomer, sourceFields: ['Id', 'Name'] } },
  async test({ credentials }) {
    await credentials.get('/query', { q: 'SELECT Id FROM Account LIMIT 1' });
    return { ok: true };
  },
  async read(type, opts, { credentials }) {
    const accounts = await soql(credentials.get, 'SELECT Id, Name, Phone FROM Account ORDER BY CreatedDate');
    const contacts = await soql(credentials.get, 'SELECT AccountId, Email, Phone, MobilePhone FROM Contact WHERE AccountId != null ORDER BY CreatedDate');
    return mergeAccounts(accounts, contacts);
  },
});

module.exports = {
  id: ID,
  label: 'Salesforce',
  authKind: 'oauth',
  flag: 'FEATURE_CONNECTOR_SALESFORCE_ENABLED',
  requiresEnv: ['SALESFORCE_CLIENT_ID', 'SALESFORCE_CLIENT_SECRET', 'PUBLIC_API_URL', 'OUTBOUND_CREDENTIALS_KEY'],
  scopes: SCOPES,
  entities: ['customer'],
  authorizeUrl, exchangeCode, refresh, makeClient, connector,
  mergeAccounts, mapCustomer, INSTANCE_RE, LOGIN_RE,
};

'use strict';
// lib/connectors/apps/zohoCrm.js — Zoho CRM, read-only, through OAuth.
//
// It uses the same Zoho developer client as Zoho Books (ZOHO_CLIENT_ID /
// ZOHO_CLIENT_SECRET); that client only needs this connector's callback added
// as an authorized redirect URI. Scopes: ZohoCRM.modules.accounts.READ,
// ZohoCRM.modules.contacts.READ and ZohoCRM.org.READ (for the label). Nothing
// that can write is requested, and only GET requests are sent.
//
// Zoho's data centres are handled exactly as in zohoBooks.js: the sign-in
// server named in the callback and the API domain named in the token response
// are checked against Zoho's own hosts before they are used.
//
// Accounts become customers; a contact at the account gives it a phone number
// and email when it has none.

const { defineConnector, ConnectorError } = require('../sdk');
const { vendorRequest, base, form } = require('./http');
const { ACCOUNTS_HOST_RE, API_HOST_RE } = require('./zohoBooks');

const ID = 'zoho_crm';
const SCOPES = ['ZohoCRM.modules.accounts.READ', 'ZohoCRM.modules.contacts.READ', 'ZohoCRM.org.READ'];
const PER_PAGE = 200;
const MAX_PAGES = 100; // 20,000 records per module per sync

const env = () => ({
  clientId: process.env.ZOHO_CLIENT_ID,
  clientSecret: process.env.ZOHO_CLIENT_SECRET,
  accountsUrl: (process.env.ZOHO_ACCOUNTS_URL || 'https://accounts.zoho.com').replace(/\/+$/, ''),
});

function checkedAccountsServer(raw) {
  if (base('zohoAccounts', null)) return base('zohoAccounts');
  const v = String(raw || env().accountsUrl).replace(/\/+$/, '');
  if (!ACCOUNTS_HOST_RE.test(v)) throw new ConnectorError('PERMANENT', 'Zoho named a sign-in server that is not Zoho’s.');
  return v;
}

function checkedApiDomain(raw) {
  if (base('zohoApi', null)) return base('zohoApi');
  const v = String(raw || '').replace(/\/+$/, '');
  if (!API_HOST_RE.test(v)) throw new ConnectorError('PERMANENT', 'Zoho named an API address that is not Zoho’s.');
  return v;
}

function authorizeUrl({ state, redirectUri }) {
  const e = env();
  return `${base('zohoAccounts', e.accountsUrl)}/oauth/v2/auth?${new URLSearchParams({
    scope: SCOPES.join(','), client_id: e.clientId, response_type: 'code', access_type: 'offline', prompt: 'consent', redirect_uri: redirectUri, state,
  })}`;
}

async function tokenRequest(accountsServer, params) {
  const e = env();
  const r = await vendorRequest(`${accountsServer}/oauth/v2/token`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form({ ...params, client_id: e.clientId, client_secret: e.clientSecret }), raw: true, label: 'Zoho',
  });
  if (r.status >= 500) throw new ConnectorError('TRANSIENT', `Zoho answered HTTP ${r.status}`);
  if (!r.json || !r.json.access_token) throw new ConnectorError('AUTH_EXPIRED', `Zoho refused the sign-in (${String(r.json?.error || `HTTP ${r.status}`).slice(0, 80)}). Connect Zoho CRM again.`);
  return r.json;
}

function makeClient({ accessToken, config }) {
  const apiDomain = checkedApiDomain(config.apiDomain);
  return async (path, query = {}) => {
    const r = await vendorRequest(`${apiDomain}/crm/v6${path}?${new URLSearchParams(query)}`, { headers: { Authorization: `Zoho-oauthtoken ${accessToken}` }, label: 'Zoho CRM' });
    return r.json || {}; // 204 No Content = no records
  };
}

async function exchangeCode({ query, redirectUri }) {
  const accountsServer = checkedAccountsServer(query['accounts-server']);
  const tok = await tokenRequest(accountsServer, { grant_type: 'authorization_code', code: String(query.code), redirect_uri: redirectUri });
  if (!tok.refresh_token) throw new ConnectorError('AUTH_EXPIRED', 'Zoho did not grant offline access. Connect again and allow access.');
  const apiDomain = checkedApiDomain(tok.api_domain);
  const get = makeClient({ accessToken: tok.access_token, config: { apiDomain } });
  const org = ((await get('/org')).org || [])[0] || {};
  return {
    credentials: { refreshToken: tok.refresh_token, accessToken: tok.access_token, expiresAt: Date.now() + Number(tok.expires_in || 3600) * 1000 },
    config: { accountsServer, apiDomain, orgId: org.id ? String(org.id) : null },
    externalAccountId: org.id ? String(org.id) : null,
    label: org.company_name ? `Zoho CRM · ${org.company_name}` : 'Zoho CRM',
  };
}

async function refresh(credentials, config) {
  const tok = await tokenRequest(checkedAccountsServer(config.accountsServer), { grant_type: 'refresh_token', refresh_token: credentials.refreshToken });
  return {
    credentials: { ...credentials, accessToken: tok.access_token, expiresAt: Date.now() + Number(tok.expires_in || 3600) * 1000 },
    config: tok.api_domain ? { ...config, apiDomain: checkedApiDomain(tok.api_domain) } : config,
  };
}

async function records(get, module, fields) {
  const out = [];
  let pageToken = null;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const j = await get(`/${module}`, { fields: fields.join(','), per_page: String(PER_PAGE), ...(pageToken ? { page_token: pageToken } : { page: String(page) }) });
    out.push(...(Array.isArray(j.data) ? j.data : []));
    if (!j.info || !j.info.more_records) break;
    // Past 2,000 records Zoho CRM pages by token, not number.
    pageToken = j.info.next_page_token || null;
    if (!pageToken && page * PER_PAGE >= 2000) break;
  }
  return out;
}

/** Pure: accounts, with contact details filled from a contact at each. */
function mergeAccounts(accounts, contacts) {
  const byAccount = new Map();
  for (const c of contacts) {
    const id = c.Account_Name && typeof c.Account_Name === 'object' ? c.Account_Name.id : null;
    if (!id || byAccount.has(String(id))) continue;
    byAccount.set(String(id), { phone: c.Mobile || c.Phone || null, email: c.Email || null });
  }
  return accounts.map((a) => {
    const person = byAccount.get(String(a.id)) || {};
    return { id: a.id, name: a.Account_Name || null, phone: a.Phone || person.phone || null, email: person.email || null };
  });
}

function mapCustomer(c) {
  return { sourceId: String(c.id), name: c.name || null, phone: c.phone || null, email: c.email || null };
}

const connector = defineConnector({
  id: ID,
  provider: 'Zoho',
  version: '1.0.0',
  mode: 'api',
  authType: 'oauth',
  capabilities: ['READ'],
  rateLimit: { requestsPerMinute: 100 },
  entities: { customer: { map: mapCustomer, sourceFields: ['id', 'Account_Name'] } },
  async test({ credentials }) {
    await credentials.get('/Accounts', { fields: 'Account_Name', per_page: '1' });
    return { ok: true };
  },
  async read(type, opts, { credentials }) {
    const accounts = await records(credentials.get, 'Accounts', ['Account_Name', 'Phone']);
    const contacts = await records(credentials.get, 'Contacts', ['Account_Name', 'Email', 'Phone', 'Mobile']);
    return mergeAccounts(accounts, contacts);
  },
});

module.exports = {
  id: ID,
  label: 'Zoho CRM',
  authKind: 'oauth',
  flag: 'FEATURE_CONNECTOR_ZOHO_CRM_ENABLED',
  requiresEnv: ['ZOHO_CLIENT_ID', 'ZOHO_CLIENT_SECRET', 'PUBLIC_API_URL', 'OUTBOUND_CREDENTIALS_KEY'],
  scopes: SCOPES,
  entities: ['customer'],
  authorizeUrl, exchangeCode, refresh, makeClient, connector,
  mergeAccounts, mapCustomer,
};

'use strict';
// lib/connectors/apps/hubspot.js — HubSpot CRM, read-only, with a private app
// access token the business creates in its own HubSpot account.
//
// The owner creates a private app (Settings › Integrations › Private Apps)
// with two read scopes, crm.objects.companies.read and
// crm.objects.contacts.read, and pastes its token. Read-only is also enforced
// here: the connector declares READ only and sends GET requests only.
//
// What Starlane takes: companies become customers, with a phone number from
// the company or, when it has none, from a contact who works there, and an
// email from such a contact. Contacts that belong to no company are not
// turned into customers (most are marketing leads, not people who owe money).

const { defineConnector } = require('../sdk');
const { vendorRequest, base } = require('./http');

const ID = 'hubspot';
const LIMIT = 100;
const MAX_PAGES = 100; // 10,000 per object per sync
const TOKEN_RE = /^pat-[a-z0-9]{2,6}-[A-Za-z0-9-]{20,200}$/;
const SCOPES = ['crm.objects.companies.read', 'crm.objects.contacts.read'];

function makeClient({ credentials }) {
  const root = base('hubspotApi', 'https://api.hubapi.com');
  return async (path, query = {}) => (await vendorRequest(`${root}${path}?${new URLSearchParams(query)}`, {
    headers: { Authorization: `Bearer ${credentials.token}` }, label: 'HubSpot',
  })).json || {};
}

const fields = [
  { name: 'token', label: 'Private app access token', secret: true, placeholder: 'pat-na1-…', help: 'HubSpot › Settings › Integrations › Private Apps › Create. Give it crm.objects.companies.read and crm.objects.contacts.read only.' },
];

async function verify(input = {}) {
  const token = String(input.token || '').trim();
  if (!TOKEN_RE.test(token)) throw Object.assign(new Error('A HubSpot private app token starts with pat-.'), { status: 400 });
  const get = makeClient({ credentials: { token } });
  try {
    await get('/crm/v3/objects/companies', { limit: '1' });
  } catch (err) {
    if (err.kind === 'AUTH_EXPIRED') throw Object.assign(new Error('HubSpot did not accept that token, or it lacks crm.objects.companies.read.'), { status: 400 });
    throw err;
  }
  let portal = null;
  try { portal = await get('/account-info/v3/details'); } catch { /* the label is a nicety; the token works */ }
  const portalId = portal?.portalId ? String(portal.portalId) : null;
  return { credentials: { token }, config: { portalId }, externalAccountId: portalId, label: portalId ? `HubSpot account ${portalId}` : 'HubSpot' };
}

async function objects(get, type, properties, extra = {}) {
  const out = [];
  let after = null;
  for (let p = 0; p < MAX_PAGES; p++) {
    const j = await get(`/crm/v3/objects/${type}`, { limit: String(LIMIT), properties: properties.join(','), archived: 'false', ...extra, ...(after ? { after } : {}) });
    out.push(...(Array.isArray(j.results) ? j.results : []));
    after = j.paging?.next?.after || null;
    if (!after) break;
  }
  return out;
}

/** Pure: companies, with contact details filled from the contacts at each company. */
function mergeCompanies(companies, contacts) {
  const byCompany = new Map();
  for (const c of contacts) {
    const ids = (c.associations?.companies?.results || []).map((a) => String(a.id));
    for (const id of ids) if (!byCompany.has(id)) byCompany.set(id, c.properties || {});
  }
  return companies.map((co) => {
    const p = co.properties || {};
    const person = byCompany.get(String(co.id)) || {};
    return { id: co.id, name: p.name || null, phone: p.phone || person.mobilephone || person.phone || null, email: person.email || null };
  });
}

function mapCustomer(c) {
  return { sourceId: String(c.id), name: c.name || null, phone: c.phone || null, email: c.email || null };
}

const connector = defineConnector({
  id: ID,
  provider: 'HubSpot',
  version: '1.0.0',
  mode: 'api',
  authType: 'api_key',
  capabilities: ['READ'],
  rateLimit: { requestsPerMinute: 600 },
  entities: { customer: { map: mapCustomer, sourceFields: ['id', 'name'] } },
  async test({ credentials }) {
    await credentials.get('/crm/v3/objects/companies', { limit: '1' });
    return { ok: true };
  },
  async read(type, opts, { credentials }) {
    const companies = await objects(credentials.get, 'companies', ['name', 'phone', 'domain']);
    const contacts = await objects(credentials.get, 'contacts', ['email', 'phone', 'mobilephone'], { associations: 'companies' });
    return mergeCompanies(companies, contacts);
  },
});

module.exports = {
  id: ID,
  label: 'HubSpot',
  authKind: 'api_key',
  flag: 'FEATURE_CONNECTOR_HUBSPOT_ENABLED',
  requiresEnv: ['OUTBOUND_CREDENTIALS_KEY'],
  scopes: SCOPES,
  entities: ['customer'],
  fields, verify, makeClient, connector,
  mergeCompanies, mapCustomer, TOKEN_RE,
};

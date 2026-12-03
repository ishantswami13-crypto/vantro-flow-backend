'use strict';
// lib/connectors/apps/pipedrive.js — Pipedrive, read-only, with the user's
// own personal API token.
//
// The owner copies their token from Pipedrive (profile › Personal
// preferences › API) and pastes it here. Pipedrive tokens are not scoped, so
// read-only is enforced here: the connector declares READ only and sends GET
// requests only, to /v1/organizations and /v1/persons. The token travels in
// the x-api-token header, never in a URL.
//
// Organizations become customers; a person who belongs to an organization
// gives it a phone number and email when it has none.

const { defineConnector } = require('../sdk');
const { vendorRequest, base } = require('./http');

const ID = 'pipedrive';
const LIMIT = 500;
const MAX_PAGES = 40; // 20,000 per object per sync
const TOKEN_RE = /^[a-f0-9]{40}$/i;

function makeClient({ credentials }) {
  const root = `${base('pipedriveApi', 'https://api.pipedrive.com')}/v1`;
  return async (path, query = {}) => {
    const j = (await vendorRequest(`${root}${path}?${new URLSearchParams(query)}`, {
      headers: { 'x-api-token': credentials.token }, label: 'Pipedrive',
    })).json || {};
    return j;
  };
}

const fields = [
  { name: 'token', label: 'Personal API token', secret: true, placeholder: '40 characters', help: 'Pipedrive › your profile › Personal preferences › API. Starlane only reads with it.' },
];

async function verify(input = {}) {
  const token = String(input.token || '').trim();
  if (!TOKEN_RE.test(token)) throw Object.assign(new Error('A Pipedrive API token is 40 letters and digits.'), { status: 400 });
  const get = makeClient({ credentials: { token } });
  let me;
  try {
    me = (await get('/users/me')).data || {};
  } catch (err) {
    if (err.kind === 'AUTH_EXPIRED') throw Object.assign(new Error('Pipedrive did not accept that token.'), { status: 400 });
    throw err;
  }
  const company = me.company_name || me.company_domain || 'Pipedrive';
  return { credentials: { token }, config: { companyId: me.company_id ? String(me.company_id) : null }, externalAccountId: me.company_id ? String(me.company_id) : null, label: `Pipedrive · ${company}` };
}

async function collection(get, path) {
  const out = [];
  let start = 0;
  for (let p = 0; p < MAX_PAGES; p++) {
    const j = await get(path, { start: String(start), limit: String(LIMIT) });
    out.push(...(Array.isArray(j.data) ? j.data : []));
    const pg = j.additional_data?.pagination;
    if (!pg || !pg.more_items_in_collection) break;
    start = Number(pg.next_start);
  }
  return out;
}

const first = (list) => {
  const arr = Array.isArray(list) ? list : [];
  return (arr.find((x) => x && x.primary && x.value) || arr.find((x) => x && x.value) || {}).value || null;
};

/** Pure: organizations, with contact details filled from their people. */
function mergeOrganizations(orgs, persons) {
  const byOrg = new Map();
  for (const p of persons) {
    const orgId = p.org_id && typeof p.org_id === 'object' ? p.org_id.value : p.org_id;
    if (orgId === null || orgId === undefined || byOrg.has(String(orgId))) continue;
    byOrg.set(String(orgId), { phone: first(p.phone), email: first(p.email) });
  }
  return orgs.map((o) => ({ id: o.id, name: o.name || null, ...(byOrg.get(String(o.id)) || { phone: null, email: null }) }));
}

function mapCustomer(c) {
  return { sourceId: String(c.id), name: c.name || null, phone: c.phone || null, email: c.email || null };
}

const connector = defineConnector({
  id: ID,
  provider: 'Pipedrive',
  version: '1.0.0',
  mode: 'api',
  authType: 'api_key',
  capabilities: ['READ'],
  rateLimit: { requestsPerMinute: 400 },
  entities: { customer: { map: mapCustomer, sourceFields: ['id', 'name'] } },
  async test({ credentials }) {
    await credentials.get('/users/me');
    return { ok: true };
  },
  async read(type, opts, { credentials }) {
    const orgs = await collection(credentials.get, '/organizations');
    const persons = await collection(credentials.get, '/persons');
    return mergeOrganizations(orgs, persons);
  },
});

module.exports = {
  id: ID,
  label: 'Pipedrive',
  authKind: 'api_key',
  flag: 'FEATURE_CONNECTOR_PIPEDRIVE_ENABLED',
  requiresEnv: ['OUTBOUND_CREDENTIALS_KEY'],
  entities: ['customer'],
  fields, verify, makeClient, connector,
  mergeOrganizations, mapCustomer, TOKEN_RE,
};

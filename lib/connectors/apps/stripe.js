'use strict';
// lib/connectors/apps/stripe.js — Stripe, read-only, with the business's own
// restricted API key.
//
// The owner creates a restricted key in the Stripe Dashboard (Developers ›
// API keys › Create restricted key) with Read on Invoices and Customers and
// nothing else, and pastes it here. A secret key (sk_) is refused: it can
// move money, and Starlane has no reason to hold one. Read-only is also
// enforced here: the connector declares READ only and sends GET requests only,
// to /v1/invoices and /v1/customers.
//
// Stripe amounts are in the currency's smallest unit; Razorpay's converter
// handles the zero- and three-decimal currencies the same way.

const { defineConnector } = require('../sdk');
const { vendorRequest, base } = require('./http');
const { fromSubunits } = require('./razorpay');

const ID = 'stripe';
const LIMIT = 100;
const MAX_PAGES = 100; // 10,000 records per entity per sync
const KEY_RE = /^rk_(live|test)_[A-Za-z0-9]{16,256}$/;
// Invoices that are not a live receivable. 'uncollectible' stays: the money is still owed.
const SKIP = new Set(['draft', 'void']);

function makeClient({ credentials }) {
  const root = `${base('stripeApi', 'https://api.stripe.com')}/v1`;
  return async (path, query = {}) => (await vendorRequest(`${root}${path}?${new URLSearchParams(query)}`, {
    headers: { Authorization: `Bearer ${credentials.apiKey}` }, label: 'Stripe',
  })).json || {};
}

const fields = [
  { name: 'apiKey', label: 'Restricted key', secret: true, placeholder: 'rk_live_…', help: 'Stripe Dashboard › Developers › API keys › Create restricted key. Give it Read on Invoices and Customers, and nothing else.' },
];

async function verify(input = {}) {
  const apiKey = String(input.apiKey || '').trim();
  if (/^sk_(live|test)_/.test(apiKey)) throw Object.assign(new Error('That is a secret key, which can move money. Create a restricted key with Read on Invoices and Customers instead.'), { status: 400 });
  if (!KEY_RE.test(apiKey)) throw Object.assign(new Error('A Stripe restricted key starts with rk_live_ or rk_test_.'), { status: 400 });
  const get = makeClient({ credentials: { apiKey } });
  try {
    await get('/invoices', { limit: '1' });
  } catch (err) {
    if (err.kind === 'AUTH_EXPIRED') throw Object.assign(new Error('Stripe did not accept that key, or it has no Read access to Invoices.'), { status: 400 });
    throw err;
  }
  const mode = apiKey.startsWith('rk_test_') ? 'test' : 'live';
  return { credentials: { apiKey }, config: { mode }, externalAccountId: `${apiKey.slice(0, 16)}`, label: `Stripe (${mode} restricted key ${apiKey.slice(0, 12)}…)` };
}

async function list(get, path) {
  const out = [];
  let after = null;
  for (let p = 0; p < MAX_PAGES; p++) {
    const j = await get(path, { limit: String(LIMIT), ...(after ? { starting_after: after } : {}) });
    const rows = Array.isArray(j.data) ? j.data : [];
    out.push(...rows);
    if (!j.has_more || !rows.length) break;
    after = rows[rows.length - 1].id;
  }
  return out;
}

const day = (unix) => (unix ? new Date(Number(unix) * 1000).toISOString().slice(0, 10) : null);

function mapInvoice(i) {
  const currency = i.currency ? String(i.currency).toUpperCase() : null;
  const amount = fromSubunits(i.total ?? i.amount_due, currency);
  const remaining = fromSubunits(i.amount_remaining ?? 0, currency);
  return {
    sourceId: String(i.id),
    customerRef: i.customer ? String(typeof i.customer === 'object' ? i.customer.id : i.customer) : null,
    customerName: i.customer_name || i.customer_email || null,
    customerEmail: i.customer_email || null,
    customerPhone: i.customer_phone || null,
    number: i.number || i.id,
    amount,
    balance: i.status === 'paid' ? 0 : remaining,
    currency,
    issuedOn: day(i.status_transitions?.finalized_at || i.created),
    dueOn: day(i.due_date),
    paidOn: i.status === 'paid' ? day(i.status_transitions?.paid_at) : null,
    status: i.status || null,
  };
}

function mapCustomer(c) {
  return {
    sourceId: String(c.id),
    name: c.name || c.email || null,
    email: c.email || null,
    phone: c.phone || null,
  };
}

const connector = defineConnector({
  id: ID,
  provider: 'Stripe',
  version: '1.0.0',
  mode: 'api',
  authType: 'api_key',
  capabilities: ['READ'],
  rateLimit: { requestsPerMinute: 1500 },
  entities: {
    customer: { map: mapCustomer, sourceFields: ['id'] },
    invoice: { map: mapInvoice, sourceFields: ['id', 'customer', 'total', 'amount_remaining', 'currency', 'status'] },
  },
  async test({ credentials }) {
    await credentials.get('/invoices', { limit: '1' });
    return { ok: true };
  },
  async read(type, opts, { credentials }) {
    if (type === 'customer') return list(credentials.get, '/customers');
    const rows = await list(credentials.get, '/invoices');
    return rows.filter((i) => !SKIP.has(String(i.status || '').toLowerCase()) && Number(i.total ?? i.amount_due) > 0);
  },
});

module.exports = {
  id: ID,
  label: 'Stripe',
  authKind: 'api_key',
  flag: 'FEATURE_CONNECTOR_STRIPE_ENABLED',
  requiresEnv: ['OUTBOUND_CREDENTIALS_KEY'],
  entities: ['customer', 'invoice'],
  fields, verify, makeClient, connector,
  mapInvoice, mapCustomer, KEY_RE,
};

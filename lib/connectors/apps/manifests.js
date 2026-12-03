'use strict';
// lib/connectors/apps/manifests.js — catalog entries for the app connectors
// added after the first four (Stripe, HubSpot, Pipedrive, Salesforce, Zoho
// CRM), and the wider list of apps businesses run on that Starlane does not
// connect to yet.
//
// Kept apart from registry.js so the catalog can grow without rewriting it.
// registry.js merges these in; the honesty contract there applies unchanged:
// a built connector reads exactly like a planned one ("Coming soon", no
// connect action) until its flag is on and its developer credentials are set.

const APP_MANIFESTS = [
  {
    id: 'stripe',
    sourceType: 'STRIPE',
    name: 'Stripe',
    provider: 'Stripe',
    category: 'payments',
    authType: 'api_key',
    app: true,
    syncMode: 'poll',
    summary: 'Stripe invoices with what is still due and when they were paid, and your Stripe customers with their email and phone.',
    objects: ['invoices', 'customers'],
    connect: { kind: 'api_key', path: '/api/connectors/stripe/credentials' },
    access: [
      'A restricted key you create in Stripe with Read on Invoices and Customers only. Secret keys are refused.',
      'Starlane only sends read requests. It never charges, refunds or changes anything in Stripe.',
      'Encrypted at rest and never shown again. Roll or delete the key in Stripe to cut access at once.',
      'Syncs every 30 minutes, and when you press Sync now.',
    ],
    setup: ['In Stripe: Developers › API keys › Create restricted key. Set Invoices and Customers to Read, everything else to None.', 'Paste the key here.'],
    webhooks: false,
    revocable: true,
  },
  {
    id: 'hubspot',
    sourceType: 'HUBSPOT',
    name: 'HubSpot',
    provider: 'HubSpot',
    category: 'crm',
    authType: 'api_key',
    app: true,
    syncMode: 'poll',
    summary: 'Your HubSpot companies become Starlane customers, with a phone number and email from the people who work there.',
    objects: ['companies', 'contacts'],
    connect: { kind: 'api_key', path: '/api/connectors/hubspot/credentials' },
    access: [
      'A private app token you create in HubSpot with two read scopes: crm.objects.companies.read and crm.objects.contacts.read.',
      'Starlane only reads. It never creates, edits or deletes anything in HubSpot.',
      'Fills gaps only: a phone or email you already have in Starlane is never replaced.',
      'Delete the private app in HubSpot to cut access at once.',
    ],
    setup: ['In HubSpot: Settings › Integrations › Private Apps › Create a private app. Add the two read scopes and create it.', 'Copy its access token and paste it here.'],
    webhooks: false,
    revocable: true,
  },
  {
    id: 'pipedrive',
    sourceType: 'PIPEDRIVE',
    name: 'Pipedrive',
    provider: 'Pipedrive',
    category: 'crm',
    authType: 'api_key',
    app: true,
    syncMode: 'poll',
    summary: 'Your Pipedrive organizations become Starlane customers, with a phone number and email from their people.',
    objects: ['organizations', 'persons'],
    connect: { kind: 'api_key', path: '/api/connectors/pipedrive/credentials' },
    access: [
      'Your personal Pipedrive API token, encrypted at rest and never shown again.',
      'Pipedrive tokens are not scoped, so Starlane enforces read-only itself: it only sends read requests.',
      'Fills gaps only: a phone or email you already have in Starlane is never replaced.',
      'Regenerate the token in Pipedrive to cut access at once.',
    ],
    setup: ['In Pipedrive: your profile › Personal preferences › API. Copy the token.', 'Paste it here.'],
    webhooks: false,
    revocable: true,
  },
  {
    id: 'salesforce',
    sourceType: 'SALESFORCE',
    name: 'Salesforce',
    provider: 'Salesforce',
    category: 'crm',
    authType: 'oauth',
    app: true,
    syncMode: 'poll',
    summary: 'Your Salesforce accounts become Starlane customers, with a phone number and email from a contact at each.',
    objects: ['accounts', 'contacts'],
    connect: { kind: 'oauth', path: '/api/connectors/salesforce/connect-url' },
    access: [
      'Salesforce sign-in for your org. Salesforce has no read-only API scope, so Starlane enforces read-only itself: it only runs read queries.',
      'Fills gaps only: a phone or email you already have in Starlane is never replaced.',
      'Syncs every 30 minutes, and when you press Sync now.',
      'Disconnect here; you can also revoke Starlane in Salesforce under Settings › Connected Apps OAuth Usage.',
    ],
    setup: ['Press Connect and sign in to Salesforce.', 'Allow access; Starlane reads accounts and contacts.'],
    webhooks: false,
    revocable: true,
  },
  {
    id: 'zoho_crm',
    sourceType: 'ZOHO_CRM',
    name: 'Zoho CRM',
    provider: 'Zoho',
    category: 'crm',
    authType: 'oauth',
    app: true,
    syncMode: 'poll',
    summary: 'Your Zoho CRM accounts become Starlane customers, with a phone number and email from a contact at each.',
    objects: ['accounts', 'contacts'],
    connect: { kind: 'oauth', path: '/api/connectors/zoho_crm/connect-url' },
    access: [
      'Zoho sign-in with read-only scopes: accounts, contacts and organization details.',
      'Starlane only reads. It never creates, edits or deletes anything in Zoho CRM.',
      'Fills gaps only: a phone or email you already have in Starlane is never replaced.',
      'Disconnect here; you can also revoke Starlane in Zoho Accounts › Connected Apps.',
    ],
    setup: ['Press Connect and sign in to Zoho.', 'Allow read access; Starlane reads accounts and contacts.'],
    webhooks: false,
    revocable: true,
  },
];

// Not built yet: [id, name, provider, category, authType, objects, how it would connect].
// Listed so owners can see the direction and tell us what they use. None has a
// connect action. Ids already in registry.js are skipped there.
const MORE_PLANNED = [
  // Accounting and ERP used by Indian businesses
  ['busy', 'BUSY Accounting', 'Busy Infotech', 'accounting', 'local_bridge', ['invoices', 'customers', 'receipts'], 'Sales, receipts and parties from BUSY on your computer, through a local bridge like Tally’s.'],
  ['marg_erp', 'Marg ERP 9+', 'Marg Compusoft', 'erp', 'local_bridge', ['invoices', 'customers', 'stock'], 'Sales bills, parties and stock from Marg on your computer, through a local bridge.'],
  ['vyapar', 'Vyapar', 'Simply Vyapar Apps', 'accounting', 'file_import', ['invoices', 'parties'], 'Sale invoices and parties from Vyapar. Today, export from Vyapar to Excel and upload it.'],
  ['sap_s4hana', 'SAP S/4HANA', 'SAP', 'erp', 'oauth', ['invoices', 'business_partners', 'sales_orders'], 'Billing documents, business partners and sales orders through SAP’s OData APIs.'],
  ['oracle_fusion', 'Oracle Fusion Cloud ERP', 'Oracle', 'erp', 'oauth', ['invoices', 'customers'], 'Receivables invoices and customers through Oracle’s REST APIs.'],
  // CRM
  ['freshsales', 'Freshsales', 'Freshworks', 'crm', 'api_key', ['accounts', 'contacts', 'deals'], 'Accounts, contacts and deals through the Freshsales API.'],
  ['leadsquared', 'LeadSquared', 'LeadSquared', 'crm', 'api_key', ['leads', 'accounts'], 'Leads and accounts through the LeadSquared API.'],
  // Payments
  ['cashfree', 'Cashfree Payments', 'Cashfree', 'payments', 'api_key', ['payment_links', 'settlements'], 'Payment links and settlements through the Cashfree API.'],
  ['payu', 'PayU', 'PayU', 'payments', 'api_key', ['transactions', 'invoices'], 'Transactions and invoices through the PayU API.'],
  // Email and calendar
  ['google_calendar', 'Google Calendar', 'Google', 'productivity', 'oauth', ['events'], 'Payment follow-up calls added to your calendar.'],
  // Chat
  ['telegram', 'Telegram', 'Telegram', 'messaging', 'api_key', ['messages'], 'Briefings and approval requests sent to you through a Telegram bot.'],
  // Storage
  ['onedrive', 'OneDrive and SharePoint', 'Microsoft', 'productivity', 'oauth', ['files'], 'Invoices and statements from a folder you choose, through Microsoft Graph.'],
  ['dropbox', 'Dropbox', 'Dropbox', 'productivity', 'oauth', ['files'], 'Invoices and statements from a folder you choose.'],
  // Support
  ['freshdesk', 'Freshdesk', 'Freshworks', 'support', 'api_key', ['tickets'], 'Tickets that mention a disputed invoice.'],
  // E-commerce
  ['flipkart_seller', 'Flipkart Seller Hub', 'Flipkart', 'ecommerce', 'oauth', ['orders', 'settlements'], 'Orders and settlements through the Flipkart Marketplace API.'],
  // Logistics
  ['shiprocket', 'Shiprocket', 'Shiprocket', 'logistics', 'api_key', ['shipments'], 'Shipments and delivery status.'],
];

module.exports = { APP_MANIFESTS, MORE_PLANNED };

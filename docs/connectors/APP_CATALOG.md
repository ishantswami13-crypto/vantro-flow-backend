# Connected apps: what works, what is read-only, what is coming

Source of truth: `lib/connectors/registry.js` and `lib/connectors/apps/manifests.js`.
The Sources page renders exactly what `GET /api/connectors` returns, so the
product never shows an app as connectable unless the server can connect it.

## The three labels a customer sees

| Label | Meaning | Where it comes from |
|---|---|---|
| **Connect** (live) | Works end to end on this server today. | `availability: 'available'` |
| **Read-only** | Starlane only reads from the app; it never writes, sends or deletes there. | `accessMode: 'read_only'` (also `receive_only`, `post_only`, `upload`, `read_and_send_approved`) |
| **Coming soon** | No working integration on this server. No connect button. A file export works meanwhile where one exists. | `availability: 'not_available'` |

A built app connector shows **Coming soon** until its feature flag is `true`
**and** every variable it needs is set (`lib/connectors/apps/index.js isLive`).
Turn a flag on only after a real account has connected and a sync succeeded.

## Status by app

| App | Category | Status when its flag is on | What it brings in |
|---|---|---|---|
| TallyPrime | Accounting | Live, read-only (local bridge) | Vouchers, receipts, stock |
| CSV / Excel upload | Any system | Live, upload | Invoices, customers |
| Google Sheets | Spreadsheets | Live, read-only (share link) | Invoices, customers |
| Gmail | Email | Live, reads mail, sends only emails the owner approves | Messages |
| Slack | Chat | Live, posts only (incoming webhook) | — |
| Incoming webhook / any REST API | Custom | Live | Events, API calls you configure |
| Zoho Books | Accounting | Read-only, flag `FEATURE_CONNECTOR_ZOHO_BOOKS_ENABLED` | Invoices, customers |
| QuickBooks Online | Accounting | Read-only, flag `FEATURE_CONNECTOR_QUICKBOOKS_ENABLED` | Invoices, payments, customers |
| Razorpay | Payments | Read-only, flag `FEATURE_CONNECTOR_RAZORPAY_ENABLED` | Invoices, payment links |
| WhatsApp Business | Chat | Receive-only, flag `FEATURE_CONNECTOR_WHATSAPP_BUSINESS_ENABLED` | Incoming customer messages |
| **Stripe** (new) | Payments | Read-only, flag `FEATURE_CONNECTOR_STRIPE_ENABLED` | Invoices, customers |
| **HubSpot** (new) | CRM | Read-only, flag `FEATURE_CONNECTOR_HUBSPOT_ENABLED` | Companies → customers, contact phone and email |
| **Pipedrive** (new) | CRM | Read-only, flag `FEATURE_CONNECTOR_PIPEDRIVE_ENABLED` | Organizations → customers |
| **Salesforce** (new) | CRM | Read-only, flag `FEATURE_CONNECTOR_SALESFORCE_ENABLED` | Accounts → customers |
| **Zoho CRM** (new) | CRM | Read-only, flag `FEATURE_CONNECTOR_ZOHO_CRM_ENABLED` | Accounts → customers |
| Everything else (about 250 apps) | 29 categories | Coming soon | — |

The Coming soon list covers software companies use in any country and any
industry: accounting (Xero, Sage, MYOB, DATEV, Exact, Fortnox, FreeAgent...),
ERP (SAP S/4HANA and Business One, NetSuite, Dynamics 365, Oracle Fusion,
Epicor, Sage Intacct, Acumatica, Odoo, ERPNext...), banks (Plaid, TrueLayer,
Yodlee, Wise, Mercury...), payments (PayPal, Square, Adyen, GoCardless, Mollie,
Paystack, Mercado Pago...), CRM (Dynamics 365 Sales, Close, Copper, Keap...),
e-commerce (Shopify, BigCommerce, Magento, Amazon, eBay, Etsy, Walmart...),
email and chat (Outlook, IMAP, Teams, Google Chat, Discord, Telegram, LINE...),
phone and video, calendars, file storage, project management (Asana, Jira,
monday.com, ClickUp...), marketing, analytics and BI, support, HR and payroll,
expenses, procurement, tax, e-signature, logistics, developer tools, SSO,
automation platforms (Zapier, Make, n8n, Power Automate) and industry software
(Procore, ServiceTitan, AppFolio, Clio, athenahealth, Toast, Mindbody...).
Full list: `lib/connectors/apps/manifests.js` `MORE_PLANNED` and
`lib/connectors/registry.js` `PLANNED`. Any of them can already send data in
through an Incoming webhook, or be called through Any REST API.

CRM connectors write customers only, never invoices. They create a customer
that is not in Starlane yet and only fill a missing phone, email or GSTIN on one
that is; a value the owner typed is never replaced.

## Setup only the founder can do

Nothing below is a customer credential. Each is a one-time developer
registration for Starlane itself; put the values in Railway, never in code.

| Connector | What to create | Variables |
|---|---|---|
| Stripe, HubSpot, Pipedrive | Nothing. Each business pastes its own restricted key or token. | flag + `OUTBOUND_CREDENTIALS_KEY` |
| Salesforce | A Connected App (Setup › App Manager › New Connected App), OAuth scopes `api` and `refresh_token`, callback `${PUBLIC_API_URL}/api/connectors/salesforce/callback`. For other companies' orgs to use it, it must be published (packaged or via AppExchange security review) or each org must install it. | `SALESFORCE_CLIENT_ID`, `SALESFORCE_CLIENT_SECRET` |
| Zoho CRM | Add `${PUBLIC_API_URL}/api/connectors/zoho_crm/callback` as a redirect URI on the existing Zoho Books client (api-console.zoho.com). | reuses `ZOHO_CLIENT_ID`, `ZOHO_CLIENT_SECRET` |
| Zoho Books, QuickBooks, WhatsApp | As before (see `.env.example`). Intuit requires an app review before production companies can connect. | as before |
| Outlook, Teams, OneDrive (future) | A Microsoft Entra app registration, multi-tenant, with publisher verification. | not built yet |
| Google Drive (future) | Google OAuth consent screen verification for Drive scopes (restricted scope, needs a security assessment). | not built yet |

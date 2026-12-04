# Starlane: security and data handling (customer summary)

*Version: 4 December 2026, release candidate. Each statement below was checked
in code and by an automated test in this release. Where something is not yet
true or not yet verified, this summary says so.*

## How your data is used
- **You choose what to upload.** Starlane works from the files you export
  (CSV) or from read-only feeds you connect. Before anything is saved, a
  person on your side confirms how each column is mapped, and rejected rows
  come with reasons.
- **Starlane never contacts your customers or suppliers on its own.**
  Customer-facing output is a draft. It waits for a named approver in your
  organisation, and in this release sending is switched off entirely.
- **Starlane can't change your financial records on its own.** Software
  actions cannot mark a payment received, change an amount or delete records.
  Recommendations show the rows they are based on, and assumptions are
  labelled as assumptions.
- **Every decision has a history:** who chose, approved and ran it, and when.

## AI and external model providers
- **The core flow needs no AI model.** Imports, exceptions, evidence,
  decisions, approvals and outcome checks are deterministic code. This was
  tested with every external model provider switched off: all journeys
  passed, and no request reached a provider.
- **Optional AI features send data to a provider.** They include chat,
  document scanning and AI-written text. We list each feature, the data it
  sends and the provider (AI_PROVIDER_AUDIT.md).
- **Off for your pilot by default.** They are enabled only with your written
  authorisation.
- **No redaction yet.** We do **not** claim that data never leaves Starlane
  when those features are on, and data is not redacted before it is sent.

## Starlane staff access
- **In the product:** staff cannot view your data. There is no
  impersonation.
- **At the infrastructure level:** database console access is limited to
  named people. Support access happens only at your written request, for a
  stated purpose and time, and is logged.
- **No real customer data in development.** It is never used in
  development, testing or AI tools.

## Access control
- **Sign-in:**
  - passwords (stored as bcrypt hashes)
  - authenticator-app MFA with recovery codes
  - passkeys
  - single sign-on with SAML or OIDC, tested against a mock identity provider; it has not yet been tried with a customer's own identity provider
- **Browser sessions:**
  - The session lives in an HttpOnly cookie that page scripts cannot read.
  - State-changing requests need a CSRF token.
  - Signing out ends the session on the server.
  - The browser app runs under a strict Content Security Policy. Tested in Chromium, Firefox, WebKit and Pixel 7 and iPhone 15 emulation: 0 violations across 25 pages.
- **Roles:** owner, admin, finance and member. Members without finance access
  cannot see financial figures, which was tested by granting and removing the
  access.
- **Rate limits** apply to failed sign-ins and uploads.

## Separation between customers
- Every data query in the application is scoped to the signed-in account,
  which is taken from the verified session and never from the browser.
  Automated tests check that one account cannot read another account's
  records.
- A second layer at the database level is written and tested: row-level
  security on all 201 tables, deny by default. **It is not yet applied to the
  production database.** Applying it is scheduled before the pilot goes live.

## Protecting secrets and files
- **Credentials you give us** (connector tokens, SSO secrets, MFA secrets and
  feed passwords):
  - encrypted with AES-256-GCM before storage
  - never returned by the API
  - covered by a rotation procedure that refuses to run if it would leave any column behind
- **Uploaded files** go to private storage through short-lived signed links.
  They are size-limited, and Excel parsing is switched off until a library
  security fix is available.
- **No credentials in code.** Repository history is scanned for keys.

## Transport
- HTTPS only, with an HSTS header on API responses.

## What we do **not** claim today
- **Certifications:** no SOC 2, ISO 27001 or similar.
- **Independent testing:** no penetration test by an outside firm. Our testing
  is internal and automated.
- **Production readiness:** the hosted production and staging environments
  have not yet been independently verified for isolation, backups and restore.
  See "Before your pilot starts".
- **Data residency:** not yet confirmed in writing. We will tell you the
  hosting region before you upload anything.

## Before your pilot starts, we will confirm to you in writing
1. Row-level security is applied to the database that holds your data.
2. Backups exist and a restore has been tested.
3. Where your data is hosted.
4. Who on our side can access it.
5. How to request deletion at the end.

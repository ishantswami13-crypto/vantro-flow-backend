# Customer data handling: hosting, subprocessors, access, retention, deletion, incidents

*4 December 2026.*

Each line is marked:
- **Verified** means checked in code or tests.
- **Founder to confirm** means it depends on account settings that this
  environment cannot see.
- **Gap** means it is not in place yet.

## 1. Where data is hosted
| Component | Provider | What it holds | Region |
|---|---|---|---|
| Database and file storage | Supabase, production project `alepdpyqesevldobjxbo` | All tenant records and uploaded files (private bucket, signed links) | **Founder to confirm.** `env-fingerprint.js` prints the pooler host, which names the region (for example `aws-0-ap-south-1` is Mumbai). |
| API server | Railway (`vantro-flow-backend` service) | No data at rest. Processes requests. | **Founder to confirm** (Railway service region) |
| Web app | Vercel | No customer data at rest. It proxies the API under the same origin. | **Founder to confirm** |
| Rust automation sidecar | Railway (`vantro-automation-prod`) | Reads scoring data, keeps none | **Founder to confirm** |
| Read-only analytics database (`NEON_READONLY_URL`, if set) | Neon | **Founder to confirm** whether it is set and what it contains. Code references it. | **Founder to confirm** |

## 2. Subprocessors
Each is active only when its key is configured. `env-fingerprint.js` reports
which keys are set in each environment.

| Subprocessor | Purpose | Customer data it receives | Default in this release |
|---|---|---|---|
| Supabase | Database, storage | Everything | On |
| Railway | Hosting the API | In transit | On |
| Vercel | Hosting the web app | In transit (proxied requests) | On |
| Model providers: Anthropic, OpenAI, Groq, Google Gemini, OpenRouter, Hugging Face, OCR.space, xAI, Perplexity | AI features | See AI_PROVIDER_AUDIT.md: names, amounts, document images, call audio | Only with a key. **Recommend `STARLANE_MODEL_PROVIDERS=off` for pilots.** |
| Twilio, Interakt, WATI | WhatsApp, voice | Phone numbers, message text, call audio | **Sending off** (`FEATURE_EXTERNAL_MESSAGE_SENDING_ENABLED=false`, Twilio number unset) |
| Resend | Transactional email (sign-in codes, notices) | The user's email address, message | When the key is set |
| Razorpay / RazorpayX | Subscription billing, payouts | Billing contact, payment metadata | When keys are set |
| Expo, Web Push | Push notifications | Notification text | When configured |
| Google, Microsoft, Apple, SAML/OIDC providers | Sign-in | Identity claims | When the customer uses them |
| Tally, Xero, Zoho, QuickBooks, Gmail, SFTP | Connectors the customer chooses | Read from the customer's own systems | Customer-initiated |

## 3. Access by Starlane personnel
**In the product (verified):**
- The app has no feature for staff to view another tenant's data. There is
  no impersonation.
- Admin routes (`requireAdmin`: `ADMIN_EMAILS` plus `ADMIN_USER_IDS` plus a
  verified email) cover migrations, backfills, access applications, signing
  a user out, and an outreach stop switch. None of them displays a tenant's
  ledger.
- Every tenant query is scoped to the signed-in account from the verified
  session.

**Outside the product (Gap):**
- Anyone with the Supabase dashboard, the Railway variables
  (`DATABASE_URL`, service-role key) or the SQL editor can read every
  tenant's data.
- That access is not named, purpose-bound, time-limited or audited by
  Starlane today.

**Procedure from today, to meet the founder's rule:**
1. **Named people.** Supabase and Railway seats only for named people. List
   them in the pilot letter. No shared logins.
2. **Routine work uses synthetic data.** Development, tests, demos, coding
   agents and AI chats use synthetic data only (the demos generate their
   own). **Never copy a customer's export into a development environment,
   an AI chat or a coding-agent session** without the customer's written
   authorisation.
3. **Support access.** Only on the customer's written request (email is
   enough), and only for a stated purpose and time window. Use the
   read-only path: the Supabase SQL editor in a `BEGIN READ ONLY`
   transaction, querying one tenant by `user_id`. Log each session in the
   access log below.
4. **Revocation.** Remove the person's seat. Rotate `DATABASE_URL` and the
   service-role key when someone with access leaves. That rotation is a
   production change and needs founder approval.
5. **Audit.** Supabase keeps dashboard and SQL logs according to the plan
   (founder to confirm retention). Keep Starlane's own access log
   (`docs/security/ACCESS_LOG.md`, not created until the first access):
   date, person, customer, purpose, query scope, duration, and who
   authorised it.

**Engineering follow-up (not required for the pilot):**
- a database role per person, limited to SELECT on chosen tables, with
  `log_statement` set for it
- time-limited grants issued by script

## 4. Retention and deletion
**Verified:**
- Revoked or expired sessions and one-time codes expire. Reset codes live
  15 minutes.
- Uploaded files are private and reached only through signed links.

**Gap:** there is no automatic retention limit for tenant business records.
They are kept until deleted.

**Pilot deletion procedure:**
1. The customer asks, or the pilot ends without conversion.
2. Delete that tenant's account rows (tables reference `users` with
   `ON DELETE CASCADE`, except a few older tables cleaned explicitly, as in
   `tests/helpers/httpHarness.mjs` `deleteUsers`) and their storage objects.
3. Confirm in writing.
4. Backups age out according to the Supabase plan's retention, which is
   7 days on Pro (founder to confirm the plan). Tell the customer this.

## 5. Incident response
Steps are in PRODUCTION_EXPOSURE.md §5:
1. Preserve logs.
2. Contain, using `containment-revoke-public-roles.sql`. Its exact rollback
   is `containment-rollback-snapshot.sql`, and both are tested locally.
3. Rotate credentials.
4. Sign out web sessions with the prepared script.
5. Notification decision with counsel, under India's DPDP Act 2023 and the
   contract. Notify on facts shown by logs, not assumptions.

**Owner:** the founder. Target first response the same day.

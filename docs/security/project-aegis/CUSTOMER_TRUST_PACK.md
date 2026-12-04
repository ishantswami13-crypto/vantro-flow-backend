# Customer trust pack — draft (internal until reviewed)

Every line says how far it is proven. Starlane holds **no** SOC 2, ISO 27001, FIPS 140-3 validation, or penetration-test report, and claims none.

| Topic | Statement | Level |
|---|---|---|
| Encryption in transit | HTTPS everywhere, HSTS one year; TLS terminated by Railway (API) and Vercel (app) | Implemented; provider settings not independently verified |
| Encryption at rest — secrets | Integration credentials encrypted with AES-256-GCM; messaging and payment keys sealed and bound to your business (new) | Implemented, locally tested; existing values migrate after approval |
| Encryption at rest — business data | Relies on the database host's disk encryption | Not verified by Starlane |
| Key management | Keys held in the hosting provider's secret store; rotation supported; no KMS/HSM; no customer-managed keys | Implemented (env-based) |
| Tenant isolation | Every application query scoped to your account/organization; database row-level security not yet a second layer | Implemented; RLS not applied |
| Access control | Owner/Admin/Member/Viewer, finance access only for owners/admins or named members, MFA, passkeys, SAML/OIDC SSO, session revocation | Implemented, locally tested (several items in unmerged release candidate) |
| AI agents | Agents cannot send, pay or change other systems without a person approving the exact action | Implemented, locally tested |
| Model providers | Data sent to the configured model provider when you use AI features; no end-to-end encryption during inference | Implemented as described |
| Audit | Append-only, hash-chained audit log, exportable | Implemented; chain is not externally anchored |
| Post-quantum | Outbound connections can use hybrid ML-KEM key agreement on a current runtime; production runtime not yet pinned; certificates and sign-in signatures remain classical | Locally verified only |
| Incident response | Playbook exists (`INCIDENT_RESPONSE_PLAYBOOK.md`) | Designed; not exercised |
| Pen test / audit | None yet | — |

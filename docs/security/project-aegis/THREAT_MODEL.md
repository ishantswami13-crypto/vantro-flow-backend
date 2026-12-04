# Threat model (iteration 1)

Assets: business ledgers (receivables, payables, cash), customer contact data, provider credentials (Twilio, WhatsApp providers, Razorpay, connector OAuth tokens), SSO/MFA secrets, agent definitions and approvals, audit log.

Ranked by severity × exploitability today. "Now" = exploitable with today's technology. "Future" = needs a cryptographically relevant quantum computer (CRQC).

| # | Threat | When | Likelihood | Impact | Controls in code | Gap / next step |
|---|---|---|---|---|---|---|
| T1 | XSS steals the session token from `localStorage` (CSP allows inline/eval scripts) | Now | Medium | Full account takeover for 30 days | Session list + revoke, MFA | Turn on `ENABLE_AUTH_COOKIES` (httpOnly) after staging test; tighten CSP (nonces). **Founder decision** |
| T2 | Database read (leaked backup, SQL bug, insider) exposes provider secrets | Now | Medium | Attacker sends WhatsApp/SMS and reads payments as the business | **New**: sealed at rest for new writes | Run the approved re-seal; move keys to a KMS |
| T3 | Tenant types an internal address as a connector/feed/SSO/WATI URL (SSRF to cloud metadata, internal services) | Now | Medium | Credential theft from metadata, internal pivot | `safeHttp` (pinned DNS, private ranges, no redirects); **new**: WATI path, IPv6 transition ranges, trailing dot | Egress firewall at the host as a second layer |
| T4 | Member reads finance data through an agent or approval (F14) | Now | Medium | Confidential ledger disclosure inside an org | `finance.view` on tool, run, approval and connector boundaries (PR #102, 50/50) | Custom OpenAPI/MCP finance connectors are not auto-classified |
| T5 | Prompt injection in connector data makes an agent act | Now | Medium | Unwanted external write | Every external write and MCP call needs human approval; prompt guard; `<untrusted_data>` wrapping | Real-model adversarial eval blocked (no model key) |
| T6 | Insider with DB write moves an encrypted credential to another tenant/purpose | Now | Low | Cross-tenant credential use | **New** `sl2` refuses moved values | v1 credentials still movable until migrated |
| T7 | Audit rows edited by DB admin | Now | Low | Accountability loss | SHA-256 chain detects naive edits | Signed or externally anchored checkpoints |
| T8 | Malicious spreadsheet exploits `xlsx` | Now | Low (gated off) | Server DoS / prototype pollution | Off unless `FEATURE_XLSX_IMPORT_ENABLED` | Founder decision: SheetJS CDN build or exceljs |
| T9 | Supply chain (npm/crates) compromise | Now | Low–Medium | Code execution in prod | Lockfiles, `npm audit` gate, secret scan in CI | SBOM, provenance (SLSA), pinned CI actions — designed only |
| T10 | Key compromise of `OUTBOUND_CREDENTIALS_KEY` / `JWT_SECRET` | Now | Low | All secrets / all sessions | Rotation scripts, previous-key windows, key ids (sl2) | KMS with separate admin identity |
| T11 | Downgrade: a path that should require hybrid TLS accepts classical | Future-relevant | — | HNDL exposure | Locally shown: a client restricted to X25519MLKEM768 fails closed against a classical server | No production policy requires hybrid yet (would break unsupported providers) |
| T12 | Harvest-now-decrypt-later of TLS traffic (browser↔host, backend↔providers, sidecar↔DB) | Future (recorded now) | Unknown | Disclosure of long-lived business data years later | Node ≥22 w/ OpenSSL 3.5 offers hybrid outbound | Pin production Node; rustls aws-lc-rs; verify host edges |
| T13 | Forged signatures (SAML, OIDC, passkeys, certificates) by a CRQC | Future | Very low today | Impersonation | none possible app-side | Ecosystem dependency; track IdP/FIDO/CA ML-DSA support |

What is **not** a threat today: there is no public evidence that AES-256, SHA-256, HMAC-SHA256, X25519 or ECDSA are broken. The joint statement of 2 Dec 2026 (Amazon, Anthropic, Apple, Cloudflare, Google, Meta, Microsoft, OpenAI, Oracle) supports migrating to NIST PQC standards "as soon as possible"; it names no algorithm and claims no current break (read from anthropic.com; the OpenAI, Cloudflare, NIST and RFC Editor pages were not reachable from this environment).

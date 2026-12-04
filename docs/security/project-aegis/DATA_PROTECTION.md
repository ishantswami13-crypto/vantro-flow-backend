# Data protection

Status: **Designed** except where marked.

| Class | Examples in Starlane | At rest | Model providers | Export |
|---|---|---|---|---|
| Restricted | provider secrets, OAuth tokens, MFA/SSO secrets | **Implemented**: AES-256-GCM (sl2 for provider secrets, v1 elsewhere) | never sent | never |
| Confidential (finance) | invoices, receivables, payments, bills | host disk encryption only (unverified) | sent today for Ask Starlane / agents when a key is configured; `finance.view` gates agent access (PR #102) | owner/admin |
| Confidential | customer contacts, knowledge documents | host disk encryption only | sent when retrieved | per role |
| Internal | agent definitions, workflow configs | host | definitions only | admin |
| Public | marketing pages | — | — | — |

Classification must come from deterministic rules (table and column) and owner confirmation, not from a model. The first enforceable rule to build: a per-organization "model providers allowed for finance data" list checked in the model gateway before a request leaves the server. Encryption at rest and in transit does **not** protect plaintext during model inference; Starlane does not claim end-to-end encryption.

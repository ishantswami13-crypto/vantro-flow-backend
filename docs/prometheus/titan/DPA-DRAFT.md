# Data processing agreement: DRAFT FOR LEGAL REVIEW

**This is not legal advice.** It is a structured draft for a qualified lawyer in India to review and adapt. It may need changes for the Digital Personal Data Protection Act, 2023 and its rules, and for the client's own requirements. Do not sign or send it unreviewed.

1. **Parties and roles.** The Client is the data fiduciary / controller. [Starlane entity name] processes data only on the Client's documented instructions, for the Supplier Commitment Evaluation described in Schedule 1.
2. **Data.** Copies of business exports: item master, BOM, sales and purchase orders, receivables. Expected personal data is limited to business contact names in party fields. The Client will not send other personal data, credentials or bank data.
3. **Purpose limitation.** The data is used only to produce the evaluation deliverables. It is not used for training any model, product analytics, marketing, or any other client.
4. **No model processing (standard evaluation).** No language model or third-party AI service processes the Client's data. Any AI-connected processing needs a separate written amendment that names the provider and its terms.
5. **Location and isolation.** One database dedicated to the Client, separate from production and from other clients. The access credentials are created for this evaluation only. [Hosting region to be stated.]
6. **Access.** Only [named individuals] may access the data. Access is logged, and machine access uses a read-only role.
7. **Security measures.** Schedule 2: encryption in transit, 2FA on administrative accounts, least-privilege roles, audit logging, backups encrypted and covered by the same retention.
8. **Sub-processors.** [Hosting provider] only. Any change needs prior written notice and the right to object.
9. **Breach notification.** We notify the Client without undue delay, and in any case within [24/72] hours of becoming aware, with the facts known and the steps taken.
10. **Retention and deletion.** The data, including backups, is deleted within [30] days of delivery acceptance, or earlier on written request. We provide a written deletion record listing the checks performed (EVAL-ENVIRONMENT.md: deletion verification).
11. **Assistance and audit.** Reasonable assistance with the Client's obligations, and a copy of the access and audit logs for the evaluation on request.
12. **Confidentiality.** Everyone with access is bound by confidentiality.
13. **Liability and governing law.** [To be drafted by counsel.]

**Schedule 1:** scope (from COMMERCIAL-TITAN.md). **Schedule 2:** technical and organisational measures (from EVAL-ENVIRONMENT.md Part A).

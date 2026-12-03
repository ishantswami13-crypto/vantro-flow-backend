# Partner distribution: what IT consultancies would need to deploy Starlane for their customers

3 Dec 2026. Requirements write-up only. No partner portal was built. Every "exists" claim is backed by
`node eval/it-services/partner-probe.mjs`, which ran 22 probes on the real `/api/platform` router and
Postgres. The output is in `eval/it-services/reports/partner-probe.md`. Other claims cite the code.

## Summary

A consultancy can already run Starlane for several customers with **one login**. Each customer is its
own organization. The customer invites the consultant as an admin, and from then on:

- Data is isolated per customer.
- The customer can see what the consultant did in the audit log.
- The customer can revoke the consultant at any time.
- The consultant can't remove the owner or export all of the customer's data.

That is enough for a **first 1 to 3 partner pilots with no new code**.

These are missing before a partner could run this as a business: templates they can reuse across
customers, per-customer feature rollout, usage they can invoice, and partner access that is scoped and
time-boxed.

## Requirements against what exists

| Need (why a partner needs it) | Exists today | Gap | Minimum to validate demand |
|---|---|---|---|
| **Organization isolation.** Each end customer's data is separate and the partner sees only customers who invited it. | **Yes.** One user can belong to many organizations (`organization_members`, `X-Starlane-Org` checked server side). The probe found: 3 organizations for one consultant, `NOT_A_MEMBER` for an uninvited customer, and 0 results when searching customer A's knowledge from customer B. | Legacy finance tables are keyed by the owner's `user_id`, not by organization. Members reach them only through agent tools. | Nothing. Use as is. |
| **Partner permissions.** Act for the customer without owning it, and let the customer stay in control. | **Partly.** Fixed roles are viewer < member < admin < owner, with 24 permissions (`lib/platform/roles.js`). The probe found that the admin can't remove the owner (403), can't export all data (403, owner only), is visible in the audit log, and can be removed by the owner. | No partner role and no scopes (for example Agents but no Finance). Access never expires. There is no "partner of record" link between the consultancy's organization and the customer's. | An `expires_at` and an optional permission subset on the membership row (size S). |
| **Reusable configurations.** Build once, deploy at many customers. | **Partly.** 11 built-in agent templates and 6 factory packs. They are code, the same for everyone. An agent definition can be copied to another organization by hand through the API (status 200). | No export or import. A copied definition keeps the source customer's ids, such as knowledge collection ids. Search in the target is still limited to the target's own collections, so nothing leaks. There is no partner-owned template library and no placeholders for connection or collection. | Export an agent definition as JSON with placeholders, and import it with a mapping step (size S to M). |
| **App templates.** A vertical bundle such as "IT services delivery risk" with its agents, knowledge layout and connector specs. | **Partly.** `organization_apps` switches apps per organization. Factory packs bundle agents. | Apps are a fixed catalog (finance, procurement and sales available; operations and legal planned). There is no bundle that includes connector specs and a knowledge layout. | One hand-built bundle for the IT services case (above) as JSON, installed by a script. Validate before productizing. |
| **Workflow templates.** | **Finance only.** `workflowTemplates.js` and custom workflows (migration 068) are keyed by `user_id`. | Not organization scoped and not shareable. | Defer. Agents with triggers (schedule and webhook) cover the first pilots. |
| **Deployment controls.** Roll features out per customer and set safe limits. | **Partly.** Organization policy covers `disabledTools`, `maxConcurrentExecutions`, `dailyExecutionLimit` and default approver role, all set per customer (probe: 200). Server ceilings come from the environment. | Feature flags are server-wide: `isEnabled(flag)` takes no organization (`lib/featureFlags.js`). There is one backend and one database for everyone. There is no dedicated or regional deployment. | Per-organization flag overrides that are stricter-only, so a customer can be kept off a feature but never forced on past the server flag (size S). |
| **Usage accounting.** Bill each customer and see margin. | **Per customer only.** `GET /usage` returns runs per day, tokens per model and per agent, and cost when an admin enters prices. | Partners have no cross-customer view and no monthly export. Connector calls, seats and documents are not metered. Ask Starlane AI usage (`ai_usage`) is keyed by user, not organization. | A monthly CSV per organization of runs, tokens by model, connector calls and members (size S). It needs no billing integration. |
| **Branding / white-label.** | **No.** | Out of scope until demand is shown. | Ask partners first. |
| **Partner portal and cross-customer dashboard.** | **No.** | Deliberately not built. | Use a spreadsheet and the per-customer screens during validation. |

## Recommended sequence (validate first)

1. **Now, no code:** recruit 1 to 3 consultancies. Each customer invites the consultant as an admin.
   Measure set-up time per customer and how often they copy configuration by hand.
2. **If they copy configuration often:** agent export and import with placeholders, plus the IT services
   bundle.
3. **If they need to bill:** a monthly usage export per organization.
4. **If customers ask:** scoped, expiring partner membership, and per-organization flag overrides.
5. **Only after paid partner demand:** a partner organization linked to customer organizations,
   cross-customer usage and health, a template library, and white-label.

## Questions to put to prospective partners

- How many end customers would you put on Starlane in the first 90 days, and in which vertical?
- Do you bill your customers for the platform, or do they contract with Starlane directly?
- Which systems do you connect first: Jira, ServiceNow, Zendesk, a PSA, or Tally/ERP?
- Do your customers require that your staff's access expires, or is limited to certain modules?
- Would you need your own branding, or is "powered by Starlane" acceptable?
